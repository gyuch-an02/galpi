"""A companion that has read the paper first and talks the reader through it: ten to fifteen short
cards, each beside the sentence it is about, a prediction to make before the results, and a
reminder of the story so far when the reader comes back after a while."""
from __future__ import annotations

import asyncio
import re

from . import prompts
from .brain import DEFAULT_MODEL
from .pdfmap import numbered_text

GUIDE_VERSION = "1"
MAX_CARDS = 15
MIN_CARDS = 5
PARTS = ("question", "method", "result", "other")
GUIDE_CHARS = 300_000
SID = re.compile(r"\bs\d{4}\b")


class Guide:
    def __init__(self, service):
        self.s = service
        self._locks: dict[str, asyncio.Lock] = {}

    def _key(self, kind: str, sha: str, parts: list[str]) -> str:
        from .service import _key

        return _key(kind, sha, parts)

    # ---- the cards ---------------------------------------------------------------------------
    def kept(self, sha: str) -> dict | None:
        """The cards made earlier for this paper, if any."""
        return self.s.store.cache_get(self._key("guide", sha, [GUIDE_VERSION]))

    async def make(self, sha: str, model: str = DEFAULT_MODEL) -> dict:
        # one call per paper, also when the PC and the phone open it together
        async with self._locks.setdefault(sha, asyncio.Lock()):
            have = self.kept(sha)
            if have:
                return have
            pm = self.s._map(sha)
            raw = await self.s.brain.json(
                prompts.ANALYZE_SYSTEM,
                prompts.GUIDE_TASK.format(paper=numbered_text(pm, limit_chars=GUIDE_CHARS)),
                prompts.GUIDE_SCHEMA,
                model,
            )
            out = clean_guide(raw, pm)
            if len(out["cards"]) < min(MIN_CARDS, max(1, len(pm.sentences) // 8)):
                raise ValueError("읽기 안내를 만들지 못했어요.")
            self.s.store.cache_put(self._key("guide", sha, [GUIDE_VERSION]), out)
            return out

    # ---- coming back -----------------------------------------------------------------------------
    def last_read(self, sha: str) -> float | None:
        """When this paper was last being read (not merely opened)."""
        r = self.s.store.db.execute("SELECT MAX(at) FROM activity WHERE sha=? AND kind='time'", (sha,)).fetchone()
        return r[0] if r and r[0] else None

    async def recap(self, sha: str, sid: str, model: str = DEFAULT_MODEL) -> dict:
        """The story up to the sentence where the reader stopped, and what comes next."""
        pm = self.s._map(sha)
        at = next((i for i, x in enumerate(pm.sentences) if x.id == sid), None)
        if at is None:
            raise KeyError(sid)
        key = self._key("recap", sha, [GUIDE_VERSION, sid])
        have = self.s.store.cache_get(key)
        if have:
            return have

        def lines(xs) -> str:
            return "\n".join(f"[{x.id}] {x.text}" for x in xs if x.kind in ("heading", "body", "caption"))

        read = lines(pm.sentences[: at + 1])
        if len(read) > 120_000:  # the opening sets the scene, the last part is where they stopped
            read = read[:40_000] + "\n[...]\n" + read[-80_000:]
        raw = await self.s.brain.json(
            prompts.ANALYZE_SYSTEM,
            prompts.RECAP_TASK.format(read=read, ahead=lines(pm.sentences[at + 1 : at + 40]) or "(the end)"),
            prompts.RECAP_SCHEMA,
            model,
        )
        out = {k: SID.sub("", str(raw.get(k) or "")).replace("[]", "").strip() for k in ("story", "next")}
        if not out["story"]:
            raise ValueError("지난 이야기를 만들지 못했어요.")
        self.s.store.cache_put(key, out)
        return out


def clean_guide(raw: dict, pm) -> dict:
    """Only cards that sit on a real sentence, one to a sentence, in reading order."""
    order = {x.id: i for i, x in enumerate(pm.sentences)}
    usable = {x.id for x in pm.sentences if x.kind in ("heading", "body", "caption")}

    predict = None
    p = raw.get("predict") or {}
    options = [str(o).strip() for o in p.get("options") or [] if str(o).strip()][:4]
    before, result = p.get("before"), p.get("result")
    try:
        answer = int(p.get("answer", -1))
    except (TypeError, ValueError):
        answer = -1
    if (
        before in usable and result in usable and order[before] < order[result]
        and len(options) >= 2 and 0 <= answer < len(options)
        and str(p.get("question") or "").strip() and str(p.get("reveal") or "").strip()
    ):
        predict = {
            "before": before,
            "question": str(p["question"]).strip(),
            "options": options,
            "answer": answer,
            "result": result,
            "reveal": str(p["reveal"]).strip(),
        }

    cards, seen = [], set()
    for c in raw.get("cards") or []:
        sid, text = c.get("id"), str(c.get("text") or "").strip()
        # the prediction has its sentence to itself
        if sid not in usable or sid in seen or not text or (predict and sid == predict["before"]):
            continue
        seen.add(sid)
        cards.append({"id": sid, "part": c.get("part") if c.get("part") in PARTS else "other", "text": text})
    cards.sort(key=lambda c: order[c["id"]])
    return {"cards": cards[:MAX_CARDS], "predict": predict}
