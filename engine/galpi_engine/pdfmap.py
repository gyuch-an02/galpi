"""Sentence map: every sentence of a PDF with an ID, its text, and its rectangles on the page.

The language model only ever refers to sentences by ID, so highlights and citations
land exactly on the original page without the model rewriting any text.
"""
from __future__ import annotations

import hashlib
import re
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from dataclasses import dataclass, field, asdict

import pymupdf

# ---------------------------------------------------------------- data


@dataclass
class Word:
    text: str
    page: int
    rect: tuple[float, float, float, float]
    size: float
    bold: bool
    line_key: tuple[int, int, int]  # page, block, line


@dataclass
class Line:
    words: list[Word]
    forced: bool = False  # starts or continues a title from the PDF's outline

    @property
    def text(self) -> str:
        return " ".join(w.text for w in self.words)

    @property
    def size(self) -> float:
        sizes = sorted(w.size for w in self.words)
        return sizes[len(sizes) // 2]

    @property
    def bold_ratio(self) -> float:
        n = sum(len(w.text) for w in self.words) or 1
        return sum(len(w.text) for w in self.words if w.bold) / n

    @property
    def bbox(self):
        return _union([w.rect for w in self.words])


@dataclass
class Block:
    page: int
    bbox: tuple[float, float, float, float]
    lines: list[Line]
    kind: str = "body"  # body | heading | title | front | caption | furniture | reference
    level: int = 0
    forced: bool = False  # a heading the PDF's own outline names

    @property
    def words(self) -> list[Word]:
        return [w for ln in self.lines for w in ln.words]

    @property
    def text(self) -> str:
        return " ".join(ln.text for ln in self.lines)


@dataclass
class Sentence:
    id: str
    page: int
    text: str
    kind: str
    section: str | None
    rects: list[list[float]] = field(default_factory=list)  # [page, x0, y0, x1, y1]


@dataclass
class Section:
    id: str  # the heading sentence id
    title: str
    level: int
    page: int
    number: str | None = None


@dataclass
class PaperMap:
    sha256: str
    title: str
    pages: list[list[float]]  # [width, height] per page, in PDF points
    sentences: list[Sentence]
    sections: list[Section]

    def to_dict(self) -> dict:
        return asdict(self)


# ---------------------------------------------------------------- helpers

ABBREV = {
    "e.g.", "i.e.", "et", "al.", "fig.", "figs.", "eq.", "eqs.", "sec.", "secs.", "ref.", "refs.",
    "vs.", "cf.", "approx.", "resp.", "no.", "nos.", "dr.", "mr.", "ms.", "prof.", "st.", "inc.",
    "ltd.", "tab.", "etc.", "ca.", "viz.", "pp.", "vol.", "ch.", "app.", "suppl.", "max.", "min.",
    "e.g.,", "i.e.,",
}
SECTION_NAMES = re.compile(
    r"^(abstract|introduction|background|related works?|prior work|methods?|materials and methods|"
    r"results?|results and discussion|discussion|conclusions?|limitations|references|bibliography|"
    r"acknowledg(e)?ments?|appendix|appendices|supplementary( material| information)?|experiments?|"
    r"approach|method|model|evaluation|data availability|code availability|preliminaries|"
    r"problem (formulation|setup|statement)|setup|analysis|future work|broader impact)\b",
    re.I,
)
NUMBERED = re.compile(r"^((?:\d+)(?:\.\d+){0,3}|[A-Z](?:\.\d+){1,3}|[A-Z]|[IVX]+)\.?\s+[A-Za-z]")
CAPTION = re.compile(r"^(fig(ure)?|table|tab|algorithm|listing)\.?\s*[A-Z]?\d+[a-z]?\s*[\.:|]", re.I)
END = re.compile(r"[.!?][\"'”’)\]]*$")
BOLD_FONT = re.compile(r"(bold|black|heavy|semibold|demi|medi|cmbx|cmssbx|\bbx|-b$|\.b$|,bold)")
RUNIN = re.compile(r"^(abstract|keywords|index terms)[.:—-]?$", re.I)
COMPOUND_PREFIX = {
    "two", "three", "four", "five", "six", "ten", "single", "double", "triple", "well", "high", "low",
    "long", "short", "self", "non", "cross", "per", "pan", "state", "cell", "gene", "genome", "context",
    "lineage", "time", "data", "model", "case", "drug", "dose", "end", "real", "large", "small", "fine",
    "half", "first", "second", "third", "multi", "semi", "sub", "inter", "intra", "post", "pre", "co",
    "zero", "few", "one", "top", "full", "open", "closed", "task", "domain", "token", "sequence", "user",
}


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _union(rects):
    x0 = min(r[0] for r in rects); y0 = min(r[1] for r in rects)
    x1 = max(r[2] for r in rects); y1 = max(r[3] for r in rects)
    return (x0, y0, x1, y1)


def _bare(t: str) -> str:
    return re.sub(r"[^\w-]", "", t).lower()


# ---------------------------------------------------------------- extraction


def _page_blocks(page: pymupdf.Page, pno: int) -> list[Block]:
    d = page.get_text("rawdict", flags=pymupdf.TEXT_PRESERVE_LIGATURES | pymupdf.TEXT_PRESERVE_WHITESPACE)
    blocks: list[Block] = []
    for bi, b in enumerate(d["blocks"]):
        if b.get("type", 0) != 0:
            continue
        lines: list[Line] = []
        for li, line in enumerate(b["lines"]):
            dx, dy = line.get("dir", (1, 0))
            if abs(dy) > 0.2:  # vertical text such as arXiv side stamps
                continue
            words: list[Word] = []
            cur: list[tuple[str, tuple]] = []
            meta = [0.0, False]

            def flush():
                if cur:
                    text = "".join(c for c, _ in cur)
                    words.append(Word(text, pno, _union([r for _, r in cur]), meta[0], meta[1], (pno, bi, li)))

            for span in line["spans"]:
                font = span["font"].lower()
                bold = bool(span["flags"] & 16) or bool(BOLD_FONT.search(font))
                for ch in span["chars"]:
                    c = ch["c"]
                    if c.isspace():
                        flush(); cur = []
                        continue
                    if not cur:
                        meta[0], meta[1] = span["size"], bold
                    cur.append((c, tuple(ch["bbox"])))
            flush(); cur = []
            if words:
                lines.append(Line(words))
        if lines:
            blocks.append(Block(pno, tuple(b["bbox"]), _merge_same_line(lines)))
    return blocks


def _merge_same_line(lines: list[Line]) -> list[Line]:
    """PDFs often split one visual line (e.g. a section number and its title) into two."""
    out: list[Line] = []
    for ln in lines:
        if out:
            a, b = out[-1].bbox, ln.bbox
            overlap = min(a[3], b[3]) - max(a[1], b[1])
            h = min(a[3] - a[1], b[3] - b[1]) or 1
            if overlap / h > 0.6 and b[0] >= a[2] - 1 and b[0] - a[2] < 40:
                key = out[-1].words[0].line_key
                for w in ln.words:
                    w.line_key = key
                out[-1] = Line(out[-1].words + ln.words)
                continue
        out.append(ln)
    return out


def _split_columns(blocks: list[Block], width: float) -> list[Block]:
    """Reading order for one- and two-column pages: full-width blocks split the page into
    bands; within a band, read the left column top to bottom, then the right column."""
    mid = width / 2
    wide = [b for b in blocks if (b.bbox[2] - b.bbox[0]) > width * 0.55 or (b.bbox[0] < mid - 24 and b.bbox[2] > mid + 24)]
    narrow = [b for b in blocks if b not in wide]
    wide.sort(key=lambda b: b.bbox[1])
    out: list[Block] = []
    top = -1e9
    for w in wide + [None]:
        bottom = w.bbox[1] if w else 1e9
        band = [b for b in narrow if top - 2 <= (b.bbox[1] + b.bbox[3]) / 2 < bottom]
        left = sorted([b for b in band if (b.bbox[0] + b.bbox[2]) / 2 < mid], key=lambda b: b.bbox[1])
        right = sorted([b for b in band if (b.bbox[0] + b.bbox[2]) / 2 >= mid], key=lambda b: b.bbox[1])
        out += left + right
        if w:
            out.append(w)
            top = w.bbox[3]
    for b in [b for b in blocks if b not in out]:
        idx = next((i for i, o in enumerate(out) if o.bbox[1] > b.bbox[1]), len(out))
        out.insert(idx, b)
    return out


def _mark_furniture(pages_blocks: list[list[Block]], sizes):
    norm = lambda t: re.sub(r"\d+", "#", t.strip().lower())
    counts = Counter()
    for blocks in pages_blocks:
        counts.update({norm(b.text) for b in blocks if len(b.text) < 120})
    n = len(pages_blocks)
    for blocks, (w, h) in zip(pages_blocks, sizes):
        for b in blocks:
            t = b.text
            in_margin = b.bbox[3] < h * 0.07 or b.bbox[1] > h * 0.935
            repeated = n >= 3 and counts[norm(t)] >= max(3, int(n * 0.5)) and len(t) < 120
            if (in_margin and len(t) < 160) or repeated or re.fullmatch(r"\d{1,3}", t.strip()):
                b.kind = "furniture"


def _body_size(pages_blocks) -> float:
    c = Counter()
    for blocks in pages_blocks:
        for b in blocks:
            for w in b.words:
                c[round(w.size, 1)] += len(w.text)
    return c.most_common(1)[0][0] if c else 10.0


def _is_heading_line(ln: Line, body: float) -> bool:
    t = ln.text.strip()
    if not t or len(t) > 110 or CAPTION.match(t) or len(re.findall(r"[A-Za-z]", t)) < 3:
        return False
    strong = ln.bold_ratio >= 0.8 or ln.size >= body + 0.8
    if not strong:
        return False
    num = re.match(r"^(\d+)", t)
    numbered = bool(NUMBERED.match(t)) and not (num and int(num.group(1)) > 40)  # "893 genes" is not section 893
    stripped = re.sub(r"^(\d+(\.\d+)*|[A-Z](\.\d+)*|[IVX]+)\.?\s+", "", t)
    letters = re.sub(r"^[^A-Za-z]+", "", stripped)
    # a heading starts with a capital, holds no sentence break and does not stop on a comma or hyphen
    if not letters or letters[0].islower() or re.search(r"[a-z]{2}[.;]\s+[A-Z]", stripped) or t.endswith((",", "-", "\u2010")):
        return False
    named = bool(SECTION_NAMES.match(stripped)) and len(stripped.split()) <= 5
    if END.search(t) and not (named and len(t) < 40):
        return False
    return numbered or named or ln.size >= body + 1.5


def _outline_titles(doc) -> dict[int, list[str]]:
    """Normalised titles from the PDF's own outline, by 0-based page."""
    out: dict[int, list[str]] = defaultdict(list)
    for lvl, title, page in doc.get_toc():
        n = re.sub(r"[^a-z0-9]+", "", title.lower())
        if lvl <= 4 and len(n) >= 3 and page >= 1:
            out[page - 1].append(n)
    return out


def _split_headings(pages_blocks, body: float, outline: dict[int, list[str]] | None = None):
    """A heading often shares a block with the text around it. Split headings off wherever
    they sit in the block, and split a run-in 'Abstract.' label from its paragraph.
    A line that starts a title from the PDF's own outline is a heading whatever it looks like."""
    outline = outline or {}
    for pi, blocks in enumerate(pages_blocks):
        titles = outline.get(pi, [])
        out = []
        rest = ""  # what is left of an outline title that started on the previous line
        for b in blocks:
            if b.kind in ("furniture", "figure"):
                out.append(b); continue
            segs: list[tuple[str, list[Line]]] = []
            for ln in b.lines:
                n = re.sub(r"[^a-z0-9]+", "", ln.text.lower())
                forced = False
                if n and rest and rest.startswith(n):
                    forced, rest = True, rest[len(n):]
                elif len(n) >= 6:
                    for t in titles:
                        if t == n or (len(n) >= 12 and t.startswith(n)):
                            forced, rest = True, t[len(n):]
                            break
                    else:
                        rest = ""
                else:
                    rest = ""
                if forced:
                    ln.forced = True
                is_h = forced or _is_heading_line(ln, body)
                if is_h and segs and segs[-1][0] == "heading" and len(segs[-1][1]) < 3 and abs(ln.size - segs[-1][1][0].size) < 0.6:
                    segs[-1][1].append(ln)
                elif is_h:
                    segs.append(("heading", [ln]))
                elif segs and segs[-1][0] == "body":
                    segs[-1][1].append(ln)
                else:
                    segs.append(("body", [ln]))
            for kind, lines in segs:
                nb = Block(b.page, _union([l.bbox for l in lines]), lines, kind if kind == "heading" else b.kind)
                nb.forced = kind == "heading" and any(l.forced for l in lines)
                if kind == "body":
                    first = lines[0].words[0]
                    if first.bold and RUNIN.match(first.text) and sum(len(l.words) for l in lines) > 3:
                        out.append(Block(b.page, first.rect, [Line([first])], "heading", 1))
                        remain = Line(lines[0].words[1:])
                        nb = Block(b.page, nb.bbox, ([remain] if remain.words else []) + lines[1:], b.kind)
                out.append(nb)
        pages_blocks[pi] = out


def _figure_regions(page: pymupdf.Page):
    """Areas taken by pictures and vector drawings, so labels inside figures are not read as text."""
    regions = []
    area = page.rect.width * page.rect.height
    for b in page.get_text("dict", flags=0)["blocks"]:
        if b.get("type") == 1:
            regions.append(pymupdf.Rect(b["bbox"]))
    try:
        rects = [pymupdf.Rect(d["rect"]) for d in page.get_drawings()]
    except Exception:
        rects = []
    rects = [r for r in rects if r.width < page.rect.width * 0.95 and (r.width > 2 or r.height > 2)]
    clusters: list[list] = []
    for r in rects:
        grown = r + (-6, -6, 6, 6)
        hit = [c for c in clusters if c[0].intersects(grown)]
        if hit:
            base = hit[0]
            base[0] |= r; base[1] += 1
            for c in hit[1:]:
                base[0] |= c[0]; base[1] += c[1]
                clusters.remove(c)
        else:
            clusters.append([pymupdf.Rect(r), 1])
    for rect, n in clusters:
        if n >= 12 and rect.width * rect.height > area * 0.02:
            regions.append(rect)
    return regions


def _named_or_numbered(t: str) -> bool:
    stripped = re.sub(r"^(\d+(\.\d+)*|[A-Z](\.\d+)*|[IVX]+)\.?\s+", "", t.strip())
    return bool(NUMBERED.match(t.strip()) or SECTION_NAMES.match(stripped) or RUNIN.match(t.strip()))


def _classify(pages_blocks, body: float):
    # title and front matter on the first page: everything before the first real section
    first = [b for b in pages_blocks[0] if b.kind not in ("furniture", "figure")] if pages_blocks else []
    if first:
        top_size = max(ln.size for b in first[:12] for ln in b.lines)
        big = lambda b: top_size >= body + 2.5 and max(ln.size for ln in b.lines) >= top_size - 0.3
        started = False
        for b in first:
            if b.kind == "heading" and _named_or_numbered(b.text) and not big(b):
                started = True
            if started:
                break
            b.kind = "title" if big(b) else "front"
        if not started:  # no section heading on page one: only the title is set apart
            for b in first:
                if b.kind == "front":
                    b.kind = "body"
    # headings that are really figure labels or stray bold lines
    seen = Counter(b.text.strip().lower() for blocks in pages_blocks for b in blocks if b.kind == "heading")
    for blocks in pages_blocks:
        for b in blocks:
            if b.kind != "heading" or b.forced:
                continue
            t = b.text.strip()
            size = max(ln.size for ln in b.lines)
            numbered = bool(NUMBERED.match(t))
            if (not _named_or_numbered(t) and (size < body + 1.5 or seen[t.lower()] > 1)) or (not numbered and seen[t.lower()] > 2):
                b.kind = "body"
    in_refs = False
    for blocks in pages_blocks:
        for b in blocks:
            if b.kind in ("furniture", "figure", "title", "front"):
                continue
            t = b.text.strip()
            if b.kind == "heading":
                m = re.match(r"^(\d+(?:\.\d+)*)", t)
                size = max(ln.size for ln in b.lines)
                b.level = b.level or (len(m.group(1).split(".")) if m else (1 if size >= body + 1.0 else 2))
                low = t.lower()
                if re.search(r"\b(references|bibliography)\b", low):
                    in_refs = True
                elif re.search(r"\b(appendix|appendices|supplementary)\b", low) or re.match(r"^[A-Z](\.\d+)*\.?\s", t):
                    in_refs = False
                continue
            if CAPTION.match(t):
                b.kind = "caption"
                continue
            if in_refs:
                b.kind = "reference"


# ---------------------------------------------------------------- sentences


def _vocab(pages_blocks) -> set[str]:
    v = set()
    for blocks in pages_blocks:
        for b in blocks:
            for w in b.words:
                v.add(_bare(w.text))
    return v


def _tokens(b: Block, vocab: set[str]):
    """Words of a block in reading order, with words broken at line ends joined again."""
    out: list[tuple[str, list[Word]]] = []
    ws = b.words
    i = 0
    while i < len(ws):
        w = ws[i]
        parts = [w]
        text = w.text
        while i + 1 < len(ws) and ws[i + 1].line_key != w.line_key and len(text) > 1 and text[-1] in "-\u00ad\u2010":
            nxt = ws[i + 1]
            if not nxt.text[:1].isalpha() or not nxt.text[:1].islower():
                break
            head = text[:-1]
            joined = _bare(head + nxt.text)
            hyph = _bare(head + "-" + nxt.text)
            if text[-1] == "\u00ad":
                text = head + nxt.text
            elif joined in vocab:
                text = head + nxt.text
            elif hyph in vocab or _bare(head.split("-")[-1]) in COMPOUND_PREFIX:
                text = head + "-" + nxt.text
            else:
                text = head + nxt.text
            parts.append(nxt)
            w = nxt
            i += 1
        out.append((text[:-1].replace("\u00ad", "") + text[-1:], parts))
        i += 1
    return out


def _is_boundary(tok: str, nxt: str | None) -> bool:
    if not END.search(tok):
        return False
    low = tok.lower().lstrip("([\"'“‘")
    if low in ABBREV or low.rstrip(")]\"'”’,") in ABBREV:
        return False
    if re.fullmatch(r"[A-Z]\.", tok) or re.fullmatch(r"(\w\.){2,}", tok):
        return False
    if nxt is None:
        return True
    return bool(re.match(r"[A-Z0-9\"'“‘(\[]", nxt))


def _line_rects(words: list[Word]) -> list[list[float]]:
    by_line: dict[tuple, list] = {}
    for w in words:
        by_line.setdefault(w.line_key, []).append(w.rect)
    rects = []
    for (pno, _, _), rs in by_line.items():
        x0, y0, x1, y1 = _union(rs)
        rects.append([pno, round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)])
    return rects


def build_map(path: str) -> PaperMap:
    doc = pymupdf.open(path)
    sizes = [(p.rect.width, p.rect.height) for p in doc]
    pages_blocks = []
    body_guess = None
    for pno, page in enumerate(doc):
        blocks = _page_blocks(page, pno)
        regions = _figure_regions(page)
        for b in blocks:
            c = pymupdf.Point((b.bbox[0] + b.bbox[2]) / 2, (b.bbox[1] + b.bbox[3]) / 2)
            if any(r.contains(c) for r in regions) and not CAPTION.match(b.text.strip()):
                b.kind = "figure"
        pages_blocks.append(_split_columns(blocks, page.rect.width))
    _mark_furniture(pages_blocks, sizes)
    body = _body_size(pages_blocks)
    _split_headings(pages_blocks, body, _outline_titles(doc))
    _classify(pages_blocks, body)
    vocab = _vocab(pages_blocks)

    sentences: list[Sentence] = []
    sections: list[Section] = []
    state = {"section": None, "n": 0}
    pend_words: list[Word] = []
    pend_text: list[str] = []
    pend_kind = ["body"]

    def emit(words, text, kind):
        text = re.sub(r"\s+", " ", text.replace("\u00ad", "")).strip()
        if not text:
            return None
        state["n"] += 1
        s = Sentence(f"s{state['n']:04d}", words[0].page, text, kind, state["section"], _line_rects(words))
        sentences.append(s)
        return s

    def flush():
        nonlocal pend_words, pend_text
        if pend_words:
            emit(pend_words, " ".join(pend_text), pend_kind[0])
        pend_words, pend_text = [], []

    ordered = [b for blocks in pages_blocks for b in blocks if b.kind not in ("furniture", "figure")]
    title_parts = []
    for b in ordered:
        if b.kind == "title":
            title_parts.append(b)
            continue
        if title_parts:
            tb = Block(title_parts[0].page, title_parts[0].bbox, [ln for t in title_parts for ln in t.lines], "title")
            toks = _tokens(tb, vocab)
            emit([w for _, ps in toks for w in ps], " ".join(t for t, _ in toks), "title")
            title_parts = []
        if b.kind == "heading":
            flush()
            state["section"] = None
            s = emit(b.words, b.text.rstrip(".:—- "), "heading")
            if s:
                num = re.match(r"^(\d+(?:\.\d+)*|[A-Z](?:\.\d+)+|[A-Z](?=\s))\.?\s", s.text)
                sections.append(Section(s.id, s.text, b.level or 1, s.page, num.group(1) if num else None))
                state["section"] = s.id
                s.section = s.id
            continue
        kind = b.kind
        continuing_caption = pend_words and pend_kind[0] == "caption" and kind == "body"
        if kind in ("caption", "reference", "front") and not continuing_caption:
            flush()
        if continuing_caption:
            kind = "caption"
        toks = _tokens(b, vocab)
        # a word broken across two blocks (a column or page break, or a split caption)
        if toks and pend_text and pend_text[-1][-1:] in ("-", "\u00ad", "\u2010") and toks[0][0][:1].islower():
            head = pend_text[-1][:-1]
            joiner = "-" if (_bare(head + "-" + toks[0][0]) in vocab or _bare(head.split("-")[-1]) in COMPOUND_PREFIX) and _bare(head + toks[0][0]) not in vocab else ""
            pend_text[-1] = (head + joiner + toks[0][0]).replace("\u00ad", "")
            pend_words += toks[0][1]
            toks = toks[1:]
        for i, (tok, parts) in enumerate(toks):
            if not pend_words:
                pend_kind[0] = kind
            pend_words += parts
            pend_text.append(tok)
            if kind in ("reference", "front"):
                continue
            nxt = toks[i + 1][0] if i + 1 < len(toks) else None
            if nxt is not None and _is_boundary(tok, nxt):
                flush()
        ends = bool(pend_text) and _is_boundary(pend_text[-1], None)
        if pend_text and pend_text[-1][-1:] in ("-", "\u00ad", "\u2010"):
            ends = False
        if kind in ("reference", "front") or ends:
            flush()
    if title_parts:
        ws = [w for tb in title_parts for w in tb.words]
        emit(ws, " ".join(tb.text for tb in title_parts), "title")
    flush()

    sections = _refine_sections(doc, sentences, sections)
    title = next((s.text for s in sentences if s.kind == "title"), "") or _meta_title(doc)
    return PaperMap(sha256_file(path), title, [list(s) for s in sizes], sentences, sections)


APPENDIX_LIKE = re.compile(r"^(appendix|appendices|supplementary|supplemental|acknowledg|references|bibliography|checklist)", re.I)
PERSON = re.compile(r"^[A-Z][a-z]+(?:[- ][A-Z]\.)*(?:[- ][A-Z][a-z]+){1,2}$")


def _norm(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", t.lower())


def _strip_number(t: str) -> str:
    return re.sub(r"^(\d+(\.\d+)*|[A-Z](\.\d+)*|[IVX]+)\.?\s+", "", t.strip())


def _refine_sections(doc, sentences: list[Sentence], sections: list[Section]) -> list[Section]:
    """Keep only real sections in the contents.

    The PDF's own outline (bookmarks) decides when the paper has one; otherwise headings that are
    neither numbered nor a usual section name are dropped from papers that number their sections,
    and lines that look like an author's name are dropped everywhere. Dropped headings stay in the
    text as ordinary sentences.
    """
    heads = {s.id: s for s in sentences if s.kind == "heading"}
    by_id = {sec.id: sec for sec in sections}
    keep: dict[str, int] = {}
    toc = [(lvl, t.strip(), pg) for lvl, t, pg in doc.get_toc() if lvl <= 3 and t.strip()]
    if len(toc) >= 3:
        by_page = defaultdict(list)
        for h in heads.values():
            by_page[h.page].append(h)
        for lvl, title, page in toc:
            nt = _norm(title)
            if len(nt) < 2:
                continue
            found = None
            for q in (page - 1, page - 2, page):
                for h in by_page.get(q, []):
                    if h.id in keep:
                        continue
                    nh = _norm(h.text)
                    close = min(len(nh), len(nt)) / max(len(nh), len(nt), 1)
                    if nh == nt or (close > 0.6 and (nh.endswith(nt) or nt.endswith(nh) or nh.startswith(nt) or nt.startswith(nh))) or SequenceMatcher(None, nh, nt).ratio() > 0.85:
                        found = h
                        break
                if found:
                    break
            if found:
                keep[found.id] = lvl
        if len(keep) < max(3, len(toc) // 2):
            keep = {}  # the outline does not match the headings we found: fall back
        else:
            # outlines often leave out the abstract, references and the like; keep those headings
            for h in heads.values():
                bare = _strip_number(h.text)
                if h.id not in keep and (RUNIN.match(h.text.strip()) or re.match(r"^abstract\b", bare, re.I) or APPENDIX_LIKE.match(bare)):
                    keep[h.id] = 1
    if not keep:
        is_numbered = lambda sec: bool(sec.number or NUMBERED.match(sec.title.strip()))
        numbered = sum(1 for sec in sections if is_numbered(sec))
        for sec in sections:
            bare = _strip_number(sec.title)
            if PERSON.match(sec.title.strip()):
                continue
            if numbered >= 3 and not is_numbered(sec) and not SECTION_NAMES.match(bare) and not APPENDIX_LIKE.match(bare) and not RUNIN.match(sec.title.strip()):
                continue
            keep[sec.id] = sec.level
    if keep:
        base = min(keep.values())
        keep = {k: v - base + 1 for k, v in keep.items()}
    opening = None
    first_kept = next((i for i, s in enumerate(sentences) if s.id in keep), None)
    body_before = [s for s in sentences[: first_kept or 0] if s.kind == "body"]
    if first_kept and len(body_before) >= 3:
        # the paper opens with an abstract and introduction that carry no heading
        opening = body_before[0].id
        keep = {opening: 1, **keep}
    out: list[Section] = []
    current = None
    seen_section = False
    for s in sentences:
        if s.kind == "heading" and s.id not in keep:
            s.kind = "front" if not seen_section else "body"
        if s.id in keep:
            seen_section = True
            current = s.id
            old = by_id.get(s.id)
            out.append(Section(s.id, "초록과 서론" if s.id == opening else s.text, keep[s.id], s.page, old.number if old else None))
        s.section = current if seen_section else None
    return out


def _meta_title(doc) -> str:
    meta = (doc.metadata or {}).get("title") or ""
    if len(meta) > 12 and not meta.lower().endswith((".pdf", ".dvi", ".tex")):
        return meta.strip()
    return ""


def numbered_text(pm: PaperMap, kinds=("title", "heading", "body", "caption"), limit_chars: int | None = None) -> str:
    """The paper as the model sees it: one sentence per line, prefixed with its ID."""
    lines = []
    total = 0
    for s in pm.sentences:
        if s.kind not in kinds:
            continue
        prefix = "\n## " if s.kind == "heading" else ("# " if s.kind == "title" else "")
        line = f"{prefix}[{s.id}] {s.text}"
        total += len(line)
        if limit_chars and total > limit_chars:
            lines.append("[…the rest of the paper is left out for length…]")
            break
        lines.append(line)
    return "\n".join(lines)
