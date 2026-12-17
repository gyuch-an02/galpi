from pathlib import Path

from galpi_engine.pdfmap import build_map, numbered_text

FIX = Path(__file__).parent / "fixtures" / "sample.pdf"


def test_sections_and_title():
    pm = build_map(str(FIX))
    assert pm.title == "Context-dependent synthetic lethality maps across cancer cell lines"
    titles = [s.title for s in pm.sections]
    assert titles == [
        "Abstract",
        "1 Introduction",
        "2 Results",
        "2.1 A pooled screen of paralog pairs",
        "2.2 Context-specific synthetic lethal pairs",
        "2.3 Per-context estimates predict drug response",
        "3 Discussion",
    ]
    assert [s.level for s in pm.sections][1:] == [1, 1, 2, 2, 2, 1]


def test_sentences_follow_columns_and_mend_words():
    pm = build_map(str(FIX))
    texts = [s.text for s in pm.sentences]
    i = texts.index("We screened 1,042 cell lines with a pooled CRISPR library targeting 412 paralog pairs.")
    assert texts[i + 1].startswith("Across lineages, 37 pairs were lethal only when both paralogs were lost")
    assert any("two-dimensional culture" in t for t in texts)  # real hyphen kept
    assert any("lethal interaction in that lineage." in t for t in texts)  # soft hyphen mended across blocks
    assert any(t.startswith("These screens set the baseline of single-gene dependencies") for t in texts)


def test_rects_are_on_the_page():
    pm = build_map(str(FIX))
    for s in pm.sentences:
        assert s.rects, s.id
        for page, x0, y0, x1, y1 in s.rects:
            w, h = pm.pages[page]
            assert 0 <= x0 < x1 <= w + 1 and 0 <= y0 < y1 <= h + 1


def test_every_sentence_has_a_unique_id_and_section():
    pm = build_map(str(FIX))
    ids = [s.id for s in pm.sentences]
    assert len(ids) == len(set(ids))
    body = [s for s in pm.sentences if s.kind == "body"]
    assert all(s.section for s in body)


def test_numbered_text_for_the_model():
    pm = build_map(str(FIX))
    t = numbered_text(pm)
    assert "## [s" in t and "\n[s" in t
    assert "Jiwon Kim" not in t  # front matter is left out
