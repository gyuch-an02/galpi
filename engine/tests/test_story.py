"""The feed's story cards."""
import asyncio

from galpi_engine.brain import FakeBrain
from galpi_engine.feed import clean_story, today
from galpi_engine.service import Service
from galpi_engine.store import Store

CARD = {"head": "말", "text": "글"}


def test_a_story_keeps_only_cards_that_say_something():
    raw = {"cover": " 정말  그럴까요? ", "problem": {"head": "", "text": "x"}, "approach": CARD, "finding": CARD, "approach_figure": 1, "finding_figure": 1}
    s = clean_story(raw, 2)
    assert s["cover"] == "정말 그럴까요?"
    assert [c["kind"] for c in s["cards"]] == ["approach", "finding"]
    assert s["cards"][0]["figure"] == 1 and "figure" not in s["cards"][1]  # one figure, one card
    assert "figure" not in clean_story(raw, 1)["cards"][0]  # a figure that is not there
    # a cover whose question is never answered is not shown
    assert clean_story({**raw, "finding": {"head": "", "text": ""}}, 2) is None
    assert clean_story({}, 0) is None


async def test_papers_in_the_feed_are_told_once(tmp_path, monkeypatch):
    s = Service(Store(tmp_path), FakeBrain(tmp_path / "work"))

    async def figs(pid):
        return [{"file": "a", "caption": "구조"}, {"file": "b", "caption": "결과"}]

    monkeypatch.setattr(s, "feed_figures", figs)
    base = {"title": "T", "hook": "h"}
    s.store.feed_add(today().isoformat(), [{**base, "paperId": "a", "abstract": "x " * 300}, {**base, "paperId": "b", "abstract": "짧음"}])
    assert s.feed.maybe_tell() and not s.feed.maybe_tell()
    assert s.feed.view()["telling"]
    await s.feed._tell_task
    rows = {r["paperId"]: r for r in s.feed.view()["items"]}
    assert rows["a"]["story"]["cards"][1]["figure"] == 0 and "story" not in rows["b"]
    assert not s.feed.maybe_tell() and not s.feed.view()["telling"]


async def test_a_failure_waits_before_trying_again(tmp_path):
    s = Service(Store(tmp_path), FakeBrain(tmp_path / "work"))

    async def broken(*a, **k):
        raise RuntimeError("no")

    s.brain.json = broken
    s.store.feed_add(today().isoformat(), [{"title": "T", "paperId": "a", "abstract": "x " * 300, "figures": []}])
    assert s.feed.maybe_tell()
    await s.feed._tell_task
    assert not s.feed.maybe_tell()
