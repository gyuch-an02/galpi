"""The daily feed: about ten new papers a day, picked for this reader.

Where interest comes from: the papers in the library (weighted by how much they were read
and asked about, grouped by folder) and the keywords the reader typed in.
Where candidates come from, all on Semantic Scholar:
  - recommendations from recent papers, one request per folder, with dismissed papers as negatives;
  - recent papers matching each keyword;
  - new papers that cite the most-read library papers.
Claude reads the strongest forty and picks ten, with a one-line reason tied to the reader's own
papers. Without Claude the strongest ten are shown with the reason the source gives.
Papers left without a reaction stay for a week, then leave the feed for good.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import logging
import math
import re
import time

from . import prompts
from .scholar import ScholarError, _norm, simplify

log = logging.getLogger("galpi.feed")

PER_DAY = 10
KEEP_DAYS = 7
RECENT_DAYS = 120
MAX_GROUPS = 6
MAX_KEYWORDS = 8
POOL = 40

FEED_SCHEMA = {
    "type": "object",
    "properties": {
        "profile": {"type": "string"},
        "picks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "hook": {"type": "string"},
                    "reason": {"type": "string"},
                    "topic": {"type": "string"},
                    "explore": {"type": "boolean"},
                },
                "required": ["id", "hook", "reason", "topic", "explore"],
            },
        },
    },
    "required": ["profile", "picks"],
}


_CARD = {
    "type": "object",
    "properties": {"head": {"type": "string"}, "text": {"type": "string"}},
    "required": ["head", "text"],
}
STORY_SCHEMA = {
    "type": "object",
    "properties": {
        "stories": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "cover": {"type": "string"},
                    "problem": _CARD,
                    "approach": _CARD,
                    "finding": _CARD,
                    "approach_figure": {"type": "integer"},
                    "finding_figure": {"type": "integer"},
                },
                "required": ["id", "cover", "problem", "approach", "finding", "approach_figure", "finding_figure"],
            },
        }
    },
    "required": ["stories"],
}
# too short an abstract gives nothing to tell; the feed then shows the plain summary
STORY_MIN_ABSTRACT = 250


def clean_story(raw: dict, n_figures: int) -> dict | None:
    """The cards that have something to say, in order; None when there is no cover or no story."""

    def line(x) -> str:
        return " ".join(str(x or "").split())

    cover = line(raw.get("cover"))
    cards, used = [], set()
    for kind in ("problem", "approach", "finding"):
        c = raw.get(kind) or {}
        head, text = line(c.get("head")), line(c.get("text"))
        if not head:
            continue
        card = {"kind": kind, "head": head, "text": text}
        fig = raw.get(f"{kind}_figure")
        if isinstance(fig, int) and 0 <= fig < n_figures and fig not in used:
            used.add(fig)
            card["figure"] = fig
        cards.append(card)
    # a cover asks something; without the finding it would go unanswered
    if not cover or not any(c["kind"] == "finding" for c in cards):
        return None
    return {"cover": cover, "cards": cards}


def today() -> dt.date:
    return dt.date.today()


def _date_ok(p: dict, since: dt.date) -> bool:
    d = p.get("publicationDate")
    if d:
        try:
            return dt.date.fromisoformat(d[:10]) >= since
        except ValueError:
            pass
    return (p.get("year") or 0) >= since.year


def _weight(row: dict, now: float) -> float:
    """How strongly a library paper speaks for the reader's interests."""
    w = 0.5 + (row.get("progress") or 0) + min(row.get("questions") or 0, 5) * 0.15 + (0.2 if row.get("analyzed") else 0)
    seen = row.get("opened") or row.get("added") or 0
    days = (now - seen) / 86400 if seen else 365
    return w * (0.6 + 0.4 * math.exp(-days / 30))


class Feed:
    def __init__(self, service):
        self.s = service
        self.status = {"state": "idle", "step": "", "progress": 0.0, "error": None}
        self._task: asyncio.Task | None = None
        self._tell_task: asyncio.Task | None = None
        self._tell_after = 0.0

    @property
    def store(self):
        return self.s.store

    # ---- what the app reads -------------------------------------------------------
    def keywords(self) -> list[str]:
        return self.store.setting("feed_keywords", [])

    def set_keywords(self, words: list[str]) -> list[str]:
        clean, seen = [], set()
        for w in words:
            w = " ".join(str(w).split())[:60]
            if w and w.lower() not in seen:
                seen.add(w.lower())
                clean.append(w)
        clean = clean[:MAX_KEYWORDS]
        self.store.set_setting("feed_keywords", clean)
        return clean

    def view(self) -> dict:
        t = today()
        self.store.feed_expire((t - dt.timedelta(days=KEEP_DAYS - 1)).isoformat())
        items = self.store.feed_rows(("new", "dismissed", "added"))
        # reacted papers stay visible on the day they were acted on, so an undo is possible
        cutoff = time.time() - 6 * 3600
        items = [i for i in items if i["state"] == "new" or (i.get("acted") or 0) > cutoff]
        return {
            "today": t.isoformat(),
            "items": items,
            "later": self.store.feed_rows(("later",)),
            "keywords": self.keywords(),
            "profile": self.store.setting("feed_profile", ""),
            "status": self.status,
            "builtToday": self.store.setting("feed_built_day") == t.isoformat(),
            "canBuild": self._can_build(),
            "telling": bool(self._tell_task and not self._tell_task.done()),
        }

    # ---- the story cards ------------------------------------------------------------------------
    def _untold(self) -> list[dict]:
        return [
            r for r in self.store.feed_rows(("new", "later"))
            if "story" not in r and len(r.get("abstract") or "") >= STORY_MIN_ABSTRACT
        ]

    def maybe_tell(self) -> bool:
        """Write story cards, in the background, for the papers in the feed that have none yet."""
        if (self._tell_task and not self._tell_task.done()) or time.time() < self._tell_after:
            return False
        if self._task and not self._task.done():
            return False  # today's papers are still being picked; they are told together afterwards
        if not self._untold():
            return False
        self._tell_task = asyncio.get_running_loop().create_task(self._tell())
        return True

    async def _tell(self):
        try:
            status = await asyncio.get_running_loop().run_in_executor(None, self.s.brain.status)
            if not status.get("loggedIn"):
                self._tell_after = time.time() + 60
                return
            while todo := self._untold()[:PER_DAY]:
                await self.tell(todo)
        except Exception as e:  # noqa: BLE001  the feed reads fine without the cards
            log.warning("feed: no story cards (%s)", e)
            self._tell_after = time.time() + 15 * 60

    async def tell(self, rows: list[dict]):
        figs: dict[str, list] = {}
        for r in rows:  # the captions say which figure goes with which card
            try:
                figs[r["paperId"]] = await asyncio.wait_for(self.s.feed_figures(r["paperId"]), 45)
            except Exception:  # noqa: BLE001
                figs[r["paperId"]] = []
        ids = {f"P{i + 1}": r for i, r in enumerate(rows)}
        blocks = []
        for k, r in ids.items():
            caps = "\n".join(f"    figure {i}: {' '.join((f.get('caption') or '(no caption)').split())[:220]}" for i, f in enumerate(figs[r["paperId"]]))
            blocks.append(f"{k}. {r['title']}\n    abstract: {' '.join(r['abstract'].split())[:3000]}\n{caps or '    (no figures)'}")
        out = await self.s.brain.json(prompts.FEED_SYSTEM, prompts.STORY_TASK.format(papers="\n\n".join(blocks)), STORY_SCHEMA, "sonnet")
        told = {str(x.get("id", "")).strip(): x for x in out.get("stories") or []}
        for k, r in ids.items():
            # None is kept too, so a paper that gives no story is not asked about again
            self.store.feed_patch(r["paperId"], {"story": clean_story(told.get(k) or {}, len(figs[r["paperId"]]))})

    def _can_build(self) -> bool:
        return bool(self.keywords()) or any(r["title"] for r in self.store.s2_rows())

    def maybe_start(self, force: bool = False) -> bool:
        """Start today's picks once a day (or on request) in the background."""
        if self._task and not self._task.done():
            return False
        if not force and self.store.setting("feed_built_day") == today().isoformat():
            return False
        if not self._can_build() or self.s.scholar is None:
            return False
        self._task = asyncio.get_running_loop().create_task(self._run())
        return True

    async def _run(self):
        self.status = {"state": "building", "step": "시작하는 중이에요", "progress": 0.02, "error": None}
        try:
            n = await self.build()
            self.status = {"state": "idle", "step": "", "progress": 1.0, "error": None, "added": n}
            # fetch the new papers' figures in the background, one paper at a time
            for it in self.store.feed_rows(("new",)):
                if "figures" not in it:
                    try:
                        await self.s.feed_figures(it["paperId"])
                    except Exception:  # noqa: BLE001
                        pass
        except ScholarError as e:
            self.status = {"state": "error", "step": "", "progress": 0.0, "error": str(e)}
        except Exception as e:  # noqa: BLE001  the feed must never take the engine down
            log.exception("feed build failed")
            self.status = {"state": "error", "step": "", "progress": 0.0, "error": f"피드를 만들지 못했어요 ({type(e).__name__}: {str(e)[:120]})"}

    def _step(self, text: str, progress: float):
        self.status = {**self.status, "step": text, "progress": progress}

    # ---- building ---------------------------------------------------------------------
    async def build(self) -> int:
        sch = self.s.scholar
        now = time.time()
        t = today()
        since = t - dt.timedelta(days=RECENT_DAYS)
        rows = [r for r in self.store.s2_rows() if r["title"]]

        # 1. find the library papers on Semantic Scholar (once each; retried after a week)
        todo = [r for r in rows if not r["s2_id"] and (not r["s2_checked"] or now - r["s2_checked"] > 7 * 86400)]
        todo.sort(key=lambda r: -_weight(r, now))
        for i, r in enumerate(todo[:30]):
            self._step(f"라이브러리 논문을 Semantic Scholar에서 찾는 중이에요 ({i + 1}/{min(len(todo), 30)})", 0.05 + 0.3 * i / max(len(todo[:30]), 1))
            try:
                p = await sch.find_title(r["title"])
            except ScholarError as e:
                if e.kind == "network":
                    raise
                continue  # busy: try this paper again next time
            self.store.set_s2(r["sha"], p["paperId"] if p else None, (p or {}).get("citationCount"))
            r["s2_id"] = p["paperId"] if p else None
            r["s2_cites"] = (p or {}).get("citationCount")

        seeds = [r for r in rows if r["s2_id"]]
        for r in seeds:
            r["w"] = _weight(r, now)
        folders = {f["id"]: f for f in self.store.folders()}

        def top_folder(fid):
            while fid is not None and fid in folders and folders[fid]["parent"] is not None:
                fid = folders[fid]["parent"]
            return fid if fid in folders else None

        groups: dict[int | None, list[dict]] = {}
        for r in seeds:
            groups.setdefault(top_folder(r["folder"]), []).append(r)
        ranked_groups = sorted(groups.items(), key=lambda kv: -sum(r["w"] for r in kv[1]))[:MAX_GROUPS]
        known = self.store.feed_ids()
        negatives = [r["paper_id"] for r in self._acted(("dismissed",))][:50]
        in_library_ids = {r["s2_id"] for r in seeds}
        in_library_titles = {_norm(r["title"]) for r in rows}

        cands: dict[str, dict] = {}
        skipped: list[ScholarError] = []

        def take(p: dict, source: dict):
            pid = p.get("paperId")
            if not pid or pid in known or pid in in_library_ids or not p.get("title"):
                return
            if _norm(p["title"]) in in_library_titles or not _date_ok(p, since):
                return
            c = cands.setdefault(pid, {"paper": p, "sources": [], "score": 0.0})
            c["sources"].append(source)
            c["score"] += source["score"]

        # 2. recommendations per folder
        steps = len(ranked_groups) + len(self.keywords()) + 4
        k = 0
        for fid, members in ranked_groups:
            k += 1
            name = folders[fid]["name"] if fid is not None else None
            self._step(f"{'‘' + name + '’ 폴더와' if name else '라이브러리와'} 비슷한 새 논문을 모으는 중이에요", 0.35 + 0.4 * k / steps)
            pos = [r["s2_id"] for r in sorted(members, key=lambda r: -r["w"])[:10]]
            try:
                recs = await sch.recommend(pos, negatives, limit=40)
            except ScholarError as e:
                skipped.append(e)
                recs = []
            for i, p in enumerate(recs):
                take(p, {"kind": "similar", "folder": fid, "folderName": name, "score": 1.0 - i / 50})

        # 3. keywords
        for kw in self.keywords():
            k += 1
            self._step(f"‘{kw}’ 키워드로 새 논문을 찾는 중이에요", 0.35 + 0.4 * k / steps)
            try:
                found = await sch.search_recent(kw, since.isoformat(), limit=15)
            except ScholarError as e:
                skipped.append(e)
                found = []
            for i, p in enumerate(found):
                take(p, {"kind": "keyword", "keyword": kw, "score": 0.85 - i / 30})

        # 4. new papers citing the most-read library papers
        for r in sorted(seeds, key=lambda r: -r["w"])[:4]:
            k += 1
            self._step(f"‘{r['title'][:40]}’을 인용한 새 논문을 찾는 중이에요", 0.35 + 0.4 * k / steps)
            try:
                found = await sch.citing(r["s2_id"], limit=40)
            except ScholarError as e:
                skipped.append(e)
                found = []
            # a much-cited paper is cited in passing by almost everything: keep only the citing papers that build on it
            famous = (r.get("s2_cites") or 0) > 300
            for p in found:
                inf = p.pop("_influential", False)
                p.pop("_intents", None)
                if famous and not inf:
                    continue
                take(p, {"kind": "cites", "of": r["title"][:120], "ofSha": r["sha"], "folder": r["folder"], "influential": inf, "score": 0.7 + (0.35 if inf else 0)})

        if not cands:
            if skipped:
                raise skipped[-1]
            self.store.set_setting("feed_built_day", t.isoformat())
            return 0

        # papers with an abstract can be judged; the rest drop down
        for c in cands.values():
            if not c["paper"].get("abstract"):
                c["score"] *= 0.5
            c["score"] += 0.15 * (len(c["sources"]) - 1)
        pool = self._diverse(sorted(cands.values(), key=lambda c: -c["score"]), POOL)

        # 5. Claude picks ten and says why
        self._step("Claude가 오늘의 논문을 고르는 중이에요", 0.85)
        picks = await self._pick(pool, seeds, folders)
        items = []
        for c, extra in picks[:PER_DAY]:
            p = simplify(c["paper"])
            p.update(extra)
            p["sources"] = c["sources"][:3]
            items.append(p)
        self.store.feed_add(t.isoformat(), items)
        self.store.set_setting("feed_built_day", t.isoformat())
        return len(items)

    def _acted(self, states):
        return [{"paper_id": r["paperId"], **r} for r in self.store.feed_rows(states)]

    @staticmethod
    def _diverse(ranked: list[dict], n: int) -> list[dict]:
        """Take the best of each source in turn, so one folder cannot fill the whole pool."""
        lanes: dict[str, list[dict]] = {}
        for c in ranked:
            s = c["sources"][0]
            key = f"{s['kind']}:{s.get('folder')}:{s.get('keyword')}:{s.get('of')}"
            lanes.setdefault(key, []).append(c)
        out, seen = [], set()
        while len(out) < n and any(lanes.values()):
            for key in list(lanes):
                if lanes[key]:
                    c = lanes[key].pop(0)
                    if c["paper"]["paperId"] not in seen:
                        seen.add(c["paper"]["paperId"])
                        out.append(c)
                if len(out) >= n:
                    break
        return out

    def _profile_text(self, seeds: list[dict], folders: dict) -> str:
        lines = []
        for r in sorted(seeds, key=lambda r: -r["w"])[:40]:
            where = folders[r["folder"]]["name"] if r["folder"] in folders else "폴더 없음"
            lines.append(f"- [{where}] {r['title'][:160]} (read {round((r['progress'] or 0) * 100)}%, {r['questions'] or 0} questions)")
        kws = ", ".join(self.keywords()) or "(none)"
        liked = [r["title"][:120] for r in self._acted(("added", "later"))][:12]
        disliked = [r["title"][:120] for r in self._acted(("dismissed",))][:12]
        return (
            "LIBRARY (most engaged first)\n" + ("\n".join(lines) or "(empty)") + f"\n\nKEYWORDS THE READER TYPED\n{kws}"
            + "\n\nRECENTLY SAVED FROM THE FEED\n" + ("\n".join(f"- {x}" for x in liked) or "(none)")
            + "\n\nMARKED NOT INTERESTED\n" + ("\n".join(f"- {x}" for x in disliked) or "(none)")
        )

    @staticmethod
    def _source_line(s: dict) -> str:
        if s["kind"] == "similar":
            return f"similar to the folder '{s['folderName']}'" if s.get("folderName") else "similar to the library"
        if s["kind"] == "keyword":
            return f"matches the keyword '{s['keyword']}'"
        return f"cites the library paper '{s['of'][:80]}'" + (" (influential citation)" if s.get("influential") else "")

    @staticmethod
    def _fallback_reason(s: dict) -> str:
        if s["kind"] == "similar":
            return f"‘{s['folderName']}’ 폴더의 논문들과 가까운 새 논문이에요." if s.get("folderName") else "라이브러리의 논문들과 가까운 새 논문이에요."
        if s["kind"] == "keyword":
            return f"관심 키워드 ‘{s['keyword']}’와 맞는 새 논문이에요."
        return f"읽은 논문 ‘{s['of'][:50]}’을 인용한 새 논문이에요."

    async def _pick(self, pool: list[dict], seeds: list[dict], folders: dict) -> list[tuple[dict, dict]]:
        ids = {f"C{i + 1}": c for i, c in enumerate(pool)}
        blocks = []
        for cid, c in ids.items():
            p = c["paper"]
            venue = p.get("venue") or ((p.get("journal") or {}).get("name") or "")
            src = "; ".join(self._source_line(s) for s in c["sources"][:3])
            abstract = re.sub(r"\s+", " ", p.get("abstract") or "(no abstract)")[:700]
            blocks.append(f"{cid}. {p['title']}\n    {venue} {p.get('publicationDate') or p.get('year') or ''}\n    found because: {src}\n    abstract: {abstract}")
        want = min(PER_DAY, len(pool))
        try:
            status = await asyncio.get_running_loop().run_in_executor(None, self.s.brain.status)
            if not status.get("loggedIn"):
                raise RuntimeError("not logged in")
            out = await self.s.brain.json(
                prompts.FEED_SYSTEM,
                prompts.FEED_TASK.format(n=want, explore=max(1, want // 5), profile=self._profile_text(seeds, folders), candidates="\n\n".join(blocks)),
                FEED_SCHEMA,
                "sonnet",
            )
            if out.get("profile"):
                self.store.set_setting("feed_profile", out["profile"].strip())
            picked, used = [], set()
            for it in out.get("picks", []):
                c = ids.get(str(it.get("id", "")).strip())
                if not c or it["id"] in used:
                    continue
                used.add(it["id"])
                picked.append((c, {"hook": it.get("hook", "").strip(), "reason": it.get("reason", "").strip(), "topic": it.get("topic", "").strip(), "explore": bool(it.get("explore"))}))
            if len(picked) >= min(3, want):
                return picked
        except Exception as e:  # noqa: BLE001  without Claude, the scores decide
            log.warning("feed: picking without Claude (%s)", e)
        out = []
        for c in pool[:want]:
            s = c["sources"][0]
            abstract = c["paper"].get("abstract") or ""
            first = re.split(r"(?<=[.!?])\s", abstract.strip(), maxsplit=1)[0][:260] if abstract else ""
            topic = s.get("folderName") or s.get("keyword") or ""
            out.append((c, {"hook": first, "reason": self._fallback_reason(s), "topic": topic, "explore": False}))
        return out
