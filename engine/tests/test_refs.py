"""Citations: the number that is printed decides, and each one is found in its sentence's words."""
import pymupdf
import pytest

from galpi_engine import pdfmap
from galpi_engine.refs import find_citations

TEXT = [
    "Deep networks [2] are hard to train, as 2 earlier studies of them reported.",
    "Later work with 3 more layers [1, 3] removed the problem for good.",
    "A third line of work [4] took another way around the same problem.",
]
NAMES = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"]


@pytest.fixture
def paper(tmp_path):
    doc = pymupdf.open()
    p = doc.new_page()
    p.insert_text((72, 90), "1 Introduction", fontsize=14, fontname="hebo")
    for i, t in enumerate(TEXT):
        p.insert_text((72, 120 + 14 * i), t, fontsize=10)
    q = doc.new_page()
    q.insert_text((72, 90), "References", fontsize=14, fontname="hebo")
    for i, n in enumerate(NAMES):
        q.insert_text((72, 120 + 30 * i), f"[{i + 1}] A. {n}. The {n.lower()} paper about training networks. In CVPR, 201{i}.", fontsize=10)
    p = doc[0]
    # as in some real papers, every link lands on the first entry, whatever number it stands on
    for num in ("2", "1", "3", "4"):
        for r in p.search_for(f"[{num}") + p.search_for(f", {num}]"):
            inner = [w for w in p.search_for(num, clip=r)]
            for w in inner:
                p.insert_link({"kind": pymupdf.LINK_GOTO, "from": w, "page": 1, "to": pymupdf.Point(72, 112)})
    path = tmp_path / "cites.pdf"
    doc.save(path)
    return str(path)


def test_the_printed_number_wins_over_where_the_link_lands(paper):
    sentences = pdfmap.build_map(paper).sentences
    got = find_citations(paper, sentences)
    label = {r["n"]: r["label"] for r in got["refs"]}
    text = {s.id: s.text for s in sentences}
    seen = {text[m["sid"]][slice(*m["span"])]: [label[n] for n in m["refs"]] for m in got["markers"]}
    # and "2 earlier studies" is not taken for the citation [2]
    assert seen == {"[2]": ["2"], "[1, 3]": ["1", "3"], "[4]": ["4"]}, seen
