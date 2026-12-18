"""Finishing a paper: five questions that must all be answered right, then a bookmark with a note."""
from pathlib import Path

import pytest

from galpi_engine.brain import FakeBrain
from galpi_engine.finish import grade_of
from galpi_engine.service import Service
from galpi_engine.store import Store

FIX = Path(__file__).parent / "fixtures" / "sample.pdf"


@pytest.fixture
def service(tmp_path):
    return Service(Store(tmp_path), FakeBrain(tmp_path / "work"))


def test_grades_follow_time_and_questions():
    # a 40-minute paper: the ribbon takes 10 minutes or 2 questions, leather 20 minutes and 2,
    # gold 32 minutes and 5
    assert grade_of(3, 40, 0) == "paper"
    assert grade_of(10, 40, 0) == "ribbon"
    assert grade_of(2, 40, 2) == "ribbon"
    assert grade_of(25, 40, 1) == "ribbon"
    assert grade_of(25, 40, 2) == "leather"
    assert grade_of(31, 40, 9) == "leather"
    assert grade_of(32, 40, 5) == "gold"
    # a short paper still asks for some minutes
    assert grade_of(5, 4, 0) == "paper" and grade_of(6, 4, 0) == "ribbon"


async def test_all_five_right_then_a_bookmark(service):
    sha = service.open_paper(str(FIX))["sha"]
    first = await service.finish.quiz(sha)
    qs = first["questions"]
    assert len(qs) == 5 and all(len(q["options"]) == 4 for q in qs)
    assert all("answer" not in q and "explanation" not in q for q in qs)  # nothing given away
    assert first["rounds"] == 0 and not first["passed"]
    assert (await service.finish.quiz(sha))["questions"] == qs  # the same questions come back

    # the example quiz puts question i's answer at option i % 4: get 0, 2, 4 right and 1, 3 wrong
    r = service.finish.answer(sha, {"0": 0, "1": 0, "2": 2, "3": 0, "4": 0})
    assert [q["solved"] for q in r["questions"]] == [True, False, True, False, True]
    assert r["questions"][1]["tried"] == [0] and "answer" not in r["questions"][1]
    assert "evidence" in r["questions"][1]  # a wrong one points back into the paper
    assert r["questions"][0]["answer"] == 0 and r["questions"][0]["explanation"]
    assert r["rounds"] == 1 and not r["passed"]

    with pytest.raises(ValueError):
        service.finish.award(sha, "아직 안 끝났어요")

    # a solved question cannot be changed by a later pick; only the wrong ones count
    r = service.finish.answer(sha, {"0": 3, "1": 1, "3": 2})
    assert r["questions"][0]["solved"] and r["questions"][1]["solved"]
    assert r["questions"][3]["tried"] == [0, 2] and r["rounds"] == 2
    r = service.finish.answer(sha, {"3": 3})
    assert r["passed"] and r["rounds"] == 3

    b = service.finish.award(sha, "  어텐션만으로 충분하다는 것 \n")
    assert b["memo"] == "어텐션만으로 충분하다는 것" and b["grade"] in ("paper", "ribbon", "leather", "gold")
    assert b["rounds"] == 3 and b["title"]
    again = service.finish.award(sha, "다시 쓴 메모")
    assert again["memo"] == "다시 쓴 메모" and again["at"] == b["at"] and again["grade"] == b["grade"]

    state = service.finish.state(sha)
    assert state["bookmark"]["memo"] == "다시 쓴 메모" and state["quiz"]["passed"]
    assert state["effort"]["grade"] in ("paper", "ribbon", "leather", "gold")

    # the collection keeps the bookmark when the paper leaves the library
    service.store.delete_paper(sha)
    items = service.finish.bookmarks()
    assert len(items) == 1 and items[0]["sha"] == sha and items[0]["inLibrary"] is False


async def test_questions_asked_raise_the_grade(service):
    sha = service.open_paper(str(FIX))["sha"]
    assert service.finish.effort(sha)["asked"] == 0
    for q in ("핵심이 뭐야?", "방법은?"):
        [ev async for ev in service.chat(sha, q)]
    e = service.finish.effort(sha)
    assert e["asked"] == 2 and e["grade"] == "ribbon"
    assert e["next"]["grade"] == "leather" and e["next"]["asked"] == 0 and e["next"]["minutes"] > 0
