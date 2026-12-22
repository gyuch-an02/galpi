"""What the app can ask the engine to do, independent of HTTP."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import re
import time
from dataclasses import asdict
from pathlib import Path
from typing import AsyncIterator

from . import prompts
from .brain import DEFAULT_MODEL, BrainError
from .finish import Finish
from .guide import Guide
from .pdfmap import PaperMap, Section, Sentence, build_map, numbered_text, sha256_file
from .refs import find_citations
from .scholar import ScholarError
from .store import MAP_VERSION, Store

REFS_VERSION = 1  # bump when citation finding changes

log = logging.getLogger("galpi.service")

PAPER_CHAR_LIMIT = 420_000  # about 100k tokens of paper text
CITE = re.compile(r"\[(s\d{4})\]")



MAX_IMPORT = 500  # PDFs in one add, so a mistaken drop of a huge folder stops early


def _has_pdf(d: Path, depth: int) -> bool:
    """Whether a disk folder holds a PDF somewhere within `depth` levels, so empty folders are not imported."""
    try:
        for e in d.iterdir():
            if e.name.startswith(".") or e.is_symlink():
                continue
            if e.is_file() and e.suffix.lower() == ".pdf":
                return True
            if depth > 0 and e.is_dir() and _has_pdf(e, depth - 1):
                return True
    except OSError:
        return False
    return False

class Service:
    def __init__(self, store: Store, brain, scholar=None, papers_dir: Path | None = None):
        self.store = store
        self.brain = brain
        self.scholar = scholar
        self.papers_dir = papers_dir or Path.home() / "Documents" / "Galpi"
        self._maps: dict[str, PaperMap] = {}
        self._analysis_locks: dict[str, asyncio.Lock] = {}
        self._refs_locks: dict[str, asyncio.Lock] = {}
        from .feed import Feed

        self.feed = Feed(self)
        from .progress import Progress

        self.progress = Progress(self)
        self.finish = Finish(self)
        self.guide = Guide(self)
        self._tr_jobs: dict[str, dict] = {}
        self._sec_jobs: dict[str, asyncio.Future] = {}
        self.figures_dir = store.path.parent / "figures"
        self._figure_gate = asyncio.Semaphore(1)
        self._figure_locks: dict[str, asyncio.Lock] = {}
        self._related_locks: dict[str, asyncio.Lock] = {}

    # papers -------------------------------------------------------------------
    def open_paper(self, path: str) -> dict:
        p = Path(path)
        if not p.exists():
            raise FileNotFoundError(path)
        sha = sha256_file(str(p))
        row = self.store.get_paper(sha)
        if row and row["map_json"] and row["map_version"] == MAP_VERSION:
            self.store.touch(sha, str(p))
            m = json.loads(row["map_json"])
        else:
            pm = build_map(str(p))
            m = pm.to_dict()
            self.store.put_map(sha, str(p), pm.title, m)
            self.store.set_pages(sha, len(m["pages"]))
            row = self.store.get_paper(sha)
        self._maps[sha] = _from_dict(m)
        return {
            "sha": sha,
            "path": str(p),
            "map": m,
            "analysis": json.loads(row["analysis_json"]) if row and row["analysis_json"] else None,
            "reading": row["reading_sid"] if row else None,
            "messages": self.store.messages(sha),
            "guide": self.guide.kept(sha),
            "lastRead": self.guide.last_read(sha),
        }

    def paper_path(self, sha: str) -> str:
        row = self.store.get_paper(sha)
        if not row:
            raise KeyError(sha)
        return row["path"]

    def _map(self, sha: str) -> PaperMap:
        if sha not in self._maps:
            row = self.store.get_paper(sha)
            if not row:
                raise KeyError(sha)
            self._maps[sha] = _from_dict(json.loads(row["map_json"]))
        return self._maps[sha]

    def set_reading(self, sha: str, sid: str, heartbeat: bool = False) -> dict:
        pm = self._map(sha)
        readable = [s.id for s in pm.sentences if s.kind in ("heading", "body", "caption")]
        progress = (readable.index(sid) + 1) / len(readable) if sid in readable else None
        self.store.set_reading(sha, sid, progress)
        return self.progress.on_reading(sha, sid, heartbeat)

    # library -------------------------------------------------------------------
    def library(self) -> list[dict]:
        rows = self.store.library()
        levels = self.progress.levels(rows) if hasattr(self, "progress") else {}
        skimmed = set(self.store.setting("skim_done", []))
        for r in rows:
            r["exists"] = Path(r["path"]).exists()
            r["level"] = levels.get(r["sha"], 0)
            r["skimDone"] = r["sha"] in skimmed
        return rows

    def add_papers(self, paths: list[str], folder: int | None = None) -> dict:
        """Add PDFs, and whole folders of PDFs, to the library. A PDF goes into `folder`;
        a disk folder becomes a Galpi folder of the same name under `folder`, its subfolders too."""
        if folder is not None:
            self._folder_or_raise(folder)
        out = {"added": [], "failed": [], "folders": 0}
        budget = [MAX_IMPORT]
        for path in paths:
            p = Path(path)
            if p.is_dir():
                self._import_dir(p, folder, out, budget, depth=0)
            else:
                self._add_one(p, folder, out, budget)
        return out

    def _add_one(self, p: Path, folder: int | None, out: dict, budget: list[int]):
        if budget[0] <= 0:
            out["failed"].append({"path": str(p), "error": f"한 번에 {MAX_IMPORT}편까지만 추가해요."})
            return
        budget[0] -= 1
        try:
            opened = self.open_paper(str(p))
            out["added"].append(opened["sha"])
            if folder is not None:
                self.store.set_folder([opened["sha"]], folder)
        except Exception as e:  # noqa: BLE001  one bad file does not stop the rest
            out["failed"].append({"path": str(p), "error": f"{type(e).__name__}: {e}"[:200]})

    def _import_dir(self, d: Path, parent: int | None, out: dict, budget: list[int], depth: int):
        if depth > 6 or not _has_pdf(d, 6 - depth):
            return
        name = (d.name or str(d)).strip()[:80] or "가져온 폴더"
        fid = self.store.find_folder(name, parent)
        if fid is None:
            fid = self.store.create_folder(name, parent)
            out["folders"] += 1
        try:
            entries = sorted(d.iterdir(), key=lambda e: e.name.lower())
        except OSError as e:
            out["failed"].append({"path": str(d), "error": f"{type(e).__name__}: {e}"[:200]})
            return
        for e in entries:
            if e.name.startswith(".") or e.is_symlink():
                continue
            if e.is_dir():
                self._import_dir(e, fid, out, budget, depth + 1)
            elif e.suffix.lower() == ".pdf":
                self._add_one(e, fid, out, budget)

    # folders ------------------------------------------------------------------
    def folders(self) -> list[dict]:
        return self.store.folders()

    def _folder_or_raise(self, fid: int) -> dict:
        f = self.store.folder(fid)
        if not f:
            raise ValueError("그 폴더가 없어요. 라이브러리를 새로 고쳐 주세요.")
        return f

    @staticmethod
    def _clean_name(name: str) -> str:
        name = " ".join((name or "").split())
        if not name:
            raise ValueError("폴더 이름을 적어 주세요.")
        if len(name) > 80:
            raise ValueError("폴더 이름은 80자까지 쓸 수 있어요.")
        return name

    def create_folder(self, name: str, parent: int | None = None) -> dict:
        name = self._clean_name(name)
        if parent is not None:
            self._folder_or_raise(parent)
        if self.store.find_folder(name, parent) is not None:
            raise ValueError(f"‘{name}’ 폴더가 이미 있어요.")
        return {"id": self.store.create_folder(name, parent)}

    def update_folder(self, fid: int, name: str | None = None, parent: int | None | str = "keep") -> dict:
        f = self._folder_or_raise(fid)
        new_name = self._clean_name(name) if name is not None else f["name"]
        new_parent = f["parent"] if parent == "keep" else parent
        if new_parent is not None:
            # a folder cannot go inside itself or one of its own subfolders
            at = new_parent
            while at is not None:
                if at == fid:
                    raise ValueError("폴더를 자기 안으로 옮길 수는 없어요.")
                at = self._folder_or_raise(at)["parent"]
        other = self.store.find_folder(new_name, new_parent)
        if other is not None and other != fid:
            raise ValueError(f"‘{new_name}’ 폴더가 그 자리에 이미 있어요.")
        self.store.update_folder(fid, new_name, new_parent)
        return {"ok": True}

    def delete_folder(self, fid: int) -> dict:
        self._folder_or_raise(fid)
        self.store.delete_folder(fid)
        return {"ok": True}

    def move_papers(self, shas: list[str], folder: int | None) -> dict:
        if folder is not None:
            self._folder_or_raise(folder)
        self.store.set_folder(shas, folder)
        return {"ok": True}

    def remove_paper(self, sha: str):
        self.store.delete_paper(sha)
        self._maps.pop(sha, None)

    def relocate(self, sha: str, path: str) -> dict:
        p = Path(path)
        if not p.exists():
            raise FileNotFoundError(path)
        if sha256_file(str(p)) != sha:
            raise ValueError("고른 파일이 이 논문과 다른 파일이에요. 같은 PDF를 골라 주세요.")
        self.store.set_path(sha, str(p))
        return {"ok": True}

    # citations ----------------------------------------------------------------
    async def citations(self, sha: str) -> dict:
        """The paper's reference list and where its text cites each entry."""
        key = f"refs:{sha[:16]}:{REFS_VERSION}"
        hit = self.store.cache_get(key)
        if hit is not None:
            return hit
        lock = self._refs_locks.setdefault(sha, asyncio.Lock())
        async with lock:
            hit = self.store.cache_get(key)
            if hit is not None:
                return hit
            pm = self._map(sha)
            path = self.paper_path(sha)
            out = await asyncio.get_running_loop().run_in_executor(None, find_citations, path, pm.sentences)
            self.store.cache_put(key, out)
            return out

    def _need_scholar(self):
        if self.scholar is None:
            raise ScholarError("이 엔진은 Semantic Scholar에 연결할 수 없어요.", "offline")

    async def resolve_refs(self, sha: str, ns: list[int]) -> dict:
        """Look up the cited papers on Semantic Scholar. One failure does not hide the others."""
        self._need_scholar()
        refs = {r["n"]: r for r in (await self.citations(sha))["refs"]}
        out = []
        for n in ns[:12]:
            r = refs.get(n)
            if not r:
                continue
            item = {"n": n, "label": r["label"], "text": r["text"], "paper": None}
            try:
                item["paper"] = await self.scholar.resolve(r["text"], r.get("ids"))
                if item["paper"]:
                    item["inLibrary"] = self._library_match(item["paper"])
            except ScholarError as e:
                item["error"] = str(e)
                item["errorKind"] = e.kind
            out.append(item)
        return {"refs": out}

    def _library_match(self, paper: dict) -> str | None:
        """The sha of a library paper with the same title, if the user already has it."""
        want = re.sub(r"[^a-z0-9]+", " ", (paper.get("title") or "").lower()).strip()
        if len(want) < 8:
            return None
        for p in self.store.library():
            have = re.sub(r"[^a-z0-9]+", " ", (p.get("title") or "").lower()).strip()
            if have == want:
                return p["sha"]
        return None

    async def add_ref(self, sha: str, n: int, folder: int | None = None, same_folder: bool = True) -> dict:
        """Download a cited paper's open PDF into Galpi's papers folder and add it to the library."""
        self._need_scholar()
        refs = {r["n"]: r for r in (await self.citations(sha))["refs"]}
        r = refs.get(n)
        if not r:
            raise ValueError("그 참고문헌을 찾지 못했어요.")
        paper = await self.scholar.resolve(r["text"], r.get("ids"))
        if not paper or not paper.get("pdf"):
            raise ScholarError("이 논문은 공개된 PDF가 없어요. ‘논문 보기’로 웹에서 열어 주세요.", "pdf")
        if folder is None and same_folder:
            row = next((p for p in self.store.library() if p["sha"] == sha), None)
            folder = row.get("folder") if row else None
        return await self._fetch_into_library(paper, folder)

    async def _fetch_into_library(self, paper: dict, folder: int | None) -> dict:
        """Download a paper's open PDF into Galpi's papers folder and add it to the library."""
        have = self._library_match(paper)
        if have:
            return {"sha": have, "path": self.paper_path(have), "already": True}
        urls = paper.get("pdfs") or ([paper["pdf"]] if paper.get("pdf") else [])
        if not urls:
            raise ScholarError("이 논문은 공개된 PDF가 없어요. ‘논문 보기’로 웹에서 열어 주세요.", "pdf")
        path, last = None, None
        for url in urls:
            try:
                path = await self.scholar.download_pdf(url, self.papers_dir, paper.get("title") or "paper")
                break
            except ScholarError as e:
                last = e
        if path is None:
            raise last or ScholarError("PDF를 받지 못했어요.", "pdf")
        res = await asyncio.get_running_loop().run_in_executor(None, self.add_papers, [str(path)], folder)
        if not res["added"]:
            path.unlink(missing_ok=True)
            raise ValueError("받은 PDF를 열 수 없었어요. ‘논문 보기’로 웹에서 열어 주세요.")
        return {"sha": res["added"][0], "path": str(path), "already": False}

    # related papers ----------------------------------------------------------------
    RELATED_DAYS = 3

    async def related(self, sha: str, force: bool = False) -> dict:
        """Papers to read next: like this one, the ones it rests on, and the ones that built on it.

        Found on Semantic Scholar once and kept for a few days; whether each one is in the library
        is worked out fresh every time.
        """
        self._need_scholar()
        key = _key("related", sha, ["groups"])
        lock = self._related_locks.setdefault(sha, asyncio.Lock())
        async with lock:
            hit = self.store.cache_get(key)
            if hit is None or force or time.time() - hit.get("at", 0) > self.RELATED_DAYS * 86400:
                hit = await self._find_related(sha)
                self.store.cache_put(key, hit)
        have = {p["sha"] for p in self.store.library()}
        for g in hit.get("groups", []):
            for paper in g["papers"]:
                added = paper.get("librarySha")
                paper["inLibrary"] = self._library_match(paper) or (added if added in have else None)
        return hit

    async def _identify(self, sha: str, pm: PaperMap) -> dict | None:
        """This paper on Semantic Scholar: by the DOI or arXiv id on its first page, else by its title."""
        from .refs import ARXIV, DOI
        from .scholar import _matches

        def first_page() -> str:
            import pymupdf

            doc = pymupdf.open(self.paper_path(sha))
            try:
                # the arXiv stamp sits in the margin, outside the text Galpi reads
                return doc[0].get_text()[:8000] if doc.page_count else ""
            finally:
                doc.close()

        first = await asyncio.get_running_loop().run_in_executor(None, first_page)
        idents = []
        m = ARXIV.search(first)
        if m:
            idents.append("ARXIV:" + m.group(1))
        m = DOI.search(first)
        if m:
            idents.append("DOI:" + m.group(1).rstrip(".,;)]"))
        for ident in idents:
            p = await self.scholar.paper(ident)
            # a DOI on the first page can belong to another paper; the title has to agree
            if p and pm.title and _matches(pm.title, p.get("title", "")):
                return p
        # a title broken across lines keeps its hyphen ("LAN- GUAGE"): try it joined too
        for title in dict.fromkeys([pm.title, re.sub(r"(\w)- (\w)", r"\1\2", pm.title or "")]):
            if title:
                p = await self.scholar.find_title(title)
                if p:
                    return await self.scholar.paper(p["paperId"]) or p
        return None

    async def _find_related(self, sha: str) -> dict:
        from .scholar import simplify

        pm = self._map(sha)
        me = await self._identify(sha, pm)
        now = time.time()
        if not me:
            return {"found": False, "at": now, "groups": []}
        pid = me["paperId"]
        errors: list[ScholarError] = []

        async def safe(coro):
            try:
                return await coro
            except ScholarError as e:
                errors.append(e)
                return []

        refs = await safe(self.scholar.references(pid))
        cits = await safe(self.scholar.cited_by(pid))
        recs = await safe(self.scholar.for_paper(pid, 12))
        if errors and not (refs or cits or recs):
            raise errors[0]
        year = time.gmtime(now).tm_year
        mine = re.sub(r"[^a-z0-9]+", " ", (pm.title or "").lower()).strip()

        def fine(p: dict) -> bool:
            title = p.get("title") or ""
            t = re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()
            # a record whose "title" is a sentence lifted from a paper's text
            sentence = len(title) > 60 and re.match(r"^(We|In this|This|Our|Here)\b", title)
            return len(t) > 8 and t != mine and not sentence

        def weight(p: dict) -> float:
            return math.log10((p.get("citationCount") or 0) + 1)

        def once(papers) -> list[dict]:
            """Each paper once: Semantic Scholar's lists can name one twice."""
            seen: set[str] = set()
            out = []
            for p in papers:
                if p["paperId"] not in seen:
                    seen.add(p["paperId"])
                    out.append(p)
            return out

        refs, cits, recs = once(refs), once(cits), once(recs)
        # the works this paper leans on most: influential citations first, then the most cited
        background = sorted((p for p in refs if fine(p)), key=lambda p: (not p.get("_influential"), -(p.get("citationCount") or 0)))[:8]

        # what built on it: papers that lean on it and are read themselves, newer ones a little ahead
        def after(p: dict) -> float:
            fresh = 0.6 if (p.get("year") or 0) >= year - 2 else 0
            return (0.8 if p.get("_influential") else 0) + 1.5 * weight(p) + fresh

        followup = sorted((p for p in cits if fine(p)), key=after, reverse=True)[:8]
        taken = {p["paperId"] for p in background + followup}
        similar = [p for p in recs if fine(p) and p["paperId"] not in taken][:8]
        picked = similar + background + followup
        full: dict[str, dict] = {}
        if picked:
            try:
                full = await self.scholar.details([p["paperId"] for p in picked])
            except ScholarError:
                full = {}

        def card(p: dict) -> dict:
            out = simplify({**p, **full.get(p["paperId"], {})})
            # an "influential" citation in Semantic Scholar's sense: one paper builds on the other
            out["strong"] = bool(p.get("_influential"))
            return out

        return {
            "found": True,
            "at": now,
            "paper": {"paperId": pid, "title": me.get("title"), "year": me.get("year"), "citations": me.get("citationCount") or 0},
            "groups": [
                {"kind": "similar", "papers": [card(p) for p in similar]},
                {"kind": "background", "papers": [card(p) for p in background]},
                {"kind": "followup", "papers": [card(p) for p in followup]},
            ],
        }

    async def add_related(self, sha: str, paper_id: str) -> dict:
        """Add one related paper to the library, in the same folder as the paper it was found from."""
        self._need_scholar()
        hit = self.store.cache_get(_key("related", sha, ["groups"])) or {}
        paper = next((p for g in hit.get("groups", []) for p in g["papers"] if p.get("paperId") == paper_id), None)
        if not paper:
            raise ValueError("그 논문을 관련 논문에서 찾지 못했어요. 목록을 새로 고쳐 주세요.")
        row = next((p for p in self.store.library() if p["sha"] == sha), None)
        res = await self._fetch_into_library(paper, row.get("folder") if row else None)
        # remember which library paper it became, for when the PDF's own title differs from Semantic Scholar's
        key = _key("related", sha, ["groups"])
        kept = self.store.cache_get(key)
        if kept:
            for g in kept.get("groups", []):
                for p in g["papers"]:
                    if p.get("paperId") == paper_id:
                        p["librarySha"] = res["sha"]
            self.store.cache_put(key, kept)
        return res

    async def cite_explain(self, sha: str, ns: list[int], sid: str | None, model: str = "haiku") -> dict:
        """Why the paper cites these works at this spot, from the sentence and what each cited paper is about."""
        pm = self._map(sha)
        refs = {r["n"]: r for r in (await self.citations(sha))["refs"]}
        ns = [n for n in ns if n in refs][:8]
        if not ns:
            raise ValueError("no references")
        key = _key("citex", sha, [sid or "", *map(str, ns)])
        hit = self.store.cache_get(key)
        if hit:
            return hit
        order = [s.id for s in pm.sentences]
        by = {s.id: s for s in pm.sentences}
        ctx = ""
        if sid in by:
            i = order.index(sid)
            ctx = "\n".join(by[x].text for x in order[max(0, i - 2): i + 2])
        cited = []
        for n in ns:
            r = refs[n]
            line = f"[{r['label'] or n}] {r['text']}"
            if self.scholar is not None:
                try:
                    p = await self.scholar.resolve(r["text"], r.get("ids"))
                except ScholarError:
                    p = None
                if p:
                    about = p.get("tldr") or (p.get("abstract") or "")[:900]
                    line += f"\n    Title: {p['title']} ({p.get('year') or ''})\n    About: {about}"
            cited.append(line)
        text = ""
        async for d in self.brain.stream(
            prompts.ANALYZE_SYSTEM,
            prompts.CITE_TASK.format(context=ctx or "(not found)", cited="\n".join(cited)),
            model,
        ):
            text += d
        out = {"ns": ns, "text": text.strip()}
        self.store.cache_put(key, out)
        return out

    # feed ------------------------------------------------------------------------
    async def feed_action(self, pid: str, action: str) -> dict:
        rows = {r["paperId"]: r for r in self.store.feed_rows(("new", "later", "dismissed", "added", "expired"))}
        item = rows.get(pid)
        if not item:
            raise ValueError("피드에서 그 논문을 찾지 못했어요.")
        if action in ("later", "dismiss", "undo"):
            self.store.feed_set_state(pid, {"later": "later", "dismiss": "dismissed", "undo": "new"}[action])
            return {"ok": True}
        if action != "add":
            raise ValueError("unknown action")
        self._need_scholar()
        have = self._library_match(item)
        if have:
            self.store.feed_set_state(pid, "added")
            self.store.feed_patch(pid, {"librarySha": have})
            return {"sha": have, "path": self.paper_path(have), "already": True}
        urls = item.get("pdfs") or ([item["pdf"]] if item.get("pdf") else [])
        if not urls:
            raise ScholarError("이 논문은 공개된 PDF가 없어요. ‘논문 보기’로 웹에서 열어 주세요.", "pdf")
        path, last = None, None
        for url in urls:
            try:
                path = await self.scholar.download_pdf(url, self.papers_dir, item.get("title") or "paper")
                break
            except ScholarError as e:
                last = e
        if path is None:
            raise last or ScholarError("PDF를 받지 못했어요.", "pdf")
        # a paper found through a folder goes into that folder
        folder = next((s.get("folder") for s in item.get("sources", []) if s.get("folder") is not None), None)
        if folder is not None and not self.store.folder(folder):
            folder = None
        res = await asyncio.get_running_loop().run_in_executor(None, self.add_papers, [str(path)], folder)
        if not res["added"]:
            path.unlink(missing_ok=True)
            raise ValueError("받은 PDF를 열 수 없었어요. ‘논문 보기’로 웹에서 열어 주세요.")
        self.store.feed_set_state(pid, "added")
        self.store.feed_patch(pid, {"librarySha": res["added"][0]})
        return {"sha": res["added"][0], "path": str(path), "already": False, "folder": folder}

    async def feed_figures(self, pid: str) -> list[dict]:
        """Up to ten figures of a feed paper, fetched once and kept on disk."""
        from . import figures

        lock = self._figure_locks.setdefault(pid, asyncio.Lock())
        async with lock:
            rows = {r["paperId"]: r for r in self.store.feed_rows(("new", "later", "dismissed", "added", "expired"))}
            item = rows.get(pid)
            if not item:
                raise ValueError("피드에서 그 논문을 찾지 못했어요.")
            if isinstance(item.get("figures"), list):
                return item["figures"]
            self._need_scholar()
            async with self._figure_gate:
                try:
                    figs = await figures.fetch(await self.scholar.session(), item, self.figure_dir(pid))
                except Exception as e:  # noqa: BLE001  no figures is an answer, not an error
                    log.warning("figures for %s failed: %s", pid, e)
                    figs = []
            self.store.feed_patch(pid, {"figures": figs})
            return figs

    def figure_dir(self, pid: str) -> Path:
        return self.figures_dir / re.sub(r"[^A-Za-z0-9]", "", pid)[:64]

    # check quiz -----------------------------------------------------------------
    async def quiz(self, sha: str, sec: str, model: str = "haiku") -> dict:
        """One multiple-choice question on a section, to check it was understood."""
        pm = self._map(sha)
        title = next((s.title for s in pm.sections if s.id == sec), None)
        if title is None:
            raise ValueError("그 절을 찾지 못했어요.")
        key = _key("quiz", sha, [sec])
        hit = self.store.cache_get(key)
        if hit:
            return hit
        lines = [f"[{s.id}] {s.text}" for s in pm.sentences if s.section == sec and s.kind in ("body", "caption")]
        raw = await self.brain.json(
            prompts.ANALYZE_SYSTEM,
            prompts.QUIZ_TASK.format(title=title, section="\n".join(lines)[:24000]),
            prompts.QUIZ_SCHEMA,
            model,
        )
        opts = [str(o).strip() for o in raw.get("options", [])][:4]
        ans = int(raw.get("answer", 0))
        if len(opts) < 2 or not 0 <= ans < len(opts):
            raise ValueError("확인 문제를 만들지 못했어요. 다시 눌러 주세요.")
        valid = {s.id for s in pm.sentences}
        out = {
            "sec": sec,
            "question": str(raw.get("question", "")).strip(),
            "options": opts,
            "answer": ans,
            "explanation": str(raw.get("explanation", "")).strip(),
            "evidence": [i for i in raw.get("evidence", []) if i in valid][:3],
        }
        self.store.cache_put(key, out)
        return out

    # analysis -----------------------------------------------------------------
    async def analyze(self, sha: str, force: bool = False, model: str = DEFAULT_MODEL) -> dict:
        lock = self._analysis_locks.setdefault(sha, asyncio.Lock())
        async with lock:
            row = self.store.get_paper(sha)
            if row and row["analysis_json"] and not force:
                return json.loads(row["analysis_json"])
            pm = self._map(sha)
            headings = "\n".join(f"- {s.id} {s.title}" for s in pm.sections) or "- (none found)"
            paper = numbered_text(pm, limit_chars=PAPER_CHAR_LIMIT)
            raw = await self.brain.json(
                prompts.ANALYZE_SYSTEM,
                prompts.ANALYZE_TASK.format(headings=headings, paper=paper),
                prompts.ANALYZE_SCHEMA,
                model,
            )
            clean = _clean_analysis(raw, pm)
            _locate_terms(clean["terms"], pm, self.paper_path(sha))
            self.store.put_analysis(sha, clean)
            return clean

    # chat ---------------------------------------------------------------------
    async def chat(self, sha: str, question: str, scope: dict | None = None, model: str = DEFAULT_MODEL) -> AsyncIterator[dict]:
        pm = self._map(sha)
        valid = {s.id for s in pm.sentences}
        history = self.store.messages(sha, limit=12)
        self.store.add_message(sha, "user", question, {"scope": scope or {}})
        self.progress.on_question(sha)
        system = prompts.CHAT_SYSTEM.format(paper=numbered_text(pm, limit_chars=PAPER_CHAR_LIMIT))
        parts = []
        for m in history:
            who = "User" if m["role"] == "user" else "Assistant"
            parts.append(f"{who}: {m['content']}")
        scope_line = ""
        if scope and scope.get("section"):
            sec = next((s for s in pm.sections if s.id == scope["section"]), None)
            if sec:
                ids = [s.id for s in pm.sentences if s.section == sec.id]
                scope_line = prompts.SCOPE_SECTION.format(title=sec.title, first=ids[0], last=ids[-1])
        if scope and scope.get("sentences"):
            ids = [i for i in scope["sentences"] if i in valid]
            if ids:
                scope_line = prompts.SCOPE_SENTENCES.format(ids=", ".join(ids))
        prompt = "\n\n".join(filter(None, ["\n".join(parts) if parts else "", scope_line, f"User: {question}"]))

        full = ""
        shown = 0
        try:
            async for delta in self.brain.stream(system, prompt, model):
                full += delta
                visible = full.split("<followups>")[0]
                # hold back a partial "<followups" tag
                safe = len(visible)
                tail = visible[-12:]
                if "<" in tail:
                    safe = len(visible) - (len(tail) - tail.rindex("<"))
                if safe > shown:
                    yield {"type": "delta", "text": visible[shown:safe]}
                    shown = safe
        except BrainError as e:
            yield {"type": "error", "kind": e.kind, "message": str(e)}
            return
        answer = full.split("<followups>")[0].rstrip()
        if len(answer) > shown:
            yield {"type": "delta", "text": answer[shown:]}
        follow = []
        m = re.search(r"<followups>(.*?)(</followups>|$)", full, re.S)
        if m:
            follow = [ln.strip(" -•\t") for ln in m.group(1).strip().splitlines() if ln.strip(" -•\t")][:3]
        cites = []
        for sid in CITE.findall(answer):
            if sid in valid and sid not in cites:
                cites.append(sid)
        meta = {"cites": cites, "followups": follow, "model": model}
        msg_id = self.store.add_message(sha, "assistant", answer, meta)
        yield {"type": "done", "id": msg_id, "text": answer, **meta}

    def clear_chat(self, sha: str):
        self.store.clear_messages(sha)

    # notes on the page: an explanation or translation of a few sentences, and the questions asked in it
    NOTE_LIMIT = 200
    TURN_LIMIT = 40

    def notes(self, sha: str) -> list[dict]:
        return self.store.setting(f"notes:{sha}", []) or []

    def save_notes(self, sha: str, notes: list) -> dict:
        """Keep a paper's notes as the reader left them (bounded, so a runaway client cannot fill the disk)."""
        if not isinstance(notes, list):
            raise ValueError("notes must be a list")
        valid = {s.id for s in self._map(sha).sentences}
        clean = []
        for n in notes[: self.NOTE_LIMIT]:
            if not isinstance(n, dict) or n.get("kind") not in ("explain", "translate", "guide", "figure", "table", "equation"):
                continue
            ids = [i for i in (n.get("ids") or []) if i in valid][:40]
            obj = n["kind"] in ("figure", "table", "equation")
            num = str(n.get("n") or "")[:8]
            if (obj and not num) or (not obj and not ids):
                continue
            turns = []
            for x in (n.get("thread") or [])[: self.TURN_LIMIT]:
                if isinstance(x, dict) and str(x.get("q") or "").strip():
                    turns.append({"q": str(x["q"])[:2000], "a": str(x.get("a") or "")[:12000]})
            items = n.get("items")
            if obj and not turns:
                continue
            clean.append({
                "id": str(n.get("id") or "")[:40] or f"n{len(clean)}",
                "kind": n["kind"],
                **({"n": num} if obj else {}),
                "ids": ids,
                "text": str(n.get("text") or "")[:12000],
                "items": [{"id": str(i.get("id", "")), "ko": str(i.get("ko", ""))[:4000]} for i in items if isinstance(i, dict)][:40] if isinstance(items, list) else None,
                "thread": turns,
                "at": float(n.get("at") or 0),
            })
        self.store.set_setting(f"notes:{sha}", clean)
        return {"saved": len(clean)}

    async def object_ask(self, sha: str, kind: str, n: str, thread: list, question: str, model: str = DEFAULT_MODEL) -> dict:
        """Answer a question asked in a figure's, table's or equation's explanation, with Claude looking at it again."""
        from . import figures

        question = (question or "").strip()
        if kind not in ("figure", "table", "equation") or not question:
            raise ValueError("물을 대상과 질문이 필요해요.")
        objs = await self.paper_figures(sha)
        box = next((o for o in objs[{"figure": "figures", "table": "tables", "equation": "equations"}[kind]] if o["n"] == n), None)
        if not box:
            raise KeyError(n)
        pm = self._map(sha)
        if kind == "figure":
            seen = await self.explain_figure(sha, n, model)
            base = " ".join(seen.get(k, "") for k in ("what", "read", "finding", "caveat"))
            refs = _figure_mentions(pm, n)
            name, what = f"Figure {n}", "figure"
        elif kind == "table":
            seen = await self.explain_table(sha, n, model)
            base = " ".join(seen.get(k, "") for k in ("what", "read", "finding", "caveat"))
            refs = _mentions(pm, TABLE_REF, n)
            name, what = f"Table {n}", "table"
        else:
            seen = await self.explain_equation(sha, n, model)
            syms = "; ".join(f"{x['symbol']}: {x['meaning']}" for x in seen.get("symbols", []))
            base = " ".join([seen.get("what", ""), syms, seen.get("read", ""), seen.get("role", "")])
            refs = _around(pm, box["page"], box["rect"]) + [x for x in _mentions(pm, EQUATION_REF, n)]
            name, what = f"Equation ({n})", "equation"
        png = await asyncio.get_running_loop().run_in_executor(
            None, figures.render, self.paper_path(sha), box["page"], box["rect"], *((1200,) if kind == "equation" else ())
        )
        turns = [x for x in (thread or []) if isinstance(x, dict) and x.get("q") and x.get("a")][-8:]
        res = await self.brain.json(
            prompts.OBJECT_ASK_SYSTEM.format(what=what, paper=numbered_text(pm, limit_chars=PAPER_CHAR_LIMIT)),
            prompts.OBJECT_ASK_TASK.format(
                name=name,
                caption=box.get("caption") or "(none)",
                mentions="\n".join(f"[{s.id}] {s.text}" for s in refs[:12]) or "(none)",
                base=base.strip()[:4000] or "(none)",
                thread="\n\n".join(f"Q: {x['q']}\nA: {x['a']}" for x in turns) or "(none)",
                question=question[:2000],
            ),
            prompts.ANSWER_SCHEMA,
            model,
            images=[(png, "image/png")],
        )
        answer = str(res.get("answer") or "").strip()
        valid = {s.id for s in pm.sentences}
        cites = []
        for sid in CITE.findall(answer):
            if sid in valid and sid not in cites:
                cites.append(sid)
        return {"text": answer, "cites": cites}

    async def note_ask(self, sha: str, ids: list[str], base: str, thread: list, question: str, model: str = DEFAULT_MODEL) -> dict:
        """Answer a question asked inside a note, about the sentences the note is on; the side chat is left alone."""
        pm = self._map(sha)
        by = {s.id: s for s in pm.sentences}
        ids = [i for i in ids if i in by]
        question = (question or "").strip()
        if not ids or not question:
            raise ValueError("문장과 질문이 필요해요.")
        turns = [x for x in (thread or []) if isinstance(x, dict) and x.get("q") and x.get("a")][-8:]
        prompt = prompts.NOTE_TASK.format(
            selected="\n".join(f"[{i}] {by[i].text}" for i in ids),
            base=(base or "(none)")[:4000],
            thread="\n\n".join(f"Q: {x['q']}\nA: {x['a']}" for x in turns) or "(none)",
            question=question[:2000],
        )
        text = ""
        async for d in self.brain.stream(prompts.NOTE_SYSTEM.format(paper=numbered_text(pm, limit_chars=PAPER_CHAR_LIMIT)), prompt, model):
            text += d
        answer = text.strip()
        valid = set(by)
        cites = []
        for sid in CITE.findall(answer):
            if sid in valid and sid not in cites:
                cites.append(sid)
        return {"text": answer, "cites": cites}

    # sentence tools -------------------------------------------------------------
    async def explain(self, sha: str, ids: list[str], model: str = DEFAULT_MODEL) -> dict:
        pm = self._map(sha)
        by = {s.id: s for s in pm.sentences}
        ids = [i for i in ids if i in by]
        if not ids:
            raise ValueError("no sentences")
        key = _key("explain", sha, ids)
        cached = self.store.cache_get(key)
        if cached:
            return cached
        order = [s.id for s in pm.sentences]
        lo, hi = order.index(ids[0]), order.index(ids[-1])
        ctx = [by[i] for i in order[max(0, lo - 4): hi + 3]]
        text = ""
        async for d in self.brain.stream(
            prompts.ANALYZE_SYSTEM,
            prompts.EXPLAIN_TASK.format(
                selected="\n".join(f"[{i}] {by[i].text}" for i in ids),
                context="\n".join(f"[{s.id}] {s.text}" for s in ctx),
            ),
            model,
        ):
            text += d
        out = {"ids": ids, "text": text.strip()}
        self.store.cache_put(key, out)
        return out

    async def define(self, sha: str, term: str, sid: str, model: str = "haiku") -> dict:
        pm = self._map(sha)
        s = next((x for x in pm.sentences if x.id == sid), None)
        if not s:
            raise ValueError("no sentence")
        key = _key("define", sha, [term.lower(), sid])
        cached = self.store.cache_get(key)
        if cached:
            return cached
        text = ""
        async for d in self.brain.stream(prompts.ANALYZE_SYSTEM, prompts.DEFINE_TASK.format(term=term, sentence=s.text), model):
            text += d
        out = {"term": term, "id": sid, "text": text.strip()}
        self.store.cache_put(key, out)
        return out

    async def translate(self, sha: str, ids: list[str], model: str = "haiku") -> dict:
        pm = self._map(sha)
        by = {s.id: s for s in pm.sentences}
        ids = [i for i in ids if i in by]
        out: dict[str, str] = {}
        todo = []
        for i in ids:
            c = self.store.cache_get(_key("tr", sha, [i]))
            if c:
                out[i] = c
            else:
                todo.append(i)
        for start in range(0, len(todo), 60):
            chunk = todo[start: start + 60]
            res = await self.brain.json(
                prompts.TRANSLATE_SYSTEM,
                prompts.TRANSLATE_TASK.format(sentences="\n".join(f"[{i}] {by[i].text}" for i in chunk)),
                prompts.TRANSLATE_SCHEMA,
                model,
            )
            for item in res.get("items", []):
                if item.get("id") in by:
                    out[item["id"]] = item.get("ko", "")
                    self.store.cache_put(_key("tr", sha, [item["id"]]), item.get("ko", ""))
        return {"items": [{"id": i, "ko": out[i]} for i in ids if i in out]}

    # what each section does, explained as the reader reaches it --------------------------
    async def explain_section(self, sha: str, sid: str, model: str = DEFAULT_MODEL) -> dict:
        pm = self._map(sha)
        sec = next((x for x in pm.sections if x.id == sid), None)
        if not sec:
            raise KeyError(sid)
        body = [x for x in pm.sentences if x.section == sid and x.kind in ("body", "caption")]
        if len(body) < 2 or BACK_MATTER.search(sec.title):
            return {"id": sid, "role": "", "points": [], "watch": "", "empty": True}
        key = _key("secx", sha, [sid])
        out = self.store.cache_get(key)
        if out is not None:
            return {"id": sid, **out}
        # one call per section even when the reader and the look-ahead ask at once
        running = self._sec_jobs.get(key)
        if running is None:
            running = asyncio.ensure_future(self._explain_section(sha, sid, sec.title, body, key, model))
            self._sec_jobs[key] = running
            running.add_done_callback(lambda _f: self._sec_jobs.pop(key, None))
        return {"id": sid, **(await asyncio.shield(running))}

    async def _explain_section(self, sha: str, sid: str, title: str, body: list, key: str, model: str) -> dict:
        row = self.store.get_paper(sha)
        claim = ""
        if row and row["analysis_json"]:
            claim = (json.loads(row["analysis_json"]) or {}).get("core_claim", "")
        res = await self.brain.json(
            prompts.ANALYZE_SYSTEM,
            prompts.SECTION_TASK.format(
                claim=claim or "(not summarised yet)",
                title=title,
                section="\n".join(f"[{x.id}] {x.text}" for x in body[:160]),
            ),
            prompts.SECTION_SCHEMA,
            model,
        )
        ids = {x.id for x in body}
        points = []
        for pt in res.get("points") or []:
            text = str(pt.get("text") or "").strip()
            if text:
                points.append({"text": text, "ids": [i for i in pt.get("ids") or [] if i in ids][:3]})
        out = {"role": str(res.get("role") or "").strip(), "points": points[:4], "watch": str(res.get("watch") or "").strip()}
        self.store.cache_put(key, out)
        return out

    # figures in the open paper --------------------------------------------------------
    async def paper_figures(self, sha: str) -> dict:
        """Where each figure, table and numbered equation sits, found once per paper."""
        key = _key("figs", sha, ["boxes"])
        figs = self.store.cache_get(key)
        path = None
        if figs is None:
            from . import figures

            path = self.paper_path(sha)
            figs = await asyncio.get_running_loop().run_in_executor(None, figures.locate, path)
            self.store.cache_put(key, figs)
        okey = _key("objs", sha, ["tables", "equations"])
        objs = self.store.cache_get(okey)
        if objs is None:
            from . import objects

            path = path or self.paper_path(sha)
            try:
                objs = await asyncio.get_running_loop().run_in_executor(None, objects.locate, path)
            except Exception as e:  # noqa: BLE001  figures still show when tables cannot be read
                log.warning("tables and equations for %s failed: %s", sha[:12], e)
                objs = {"tables": [], "equations": []}
            self.store.cache_put(okey, objs)
        # sentences with an equation in them, for reading in one large column
        mkey = _key("objs", sha, ["flow"])
        math = self.store.cache_get(mkey)
        if math is None:
            from . import objects

            try:
                math = await asyncio.get_running_loop().run_in_executor(
                    None, objects.pieces, path or self.paper_path(sha), objs["equations"], figs + objs["tables"], self._map(sha).sentences
                )
            except Exception as e:  # noqa: BLE001  the sentence is then shown as printed
                log.warning("sentences around equations for %s failed: %s", sha[:12], e)
                math = {}
            self.store.cache_put(mkey, math)
        return {"figures": figs, "tables": objs["tables"], "equations": objs["equations"], "math": math}

    async def explain_table(self, sha: str, n: str, model: str = DEFAULT_MODEL) -> dict:
        """Claude looks at one table, with its caption and the sentences that cite it."""
        from . import figures

        tab = next((t for t in (await self.paper_figures(sha))["tables"] if t["n"] == n), None)
        if not tab:
            raise KeyError(n)
        mentions = _mentions(self._map(sha), TABLE_REF, n)
        key = _key("tabx", sha, [n])
        out = self.store.cache_get(key)
        if out is None:
            png = await asyncio.get_running_loop().run_in_executor(None, figures.render, self.paper_path(sha), tab["page"], tab["rect"])
            res = await self.brain.json(
                prompts.TABLE_SYSTEM,
                prompts.TABLE_TASK.format(n=n, caption=tab["caption"], mentions="\n".join(f"[{s.id}] {s.text}" for s in mentions[:12]) or "(none)"),
                prompts.FIGURE_SCHEMA,
                model,
                images=[(png, "image/png")],
            )
            out = {k: str(res.get(k) or "").strip() for k in ("what", "read", "finding", "caveat")}
            self.store.cache_put(key, out)
        return {"n": n, **out, "mentions": [s.id for s in mentions]}

    async def explain_equation(self, sha: str, n: str, model: str = DEFAULT_MODEL) -> dict:
        """Claude looks at one numbered equation, with the sentences around it, where its symbols are usually defined."""
        from . import figures

        eq = next((e for e in (await self.paper_figures(sha))["equations"] if e["n"] == n), None)
        if not eq:
            raise KeyError(n)
        pm = self._map(sha)
        mentions = _mentions(pm, EQUATION_REF, n)
        around = _around(pm, eq["page"], eq["rect"])
        key = _key("eqx", sha, [n])
        out = self.store.cache_get(key)
        if out is None:
            png = await asyncio.get_running_loop().run_in_executor(None, figures.render, self.paper_path(sha), eq["page"], eq["rect"], 1200)
            res = await self.brain.json(
                prompts.EQUATION_SYSTEM,
                prompts.EQUATION_TASK.format(
                    n=n,
                    context="\n".join(f"[{s.id}] {s.text}" for s in around) or "(none)",
                    mentions="\n".join(f"[{s.id}] {s.text}" for s in mentions[:10] if s not in around) or "(none)",
                ),
                prompts.EQUATION_SCHEMA,
                model,
                images=[(png, "image/png")],
            )
            symbols = [
                {"symbol": str(x.get("symbol") or "").strip(), "meaning": str(x.get("meaning") or "").strip()}
                for x in (res.get("symbols") or [])
                if isinstance(x, dict) and x.get("symbol")
            ][:8]
            out = {"what": str(res.get("what") or "").strip(), "symbols": symbols, "read": str(res.get("read") or "").strip(), "role": str(res.get("role") or "").strip()}
            self.store.cache_put(key, out)
        return {"n": n, **out, "mentions": [s.id for s in mentions], "around": [s.id for s in around]}

    async def explain_figure(self, sha: str, n: str, model: str = DEFAULT_MODEL) -> dict:
        """Claude looks at one figure, with its caption and the sentences that cite it."""
        from . import figures

        figs = (await self.paper_figures(sha))["figures"]
        fig = next((f for f in figs if f["n"] == n), None)
        if not fig:
            raise KeyError(n)
        mentions = _figure_mentions(self._map(sha), n)
        key = _key("figx", sha, [n])
        out = self.store.cache_get(key)
        if out is None:
            png = await asyncio.get_running_loop().run_in_executor(None, figures.render, self.paper_path(sha), fig["page"], fig["rect"])
            res = await self.brain.json(
                prompts.FIGURE_SYSTEM,
                prompts.FIGURE_TASK.format(
                    n=n,
                    caption=fig["caption"],
                    mentions="\n".join(f"[{s.id}] {s.text}" for s in mentions[:12]) or "(none)",
                ),
                prompts.FIGURE_SCHEMA,
                model,
                images=[(png, "image/png")],
            )
            out = {k: str(res.get(k) or "").strip() for k in ("what", "read", "finding", "caveat")}
            self.store.cache_put(key, out)
        return {"n": n, **out, "mentions": [s.id for s in mentions]}

    def translations(self, sha: str) -> dict:
        """Every sentence of the paper that is already translated, and how the whole-paper job stands."""
        pm = self._map(sha)
        ids = _translatable(pm)
        items = {}
        for i in ids:
            c = self.store.cache_get(_key("tr", sha, [i]))
            if c:
                items[i] = c
        job = self._tr_jobs.get(sha)
        state = job["state"] if job else ("done" if ids and len(items) == len(ids) else "idle")
        return {"state": state, "done": len(items), "total": len(ids), "error": job.get("error") if job else None, "items": items}

    def translate_all(self, sha: str) -> dict:
        """Translate the whole paper in the background, section by section in reading order."""
        job = self._tr_jobs.get(sha)
        if job and job["state"] == "running":
            return self.translations(sha)
        pm = self._map(sha)
        if all(self.store.cache_get(_key("tr", sha, [i])) for i in _translatable(pm)):
            self._tr_jobs[sha] = {"state": "done", "error": None}
            return self.translations(sha)
        self._tr_jobs[sha] = {"state": "running", "error": None}

        async def run():
            ids = [i for i in _translatable(pm) if not self.store.cache_get(_key("tr", sha, [i]))]
            try:
                for start in range(0, len(ids), 60):
                    await self.translate(sha, ids[start: start + 60])
                self._tr_jobs[sha] = {"state": "done", "error": None}
            except Exception as e:  # noqa: BLE001  what was done stays; the rest can be tried again
                log.warning("whole translation stopped: %s", e)
                self._tr_jobs[sha] = {"state": "error", "error": str(e) or "번역하다 멈췄어요."}

        self._tr_jobs[sha]["task"] = asyncio.get_running_loop().create_task(run())
        return self.translations(sha)


# end matter that needs no explaining
BACK_MATTER = re.compile(
    r"acknowledg|author(s|'s)? contribution|competing interest|conflicts? of interest|declaration|data availability|code availability|"
    r"availability of data|funding|references|bibliography|additional information|supplementary|ethics|reporting summary",
    re.I,
)


TABLE_REF = r"\b(?:Tables?|Tab\.)\s*"
EQUATION_REF = r"\b(?:Eqs?\.|Eqns?\.|Equations?)\s*\(?"


def _mentions(pm: PaperMap, prefix: str, n: str) -> list:
    """Body sentences that point at table or equation n: 'Table 3', 'Eq. (3)', 'Equation 3'."""
    pat = re.compile(prefix + re.escape(n) + r"(?![0-9])", re.I)
    out = []
    for x in pm.sentences:
        if x.kind != "body":
            continue
        for m in pat.finditer(x.text):
            before = x.text[max(0, m.start() - 24): m.start()].lower()
            if "suppl" in before or "extended data" in before:
                continue
            out.append(x)
            break
    return out


def _around(pm: PaperMap, page: int, rect: list[float], before: int = 3, after: int = 3) -> list:
    """Body sentences just before and after a spot on a page, in reading order."""
    x0, y0, x1, y1 = rect
    body = [s for s in pm.sentences if s.kind == "body"]
    cut = None
    for i, s in enumerate(body):
        r = next((r for r in s.rects if r[0] == page), None)
        if r is None:
            if s.page > page:
                cut = i
                break
            continue
        # the first sentence that starts below the spot, in its column
        if r[2] >= y1 - 2 and r[1] < x1 and r[3] > x0:
            cut = i
            break
    if cut is None:
        cut = len(body)
    return body[max(0, cut - before): cut + after]


def _figure_mentions(pm: PaperMap, n: str) -> list:
    """Body sentences that point at main-text Figure n (not a supplementary one of the same number)."""
    pat = re.compile(r"\b(?:Fig(?:ure)?s?\.?)\s*" + re.escape(n) + r"(?![0-9])", re.I)
    out = []
    for x in pm.sentences:
        if x.kind != "body":
            continue
        for m in pat.finditer(x.text):
            before = x.text[max(0, m.start() - 24): m.start()].lower()
            if "suppl" in before or "extended data" in before:
                continue
            out.append(x)
            break
    return out


# Whole-paper translation --------------------------------------------------------
TRANSLATABLE = {"title", "heading", "body", "caption"}


def _translatable(pm: PaperMap) -> list[str]:
    return [x.id for x in pm.sentences if x.kind in TRANSLATABLE]


def _key(kind: str, sha: str, parts: list[str]) -> str:
    return kind + ":" + sha[:16] + ":" + hashlib.sha1("|".join(parts).encode()).hexdigest()[:16]


def _from_dict(m: dict) -> PaperMap:
    return PaperMap(
        sha256=m["sha256"],
        title=m["title"],
        pages=m["pages"],
        sentences=[Sentence(**s) for s in m["sentences"]],
        sections=[Section(**s) for s in m["sections"]],
    )


def _clean_analysis(raw: dict, pm: PaperMap) -> dict:
    """Keep only what points at real sentences of the right kind."""
    kinds = {s.id: s.kind for s in pm.sentences}
    section_ids = {s.id for s in pm.sections}
    hl, seen = [], set()
    for h in raw.get("highlights", []):
        i = h.get("id")
        if kinds.get(i) in ("body", "caption") and i not in seen and h.get("facet") in ("result", "method", "novelty", "limitation"):
            seen.add(i)
            hl.append({"id": i, "facet": h["facet"], "level": int(h.get("level", 2)) if str(h.get("level", 2)) in "123" else 2})
    questions = []
    for q in raw.get("questions", [])[:3]:
        ids = [i for i in q.get("answer_ids", []) if i in kinds]
        questions.append({"question": q.get("question", ""), "answer_ids": ids})
    sections = [s for s in raw.get("sections", []) if s.get("id") in section_ids]
    terms = []
    for t in raw.get("terms", [])[:12]:
        if t.get("id") in kinds and t.get("term"):
            # make sure the term really appears in that sentence
            sent = next(s for s in pm.sentences if s.id == t["id"])
            if t["term"].lower() in sent.text.lower():
                terms.append({"term": t["term"], "id": t["id"], "definition": t.get("definition", "")})
    summary = raw.get("summary") or {}
    return {
        "core_claim": raw.get("core_claim", ""),
        "summary": {k: summary.get(k, "") for k in ("problem", "method", "findings", "limits")},
        "sections": sections,
        "questions": questions,
        "highlights": hl,
        "terms": terms,
    }


def _locate_terms(terms: list[dict], pm: PaperMap, pdf_path: str) -> None:
    """Give each term the boxes where it sits inside its own sentence on the page."""
    if not terms:
        return
    import pymupdf

    by_id = {s.id: s for s in pm.sentences}
    try:
        doc = pymupdf.open(pdf_path)
    except Exception:
        return
    with doc:
        for t in terms:
            sent = by_id.get(t["id"])
            hits: list[list[float]] = []
            for page, x0, y0, x1, y1 in (sent.rects if sent else []):
                clip = pymupdf.Rect(x0 - 1, y0 - 1, x1 + 1, y1 + 1)
                for r in doc[int(page)].search_for(t["term"], clip=clip):
                    box = [int(page), round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)]
                    if box not in hits:
                        hits.append(box)
            t["rects"] = hits
