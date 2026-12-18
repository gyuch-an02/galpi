"""Local storage: one SQLite file in the user's data folder. Nothing leaves the machine
except what is sent to Claude."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS papers (
  sha TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  title TEXT,
  added REAL,
  opened REAL,
  map_json TEXT,
  analysis_json TEXT,
  reading_sid TEXT,
  map_version INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sha TEXT NOT NULL,
  created REAL,
  role TEXT,
  content TEXT,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS messages_sha ON messages(sha, id);
CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  value TEXT,
  created REAL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS feed (
  paper_id TEXT PRIMARY KEY,
  day TEXT,
  rank INTEGER,
  state TEXT,
  data TEXT,
  created REAL,
  acted REAL
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent INTEGER,
  created REAL
);
"""

MAP_VERSION = 5  # bump when the sentence map format or rules change


class Store:
    def __init__(self, data_dir: Path):
        data_dir.mkdir(parents=True, exist_ok=True)
        self.path = data_dir / "galpi.sqlite3"
        self._lock = threading.Lock()
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.db.executescript(SCHEMA)
        cols = {r[1] for r in self.db.execute("PRAGMA table_info(papers)")}
        for col, typ in (("progress", "REAL"), ("pages", "INTEGER"), ("folder", "INTEGER"), ("s2_id", "TEXT"), ("s2_checked", "REAL"), ("s2_cites", "INTEGER")):
            if col not in cols:
                self.db.execute(f"ALTER TABLE papers ADD COLUMN {col} {typ}")
        self.db.commit()

    # papers -------------------------------------------------------------
    def get_paper(self, sha: str) -> dict | None:
        row = self.db.execute(
            "SELECT sha, path, title, added, opened, map_json, analysis_json, reading_sid, map_version FROM papers WHERE sha=?",
            (sha,),
        ).fetchone()
        if not row:
            return None
        keys = ["sha", "path", "title", "added", "opened", "map_json", "analysis_json", "reading_sid", "map_version"]
        return dict(zip(keys, row))

    def put_map(self, sha: str, path: str, title: str, map_dict: dict):
        now = time.time()
        with self._lock:
            self.db.execute(
                """INSERT INTO papers(sha, path, title, added, opened, map_json, map_version)
                   VALUES(?,?,?,?,?,?,?)
                   ON CONFLICT(sha) DO UPDATE SET path=excluded.path, title=excluded.title,
                   opened=excluded.opened, map_json=excluded.map_json, map_version=excluded.map_version""",
                (sha, path, title, now, now, json.dumps(map_dict, ensure_ascii=False), MAP_VERSION),
            )
            self.db.commit()

    def touch(self, sha: str, path: str):
        with self._lock:
            self.db.execute("UPDATE papers SET opened=?, path=? WHERE sha=?", (time.time(), path, sha))
            self.db.commit()

    def put_analysis(self, sha: str, analysis: dict):
        with self._lock:
            self.db.execute("UPDATE papers SET analysis_json=? WHERE sha=?", (json.dumps(analysis, ensure_ascii=False), sha))
            self.db.commit()

    def set_reading(self, sha: str, sid: str, progress: float | None = None):
        with self._lock:
            self.db.execute(
                "UPDATE papers SET reading_sid=?, progress=MAX(COALESCE(progress, 0), COALESCE(?, 0)) WHERE sha=?",
                (sid, progress, sha),
            )
            self.db.commit()

    def set_pages(self, sha: str, pages: int):
        with self._lock:
            self.db.execute("UPDATE papers SET pages=? WHERE sha=?", (pages, sha))
            self.db.commit()

    def set_path(self, sha: str, path: str):
        with self._lock:
            self.db.execute("UPDATE papers SET path=? WHERE sha=?", (path, sha))
            self.db.commit()

    def library(self) -> list[dict]:
        rows = self.db.execute(
            "SELECT sha, path, title, added, opened, analysis_json, progress, pages, folder FROM papers ORDER BY opened DESC"
        ).fetchall()
        out = []
        for sha, path, title, added, opened, analysis, progress, pages, folder in rows:
            claim = ""
            if analysis:
                try:
                    claim = json.loads(analysis).get("core_claim", "")
                except ValueError:
                    pass
            out.append(dict(sha=sha, path=path, title=title, added=added, opened=opened, analyzed=bool(analysis),
                            core_claim=claim, progress=progress or 0.0, pages=pages, folder=folder))
        return out

    def set_folder(self, shas: list[str], folder: int | None):
        with self._lock:
            self.db.executemany("UPDATE papers SET folder=? WHERE sha=?", [(folder, sha) for sha in shas])
            self.db.commit()

    # settings -------------------------------------------------------------
    def setting(self, key: str, default=None):
        r = self.db.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return json.loads(r[0]) if r else default

    def set_setting(self, key: str, value):
        with self._lock:
            self.db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?,?)", (key, json.dumps(value, ensure_ascii=False)))
            self.db.commit()

    # Semantic Scholar ids of library papers --------------------------------
    def s2_rows(self) -> list[dict]:
        rows = self.db.execute(
            "SELECT p.sha, p.title, p.folder, p.progress, p.opened, p.added, p.analysis_json IS NOT NULL, p.s2_id, p.s2_checked, p.s2_cites, "
            "(SELECT COUNT(*) FROM messages m WHERE m.sha=p.sha AND m.role='user') FROM papers p"
        ).fetchall()
        keys = ["sha", "title", "folder", "progress", "opened", "added", "analyzed", "s2_id", "s2_checked", "s2_cites", "questions"]
        return [dict(zip(keys, r)) for r in rows]

    def set_s2(self, sha: str, s2_id: str | None, cites: int | None = None):
        with self._lock:
            self.db.execute("UPDATE papers SET s2_id=?, s2_checked=?, s2_cites=? WHERE sha=?", (s2_id, time.time(), cites, sha))
            self.db.commit()

    # feed -----------------------------------------------------------------
    def feed_add(self, day: str, items: list[dict]):
        with self._lock:
            now = time.time()
            for rank, it in enumerate(items):
                self.db.execute(
                    "INSERT OR IGNORE INTO feed(paper_id, day, rank, state, data, created) VALUES(?,?,?,?,?,?)",
                    (it["paperId"], day, rank, "new", json.dumps(it, ensure_ascii=False), now),
                )
            self.db.commit()

    def feed_rows(self, states: tuple[str, ...]) -> list[dict]:
        q = f"SELECT paper_id, day, rank, state, data, acted FROM feed WHERE state IN ({','.join('?' * len(states))}) ORDER BY day DESC, rank ASC"
        out = []
        for pid, day, rank, state, data, acted in self.db.execute(q, states).fetchall():
            d = json.loads(data)
            d.update(day=day, rank=rank, state=state, acted=acted)
            out.append(d)
        return out

    def feed_ids(self) -> set[str]:
        return {r[0] for r in self.db.execute("SELECT paper_id FROM feed").fetchall()}

    def feed_set_state(self, pid: str, state: str):
        with self._lock:
            self.db.execute("UPDATE feed SET state=?, acted=? WHERE paper_id=?", (state, time.time(), pid))
            self.db.commit()

    def feed_patch(self, pid: str, extra: dict):
        with self._lock:
            r = self.db.execute("SELECT data FROM feed WHERE paper_id=?", (pid,)).fetchone()
            if r:
                d = json.loads(r[0])
                d.update(extra)
                self.db.execute("UPDATE feed SET data=? WHERE paper_id=?", (json.dumps(d, ensure_ascii=False), pid))
                self.db.commit()

    def feed_expire(self, before_day: str) -> int:
        """Papers nobody reacted to for a week leave the feed (they are not shown again)."""
        with self._lock:
            n = self.db.execute("UPDATE feed SET state='expired', acted=? WHERE state='new' AND day < ?", (time.time(), before_day)).rowcount
            self.db.commit()
            return n

    def feed_days(self) -> set[str]:
        return {r[0] for r in self.db.execute("SELECT DISTINCT day FROM feed").fetchall()}

    # folders --------------------------------------------------------------
    # Galpi's own folders for tidying the library. They never move or touch the PDF files.
    def folders(self) -> list[dict]:
        rows = self.db.execute("SELECT id, name, parent, created FROM folders ORDER BY name COLLATE NOCASE").fetchall()
        return [dict(id=r[0], name=r[1], parent=r[2], created=r[3]) for r in rows]

    def folder(self, fid: int) -> dict | None:
        r = self.db.execute("SELECT id, name, parent, created FROM folders WHERE id=?", (fid,)).fetchone()
        return dict(id=r[0], name=r[1], parent=r[2], created=r[3]) if r else None

    def find_folder(self, name: str, parent: int | None) -> int | None:
        r = self.db.execute(
            "SELECT id FROM folders WHERE name=? COLLATE NOCASE AND parent IS ?", (name, parent)
        ).fetchone()
        return r[0] if r else None

    def create_folder(self, name: str, parent: int | None) -> int:
        with self._lock:
            cur = self.db.execute("INSERT INTO folders(name, parent, created) VALUES(?,?,?)", (name, parent, time.time()))
            self.db.commit()
            return cur.lastrowid

    def update_folder(self, fid: int, name: str, parent: int | None):
        with self._lock:
            self.db.execute("UPDATE folders SET name=?, parent=? WHERE id=?", (name, parent, fid))
            self.db.commit()

    def delete_folder(self, fid: int):
        """Remove a folder; what was inside (papers and folders) moves up one level."""
        with self._lock:
            row = self.db.execute("SELECT parent FROM folders WHERE id=?", (fid,)).fetchone()
            if not row:
                return
            up = row[0]
            self.db.execute("UPDATE papers SET folder=? WHERE folder=?", (up, fid))
            self.db.execute("UPDATE folders SET parent=? WHERE parent=?", (up, fid))
            self.db.execute("DELETE FROM folders WHERE id=?", (fid,))
            self.db.commit()

    def delete_paper(self, sha: str):
        """Forget a paper: its map, summary, conversation and cached answers. The PDF file is not touched."""
        with self._lock:
            self.db.execute("DELETE FROM papers WHERE sha=?", (sha,))
            self.db.execute("DELETE FROM messages WHERE sha=?", (sha,))
            self.db.execute("DELETE FROM cache WHERE key LIKE ?", (f"%:{sha[:16]}:%",))
            self.db.execute("DELETE FROM settings WHERE key=?", (f"notes:{sha}",))
            self.db.commit()

    def recent(self, limit: int = 20) -> list[dict]:
        rows = self.db.execute(
            "SELECT sha, path, title, opened, analysis_json IS NOT NULL FROM papers ORDER BY opened DESC LIMIT ?", (limit,)
        ).fetchall()
        return [dict(sha=r[0], path=r[1], title=r[2], opened=r[3], analyzed=bool(r[4])) for r in rows]

    # chat ---------------------------------------------------------------
    def add_message(self, sha: str, role: str, content: str, meta: dict | None = None) -> int:
        with self._lock:
            cur = self.db.execute(
                "INSERT INTO messages(sha, created, role, content, meta) VALUES(?,?,?,?,?)",
                (sha, time.time(), role, content, json.dumps(meta or {}, ensure_ascii=False)),
            )
            self.db.commit()
            return cur.lastrowid

    def messages(self, sha: str, limit: int = 40) -> list[dict]:
        rows = self.db.execute(
            "SELECT id, created, role, content, meta FROM messages WHERE sha=? ORDER BY id DESC LIMIT ?", (sha, limit)
        ).fetchall()
        return [dict(id=r[0], created=r[1], role=r[2], content=r[3], meta=json.loads(r[4] or "{}")) for r in reversed(rows)]

    def clear_messages(self, sha: str):
        with self._lock:
            self.db.execute("DELETE FROM messages WHERE sha=?", (sha,))
            self.db.commit()

    # small results (explanations, translations, definitions) -------------
    def cache_get(self, key: str):
        row = self.db.execute("SELECT value FROM cache WHERE key=?", (key,)).fetchone()
        return json.loads(row[0]) if row else None

    def cache_put(self, key: str, value):
        with self._lock:
            self.db.execute(
                "INSERT OR REPLACE INTO cache(key, value, created) VALUES(?,?,?)",
                (key, json.dumps(value, ensure_ascii=False), time.time()),
            )
            self.db.commit()
