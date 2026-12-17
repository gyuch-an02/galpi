import asyncio
import json
from pathlib import Path

import pytest
from aiohttp.test_utils import TestClient, TestServer

from galpi_engine.brain import FakeBrain
from galpi_engine.server import make_app
from galpi_engine.service import Service, _clean_analysis
from galpi_engine.store import Store

FIX = Path(__file__).parent / "fixtures" / "sample.pdf"


@pytest.fixture
def service(tmp_path):
    return Service(Store(tmp_path), FakeBrain(tmp_path / "work"))


async def test_open_analyze_chat(service):
    opened = service.open_paper(str(FIX))
    sha = opened["sha"]
    assert opened["analysis"] is None
    a = await service.analyze(sha)
    ids = {s["id"] for s in opened["map"]["sentences"]}
    assert a["highlights"] and all(h["id"] in ids for h in a["highlights"])
    assert len(a["questions"]) == 3
    assert a["terms"] and all(t["rects"] for t in a["terms"])
    for t in a["terms"]:
        sent = next(s for s in opened["map"]["sentences"] if s["id"] == t["id"])
        assert all(r[0] in {q[0] for q in sent["rects"]} for r in t["rects"])
    events = [ev async for ev in service.chat(sha, "핵심이 뭐야?")]
    assert events[-1]["type"] == "done"
    assert events[-1]["cites"] and len(events[-1]["followups"]) == 3
    text = "".join(e["text"] for e in events if e["type"] == "delta")
    assert "<followups>" not in text and text.rstrip() == events[-1]["text"]
    # cached on second open
    again = service.open_paper(str(FIX))
    assert again["analysis"] == a and len(again["messages"]) == 2


def test_clean_analysis_drops_bad_ids(service):
    opened = service.open_paper(str(FIX))
    pm = service._map(opened["sha"])
    heading = pm.sections[0].id
    body = next(s.id for s in pm.sentences if s.kind == "body")
    raw = {
        "core_claim": "x",
        "summary": {"problem": "a", "method": "b", "findings": "c", "limits": "d"},
        "sections": [{"id": heading, "gist": "g", "summary": "s"}, {"id": "s9999", "gist": "g", "summary": "s"}],
        "questions": [{"question": "q", "answer_ids": [body, "s9999"]}],
        "highlights": [{"id": body, "facet": "result", "level": 1}, {"id": heading, "facet": "result", "level": 1},
                       {"id": "s9999", "facet": "method", "level": 2}, {"id": body, "facet": "method", "level": 2}],
        "terms": [{"term": "nonexistent words", "id": body, "definition": "d"}],
    }
    c = _clean_analysis(raw, pm)
    assert [h["id"] for h in c["highlights"]] == [body]
    assert c["questions"][0]["answer_ids"] == [body]
    assert len(c["sections"]) == 1 and c["terms"] == []


async def test_http_api_needs_token(service):
    app = make_app(service, "secret")
    async with TestClient(TestServer(app)) as client:
        assert (await client.get("/health")).status == 200
        assert (await client.get("/papers/recent")).status == 403
        h = {"X-Galpi-Token": "secret"}
        r = await client.post("/papers/open", json={"path": str(FIX)}, headers=h)
        assert r.status == 200
        sha = (await r.json())["sha"]
        r = await client.get(f"/papers/{sha}/file", headers=h)
        assert r.status == 200 and (await r.read())[:4] == b"%PDF"
        r = await client.post(f"/papers/{sha}/chat", json={"question": "요약해 줘"}, headers=h)
        body = (await r.read()).decode()
        events = [json.loads(line[6:]) for line in body.splitlines() if line.startswith("data: ")]
        assert events[-1]["type"] == "done"
        r = await client.post("/papers/open", json={"path": "/nope.pdf"}, headers=h)
        assert r.status == 404


def test_library_add_remove_relocate(service, tmp_path):
    res = service.add_papers([str(FIX), str(tmp_path / "missing.pdf")])
    assert len(res["added"]) == 1 and len(res["failed"]) == 1
    sha = res["added"][0]
    rows = service.library()
    assert rows[0]["sha"] == sha and rows[0]["exists"] and rows[0]["pages"] == 2 and rows[0]["progress"] == 0
    pm = service._map(sha)
    last = [s.id for s in pm.sentences if s.kind == "body"][-1]
    service.set_reading(sha, last)
    assert service.library()[0]["progress"] > 0.9
    moved = tmp_path / "moved.pdf"
    moved.write_bytes(FIX.read_bytes())
    assert service.relocate(sha, str(moved))["ok"] and service.paper_path(sha) == str(moved)
    with pytest.raises(ValueError):
        other = tmp_path / "other.pdf"
        other.write_bytes(b"%PDF-1.4 not the same")
        service.relocate(sha, str(other))
    service.store.add_message(sha, "user", "q")
    service.remove_paper(sha)
    assert service.library() == [] and service.store.messages(sha) == []


def test_folders(service, tmp_path):
    # a disk folder with a nested folder, an empty folder and a non-PDF file
    root = tmp_path / "Reading list"
    (root / "Methods").mkdir(parents=True)
    (root / "Empty").mkdir()
    (root / "notes.txt").write_text("x")
    (root / "a.pdf").write_bytes(FIX.read_bytes())
    other = (root / "Methods" / "b.pdf")
    other.write_bytes(FIX.read_bytes().replace(b"%%EOF", b"%%EOF\n% another copy"))
    res = service.add_papers([str(root)])
    assert res["folders"] == 2 and len(res["added"]) == 2 and not res["failed"]
    fs = {f["name"]: f for f in service.folders()}
    assert set(fs) == {"Reading list", "Methods"} and fs["Methods"]["parent"] == fs["Reading list"]["id"]
    by_sha = {p["sha"]: p for p in service.library()}
    assert sorted(p["folder"] for p in by_sha.values()) == sorted([fs["Reading list"]["id"], fs["Methods"]["id"]])
    # importing the same folder again reuses it
    assert service.add_papers([str(root)])["folders"] == 0 and len(service.folders()) == 2

    top = service.create_folder("  Top  ")["id"]
    with pytest.raises(ValueError):
        service.create_folder("top")
    with pytest.raises(ValueError):
        service.update_folder(fs["Reading list"]["id"], parent=fs["Methods"]["id"])  # into its own subfolder
    service.update_folder(fs["Reading list"]["id"], name="Reading", parent=top)
    assert service.store.folder(fs["Reading list"]["id"])["parent"] == top

    sha_a = [s for s, p in by_sha.items() if p["folder"] == fs["Reading list"]["id"]][0]
    service.move_papers([sha_a], None)
    assert {p["sha"]: p["folder"] for p in service.library()}[sha_a] is None
    service.move_papers([sha_a], fs["Methods"]["id"])

    # deleting a folder moves what was inside up one level and keeps the papers
    service.delete_folder(fs["Reading list"]["id"])
    assert service.store.folder(fs["Methods"]["id"])["parent"] == top
    assert all(p["folder"] == fs["Methods"]["id"] for p in service.library())
    assert len(service.library()) == 2
