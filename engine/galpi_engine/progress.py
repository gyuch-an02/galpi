"""Reading habits: what was read today, the daily goal and streak, how far each paper has been
taken (skimmed, grasped, read closely), today's section, and spaced recall of read papers.

Reading is measured from the reading position the app already reports (and a heartbeat while
the reader stays on a page): time is counted per section, and a section counts as read once the
reader has gone through most of it and spent a fair share of its reading time there.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import threading
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT, sha TEXT, kind TEXT, ref TEXT, value REAL, at REAL
);
CREATE INDEX IF NOT EXISTS activity_day ON activity(day, kind);
CREATE TABLE IF NOT EXISTS paper_state (sha TEXT PRIMARY KEY, data TEXT);
CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, met INTEGER DEFAULT 0, freeze INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reviews (
  sha TEXT, qi INTEGER, due TEXT, step INTEGER, last TEXT, done INTEGER DEFAULT 0,
  PRIMARY KEY (sha, qi)
);
"""

WPM = 230  # reading speed used to size sections
IDLE = 60  # seconds without a signal after which the reader is taken to be away
INTERVALS = [3, 10, 30, 90]  # days between recalls
SKIP_SECTIONS = re.compile(
    r"\b(references|bibliography|acknowledg|author contributions|funding|competing interests|data availability|"
    r"code availability|additional information|supplementary|appendix|ethics|declarations?)\b",
    re.I,
)
DEFAULT_GOAL = {"kind": "section", "amount": 1, "weekends": False}


def today() -> dt.date:
    return dt.date.today()


def _iso(d: dt.date) -> str:
    return d.isoformat()


class Progress:
    def __init__(self, service):
        self.s = service
        self.db = service.store.db
        self._lock = threading.Lock()
        self.db.executescript(SCHEMA)
        self.db.commit()
        self._last: dict[str, tuple[float, str]] = {}

    @property
    def store(self):
        return self.s.store

    # ---- small helpers ----------------------------------------------------------------
    def _log(self, sha: str, kind: str, ref: str = "", value: float = 1.0, day: str | None = None):
        with self._lock:
            self.db.execute(
                "INSERT INTO activity(day, sha, kind, ref, value, at) VALUES(?,?,?,?,?,?)",
                (day or _iso(today()), sha, kind, ref, value, time.time()),
            )
            self.db.commit()

    def _add_time(self, sha: str, seconds: float):
        d = _iso(today())
        with self._lock:
            row = self.db.execute("SELECT id FROM activity WHERE day=? AND sha=? AND kind='time'", (d, sha)).fetchone()
            if row:
                self.db.execute("UPDATE activity SET value=value+?, at=? WHERE id=?", (seconds, time.time(), row[0]))
            else:
                self.db.execute("INSERT INTO activity(day, sha, kind, ref, value, at) VALUES(?,?,?,?,?,?)", (d, sha, "time", "", seconds, time.time()))
            self.db.commit()

    def _state(self, sha: str) -> dict:
        r = self.db.execute("SELECT data FROM paper_state WHERE sha=?", (sha,)).fetchone()
        return json.loads(r[0]) if r else {"sec": {}, "done": [], "total": 0.0}

    def _save_state(self, sha: str, st: dict):
        with self._lock:
            self.db.execute("INSERT OR REPLACE INTO paper_state(sha, data) VALUES(?,?)", (sha, json.dumps(st)))
            self.db.commit()

    def goal(self) -> dict:
        return {**DEFAULT_GOAL, **(self.store.setting("goal", {}) or {})}

    def set_goal(self, kind: str, amount: int, weekends: bool) -> dict:
        if kind not in ("section", "minutes", "skim"):
            raise ValueError("목표 종류가 올바르지 않아요.")
        amount = max(1, min(int(amount), 180 if kind == "minutes" else 10))
        g = {"kind": kind, "amount": amount, "weekends": bool(weekends)}
        self.store.set_setting("goal", g)
        self._check_goal()
        return g

    # ---- sections of a paper ------------------------------------------------------------
    def _sections(self, sha: str) -> list[dict]:
        """Readable sections with their sentences and an estimated reading time."""
        pm = self.s._map(sha)
        out, by = [], {}
        for sec in pm.sections:
            by[sec.id] = {"id": sec.id, "title": sec.title, "level": sec.level, "ids": [], "words": 0}
            out.append(by[sec.id])
        for s in pm.sentences:
            if s.section in by and s.kind in ("body", "caption", "heading"):
                by[s.section]["ids"].append(s.id)
                if s.kind == "body":
                    by[s.section]["words"] += len(s.text.split())
        for x in out:
            x["minutes"] = max(1, round(x["words"] / WPM))
            x["need"] = min(600.0, max(20.0, 0.3 * x["words"] / WPM * 60))
        return out

    # ---- reading ------------------------------------------------------------------------------
    def on_reading(self, sha: str, sid: str, heartbeat: bool = False) -> dict:
        """Count the time since the last signal toward the section being read, and report
        sections finished and the daily goal reached by it."""
        now = time.time()
        last = self._last.get(sha)
        self._last[sha] = (now, sid)
        secs = self._sections(sha)
        where = {i: x for x in secs for i in x["ids"]}
        st = self._state(sha)
        st.setdefault("words", sum(x["words"] for x in secs))
        events = {"completed": [], "goalJustMet": False}
        if last and now - last[0] <= IDLE:
            spent = min(now - last[0], 45.0)
            prev = where.get(last[1])
            if prev:
                cell = st["sec"].setdefault(prev["id"], {"dwell": 0.0, "far": -1})
                cell["dwell"] += spent
            st["total"] = st.get("total", 0.0) + spent
            self._add_time(sha, spent)
        cur = where.get(sid)
        if cur:
            cell = st["sec"].setdefault(cur["id"], {"dwell": 0.0, "far": -1})
            cell["far"] = max(cell["far"], cur["ids"].index(sid))
        for x in secs:
            cell = st["sec"].get(x["id"])
            if not cell or x["id"] in st["done"] or len(x["ids"]) < 2:
                continue
            if cell["dwell"] >= x["need"] and (cell["far"] + 1) / len(x["ids"]) >= 0.7:
                st["done"].append(x["id"])
                events["completed"].append(x["id"])
                if not SKIP_SECTIONS.search(x["title"]):
                    self._log(sha, "section", x["id"])
        self._save_state(sha, st)
        events["goalJustMet"] = self._check_goal()
        self._maybe_schedule(sha)
        return events

    def on_question(self, sha: str):
        self._log(sha, "question")
        self._maybe_schedule(sha)

    def on_quiz(self, sha: str, sec: str, correct: bool) -> dict:
        self._log(sha, "quiz", sec, 1.0 if correct else 0.0)
        self._maybe_schedule(sha)
        return {"goalJustMet": self._check_goal()}

    def set_skimmed(self, sha: str, done: bool) -> dict:
        skimmed = set(self.store.setting("skim_done", []))
        if done:
            skimmed.add(sha)
            self._log(sha, "skim")
        else:
            skimmed.discard(sha)
        self.store.set_setting("skim_done", sorted(skimmed))
        return {"goalJustMet": self._check_goal()}

    # ---- levels ---------------------------------------------------------------------------------
    def levels(self, rows: list[dict]) -> dict[str, int]:
        """0 not started, 1 skimmed, 2 grasped (the gist, with questions or a quiz), 3 read closely."""
        skimmed = set(self.store.setting("skim_done", []))
        states = {r[0]: json.loads(r[1]) for r in self.db.execute("SELECT sha, data FROM paper_state").fetchall()}
        asked = dict(self.db.execute("SELECT sha, COUNT(*) FROM messages WHERE role='user' GROUP BY sha").fetchall())
        quizzed = dict(self.db.execute("SELECT sha, COUNT(*) FROM activity WHERE kind='quiz' GROUP BY sha").fetchall())
        out = {}
        for r in rows:
            sha = r["sha"]
            st = states.get(sha, {})
            total = st.get("total", 0.0)
            est = st.get("words", 0) / WPM * 60
            prog = r.get("progress") or 0
            if prog >= 0.8 and total >= max(600.0, 0.4 * est):
                lv = 3
            elif r.get("analyzed") and (asked.get(sha, 0) or quizzed.get(sha, 0) or prog >= 0.4):
                lv = 2
            elif sha in skimmed or total >= 120 or prog >= 0.15:
                lv = 1
            else:
                lv = 0
            out[sha] = lv
        return out

    # ---- goal and streak --------------------------------------------------------------------
    def _today_value(self, day: str) -> float:
        g = self.goal()
        if g["kind"] == "section":
            return float(self.db.execute("SELECT COUNT(*) FROM activity WHERE day=? AND kind='section'", (day,)).fetchone()[0])
        if g["kind"] == "minutes":
            return float(self.db.execute("SELECT COALESCE(SUM(value),0) FROM activity WHERE day=? AND kind='time'", (day,)).fetchone()[0]) / 60
        rows = self.db.execute(
            "SELECT DISTINCT sha FROM activity WHERE day=? AND ((kind='time' AND value>=180) OR kind='skim')", (day,)
        ).fetchall()
        return float(len(rows))

    def _check_goal(self) -> bool:
        """Record today as met once the goal is reached; True the moment that happens."""
        d = _iso(today())
        if self._today_value(d) < self.goal()["amount"]:
            return False
        with self._lock:
            row = self.db.execute("SELECT met FROM days WHERE day=?", (d,)).fetchone()
            if row and row[0]:
                return False
            self.db.execute("INSERT INTO days(day, met, freeze) VALUES(?,1,0) ON CONFLICT(day) DO UPDATE SET met=1", (d,))
            self.db.commit()
        n = self.streak()["count"]
        if n and n % 7 == 0:
            self.store.set_setting("freezes", min(2, self.store.setting("freezes", 1) + 1))
        return True

    def _settle_missed(self):
        """Days that passed without the goal use a rest day (weekends, if allowed) or a freeze."""
        yday = today() - dt.timedelta(days=1)
        checked = self.store.setting("streak_checked")
        start = dt.date.fromisoformat(checked) + dt.timedelta(days=1) if checked else yday
        g = self.goal()
        freezes = self.store.setting("freezes", 1)
        d = start
        while d <= yday:
            row = self.db.execute("SELECT met FROM days WHERE day=?", (_iso(d),)).fetchone()
            if not (row and row[0]) and not (g["weekends"] and d.weekday() >= 5) and freezes > 0 and self._streak_before(d) > 0:
                freezes -= 1
                with self._lock:
                    self.db.execute("INSERT INTO days(day, met, freeze) VALUES(?,0,1) ON CONFLICT(day) DO UPDATE SET freeze=1", (_iso(d),))
                    self.db.commit()
            d += dt.timedelta(days=1)
        self.store.set_setting("freezes", freezes)
        self.store.set_setting("streak_checked", _iso(yday))

    def _day(self, d: dt.date) -> str:
        row = self.db.execute("SELECT met, freeze FROM days WHERE day=?", (_iso(d),)).fetchone()
        if row and row[0]:
            return "met"
        if row and row[1]:
            return "freeze"
        if self.goal()["weekends"] and d.weekday() >= 5:
            return "rest"
        return "miss"

    def _streak_before(self, d: dt.date) -> int:
        n, cur = 0, d - dt.timedelta(days=1)
        for _ in range(3650):
            s = self._day(cur)
            if s == "met":
                n += 1
            elif s == "miss":
                break
            cur -= dt.timedelta(days=1)
        return n

    def streak(self) -> dict:
        t = today()
        n = self._streak_before(t) + (1 if self._day(t) == "met" else 0)
        best = max(n, self.store.setting("best_streak", 0))
        if best != self.store.setting("best_streak", 0):
            self.store.set_setting("best_streak", best)
        return {"count": n, "best": best, "freezes": self.store.setting("freezes", 1), "todayMet": self._day(t) == "met"}

    # ---- today's section -----------------------------------------------------------------------
    def pick(self, reroll: bool = False) -> dict | None:
        d = _iso(today())
        cur = self.store.setting("today_pick")
        if cur and cur.get("day") == d and not reroll:
            return self._describe_pick(cur)
        skip = set(cur.get("skip", [])) if cur and cur.get("day") == d else set()
        if reroll and cur and cur.get("day") == d:
            skip.add(f"{cur['sha']}:{cur['sec']}")
        rows = [r for r in self.s.library() if r["exists"]]
        lv = self.levels(rows)
        skimmed = set(self.store.setting("skim_done", []))
        cands = [r for r in rows if lv.get(r["sha"], 0) < 3 and r["sha"] not in skimmed]
        # papers left alone the longest come first; ones with a summary get a head start
        now = time.time()
        cands.sort(key=lambda r: -(min((now - (r.get("opened") or r.get("added") or now)) / 86400, 60) + (5 if r.get("analyzed") else 0)))
        for r in cands[:20]:
            try:
                secs = self._sections(r["sha"])
            except Exception:  # noqa: BLE001  a paper that cannot be mapped is skipped
                continue
            done = set(self._state(r["sha"]).get("done", []))
            for x in secs:
                if x["id"] in done or SKIP_SECTIONS.search(x["title"]) or re.match(r"^\s*(abstract|초록)\b", x["title"], re.I) or len(x["ids"]) < 4 or x["words"] < 80:
                    continue
                if f"{r['sha']}:{x['id']}" in skip:
                    continue
                p = {"day": d, "sha": r["sha"], "sec": x["id"], "skip": sorted(skip)}
                self.store.set_setting("today_pick", p)
                return self._describe_pick(p)
        self.store.set_setting("today_pick", {"day": d, "sha": None, "sec": None, "skip": sorted(skip)})
        return None

    def _describe_pick(self, p: dict) -> dict | None:
        if not p.get("sha"):
            return None
        row = next((r for r in self.s.library() if r["sha"] == p["sha"]), None)
        if not row:
            return None
        secs = {x["id"]: x for x in self._sections(p["sha"])}
        x = secs.get(p["sec"])
        if not x:
            return None
        st = self._state(p["sha"])
        cell = st["sec"].get(x["id"], {"far": -1})
        question = None
        a = self.store.get_paper(p["sha"]).get("analysis_json")
        if a:
            for q in json.loads(a).get("questions", []):
                if any(i in x["ids"] for i in q.get("answer_ids", [])):
                    question = q.get("question")
                    break
        return {
            "sha": p["sha"],
            "path": row["path"],
            "paperTitle": row["title"],
            "sec": x["id"],
            "secTitle": x["title"],
            "first": x["ids"][0],
            "minutes": x["minutes"],
            "question": question,
            "done": x["id"] in st.get("done", []),
            "read": max(0.0, (cell["far"] + 1) / max(len(x["ids"]), 1)),
        }

    # ---- recall ----------------------------------------------------------------------------------
    def _maybe_schedule(self, sha: str):
        """Once a paper is grasped, its 'questions to think about' come back for recall."""
        if self.db.execute("SELECT 1 FROM reviews WHERE sha=? LIMIT 1", (sha,)).fetchone():
            return
        row = next((r for r in self.store.library() if r["sha"] == sha), None)
        if not row or self.levels([row]).get(sha, 0) < 2:
            return
        a = self.store.get_paper(sha).get("analysis_json")
        qs = json.loads(a).get("questions", []) if a else []
        due = _iso(today() + dt.timedelta(days=INTERVALS[0]))
        with self._lock:
            for i, q in enumerate(qs[:3]):
                if q.get("answer_ids"):
                    self.db.execute("INSERT OR IGNORE INTO reviews(sha, qi, due, step, last) VALUES(?,?,?,?,?)", (sha, i, due, 0, None))
            self.db.commit()

    def reviews_due(self) -> list[dict]:
        rows = self.db.execute(
            "SELECT sha, qi, step FROM reviews WHERE done=0 AND due<=? ORDER BY due, sha LIMIT 10", (_iso(today()),)
        ).fetchall()
        out = []
        for sha, qi, step in rows:
            p = self.store.get_paper(sha)
            if not p or not p.get("analysis_json"):
                continue
            qs = json.loads(p["analysis_json"]).get("questions", [])
            if qi >= len(qs):
                continue
            try:
                by = {s.id: s for s in self.s._map(sha).sentences}
            except Exception:  # noqa: BLE001
                continue
            q = qs[qi]
            out.append({
                "sha": sha, "qi": qi, "step": step, "paperTitle": p.get("title"),
                "question": q.get("question"), "answer": [by[i].text for i in q.get("answer_ids", []) if i in by],
                "answerIds": q.get("answer_ids", []),
            })
        return out

    def review_answer(self, sha: str, qi: int, grade: str) -> dict:
        row = self.db.execute("SELECT step FROM reviews WHERE sha=? AND qi=?", (sha, qi)).fetchone()
        if not row:
            raise ValueError("그 복습 카드를 찾지 못했어요.")
        step = row[0]
        t = today()
        if grade == "good":
            step += 1
            done = step >= len(INTERVALS)
            due = t + dt.timedelta(days=INTERVALS[min(step, len(INTERVALS) - 1)])
        elif grade == "hard":
            done, due = False, t + dt.timedelta(days=max(1, INTERVALS[step] // 2))
        elif grade == "again":
            step, done, due = 0, False, t + dt.timedelta(days=1)
        else:
            raise ValueError("unknown grade")
        with self._lock:
            self.db.execute("UPDATE reviews SET step=?, due=?, last=?, done=? WHERE sha=? AND qi=?", (step, _iso(due), _iso(t), int(done), sha, qi))
            self.db.commit()
        self._log(sha, "review", str(qi), {"good": 1.0, "hard": 0.5, "again": 0.0}[grade])
        return {"due": _iso(due), "done": done}

    # ---- the week ---------------------------------------------------------------------------------
    def _week(self, monday: dt.date) -> dict:
        a, b = _iso(monday), _iso(monday + dt.timedelta(days=6))
        q = lambda sql: self.db.execute(sql, (a, b)).fetchone()[0] or 0  # noqa: E731
        return {
            "from": a,
            "to": b,
            "sections": q("SELECT COUNT(*) FROM activity WHERE kind='section' AND day BETWEEN ? AND ?"),
            "minutes": round(q("SELECT SUM(value) FROM activity WHERE kind='time' AND day BETWEEN ? AND ?") / 60),
            "papers": q("SELECT COUNT(DISTINCT sha) FROM activity WHERE kind='time' AND value>=60 AND day BETWEEN ? AND ?"),
            "questions": q("SELECT COUNT(*) FROM activity WHERE kind='question' AND day BETWEEN ? AND ?"),
            "quizzes": q("SELECT COUNT(*) FROM activity WHERE kind='quiz' AND day BETWEEN ? AND ?"),
            "correct": int(q("SELECT SUM(value) FROM activity WHERE kind='quiz' AND day BETWEEN ? AND ?")),
            "reviews": q("SELECT COUNT(*) FROM activity WHERE kind='review' AND day BETWEEN ? AND ?"),
            "daysMet": q("SELECT COUNT(*) FROM days WHERE met=1 AND day BETWEEN ? AND ?"),
        }

    def summary(self) -> dict:
        self._settle_missed()
        t = today()
        monday = t - dt.timedelta(days=t.weekday())
        g = self.goal()
        value = self._today_value(_iso(t))
        cal = []
        for k in range(34, -1, -1):
            d = t - dt.timedelta(days=k)
            cal.append({"day": _iso(d), "state": "today" if k == 0 and self._day(d) != "met" else self._day(d)})
        last = self._week(monday - dt.timedelta(days=7))
        seen = self.store.setting("recap_seen")
        return {
            "goal": g,
            "value": round(value, 1),
            "streak": self.streak(),
            "calendar": cal,
            "pick": self.pick(),
            "reviewsDue": len(self.reviews_due()),
            "week": self._week(monday),
            "lastWeek": last,
            "showRecap": seen != _iso(monday) and (last["minutes"] > 0 or last["sections"] > 0),
        }

    def recap_seen(self):
        t = today()
        self.store.set_setting("recap_seen", _iso(t - dt.timedelta(days=t.weekday())))
