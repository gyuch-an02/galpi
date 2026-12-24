import asyncio
import json
from pathlib import Path

import pytest
from aiohttp.test_utils import TestClient, TestServer

from galpi_engine.brain import FakeBrain
from galpi_engine.server import make_app
from galpi_engine.service import REFS_VERSION, Service, _clean_analysis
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


def test_citations_and_titles(service):
    from galpi_engine.scholar import _matches, title_candidates

    sha = service.open_paper(str(FIX))["sha"]
    res = asyncio.run(service.citations(sha))
    assert set(res) >= {"refs", "markers"}
    assert title_candidates("Nijman, S. M. Synthetic lethality: General principles, utility and detection using genetic screens in human cells. FEBS Lett. 585, 1–6 (2011).")[0].startswith("Synthetic lethality")
    assert title_candidates("Ashish Vaswani, Noam Shazeer, and Niki Parmar. Attention is all you need. In Advances in NeurIPS, 2017.")[0] == "Attention is all you need"
    assert title_candidates('K. He, X. Zhang, "Deep residual learning for image recognition," in CVPR, 2016.')[0] == "Deep residual learning for image recognition"
    assert _matches("Jianpeng Cheng. Long short- term memory-networks for machine reading. arXiv 2016", "Long Short-Term Memory-Networks for Machine Reading")
    assert not _matches("Jianpeng Cheng. Long short-term memory-networks for machine reading.", "Attention is all you need")


def test_resolve_and_add_ref(service, tmp_path, monkeypatch):
    """The lookup goes through the Scholar client; here it answers from a stand-in."""
    from galpi_engine.scholar import Scholar, simplify

    sha = service.open_paper(str(FIX))["sha"]
    fake_refs = {"refs": [{"n": 1, "label": "1", "text": "A. Author. A great paper about testing. J. Tests 1, 1 (2020).", "ids": {}}], "markers": []}
    service.store.cache_put(f"refs:{sha[:16]}:{REFS_VERSION}", fake_refs)
    sch = Scholar(service.store, tmp_path / "key.txt")
    calls = []

    async def fake_call(method, path, params=None, body=None):
        calls.append(path)
        if path == "/paper/search/match":
            return {"data": [{"paperId": "x", "title": "A Great Paper About Testing", "year": 2020, "externalIds": {"ArXiv": "2001.00001"}, "authors": [{"name": "A. Author"}]}]}
        return None

    async def fake_download(url, dest, title):
        dest.mkdir(parents=True, exist_ok=True)
        p = dest / "A Great Paper About Testing.pdf"
        p.write_bytes(FIX.read_bytes().replace(b"%%EOF", b"%%EOF\n% downloaded"))
        return p

    monkeypatch.setattr(sch, "_call", fake_call)
    monkeypatch.setattr(sch, "download_pdf", fake_download)
    service.scholar = sch
    service.papers_dir = tmp_path / "papers"
    out = asyncio.run(service.resolve_refs(sha, [1]))["refs"][0]
    assert out["paper"]["title"] == "A Great Paper About Testing" and out["paper"]["pdf"] == "https://arxiv.org/pdf/2001.00001"
    asyncio.run(service.resolve_refs(sha, [1]))
    assert calls.count("/paper/search/match") == 1  # the second lookup came from the cache
    added = asyncio.run(service.add_ref(sha, 1))
    assert not added["already"] and Path(added["path"]).exists()
    assert len(service.library()) == 2
    text = asyncio.run(service.cite_explain(sha, [1], None))["text"]
    assert text


def test_feed_builds_carries_over_and_expires(service, tmp_path, monkeypatch):
    """Ten picks a day; papers left alone stay for a week and then leave; dismissed ones become negatives."""
    import datetime as dt

    from galpi_engine import feed as feedmod
    from galpi_engine.scholar import Scholar

    sha = service.open_paper(str(FIX))["sha"]
    sch = Scholar(service.store, tmp_path / "key.txt")
    service.scholar = sch
    service.papers_dir = tmp_path / "papers"
    seen_negatives = []
    counter = {"n": 0}

    def paper(i, title=None):
        return {"paperId": f"P{i}", "title": title or f"A new study number {i} on synthetic lethality", "year": 2026,
                "publicationDate": dt.date.today().isoformat(), "abstract": f"We show result {i}.", "authors": [{"name": "Kim"}],
                "externalIds": {"ArXiv": f"2612.{i:05d}"}}

    async def find_title(title):
        return {"paperId": "LIB1", "title": title}

    async def recommend(pos, neg, limit=40):
        seen_negatives.append(list(neg))
        counter["n"] += 1
        base = counter["n"] * 100
        return [paper(base + i) for i in range(25)]

    async def search_recent(q, since, limit=15):
        return [paper(900 + i, f"Keyword paper {i} about {q}") for i in range(5)]

    async def citing(pid, limit=40):
        return [dict(paper(800), _influential=True)]

    for name, fn in (("find_title", find_title), ("recommend", recommend), ("search_recent", search_recent), ("citing", citing)):
        monkeypatch.setattr(sch, name, fn)
    service.feed.set_keywords(["CRISPR screen", "crispr screen", " "])
    assert service.feed.keywords() == ["CRISPR screen"]

    day = [dt.date(2026, 12, 10)]
    monkeypatch.setattr(feedmod, "today", lambda: day[0])
    assert asyncio.run(service.feed.build()) == 10
    v = service.feed.view()
    assert len(v["items"]) == 10 and v["profile"] and all(i["hook"] and i["reason"] for i in v["items"])

    # react to two, leave the rest; the next day adds ten more on top of the eight left
    first = v["items"]
    asyncio.run(service.feed_action(first[0]["paperId"], "dismiss"))
    asyncio.run(service.feed_action(first[1]["paperId"], "later"))
    day[0] = dt.date(2026, 12, 11)
    assert asyncio.run(service.feed.build()) == 10
    assert first[0]["paperId"] in seen_negatives[-1]
    v = service.feed.view()
    new = [i for i in v["items"] if i["state"] == "new"]
    assert len(new) == 18 and {i["day"] for i in new} == {"2026-12-10", "2026-12-11"}
    assert [i["paperId"] for i in v["later"]] == [first[1]["paperId"]]
    # nothing is recommended twice
    ids = [i["paperId"] for i in new]
    assert len(ids) == len(set(ids))

    # a week later the untouched papers from the 10th are gone, the 'later' one stays
    day[0] = dt.date(2026, 12, 17)
    v = service.feed.view()
    assert all(i["day"] >= "2026-12-11" for i in v["items"] if i["state"] == "new")
    assert len(v["later"]) == 1

    # adding a feed paper downloads it into the library
    async def fake_download(url, dest, title):
        dest.mkdir(parents=True, exist_ok=True)
        p = dest / "feed paper.pdf"
        p.write_bytes(FIX.read_bytes().replace(b"%%EOF", b"%%EOF\n% from the feed"))
        return p

    monkeypatch.setattr(sch, "download_pdf", fake_download)
    res = asyncio.run(service.feed_action(v["later"][0]["paperId"], "add"))
    assert not res["already"] and len(service.library()) == 2
    assert sha in {p["sha"] for p in service.library()}


def test_arxiv_figure_parser_skips_tables_and_panel_captions():
    from galpi_engine.figures import _ArxivFigures

    html = """
    <figure class="ltx_figure"><img src="2406.1v3/a.png"><figcaption>Figure 1: Overview.</figcaption></figure>
    <figure class="ltx_table"><img src="2406.1v3/t.png"><figcaption>Table 1: Scores.</figcaption></figure>
    <figure class="ltx_figure">
      <figure class="ltx_figure ltx_figure_panel"><img src="2406.1v3/b1.png"><figcaption>(a) left</figcaption></figure>
      <figure class="ltx_figure ltx_figure_panel"><img src="2406.1v3/b2.png"><figcaption>(b) right</figcaption></figure>
      <figcaption>Figure 2: Two panels.</figcaption>
    </figure>"""
    p = _ArxivFigures()
    p.feed(html)
    assert [f["imgs"] for f in p.figs] == [["2406.1v3/a.png"], ["2406.1v3/b1.png", "2406.1v3/b2.png"]]
    assert [" ".join(f["caption"].split()) for f in p.figs] == ["Figure 1: Overview.", "Figure 2: Two panels."]


def test_reading_goal_streak_levels_and_recall(service, monkeypatch):
    import datetime as dt

    from galpi_engine import progress as pg

    sha = service.open_paper(str(FIX))["sha"]
    asyncio.run(service.analyze(sha))
    clock = [1_000_000.0]
    day = [dt.date(2026, 12, 14)]  # a Monday
    monkeypatch.setattr(pg.time, "time", lambda: clock[0])
    monkeypatch.setattr(pg, "today", lambda: day[0])
    P = service.progress
    secs = [x for x in P._sections(sha) if len(x["ids"]) >= 2]
    assert secs, "the fixture has readable sections"
    pick = P.pick()
    assert pick and pick["sha"] == sha and pick["minutes"] >= 1

    def read_section(x):
        out = {"completed": [], "goalJustMet": False}
        for sid in x["ids"]:
            for _ in range(int(x["need"] // (30 * len(x["ids"]))) + 2):
                clock[0] += 30
                ev = service.set_reading(sha, sid, heartbeat=True)
                out["completed"] += ev["completed"]
                out["goalJustMet"] = out["goalJustMet"] or ev["goalJustMet"]
        return out

    # jumping through a section without spending time in it does not count
    clock[0] += 5
    service.set_reading(sha, secs[0]["ids"][-1])
    assert P.summary()["value"] == 0
    ev = read_section(secs[0])
    assert secs[0]["id"] in ev["completed"] and ev["goalJustMet"]
    s = P.summary()
    assert s["streak"]["count"] == 1 and s["streak"]["todayMet"] and s["calendar"][-1]["state"] == "met"

    # Tuesday missed: the freeze keeps the streak; Wednesday met again
    day[0] = dt.date(2026, 12, 16)
    clock[0] += 2 * 86400
    assert P.summary()["streak"]["count"] == 1
    assert P._day(dt.date(2026, 12, 15)) == "freeze"
    P.set_skimmed(sha, True)
    P.set_goal("skim", 1, False)
    assert P.summary()["streak"]["count"] == 2

    # levels and recall
    lib = {r["sha"]: r for r in service.library()}
    assert lib[sha]["level"] >= 1 and lib[sha]["skimDone"]
    service.progress.on_quiz(sha, secs[0]["id"], True)
    assert {r["sha"]: r for r in service.library()}[sha]["level"] >= 2
    day[0] = dt.date(2026, 12, 19)
    due = P.reviews_due()
    assert due and due[0]["question"] and due[0]["answer"]
    r = P.review_answer(due[0]["sha"], due[0]["qi"], "good")
    assert r["due"] == "2026-12-29"
    quiz = asyncio.run(service.quiz(sha, secs[0]["id"]))
    assert len(quiz["options"]) == 4 and 0 <= quiz["answer"] < 4
    assert P.summary()["week"]["quizzes"] == 1


def test_signin_waits_without_a_console_and_finishes(tmp_path):
    """The sign-in runs without a console and ends when Claude Code ends. The address Claude Code
    prints is not offered: it leads to a page that shows a code to paste, which Galpi never takes."""
    import sys
    import time

    from galpi_engine.brain import SignIn

    cli = tmp_path / "claude"
    cli.write_text(
        "#!" + sys.executable + "\n"
        "import sys, time\n"
        "print('Opening browser to sign in…', flush=True)\n"
        "print(\"If the browser didn't open, visit:\", flush=True)\n"
        "print('https://claude.ai/oauth/authorize?code=true&client_id=x', flush=True)\n"
        "print('Paste code here if prompted > ', end='', flush=True)\n"
        "time.sleep(1.2)\n"
    )
    cli.chmod(0o755)
    s = SignIn()
    assert s.state() == {"state": "idle"}
    s.start(str(cli))
    time.sleep(0.3)
    assert s.state() == {"state": "waiting", "console": False}
    time.sleep(1.5)
    assert s.state()["state"] == "done"
    s.start(str(cli))
    s.cancel()
    assert s.state() == {"state": "idle"}


def test_whole_paper_translation(service):
    """The whole paper is translated in the background and read back from the cache."""
    svc = service
    sha = svc.open_paper(str(FIX))["sha"]

    async def go():
        first = svc.translate_all(sha)
        assert first["state"] == "running" and first["total"] > 0
        for _ in range(100):
            st = svc.translations(sha)
            if st["state"] != "running":
                break
            await asyncio.sleep(0.05)
        return svc.translations(sha)

    st = asyncio.run(go())
    assert st["state"] == "done"
    assert st["done"] == st["total"] and len(st["items"]) == st["total"]


def test_figures_in_the_open_paper(service):
    """Figures are found with their boxes, and explained with the sentences that cite them."""
    from galpi_engine.pdfmap import PaperMap, Sentence
    from galpi_engine.service import _figure_mentions

    sha = service.open_paper(str(FIX))["sha"]
    figs = asyncio.run(service.paper_figures(sha))["figures"]
    assert isinstance(figs, list)
    for f in figs:
        assert f["page"] >= 0 and len(f["rect"]) == 4 and f["caption"]
    pm = PaperMap("x", "t", [[600, 800]], [
        Sentence("s0001", 0, "As shown in Fig. 2b, the score rises.", "body", None),
        Sentence("s0002", 0, "See Supplementary Fig. 2 for details.", "body", None),
        Sentence("s0003", 0, "Figure 12 shows something else.", "body", None),
        Sentence("s0004", 0, "(Figs. 2 and 3)", "body", None),
    ], [])
    assert [x.id for x in _figure_mentions(pm, "2")] == ["s0001", "s0004"]
    if figs:
        out = asyncio.run(service.explain_figure(sha, figs[0]["n"]))
        assert out["what"] and out["finding"] and isinstance(out["mentions"], list)


def test_section_explanation_is_made_once(service):
    """A section is explained with sentence IDs from that section, and asked once even when asked twice at once."""
    opened = service.open_paper(str(FIX))
    sha = opened["sha"]
    pm = service._map(sha)
    sec = next(s for s in pm.sections if sum(1 for x in pm.sentences if x.section == s.id and x.kind == "body") >= 2)
    calls = []
    real = service.brain.json

    async def counting(*a, **k):
        calls.append(1)
        return await real(*a, **k)

    service.brain.json = counting

    async def go():
        return await asyncio.gather(service.explain_section(sha, sec.id), service.explain_section(sha, sec.id))

    a, b = asyncio.run(go())
    assert a == b and a["role"] and a["points"]
    ids = {x.id for x in pm.sentences if x.section == sec.id}
    assert all(i in ids for p in a["points"] for i in p["ids"])
    assert len(calls) == 1
    again = asyncio.run(service.explain_section(sha, sec.id))
    assert again == a and len(calls) == 1


async def test_phone_pairing_and_limits(service, tmp_path, monkeypatch):
    """A phone pairs once with a one-time code, then uses its own token for what a phone may do."""
    from galpi_engine import server as srv
    from galpi_engine.remote import Remote

    # requests that carry X-Test-Remote come in on the phone listener, from a Tailscale address
    monkeypatch.setattr(srv, "is_remote", lambda request: "X-Test-Remote" in request.headers)
    monkeypatch.setattr(srv, "on_tailnet", lambda ip: True)
    remote = Remote(tmp_path, find_ip=lambda: "100.101.102.103")
    app = make_app(service, "secret", remote)
    local = {"X-Galpi-Token": "secret"}
    async with TestClient(TestServer(app)) as client:
        sha = (await (await client.post("/papers/open", json={"path": str(FIX)}, headers=local)).json())["sha"]
        # setting up happens on the PC only
        st = await (await client.put("/remote", json={"enabled": True}, headers=local)).json()
        assert st["enabled"] and st["address"] == "100.101.102.103" and st["error"] is None
        code = (await (await client.post("/remote/code", headers=local)).json())["code"]["code"]
        phone = {"X-Test-Remote": "1"}
        assert (await client.post("/pair", json={"code": "wrong", "name": "Pixel"}, headers=phone)).status == 403
        r = await client.post("/pair", json={"code": code, "name": "Pixel"}, headers=phone)
        assert r.status == 200
        token = (await r.json())["token"]
        assert (await client.post("/pair", json={"code": code, "name": "again"}, headers=phone)).status == 403
        assert "hash" not in (await (await client.get("/remote", headers=local)).json())["devices"][0]
        # the phone's own token works; the PC's token does not, and nothing works without one
        me = {**phone, "X-Galpi-Token": token}
        assert (await client.get("/library", headers=me)).status == 200
        assert (await client.get("/library", headers={**phone, "X-Galpi-Token": "secret"})).status == 403
        assert (await client.get("/library", headers=phone)).status == 403
        r = await client.post(f"/papers/{sha}/open", headers=me)
        assert r.status == 200 and (await r.json())["sha"] == sha
        r = await client.get(f"/papers/{sha}/file", headers=me)
        assert r.status == 200 and (await r.read())[:4] == b"%PDF"
        # what a phone may not do
        for method, path in (("POST", "/auth/login"), ("POST", "/auth/logout"), ("GET", "/debug/log"), ("PUT", "/settings/s2key"),
                             ("PUT", "/remote"), ("POST", "/papers/open"), ("POST", "/library/add"), ("PUT", f"/library/{sha}/path")):
            r = await client.request(method, path, json={}, headers=me)
            assert r.status == 403 and (await r.json())["kind"] == "denied", path
        # from outside Tailscale, nothing
        monkeypatch.setattr(srv, "on_tailnet", lambda ip: False)
        assert (await client.get("/library", headers=me)).status == 403
        monkeypatch.setattr(srv, "on_tailnet", lambda ip: True)
        # the PC can cut the phone off
        dev = (await (await client.get("/remote", headers=local)).json())["devices"][0]["id"]
        await client.delete(f"/remote/devices/{dev}", headers=local)
        r = await client.get("/library", headers=me)
        assert r.status == 403 and (await r.json())["kind"] == "unpaired"
        # pairing on the PC's own address is not a thing
        assert (await client.post("/pair", json={"code": code}, headers=local)).status == 404


def _objects_pdf(path):
    """A page with a ruled table under its caption and a numbered equation between two paragraphs."""
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    body = (
        "This paragraph is running text of the paper, set across the whole width of the column so that it reads "
        "like the body of an article, with enough words on every line to count as prose for the finder."
    )
    y = page.insert_textbox(pymupdf.Rect(72, 72, 540, 160), body, fontsize=10, fontname="tiro")
    page.insert_text((72, 170), "Table 1: Accuracy of the methods on the test set.", fontsize=9, fontname="tiro")
    page.draw_line((72, 178), (540, 178))
    page.insert_text((80, 192), "Method        Acc.    F1", fontsize=9, fontname="tiro")
    page.draw_line((72, 197), (540, 197))
    page.insert_text((80, 211), "Ours          91.2    0.88", fontsize=9, fontname="tiro")
    page.insert_text((80, 225), "Baseline      85.0    0.80", fontsize=9, fontname="tiro")
    page.draw_line((72, 231), (540, 231))
    page.insert_textbox(pymupdf.Rect(72, 260, 540, 330), body, fontsize=10, fontname="tiro")
    page.insert_text((220, 350), "y = W x + b", fontsize=11, fontname="tiit")
    page.insert_text((520, 350), "(1)", fontsize=10, fontname="tiro")
    page.insert_textbox(pymupdf.Rect(72, 370, 540, 440), "where W is the weight matrix and b is the bias. " + body, fontsize=10, fontname="tiro")
    doc.save(path)
    doc.close()
    assert y >= 0


def test_tables_and_equations_are_found_and_explained(service, tmp_path):
    from galpi_engine import objects
    from galpi_engine.pdfmap import PaperMap, Sentence
    from galpi_engine.service import EQUATION_REF, TABLE_REF, _mentions

    pdf = tmp_path / "objects.pdf"
    _objects_pdf(pdf)
    found = objects.locate(str(pdf))
    assert [t["n"] for t in found["tables"]] == ["1"]
    t = found["tables"][0]
    assert t["caption"].startswith("Table 1") and t["rect"][1] < 165 and 228 < t["rect"][3] < 250, t["rect"]
    assert [e["n"] for e in found["equations"]] == ["1"]
    e = found["equations"][0]
    assert e["rect"][0] < 222 and e["rect"][2] >= 530 and e["rect"][1] > 330 and e["rect"][3] < 362, e["rect"]

    pm = PaperMap("x", "t", [[600, 800]], [
        Sentence("s0001", 0, "As Table 1 shows, ours wins.", "body", None),
        Sentence("s0002", 0, "Table 12 is elsewhere.", "body", None),
        Sentence("s0003", 0, "Plugging Eq. (1) into the loss gives Equation 2.", "body", None),
        Sentence("s0004", 0, "See Supplementary Table 1.", "body", None),
    ], [])
    assert [x.id for x in _mentions(pm, TABLE_REF, "1")] == ["s0001"]
    assert [x.id for x in _mentions(pm, EQUATION_REF, "1")] == ["s0003"]
    assert [x.id for x in _mentions(pm, EQUATION_REF, "2")] == ["s0003"]

    sha = service.add_papers([str(pdf)])["added"][0]
    got = asyncio.run(service.paper_figures(sha))
    assert [x["n"] for x in got["tables"]] == ["1"] and [x["n"] for x in got["equations"]] == ["1"]
    # the sentence around it is cut into words and the equation, without the equation's own letters
    assert any(["eq", "1"] in parts for parts in got["math"].values())
    for parts in got["math"].values():
        assert not any("W x + b" in v or "Baseline" in v for _, v in parts), parts
    tab = asyncio.run(service.explain_table(sha, "1"))
    assert tab["what"] and tab["finding"] and isinstance(tab["mentions"], list)
    eq = asyncio.run(service.explain_equation(sha, "1"))
    assert eq["what"] and eq["symbols"] and all(s["symbol"] and s["meaning"] for s in eq["symbols"])
    assert eq["around"], "the sentences around the equation go with it"
    with pytest.raises(KeyError):
        asyncio.run(service.explain_equation(sha, "9"))


def test_related_papers_are_grouped_ranked_and_added(service, tmp_path, monkeypatch):
    """Related papers come from a stand-in Semantic Scholar: grouped, ranked, kept, and addable to the library."""
    from galpi_engine.scholar import Scholar

    sha = service.open_paper(str(FIX))["sha"]
    title = service._map(sha).title
    sch = Scholar(service.store, tmp_path / "key.txt")
    calls = []

    def rec(pid, title, year=2020, cites=10, influential=False, pdf=True):
        return {
            "paperId": pid, "title": title, "year": year, "citationCount": cites, "_influential": influential,
            "externalIds": {"ArXiv": "2001.0000" + pid[-1]} if pdf else {}, "authors": [{"name": "A. Writer"}],
        }

    async def fake_call(method, path, params=None, body=None):
        calls.append(path)
        if path.startswith("/paper/search/match"):
            return {"data": [{"paperId": "me", "title": title, "year": 2021, "citationCount": 50}]}
        if path == "/paper/me":
            return {"paperId": "me", "title": title, "year": 2021, "citationCount": 50}
        if path.endswith("/references"):
            return {"data": [
                {"isInfluential": False, "citedPaper": rec("r1", "A widely cited older method paper", 2015, 5000)},
                {"isInfluential": True, "citedPaper": rec("r2", "The method this paper builds on", 2018, 300)},
                {"isInfluential": False, "citedPaper": {"paperId": "r3", "title": title}},
            ]}
        if path.endswith("/citations"):
            return {"data": [
                {"isInfluential": False, "citingPaper": rec("c1", "A barely read follow-up", 2025, 0)},
                {"isInfluential": False, "citingPaper": rec("c2", "A well read follow-up study", 2023, 400)},
                {"isInfluential": True, "citingPaper": rec("c3", "We extend the method to larger data and many more settings than before", 2024, 3)},
            ]}
        if "forpaper" in path:
            return {"recommendedPapers": [rec("s1", "A similar recent paper", 2025, 2), rec("r1", "A widely cited older method paper", 2015, 5000)]}
        if path == "/paper/batch":
            return [{"paperId": i, "tldr": {"text": f"summary of {i}"}} for i in body["ids"]]
        return None

    async def fake_download(url, dest, title):
        dest.mkdir(parents=True, exist_ok=True)
        p = dest / "related.pdf"
        p.write_bytes(FIX.read_bytes().replace(b"%%EOF", b"%%EOF\n% related"))
        return p

    monkeypatch.setattr(sch, "_call", fake_call)
    monkeypatch.setattr(sch, "download_pdf", fake_download)
    service.scholar = sch
    service.papers_dir = tmp_path / "papers"
    out = asyncio.run(service.related(sha))
    assert out["found"]
    groups = {g["kind"]: g["papers"] for g in out["groups"]}
    assert [p["paperId"] for p in groups["background"]] == ["r2", "r1"]  # influential first; the paper itself left out
    assert groups["background"][0]["strong"] and not groups["background"][1]["strong"]
    assert [p["paperId"] for p in groups["followup"]][0] == "c2"  # the well-read one leads
    assert "c3" not in [p["paperId"] for p in groups["followup"]]  # a sentence posing as a title is dropped
    assert [p["paperId"] for p in groups["similar"]] == ["s1"]  # already listed as background
    assert groups["similar"][0]["tldr"] == "summary of s1" and groups["similar"][0]["inLibrary"] is None
    n = len(calls)
    again = asyncio.run(service.related(sha))
    assert len(calls) == n and again["groups"] == out["groups"]  # kept, not asked again
    added = asyncio.run(service.add_related(sha, "s1"))
    assert not added["already"] and Path(added["path"]).exists()
    after = asyncio.run(service.related(sha))
    assert next(p for g in after["groups"] for p in g["papers"] if p["paperId"] == "s1")["inLibrary"] == added["sha"]
    with pytest.raises(ValueError):
        asyncio.run(service.add_related(sha, "nope"))


def test_notes_keep_their_questions_and_answer_apart_from_the_chat(service):
    """A note on the page keeps its explanation and its questions; asking in it leaves the side chat alone."""
    sha = service.open_paper(str(FIX))["sha"]
    ids = [s.id for s in service._map(sha).sentences if s.kind == "body"][:2]
    assert service.notes(sha) == []
    out = asyncio.run(service.note_ask(sha, ids, "쉽게 풀어 쓴 설명", [], "이 문장이 무슨 뜻이야?"))
    assert out["text"] and isinstance(out["cites"], list)
    assert service.store.messages(sha) == []  # nothing went into the chat
    notes = [
        {"id": "a", "kind": "explain", "ids": ids + ["nope"], "text": "풀어 쓴 설명", "thread": [{"q": "왜?", "a": out["text"]}, {"q": "  "}], "at": 1},
        {"id": "b", "kind": "translate", "ids": ids[:1], "items": [{"id": ids[0], "ko": "번역"}], "thread": [], "at": 2},
        {"id": "c", "kind": "explain", "ids": ["nope"], "text": "x"},  # no sentence of this paper: dropped
        {"id": "d", "kind": "shout", "ids": ids},  # not a note kind: dropped
    ]
    assert service.save_notes(sha, notes)["saved"] == 2
    kept = service.notes(sha)
    assert [n["id"] for n in kept] == ["a", "b"]
    assert kept[0]["ids"] == ids and [t["q"] for t in kept[0]["thread"]] == ["왜?"]
    assert kept[1]["items"][0]["ko"] == "번역"
    with pytest.raises(ValueError):
        asyncio.run(service.note_ask(sha, ids, "", [], "   "))
    service.store.delete_paper(sha)
    assert service.notes(sha) == []


def test_questions_about_a_table_or_equation_are_answered_and_kept(service, tmp_path):
    pdf = tmp_path / "objects.pdf"
    _objects_pdf(pdf)
    sha = service.add_papers([str(pdf)])["added"][0]
    for kind in ("table", "equation"):
        out = asyncio.run(service.object_ask(sha, kind, "1", [], "이 값은 어떻게 읽어?"))
        assert out["text"] and "1장" in out["text"]  # Claude was shown the picture again
    with pytest.raises(KeyError):
        asyncio.run(service.object_ask(sha, "table", "7", [], "?"))
    with pytest.raises(ValueError):
        asyncio.run(service.object_ask(sha, "poster", "1", [], "?"))
    notes = [
        {"id": "t1", "kind": "table", "n": "1", "ids": [], "thread": [{"q": "왜?", "a": "이래서"}], "at": 1},
        {"id": "e1", "kind": "equation", "n": "1", "thread": [], "at": 2},  # nothing asked yet: not kept
        {"id": "x", "kind": "figure", "thread": [{"q": "a", "a": "b"}]},  # no number: dropped
    ]
    assert service.save_notes(sha, notes)["saved"] == 1
    assert service.notes(sha)[0]["n"] == "1" and service.notes(sha)[0]["kind"] == "table"
