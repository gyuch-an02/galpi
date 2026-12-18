"""Finishing a paper: five multiple-choice questions on the whole paper, all of which must be answered
right (wrong ones are marked and tried again), then a bookmark with the reader's own note.

The bookmark's grade says how hard the paper was worked on: the time spent reading it and the
questions asked about it (in the chat and in notes on the page). The quiz only decides whether a
bookmark is given. Bookmarks stay when a paper is removed from the library: they are a collection.
"""
from __future__ import annotations

import json
import threading
import time

from . import prompts
from .brain import DEFAULT_MODEL
from .pdfmap import numbered_text

SCHEMA = """
CREATE TABLE IF NOT EXISTS finish (sha TEXT PRIMARY KEY, data TEXT);
CREATE TABLE IF NOT EXISTS bookmarks (sha TEXT PRIMARY KEY, at REAL, data TEXT);
"""

QUESTIONS = 5
QUIZ_VERSION = "1"
MEMO_LIMIT = 300
QUIZ_CHARS = 160_000

# From plain to finest. A grade asks for reading time (minutes, and a share of the paper's
# estimated reading time) and questions asked; the ribbon asks for either one.
GRADES = ["paper", "ribbon", "leather", "gold"]
NEEDS = {
    "ribbon": {"minutes": 6, "share": 0.25, "asked": 2, "either": True},
    "leather": {"minutes": 12, "share": 0.5, "asked": 2, "either": False},
    "gold": {"minutes": 20, "share": 0.8, "asked": 5, "either": False},
}


def _need_minutes(grade: str, estimate: float) -> float:
    n = NEEDS[grade]
    return max(n["minutes"], n["share"] * estimate)


def grade_of(minutes: float, estimate: float, asked: int) -> str:
    best = "paper"
    for g in GRADES[1:]:
        n = NEEDS[g]
        enough_time = minutes >= _need_minutes(g, estimate)
        enough_asked = asked >= n["asked"]
        if (enough_time or enough_asked) if n["either"] else (enough_time and enough_asked):
            best = g
    return best


class Finish:
    def __init__(self, service):
        self.s = service
        self.db = service.store.db
        self._lock = threading.Lock()
        self.db.executescript(SCHEMA)
        self.db.commit()

    # ---- what the reader put into the paper -----------------------------------------------
    def effort(self, sha: str) -> dict:
        st = self.s.progress._state(sha)
        words = st.get("words") or sum(x["words"] for x in self.s.progress._sections(sha))
        estimate = words / 230
        minutes = st.get("total", 0.0) / 60
        chat = self.db.execute("SELECT COUNT(*) FROM messages WHERE sha=? AND role='user'", (sha,)).fetchone()[0]
        noted = sum(1 for n in self.s.notes(sha) for t in n.get("thread", []) if t.get("a"))
        asked = int(chat) + noted
        grade = grade_of(minutes, estimate, asked)
        out = {"minutes": round(minutes), "estimate": round(estimate), "asked": asked, "grade": grade}
        i = GRADES.index(grade)
        if i + 1 < len(GRADES):
            nxt = GRADES[i + 1]
            n = NEEDS[nxt]
            out["next"] = {
                "grade": nxt,
                "minutes": max(0, round(_need_minutes(nxt, estimate) - minutes + 0.49)),
                "asked": max(0, n["asked"] - asked),
                "either": n["either"],
            }
        return out

    # ---- the quiz ---------------------------------------------------------------------------
    def _quiz_key(self, sha: str) -> str:
        from .service import _key

        return _key("finish", sha, [QUIZ_VERSION])

    def _attempt(self, sha: str) -> dict:
        r = self.db.execute("SELECT data FROM finish WHERE sha=?", (sha,)).fetchone()
        a = json.loads(r[0]) if r else {}
        a.setdefault("solved", [False] * QUESTIONS)
        a.setdefault("tried", [[] for _ in range(QUESTIONS)])
        a.setdefault("rounds", 0)
        return a

    def _save_attempt(self, sha: str, a: dict):
        with self._lock:
            self.db.execute("INSERT OR REPLACE INTO finish(sha, data) VALUES(?,?)", (sha, json.dumps(a)))
            self.db.commit()

    def _public(self, sha: str, quiz: dict) -> dict:
        """What the reader may see: the questions and options; the answer only once it was found."""
        a = self._attempt(sha)
        qs = []
        for i, q in enumerate(quiz["questions"]):
            item = {"question": q["question"], "options": q["options"], "solved": a["solved"][i], "tried": a["tried"][i]}
            if a["solved"][i]:
                item["answer"] = q["answer"]
                item["explanation"] = q["explanation"]
            if a["solved"][i] or a["tried"][i]:
                item["evidence"] = q["evidence"]
            qs.append(item)
        return {"questions": qs, "rounds": a["rounds"], "passed": all(a["solved"])}

    async def quiz(self, sha: str, model: str = DEFAULT_MODEL) -> dict:
        quiz = self.s.store.cache_get(self._quiz_key(sha))
        if not quiz:
            pm = self.s._map(sha)
            raw = await self.s.brain.json(
                prompts.ANALYZE_SYSTEM,
                prompts.FINISH_QUIZ_TASK.format(paper=numbered_text(pm, limit_chars=QUIZ_CHARS)),
                prompts.FINISH_QUIZ_SCHEMA,
                model,
            )
            valid = {s.id for s in pm.sentences}
            questions = []
            for q in raw.get("questions") or []:
                opts = [str(o).strip() for o in (q.get("options") or [])][:4]
                try:
                    ans = int(q.get("answer", -1))
                except (TypeError, ValueError):
                    continue
                if len(opts) != 4 or not 0 <= ans < 4 or not str(q.get("question", "")).strip():
                    continue
                questions.append({
                    "question": str(q["question"]).strip(),
                    "options": opts,
                    "answer": ans,
                    "explanation": str(q.get("explanation", "")).strip(),
                    "evidence": [i for i in (q.get("evidence") or []) if i in valid][:3],
                })
            if len(questions) < QUESTIONS:
                raise ValueError("마무리 문제를 만들지 못했어요. 다시 눌러 주세요.")
            quiz = {"questions": questions[:QUESTIONS]}
            self.s.store.cache_put(self._quiz_key(sha), quiz)
            self._save_attempt(sha, {})
        return self._public(sha, quiz)

    def answer(self, sha: str, picks: dict) -> dict:
        """Mark the picked options. Only questions not yet solved count; a wrong pick is remembered."""
        quiz = self.s.store.cache_get(self._quiz_key(sha))
        if not quiz:
            raise ValueError("마무리 문제를 먼저 만들어 주세요.")
        a = self._attempt(sha)
        counted = False
        for k, v in (picks or {}).items():
            try:
                i, o = int(k), int(v)
            except (TypeError, ValueError):
                continue
            if not 0 <= i < QUESTIONS or not 0 <= o < 4 or a["solved"][i]:
                continue
            counted = True
            if o == quiz["questions"][i]["answer"]:
                a["solved"][i] = True
            elif o not in a["tried"][i]:
                a["tried"][i].append(o)
        if counted:
            a["rounds"] += 1
            self._save_attempt(sha, a)
        return self._public(sha, quiz)

    # ---- bookmarks ----------------------------------------------------------------------------
    def bookmark(self, sha: str) -> dict | None:
        r = self.db.execute("SELECT data FROM bookmarks WHERE sha=?", (sha,)).fetchone()
        return json.loads(r[0]) if r else None

    def state(self, sha: str) -> dict:
        quiz = self.s.store.cache_get(self._quiz_key(sha))
        return {
            "bookmark": self.bookmark(sha),
            "quiz": self._public(sha, quiz) if quiz else None,
            "effort": self.effort(sha),
        }

    def award(self, sha: str, memo: str) -> dict:
        """Give the bookmark once every question is answered right; later calls only change the note."""
        memo = str(memo or "").strip()[:MEMO_LIMIT]
        have = self.bookmark(sha)
        if have:
            have["memo"] = memo
        else:
            a = self._attempt(sha)
            if not self.s.store.cache_get(self._quiz_key(sha)) or not all(a["solved"]):
                raise ValueError("다섯 문제를 모두 맞혀야 책갈피를 받을 수 있어요.")
            row = self.s.store.get_paper(sha) or {}
            e = self.effort(sha)
            have = {
                "sha": sha,
                "title": row.get("title") or "제목 없는 논문",
                "memo": memo,
                "grade": e["grade"],
                "minutes": e["minutes"],
                "asked": e["asked"],
                "rounds": a["rounds"],
                "streak": self.s.progress.streak().get("count", 0),
                "at": time.time(),
            }
            self.s.progress._log(sha, "finish")
        with self._lock:
            self.db.execute("INSERT OR REPLACE INTO bookmarks(sha, at, data) VALUES(?,?,?)", (sha, have["at"], json.dumps(have, ensure_ascii=False)))
            self.db.commit()
        return have

    def bookmarks(self) -> list[dict]:
        rows = self.db.execute("SELECT data FROM bookmarks ORDER BY at DESC").fetchall()
        out = []
        for (data,) in rows:
            b = json.loads(data)
            b["inLibrary"] = self.s.store.get_paper(b["sha"]) is not None
            out.append(b)
        return out
