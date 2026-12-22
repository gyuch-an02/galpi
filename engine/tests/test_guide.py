"""The reading companion's cards, the prediction, and the reminder on coming back."""
from pathlib import Path

import pytest

from galpi_engine.brain import FakeBrain
from galpi_engine.guide import clean_guide
from galpi_engine.service import Service
from galpi_engine.store import Store

FIX = Path(__file__).parent / "fixtures" / "sample.pdf"


@pytest.fixture
def service(tmp_path):
    return Service(Store(tmp_path), FakeBrain(tmp_path / "work"))


def body_ids(service, sha):
    return [x.id for x in service._map(sha).sentences if x.kind == "body"]


def test_cards_that_do_not_fit_the_paper_are_dropped(service):
    sha = service.open_paper(str(FIX))["sha"]
    ids = body_ids(service, sha)
    card = lambda i, part="method", text="말": {"id": i, "part": part, "text": text}
    good = {"before": ids[1], "question": "q", "options": ["a", "b"], "answer": 1, "result": ids[3], "reveal": "r"}
    out = clean_guide(
        {"cards": [card(ids[4]), card(ids[0], "odd"), card(ids[4]), card("s9999"), card(ids[2], text=" "), card(ids[1])], "predict": good},
        service._map(sha),
    )
    # in reading order, one to a sentence, none on a missing sentence or on the prediction's
    assert [c["id"] for c in out["cards"]] == [ids[0], ids[4]]
    assert out["cards"][0]["part"] == "other"
    assert out["predict"]["answer"] == 1
    # a result before its prediction, or an answer that is not an option, gives no prediction
    for bad in ({"result": ids[0]}, {"answer": 5}, {"options": ["a"]}, {"reveal": ""}):
        assert clean_guide({"cards": [], "predict": {**good, **bad}}, service._map(sha))["predict"] is None


async def test_cards_are_made_once_and_come_with_the_paper(service):
    opened = service.open_paper(str(FIX))
    sha = opened["sha"]
    assert opened["guide"] is None and opened["lastRead"] is None
    made = await service.guide.make(sha)
    assert made["cards"]
    calls = []
    service.brain.json = lambda *a, **k: calls.append(a)
    assert await service.guide.make(sha) == made and not calls
    assert service.open_paper(str(FIX))["guide"] == made


async def test_recap_covers_only_what_was_read(service):
    sha = service.open_paper(str(FIX))["sha"]
    ids = body_ids(service, sha)
    seen = {}

    async def spy(system, prompt, schema, model, *a, **k):
        seen["prompt"] = prompt
        return {"story": "여기까지예요. [s0001]", "next": "다음"}

    service.brain.json = spy
    r = await service.guide.recap(sha, ids[2])
    assert r == {"story": "여기까지예요.", "next": "다음"}
    read = seen["prompt"].split("WHAT COMES RIGHT AFTER")[0]
    assert f"[{ids[2]}]" in read and f"[{ids[3]}]" not in read
    service.progress._add_time(sha, 30)
    assert service.open_paper(str(FIX))["lastRead"] > 0


def test_a_question_asked_from_a_card_is_kept(service):
    sha = service.open_paper(str(FIX))["sha"]
    i = body_ids(service, sha)[0]
    service.save_notes(sha, [{"id": "g1", "kind": "guide", "ids": [i], "text": "말", "thread": [{"q": "왜?", "a": "그래서요"}]}])
    assert service.notes(sha)[0]["kind"] == "guide"
