"""Citations: a paper's reference list, and the places in its text that cite each entry.

Most born-digital papers link every in-text citation to its entry in the reference list,
so the links are read first. Papers without such links fall back to bracketed numbers
like [12] and to superscript numbers, which only works when the list itself is numbered.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field

import pymupdf

REF_HEAD = re.compile(r"^(?:\d+\.?\s*|[A-Z]\.\s*)?(references|bibliography|literature cited|works cited|reference list|references and notes|citations)\s*:?$", re.I)
END_HEAD = re.compile(
    r"^(?:[A-Z]\.?\s+|\d+\.?\s+)?(appendix|appendices|supplementary|supplemental|acknowledg|author contributions|competing interests|"
    r"additional information|extended data|checklist|methods|online methods|data availability|code availability|reporting summary)\b",
    re.I,
)
NUM_BRACKET = re.compile(r"^\[(\d{1,3})\]\s*")
NUM_DOT = re.compile(r"^(\d{1,3})\.(?:\s+|$)")
NUM_PLAIN = re.compile(r"^(\d{1,3})\s+(?=[A-Z\u00C0-\u024F])")
DEST_NUM = re.compile(r"(?:CR|ref|Ref|bib|Bib|B|R|cit|c)[-_.]?(\d{1,3})$")
DOI = re.compile(r"\b(10\.\d{4,9}/[^\s\"<>]+)", re.I)
ARXIV = re.compile(r"(?:arxiv[:\s]*|arxiv\.org/(?:abs|pdf)/)(\d{4}\.\d{4,5})(?:v\d+)?", re.I)


@dataclass
class Entry:
    n: int  # position in the list, from 1
    label: str | None  # the printed number, when the list is numbered
    text: str
    page: int
    y0: float
    x0: float
    rects: list[list[float]] = field(default_factory=list)
    uris: list[str] = field(default_factory=list)

    def ids(self) -> dict:
        """A DOI or arXiv id written in the entry or linked from it."""
        hay = " ".join([*self.uris, self.text])
        out = {}
        m = DOI.search(" ".join(self.uris)) or DOI.search(re.sub(r"(?<=[./])\s+(?=\w)", "", self.text))
        if m:
            out["doi"] = m.group(1).rstrip(".,;)]")
        m = ARXIV.search(hay)
        if m:
            out["arxiv"] = m.group(1)
        return out


@dataclass
class Marker:
    page: int
    rects: list[list[float]]
    refs: list[int]
    sid: str | None = None
    span: list[int] | None = None  # where it stands in the sentence's text


@dataclass
class _Line:
    page: int
    bbox: tuple[float, float, float, float]
    text: str
    size: float
    bold: bool


def _lines(page: pymupdf.Page) -> list[_Line]:
    out = []
    h = page.rect.height
    for b in page.get_text("dict", flags=pymupdf.TEXT_PRESERVE_WHITESPACE)["blocks"]:
        for ln in b.get("lines", []):
            spans = [s for s in ln["spans"] if s["text"].strip()]
            if not spans:
                continue
            text = "".join(s["text"] for s in ln["spans"]).strip()
            x0, y0, x1, y1 = ln["bbox"]
            if y1 < h * 0.05 or y0 > h * 0.95:  # running heads and page numbers
                continue
            size = sorted(s["size"] for s in spans)[len(spans) // 2]
            bold = all((s["flags"] & 16) or "bold" in s["font"].lower() for s in spans)
            out.append(_Line(page.number, (x0, y0, x1, y1), text, size, bold))
    return out


def _col(page_width: float, x0: float) -> int:
    return 0 if x0 < page_width * 0.5 else 1


def _two_columns(lines: list[_Line], width: float) -> bool:
    """A page is set in two columns when few long lines cross its middle."""
    mid = width * 0.5
    long = [ln for ln in lines if len(ln.text) > 40]
    if len(long) < 6:
        return False
    crossing = sum(1 for ln in long if ln.bbox[0] < mid - 20 and ln.bbox[2] > mid + 20)
    return crossing / len(long) < 0.25


def _region_from_map(doc: pymupdf.Document, sentences, cols) -> tuple[tuple, tuple | None] | None:
    """Start and end of the reference list from the sentence map's headings: the last
    'References' heading, and the first heading after it (acknowledgements, an appendix)."""
    heads = [s for s in sentences if s.kind == "heading" and s.rects]
    idx = [i for i, s in enumerate(heads) if REF_HEAD.match(re.sub(r"\s+", " ", s.text.strip()))]
    if not idx:
        return None
    h = heads[idx[-1]]
    pos = lambda s: (s.rects[0][0], cols(s.rects[0][0], s.rects[0][1]), s.rects[0][2])
    end = pos(heads[idx[-1] + 1]) if idx[-1] + 1 < len(heads) else None
    return pos(h), end


def _find_region(doc: pymupdf.Document, sentences=None) -> tuple[int, int, list[_Line]] | None:
    """Where the reference list is: the lines after the last 'References' heading."""
    pages = {p.number: _lines(p) for p in doc}
    two = {pno: _two_columns(lines, doc[pno].rect.width) for pno, lines in pages.items()}
    cols = lambda pno, x0: _col(doc[pno].rect.width, x0) if two[pno] else 0
    bounds = _region_from_map(doc, sentences, cols) if sentences else None
    if bounds:
        (hp, hc, hy), end = bounds
        region = []
        for pno in range(hp, (end[0] if end else len(doc) - 1) + 1):
            for ln in pages[pno]:
                key = (pno, cols(pno, ln.bbox[0]), ln.bbox[1])
                if key <= (hp, hc, hy + 1):
                    continue
                if end and key >= (end[0], end[1], end[2] - 1):
                    continue
                region.append(ln)
        if region:
            return hp, (end[0] if end else len(doc) - 1), region
    head = None
    for pno, lines in pages.items():
        for i, ln in enumerate(lines):
            if len(ln.text) <= 40 and REF_HEAD.match(ln.text.strip()):
                head = (pno, i)
    if head is None:
        return None
    hp, hi = head
    region: list[_Line] = []
    body = None
    for pno in range(hp, len(doc)):
        lines = pages[pno][hi + 1:] if pno == hp else pages[pno]
        for ln in lines:
            t = ln.text.strip()
            if region and len(t) <= 60 and END_HEAD.match(t) and (ln.bold or (body and ln.size > body + 0.8)):
                return hp, pno, region
            region.append(ln)
            if body is None and len(region) >= 5:
                sizes = sorted(x.size for x in region)
                body = sizes[len(sizes) // 2]
    return (hp, len(doc) - 1, region) if region else None


def _columns(lines: list[_Line]) -> list[list[_Line]]:
    """Split a page's lines into columns by where they start, keeping reading order."""
    if not lines:
        return []
    xs = sorted(ln.bbox[0] for ln in lines)
    width = max(ln.bbox[2] for ln in lines) - xs[0]
    cols: list[list[_Line]] = [[]]
    mid = None
    starts = sorted({round(x / 20) * 20 for x in xs})
    if len(starts) > 1 and starts[-1] - starts[0] > width * 0.35:
        # a second column starts somewhere past the middle
        mid = xs[0] + width * 0.45
    if mid is None:
        return [lines]
    left = [ln for ln in lines if ln.bbox[0] < mid]
    right = [ln for ln in lines if ln.bbox[0] >= mid]
    return [c for c in (left, right) if c]


def _join(parts: list[str]) -> str:
    out = ""
    for t in parts:
        t = t.strip()
        if not t:
            continue
        if out.endswith("-") and t[:1].islower():
            out = out[:-1] + t
        elif out:
            out += " " + t
        else:
            out = t
    return re.sub(r"\s+", " ", out).strip()


def parse_entries(doc: pymupdf.Document, sentences=None) -> tuple[list[Entry], tuple[int, int] | None]:
    found = _find_region(doc, sentences)
    if not found:
        return [], None
    first, last, region = found
    by_page: dict[int, list[_Line]] = {}
    for ln in region:
        by_page.setdefault(ln.page, []).append(ln)
    ordered: list[_Line] = []
    for pno in sorted(by_page):
        for col in _columns(by_page[pno]):
            ordered.extend(col)
    links = {pno: doc[pno].get_links() for pno in by_page}

    def num(t: str):
        for rx in (NUM_BRACKET, NUM_DOT, NUM_PLAIN):
            m = rx.match(t)
            if m:
                return int(m.group(1)), m
        return None, None

    numbered = [num(ln.text.strip())[0] for ln in ordered]
    hits = [n for n in numbered if n is not None]
    rising = sum(1 for a, b in zip(hits, hits[1:]) if b == a + 1)
    groups: list[tuple[str | None, list[_Line]]] = []
    if len(hits) >= 3 and rising >= len(hits) * 0.6:
        expect = 1
        for ln, n in zip(ordered, numbered):
            if n is not None and (n == expect or (groups and n == int(groups[-1][0] or 0) + 1)):
                groups.append((str(n), [ln]))
                expect = n + 1
            elif groups:
                groups[-1][1].append(ln)
    else:
        # hanging indent: an entry starts at the column's left edge, its other lines sit further in
        prev = None
        for pno in sorted(by_page):
            for col in _columns(by_page[pno]):
                left = min(ln.bbox[0] for ln in col)
                indented = any(ln.bbox[0] > left + 4 for ln in col)
                gaps = sorted(b.bbox[1] - a.bbox[3] for a, b in zip(col, col[1:]) if b.bbox[1] > a.bbox[1])
                gap = gaps[len(gaps) // 2] if gaps else 0
                for ln in col:
                    starts = ln.bbox[0] <= left + 2 if indented else (prev is None or ln.bbox[1] - prev.bbox[3] > gap + 2.5)
                    if starts or not groups:
                        groups.append((None, [ln]))
                    else:
                        groups[-1][1].append(ln)
                    prev = ln
                prev = None

    entries: list[Entry] = []
    for label, lines in groups:
        parts = [ln.text for ln in lines]
        if label is not None:
            _, m = num(parts[0].strip())
            parts[0] = parts[0].strip()[m.end():] if m else parts[0]
        text = _join(parts)
        if len(text) < 12:
            continue
        a = lines[0]
        entries.append(
            Entry(
                n=len(entries) + 1,
                label=label,
                text=text[:1200],
                page=a.page,
                y0=a.bbox[1],
                x0=a.bbox[0],
                rects=[[ln.page, *[round(v, 1) for v in ln.bbox]] for ln in lines],
            )
        )
    # stray lines after the last real entry (a funder's name, a running footnote) carry no year
    while entries and not re.search(r"\b(19|20)\d{2}\b", entries[-1].text) and not entries[-1].ids() and len(entries[-1].text) < 80:
        entries.pop()
    # web links written inside an entry (often its DOI)
    for e in entries:
        for pno in {r[0] for r in e.rects}:
            for lk in links.get(pno, []):
                if lk.get("kind") == pymupdf.LINK_URI:
                    fr = lk["from"]
                    for r in e.rects:
                        if r[0] == pno and fr.y0 < r[4] and fr.y1 > r[2] and fr.x0 < r[3] and fr.x1 > r[1]:
                            e.uris.append(lk["uri"])
                            break
    return entries, (first, last)


def _target_entry(entries: list[Entry], by_label: dict[str, Entry], link: dict, height: float) -> Entry | None:
    dest = link.get("nameddest") or ""
    m = DEST_NUM.search(dest)
    if m and m.group(1) in by_label:
        return by_label[m.group(1)]
    pno = link.get("page", -1)
    to = link.get("to")
    if pno is None or pno < 0 or to is None:
        return None
    on_page = [e for e in entries if e.page == pno] or [e for e in entries if abs(e.page - pno) <= 1]
    if not on_page:
        return None
    best, best_d = None, 1e9
    for ty in (to.y, height - to.y):
        for e in on_page:
            d = abs(e.y0 - ty) if e.page == pno else 400
            if to.x > 1:
                d += abs(e.x0 - to.x) * 0.5
            if d < best_d:
                best, best_d = e, d
    return best if best_d < 40 else None


def _page_chars(page: pymupdf.Page) -> list[tuple[float, float, float, float, str]]:
    out = []
    for b in page.get_text("rawdict")["blocks"]:
        for ln in b.get("lines", []):
            for sp in ln["spans"]:
                for ch in sp["chars"]:
                    x0, y0, x1, y1 = ch["bbox"]
                    out.append((x0, y0, x1, y1, ch["c"]))
    return out


def _between(chars: list, a: list[float], b: list[float]) -> str:
    """The characters between two citation links on one line."""
    x0, x1 = a[2], b[0]
    y0, y1 = min(a[1], b[1]), max(a[3], b[3])
    return "".join(c[4] for c in chars if x0 - 0.3 <= (c[0] + c[2]) / 2 <= x1 + 0.3 and y0 - 1 <= (c[1] + c[3]) / 2 <= y1 + 1).strip()


def _group(page: pymupdf.Page, raw: list[tuple[list[float], Entry]], entries: list[Entry]) -> list[Marker]:
    """Join citations that sit together, like [3, 5] or 24–28, into one marker."""
    raw.sort(key=lambda t: (round((t[0][1] + t[0][3]) / 2 / 3), t[0][0]))
    out: list[Marker] = []
    by_label = {e.label: e for e in entries if e.label}
    chars = _page_chars(page)
    last_rect = None
    for rect, e in raw:
        if out and last_rect and abs((rect[1] + rect[3]) / 2 - (last_rect[1] + last_rect[3]) / 2) < 3 and -1 <= rect[0] - last_rect[2] < 14:
            mid = _between(chars, last_rect, rect)
            if re.fullmatch(r"[\s,;–\-−\]\[()]*", mid):
                m = out[-1]
                if re.search(r"[–\-−]", mid) and e.label and m.refs:
                    prev = next(x for x in entries if x.n == m.refs[-1])
                    if prev.label and prev.label.isdigit() and e.label.isdigit():
                        for k in range(int(prev.label) + 1, int(e.label)):
                            if str(k) in by_label and by_label[str(k)].n not in m.refs:
                                m.refs.append(by_label[str(k)].n)
                if e.n not in m.refs:
                    m.refs.append(e.n)
                m.rects.append([page.number, *rect])
                last_rect = rect
                continue
        out.append(Marker(page=page.number, rects=[[page.number, *rect]], refs=[e.n]))
        last_rect = rect
    return out


def _printed(chars, r) -> str:
    """The letters whose middle is inside a rectangle, in reading order along the line."""
    x0, y0, x1, y1 = r
    got = [c for c in chars if x0 <= (c[0] + c[2]) / 2 <= x1 and y0 - 1 <= (c[1] + c[3]) / 2 <= y1 + 1]
    return "".join(c[4] for c in sorted(got, key=lambda c: c[0]))


def _place(doc, markers: list[Marker], sentences) -> None:
    """Find each marker in the text of its sentence, for the views that show words instead of pages."""
    by_id = {s.id: s for s in sentences}
    chars: dict[int, list] = {}
    letters = lambda t: "".join(c for c in t if c.isalnum())  # noqa: E731
    cursor: dict[str, int] = {}

    def order(m: Marker):
        r = m.rects[0]
        cx, cy = (r[1] + r[3]) / 2, (r[2] + r[4]) / 2
        rects = by_id[m.sid].rects
        return next((i for i, q in enumerate(rects) if q[0] == m.page and q[1] - 1 <= cx <= q[3] + 1 and q[2] - 1 <= cy <= q[4] + 1), 0), cx

    for m in sorted((m for m in markers if m.sid), key=lambda m: (m.sid, order(m))):
        text = by_id[m.sid].text
        at = [i for i, c in enumerate(text) if c.isalnum()]
        flat = "".join(text[i] for i in at)
        page = chars.setdefault(m.page, []) or chars.__setitem__(m.page, _page_chars(doc[m.page])) or chars[m.page]
        key = letters("".join(_printed(page, r[1:]) for r in m.rects))
        if not key:
            continue
        _, x0, y0, _, y1 = m.rects[0]
        # the words just before it on the line tell it from the same number elsewhere in the sentence
        mid = (y0 + y1) / 2
        before = letters(_printed(page, (x0 - 70, mid - 4, x0 - 0.2, mid + 4)))
        hit = -1
        for cut in range(len(before) + 1):
            lead = before[cut:]
            if not lead and key.isdigit():
                break
            for start in (cursor.get(m.sid, 0), 0):
                k = flat.find(lead + key, max(0, start - len(lead)))
                if k >= 0:
                    hit = k + len(lead)
                    break
            if hit >= 0:
                break
        if hit < 0 and key.isdigit():
            # at the start of a line: only a number that stands in brackets or a list of numbers will do
            for q in re.finditer(re.escape(key), flat):
                a, b = at[q.start()], at[q.end() - 1] + 1
                if q.start() >= cursor.get(m.sid, 0) and text[:a].rstrip()[-1:] in tuple("[(,;–-") and not text[b : b + 1].isalnum():
                    hit = q.start()
                    break
        if hit < 0:
            continue
        cursor[m.sid] = hit + len(key)
        a, b = at[hit], at[hit + len(key) - 1] + 1
        if text[a - 1 : a] in ("[", "("):
            a -= 1
        if text[b : b + 1] in ("]", ")"):
            b += 1
        m.span = [a, b]


def _text_markers(page: pymupdf.Page, by_label: dict[str, Entry]) -> list[tuple[list[float], Entry]]:
    """Without links: [12], [3, 5-7] and superscript numbers, for numbered lists only."""
    out = []
    for b in page.get_text("dict")["blocks"]:
        for ln in b.get("lines", []):
            for s in ln["spans"]:
                t = s["text"]
                if s["flags"] & 1 and re.fullmatch(r"\s*\d{1,3}(?:\s*[,–\-]\s*\d{1,3})*\s*,?", t):
                    nums = _expand(t)
                    hit = [by_label[k] for k in nums if k in by_label]
                    for e in hit:
                        out.append(([round(v, 1) for v in s["bbox"]], e))
                    continue
                for m in re.finditer(r"\[(\d{1,3}(?:\s*[,–\-]\s*\d{1,3})*)\]", t):
                    hit = [by_label[k] for k in _expand(m.group(1)) if k in by_label]
                    if not hit:
                        continue
                    x0, y0, x1, y1 = s["bbox"]
                    w = (x1 - x0) / max(len(t), 1)
                    rect = [round(x0 + w * m.start(), 1), round(y0, 1), round(x0 + w * m.end(), 1), round(y1, 1)]
                    for e in hit:
                        out.append((rect, e))
    return out


def _expand(t: str) -> list[str]:
    nums = []
    for part in re.split(r"\s*,\s*", t.strip(" ,")):
        m = re.fullmatch(r"(\d{1,3})\s*[–\-]\s*(\d{1,3})", part)
        if m and int(m.group(2)) - int(m.group(1)) < 40:
            nums += [str(k) for k in range(int(m.group(1)), int(m.group(2)) + 1)]
        elif part.isdigit():
            nums.append(part)
    return nums


def find_citations(path: str, sentences=None) -> dict:
    """The reference list and every place that cites it. `sentences` (from the sentence map)
    lets each marker name the sentence it sits in."""
    doc = pymupdf.open(path)
    try:
        entries, region = parse_entries(doc, sentences)
        if not entries:
            return {"refs": [], "markers": []}
        by_label = {e.label: e for e in entries if e.label}
        first = region[0] if region else len(doc)
        ref_pages = set(range(region[0], region[1] + 1)) if region else set()
        markers: list[Marker] = []
        linked = 0
        per_page: dict[int, list] = {}
        for p in doc:
            chars = None
            for lk in p.get_links():
                if lk.get("kind") not in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED):
                    continue
                if lk.get("page", -1) not in ref_pages:
                    continue
                fr = lk["from"]
                # links inside the reference list itself (back-references) are not citations
                if p.number in ref_pages and any(r[0] == p.number and r[2] - 2 <= fr.y0 <= r[4] + 2 and r[1] - 2 <= fr.x0 <= r[3] + 2 for e in entries for r in e.rects):
                    continue
                # the number that is printed says more than where the link lands, which can be beside the
                # entry or in the next column
                if chars is None:
                    chars = _page_chars(p)
                text = _printed(chars, fr)
                if re.match(r"\W*(Appendix|Section|Sec\.|Fig|Table|Eq)", text):
                    continue  # an appendix that starts on the last page of the list
                printed = re.fullmatch(r"[\[(\s,]*(\d{1,3})[\])\s,]*", text) if by_label else None
                if printed and printed.group(1) not in by_label:
                    continue  # an entry that was not read: better nothing than its neighbour
                e = by_label[printed.group(1)] if printed else _target_entry(entries, by_label, lk, doc[lk["page"]].rect.height)
                if e:
                    per_page.setdefault(p.number, []).append(([round(fr.x0, 1), round(fr.y0, 1), round(fr.x1, 1), round(fr.y1, 1)], e))
                    linked += 1
        if linked < 3 and by_label:
            per_page = {}
            for p in doc:
                if p.number >= first:
                    break
                found = _text_markers(p, by_label)
                if found:
                    per_page[p.number] = found
        for pno, raw in per_page.items():
            markers.extend(_group(doc[pno], raw, entries))
        if sentences:
            for m in markers:
                r = m.rects[0]
                cx, cy = (r[1] + r[3]) / 2, (r[2] + r[4]) / 2
                for s in sentences:
                    if any(sr[0] == m.page and sr[1] - 1 <= cx <= sr[3] + 1 and sr[2] - 1 <= cy <= sr[4] + 1 for sr in s.rects):
                        m.sid = s.id
                        break
            _place(doc, markers, sentences)
        refs = [dict(n=e.n, label=e.label, text=e.text, ids=e.ids(), page=e.page, rects=e.rects) for e in entries]
        return {"refs": refs, "markers": [asdict(m) for m in markers], "linked": linked > 0}
    finally:
        doc.close()
