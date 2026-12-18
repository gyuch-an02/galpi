"""Semantic Scholar: find the paper a reference entry points to, and fetch open PDFs.

Only the reference text (or its DOI / arXiv id) is sent. Answers are cached in the local
database, so the same reference is looked up once. Without an API key, requests share a
public rate limit and are often turned away for a moment; they are retried with backoff.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
from difflib import SequenceMatcher
from pathlib import Path

import aiohttp

log = logging.getLogger("galpi.scholar")

API = "https://api.semanticscholar.org/graph/v1"
REC_API = "https://api.semanticscholar.org/recommendations/v1"
FEED_FIELDS = "paperId,title,year,venue,journal,authors,abstract,citationCount,influentialCitationCount,externalIds,openAccessPdf,url,publicationDate"
FIELDS = "paperId,title,year,venue,journal,authors,abstract,tldr,citationCount,influentialCitationCount,externalIds,openAccessPdf,url,publicationDate"
UA = "Galpi/0.1 (personal paper reader)"
MAX_PDF = 80 * 1024 * 1024


class ScholarError(Exception):
    def __init__(self, message: str, kind: str = "scholar"):
        super().__init__(message)
        self.kind = kind


def _norm(t: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", (t or "").lower()))


def title_candidates(ref: str) -> list[str]:
    """Likely titles inside a reference entry, best first. Handles quoted titles (IEEE),
    'Authors. Title. Venue' (Nature, NeurIPS) and 'Authors. Year. Title.' (ACL)."""
    ref = re.sub(r"https?://\S+", " ", ref)
    ref = re.sub(r"\s+", " ", ref).strip()
    out: list[str] = []
    for m in re.finditer(r"[\"“”]([^\"“”]{12,300})[\"“”]", ref):
        out.append(m.group(1).strip(" ,."))
    # sentence-like pieces: split at a period that ends a word (not an initial) before a capital or digit
    parts = [
        p.strip()
        for p in re.split(r"(?<=[a-z0-9\)\]?!])\.\s+(?=[A-Z0-9“\"])|\.\s+(?=(?:In|arXiv|Proceedings|Proc\.|Advances)\b)", ref)
        if p.strip()
    ]

    def authorish(p: str) -> float:
        words = p.split()
        if not words:
            return 1
        initials = len(re.findall(r"\b[A-Z]\.", p))
        commas = p.count(",") + p.count(" and ") + p.count("&")
        return (initials + commas) / len(words)

    scored = []
    for i, p in enumerate(parts):
        p2 = re.sub(r"^(?:19|20)\d{2}[a-z]?\.?\s*", "", p).strip(" .,")
        # drop a leading author list written as 'Surname, A. B., Surname, C.' or 'A. Surname, B. Surname,'
        p2 = re.sub(r"^(?:[\w'’\-]+(?:\s[\w'’\-]+)?,\s(?:[A-Z]\.\s?-?)+,?\s(?:&\s|and\s)?)+(?:et al\.\s*)?", "", p2).strip(" .,")
        words = p2.split()
        if len(words) < 3 or len(p2) > 300:
            continue
        if re.match(r"^(In|Proc|Proceedings|arXiv|Advances|Journal|Trans|IEEE|ACM|CoRR|Preprint|URL|doi)\b", p2):
            continue
        a = authorish(p2)
        score = len(words) * (1 - min(a, 0.9)) + (1 if i == 1 else 0)
        if i == 0 and len(parts) > 1 and a > 0.15:  # the first piece is nearly always the authors
            score *= 0.3
        scored.append((score, p2))
    for _, p in sorted(scored, key=lambda t: -t[0]):
        if p not in out:
            out.append(p)
    return out[:3]


def _matches(ref: str, title: str) -> bool:
    nr, nt = _norm(ref), _norm(title)
    if len(nt) < 8:
        return False
    if nt in nr:
        return True
    # a title can be cut across lines or hyphenated differently: compare against the best window
    words = nr.split()
    n = len(nt.split())
    best = 0.0
    for i in range(0, max(1, len(words) - n + 1)):
        best = max(best, SequenceMatcher(None, " ".join(words[i:i + n]), nt).ratio())
        if best > 0.9:
            break
    return best > 0.86


def simplify(p: dict) -> dict:
    """What the app shows for a paper."""
    ext = p.get("externalIds") or {}
    oa = (p.get("openAccessPdf") or {}).get("url") or ""
    arxiv = ext.get("ArXiv")
    pmc = ext.get("PubMedCentral")
    pdfs = [u for u in (f"https://arxiv.org/pdf/{arxiv}" if arxiv else None, oa or None, f"https://europepmc.org/articles/PMC{pmc}?pdf=render" if pmc else None) if u]
    pdf = pdfs[0] if pdfs else None
    doi = ext.get("DOI")
    if doi and doi.lower().startswith("10.48550/arxiv"):
        doi = None
    web = f"https://doi.org/{doi}" if doi else (f"https://arxiv.org/abs/{arxiv}" if arxiv else p.get("url"))
    authors = [a.get("name", "") for a in (p.get("authors") or [])]
    venue = p.get("venue") or ((p.get("journal") or {}).get("name") or "")
    return {
        "paperId": p.get("paperId"),
        "title": p.get("title") or "",
        "year": p.get("year"),
        "venue": venue,
        "authors": authors[:6],
        "moreAuthors": max(0, len(authors) - 6),
        "abstract": p.get("abstract") or "",
        "tldr": (p.get("tldr") or {}).get("text") or "",
        "citations": p.get("citationCount") or 0,
        "influential": p.get("influentialCitationCount") or 0,
        "pdf": pdf,
        "pdfs": pdfs,
        "date": p.get("publicationDate"),
        "web": web,
        "s2": p.get("url"),
        "doi": doi,
        "arxiv": arxiv,
    }


class Scholar:
    def __init__(self, store, key_file: Path):
        self.store = store
        self.key_file = key_file
        self._session: aiohttp.ClientSession | None = None
        self._gate = asyncio.Semaphore(1)  # one request at a time keeps us under the public limit
        self._last = 0.0

    # ---- settings ------------------------------------------------------------
    def key(self) -> str | None:
        try:
            k = self.key_file.read_text(encoding="utf-8").strip()
            return k or None
        except OSError:
            return None

    def set_key(self, key: str | None):
        key = (key or "").strip()
        if key:
            self.key_file.write_text(key, encoding="utf-8")
        elif self.key_file.exists():
            self.key_file.unlink()

    # ---- http ------------------------------------------------------------------
    async def session(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(trust_env=True, timeout=aiohttp.ClientTimeout(total=40, sock_connect=10), headers={"User-Agent": UA})
        return self._session

    async def close(self):
        if self._session and not self._session.closed:
            await self._session.close()

    async def _call(self, method: str, path: str, params: dict | None = None, body=None) -> dict | list | None:
        headers = {}
        k = self.key()
        if k:
            headers["x-api-key"] = k
        s = await self.session()
        delay = 1.2
        for attempt in range(6):
            async with self._gate:
                # keep at least ~1 s between requests: the public limit, and the limit of a new API key
                wait = self._last + 1.05 - time.monotonic()
                if wait > 0:
                    await asyncio.sleep(wait)
                try:
                    url = path if path.startswith("http") else API + path
                    async with s.request(method, url, params=params, json=body, headers=headers) as r:
                        self._last = time.monotonic()
                        if r.status == 404:
                            return None
                        if r.status == 429 or r.status >= 500:
                            pass
                        elif r.status in (401, 403):
                            raise ScholarError("Semantic Scholar가 요청을 거절했어요. 설정의 API 키를 확인해 주세요.", "key")
                        elif r.status >= 400:
                            text = (await r.text())[:200]
                            raise ScholarError(f"Semantic Scholar 요청이 실패했어요 ({r.status}: {text})")
                        else:
                            return await r.json()
                except aiohttp.ClientError as e:
                    if attempt >= 2:
                        raise ScholarError(f"Semantic Scholar에 연결하지 못했어요. 인터넷 연결을 확인해 주세요. ({type(e).__name__})", "network") from e
            await asyncio.sleep(delay)
            delay = min(delay * 1.8, 8)
        raise ScholarError(
            "Semantic Scholar가 지금 요청이 많아 답하지 않아요. 잠시 뒤 다시 눌러 주세요. 자주 그러면 설정에서 무료 API 키를 넣으면 나아져요.", "busy"
        )

    # ---- lookups ---------------------------------------------------------------
    def _cache_key(self, ref: str) -> str:
        return "s2ref:" + hashlib.sha1(_norm(ref).encode()).hexdigest()

    async def resolve(self, ref: str, ids: dict | None = None) -> dict | None:
        """The paper a reference entry names, or None when it cannot be found."""
        key = self._cache_key(ref)
        hit = self.store.cache_get(key)
        if hit is not None:
            if hit.get("miss") and time.time() - hit.get("at", 0) < 3 * 86400:
                return None
            if not hit.get("miss"):
                return hit
        paper = await self._lookup(ref, ids or {})
        self.store.cache_put(key, simplify(paper) if paper else {"miss": True, "at": time.time()})
        return simplify(paper) if paper else None

    async def _lookup(self, ref: str, ids: dict) -> dict | None:
        for kind, val in (("DOI", ids.get("doi")), ("ARXIV", ids.get("arxiv"))):
            if val:
                p = await self._call("GET", f"/paper/{kind}:{val}", {"fields": FIELDS})
                if p:
                    return p
        for cand in title_candidates(ref):
            res = await self._call("GET", "/paper/search/match", {"query": cand[:300], "fields": FIELDS})
            for p in (res or {}).get("data", []) if isinstance(res, dict) else []:
                if _matches(ref, p.get("title", "")):
                    return p
        res = await self._call("GET", "/paper/search", {"query": re.sub(r"https?://\S+", " ", ref)[:300], "limit": 3, "fields": FIELDS})
        for p in (res or {}).get("data", []) if isinstance(res, dict) else []:
            if _matches(ref, p.get("title", "")):
                return p
        return None

    # ---- for the feed -----------------------------------------------------------
    async def find_title(self, title: str) -> dict | None:
        """A library paper on Semantic Scholar, by its title."""
        if len(_norm(title)) < 12:
            return None
        res = await self._call("GET", "/paper/search/match", {"query": title[:300], "fields": "paperId,title,year,citationCount"})
        for p in (res or {}).get("data", []) if isinstance(res, dict) else []:
            if _matches(title, p.get("title", "")) and _matches(p.get("title", ""), title):
                return p
        return None

    async def recommend(self, positive: list[str], negative: list[str], limit: int = 40) -> list[dict]:
        """Recent papers like the positive examples and unlike the negative ones."""
        res = await self._call(
            "POST", f"{REC_API}/papers", {"fields": FEED_FIELDS, "limit": limit}, {"positivePaperIds": positive[:50], "negativePaperIds": negative[:50]}
        )
        return (res or {}).get("recommendedPapers", []) if isinstance(res, dict) else []

    async def search_recent(self, query: str, since: str, limit: int = 15) -> list[dict]:
        res = await self._call("GET", "/paper/search", {"query": query[:200], "publicationDateOrYear": f"{since}:", "fields": FEED_FIELDS, "limit": limit})
        return (res or {}).get("data", []) if isinstance(res, dict) else []

    async def citing(self, paper_id: str, limit: int = 40) -> list[dict]:
        """Papers that cite this one, newest first, with whether the citation is influential."""
        fields = "isInfluential,intents," + FEED_FIELDS
        res = await self._call("GET", f"/paper/{paper_id}/citations", {"fields": fields, "limit": limit})
        out = []
        for c in (res or {}).get("data", []) if isinstance(res, dict) else []:
            p = c.get("citingPaper") or {}
            if p.get("paperId"):
                p["_influential"] = bool(c.get("isInfluential"))
                p["_intents"] = c.get("intents") or []
                out.append(p)
        return out

    # ---- papers related to one paper ------------------------------------------------
    async def paper(self, ident: str) -> dict | None:
        """One paper by an id Semantic Scholar knows: 'DOI:…', 'ARXIV:…' or a paperId."""
        p = await self._call("GET", f"/paper/{ident}", {"fields": FEED_FIELDS})
        return p if isinstance(p, dict) and p.get("paperId") else None

    LIGHT = "isInfluential,paperId,title,year,citationCount"

    async def _links(self, paper_id: str, way: str, limit: int) -> list[dict]:
        """Papers this one cites ('references') or that cite it ('citations'), with just enough to rank them."""
        res = await self._call("GET", f"/paper/{paper_id}/{way}", {"fields": self.LIGHT, "limit": limit})
        key = "citedPaper" if way == "references" else "citingPaper"
        out = []
        for c in (res or {}).get("data", []) if isinstance(res, dict) else []:
            p = c.get(key) or {}
            if p.get("paperId") and p.get("title"):
                p["_influential"] = bool(c.get("isInfluential"))
                out.append(p)
        return out

    async def references(self, paper_id: str, limit: int = 1000) -> list[dict]:
        return await self._links(paper_id, "references", limit)

    async def cited_by(self, paper_id: str, limit: int = 1000) -> list[dict]:
        return await self._links(paper_id, "citations", limit)

    async def details(self, ids: list[str]) -> dict[str, dict]:
        """Full records, with Semantic Scholar's one-sentence summary, for up to a few hundred papers in one request."""
        if not ids:
            return {}
        res = await self._call("POST", "/paper/batch", {"fields": FEED_FIELDS + ",tldr"}, {"ids": ids[:400]})
        return {p["paperId"]: p for p in res if p and p.get("paperId")} if isinstance(res, list) else {}

    async def for_paper(self, paper_id: str, limit: int = 12) -> list[dict]:
        """Papers like this one: recent ones first, the whole computer-science pool when there are none."""
        for pool in ("recent", "all-cs"):
            res = await self._call("GET", f"{REC_API}/papers/forpaper/{paper_id}", {"fields": FEED_FIELDS, "limit": limit, "from": pool})
            recs = (res or {}).get("recommendedPapers", []) if isinstance(res, dict) else []
            if recs:
                return recs
        return []

    # ---- open PDFs -----------------------------------------------------------
    async def download_pdf(self, url: str, dest_dir: Path, title: str) -> Path:
        """Save an open-access PDF into Galpi's papers folder. Refuses anything that is not a PDF."""
        url = re.sub(r"arxiv\.org/abs/", "arxiv.org/pdf/", url)
        s = await self.session()
        try:
            async with s.get(url, allow_redirects=True, headers={"Accept": "application/pdf,*/*"}) as r:
                if r.status >= 400:
                    raise ScholarError(f"PDF를 받지 못했어요 ({r.status}). ‘논문 보기’로 웹에서 열어 주세요.", "pdf")
                head = await r.content.read(5)
                if head != b"%PDF-":
                    raise ScholarError("이 링크는 PDF가 아니라 웹 페이지예요. ‘논문 보기’로 웹에서 열어 주세요.", "pdf")
                dest_dir.mkdir(parents=True, exist_ok=True)
                name = re.sub(r"[^\w\s\-]", "", title, flags=re.UNICODE).strip()[:80] or "paper"
                path = dest_dir / f"{name}.pdf"
                k = 2
                while path.exists():
                    path = dest_dir / f"{name} {k}.pdf"
                    k += 1
                size = 5
                tmp = path.with_suffix(".part")
                try:
                    with open(tmp, "wb") as f:
                        f.write(head)
                        async for chunk in r.content.iter_chunked(1 << 16):
                            size += len(chunk)
                            if size > MAX_PDF:
                                raise ScholarError("PDF가 너무 커요 (80MB 넘음).", "pdf")
                            f.write(chunk)
                    tmp.replace(path)
                finally:
                    tmp.unlink(missing_ok=True)
                return path
        except aiohttp.ClientError as e:
            raise ScholarError(f"PDF를 받는 중에 연결이 끊겼어요. ({type(e).__name__})", "network") from e
