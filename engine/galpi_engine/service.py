"""What the app can ask the engine to do, independent of HTTP."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from dataclasses import asdict
from pathlib import Path
from typing import AsyncIterator

from . import prompts
from .brain import DEFAULT_MODEL, BrainError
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
        self._tr_jobs: dict[str, dict] = {}
        self._sec_jobs: dict[str, asyncio.Future] = {}
        self.figures_dir = store.path.parent / "figures"
        self._figure_gate = asyncio.Semaphore(1)
        self._figure_locks: dict[str, asyncio.Lock] = {}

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
        have = self._library_match(paper)
        if have:
            return {"sha": have, "path": self.paper_path(have), "already": True}
        path, last = None, None
        for url in paper.get("pdfs") or [paper["pdf"]]:
            try:
                path = await self.scholar.download_pdf(url, self.papers_dir, paper.get("title") or "paper")
                break
            except ScholarError as e:
                last = e
        if path is None:
            raise last or ScholarError("PDF를 받지 못했어요.", "pdf")
        if folder is None and same_folder:
            row = next((p for p in self.store.library() if p["sha"] == sha), None)
            folder = row.get("folder") if row else None
        res = await asyncio.get_running_loop().run_in_executor(None, self.add_papers, [str(path)], folder)
        if not res["added"]:
            path.unlink(missing_ok=True)
            raise ValueError("받은 PDF를 열 수 없었어요. ‘논문 보기’로 웹에서 열어 주세요.")
        return {"sha": res["added"][0], "path": str(path), "already": False}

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
        """Where each figure sits, found once per paper."""
        key = _key("figs", sha, ["boxes"])
        figs = self.store.cache_get(key)
        if figs is None:
            from . import figures

            path = self.paper_path(sha)
            figs = await asyncio.get_running_loop().run_in_executor(None, figures.locate, path)
            self.store.cache_put(key, figs)
        return {"figures": figs}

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
