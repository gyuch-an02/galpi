"""Tables and numbered equations in a paper's PDF: where each one sits, so Galpi can put a G on it.

Tables are found from their 'Table N' caption: the rows above or below it, up to running text or
the table's outer rule. Equations are found from their number, '(3)' set at the right edge of the
column, together with the lines of the display around it.
"""
from __future__ import annotations

import re
from collections import Counter

import pymupdf

TABLE_CAP = re.compile(r"^(?:Table|TABLE|Tab\.)\s*([0-9]{1,2}|[IVX]{1,4})(?:\s*[.:|]|\s*$)")
FIG_CAP = re.compile(r"^(?:Figure|FIGURE|Fig\.)\s*\d")
EQ_NUM = re.compile(r"^\(\s*(\d{1,3}[a-z]?)\s*\)$")
MATH_WORDS = {
    "max", "min", "log", "exp", "sin", "cos", "tan", "arg", "argmax", "argmin", "softmax", "sup", "inf", "lim", "det",
    "diag", "var", "cov", "sgn", "relu", "tanh", "where", "for", "and", "otherwise", "if",
}
MAX_PER_KIND = 120


def _lines(page: pymupdf.Page) -> list[dict]:
    out = []
    for bi, b in enumerate(page.get_text("dict")["blocks"]):
        for li, ln in enumerate(b.get("lines", [])):
            t = "".join(s["text"] for s in ln["spans"]).strip()
            if not t:
                continue
            first = ln["spans"][0]
            out.append({
                "b": bi,
                "first": li == 0,
                "rect": pymupdf.Rect(ln["bbox"]),
                "text": t,
                "spans": ln["spans"],
                "size": max(s["size"] for s in ln["spans"]),
                "bold": bool(first["flags"] & 16) or "bold" in first["font"].lower(),
            })
    return out


def _body(doc) -> tuple[float, str]:
    """The size and font of running text."""
    sizes: Counter = Counter()
    for page in list(doc)[:8]:
        for b in page.get_text("dict")["blocks"]:
            for ln in b.get("lines", []):
                for s in ln["spans"]:
                    if len(s["text"].strip()) > 3:
                        sizes[round(s["size"], 1)] += len(s["text"])
    body = sizes.most_common(1)[0][0] if sizes else 10.0
    fonts: Counter = Counter()
    for page in list(doc)[:6]:
        for b in page.get_text("dict")["blocks"]:
            for ln in b.get("lines", []):
                for s in ln["spans"]:
                    if abs(s["size"] - body) < 0.6:
                        fonts[s["font"]] += sum(ch.isalpha() for ch in s["text"])
    return body, (fonts.most_common(1)[0][0] if fonts else "")


def _wordy(ln: dict, body: float) -> bool:
    t = ln["text"]
    letters = sum(c.isalpha() or c == " " for c in t)
    return len(t) > 40 and letters / max(len(t), 1) > 0.8 and abs(ln["size"] - body) < 0.8 and len(t.split()) >= 7


def _widths(lines: list[dict], body: float) -> list[tuple[float, float]]:
    """Where the page's full text lines start and how wide they run."""
    return [(x["rect"].x0, x["rect"].width) for x in lines if _wordy(x, body)]


def _prose(ln: dict, body: float, widths) -> bool:
    """A line of running text: wordy, body size, and about as wide as the text lines that start where it does."""
    if not _wordy(ln, body):
        return False
    same = sorted(w for x0, w in widths if abs(x0 - ln["rect"].x0) < 16)
    if len(same) < 3:
        return ln["rect"].width > 150
    return ln["rect"].width >= same[len(same) * 3 // 4] * 0.82


def _heading(ln: dict, body: float) -> bool:
    m = re.match(r"^(\d+(?:\.\d+)*)\.?\s+(.*)$", ln["text"])
    if not m or ln["size"] < body - 0.6:
        return False
    rest = m.group(2)
    return len(re.findall(r"[A-Za-z]{2,}", rest)) >= 2 and sum(c.isdigit() for c in rest) <= 2 and rest[:1].isupper()


def _sentence_end(ln: dict) -> bool:
    """The last line of a paragraph: several words ending a sentence."""
    t = ln["text"]
    letters = sum(c.isalpha() or c == " " for c in t)
    return t.endswith(".") and len(t.split()) >= 6 and letters / max(len(t), 1) > 0.7


def _rules(page: pymupdf.Page, x0: float, x1: float) -> list[pymupdf.Rect]:
    """Horizontal rules at least a third as wide as the span, the lines of ruled tables."""
    out = []
    try:
        drawings = page.get_drawings()
    except Exception:  # noqa: BLE001
        return out
    for d in drawings:
        for it in d.get("items", []):
            if it[0] == "l":
                p, q = it[1], it[2]
                if abs(p.y - q.y) < 1.2 and abs(q.x - p.x) > (x1 - x0) * 0.3:
                    out.append(pymupdf.Rect(min(p.x, q.x), p.y - 0.5, max(p.x, q.x), p.y + 0.5))
            elif it[0] == "re":
                r = it[1]
                if r.height < 1.6 and r.width > (x1 - x0) * 0.3:
                    out.append(pymupdf.Rect(r))
    return out


def _tables(page: pymupdf.Page, body: float, seen: set[str]) -> list[dict]:
    W = page.rect.width
    lines = _lines(page)
    widths = _widths(lines, body)
    out = []
    for cap_line in lines:
        m = TABLE_CAP.match(cap_line["text"])
        if not m or not cap_line["first"] or m.group(1) in seen:
            continue
        # "Table 2: ..." or a bold "Table 2", not a sentence that starts with "Table 2 shows"
        if not (re.match(r"^\S+\s*\S+\s*[.:|]", cap_line["text"]) or cap_line["bold"]):
            continue
        block = [x for x in lines if x["b"] == cap_line["b"]]
        cap = pymupdf.Rect(block[0]["rect"])
        for x in block[1:]:
            cap |= x["rect"]
        wide = cap.width > W * 0.55 or (cap.x0 < W / 2 - 30 and cap.x1 > W / 2 + 30)
        if wide:
            cx0, cx1 = min(cap.x0, 40), max(cap.x1, W - 40)
        else:
            cx0, cx1 = (0, W / 2) if cap.x1 <= W / 2 + 10 else (W / 2, W)
        span = cx1 - cx0

        def inspan(r: pymupdf.Rect) -> bool:
            return r.x1 > cx0 and r.x0 < cx1 and (min(r.x1, cx1) - max(r.x0, cx0)) > min(r.width, span) * 0.5

        rules = [r for r in _rules(page, cx0, cx1) if inspan(r)]
        others = [x for x in lines if x["b"] != cap_line["b"] and inspan(x["rect"])]

        def walk(down: bool) -> list[dict]:
            got, edge = [], (cap.y1 if down else cap.y0)
            pool = [x for x in others if (x["rect"].y0 >= cap.y1 - 1 if down else x["rect"].y1 <= cap.y0 + 1)]
            for x in sorted(pool, key=lambda x: x["rect"].y0 if down else -x["rect"].y1):
                r = x["rect"]
                gap = (r.y0 - edge) if down else (edge - r.y1)
                bridged = any((edge - 2 <= rr.y0 <= r.y0 + 2) if down else (r.y1 - 2 <= rr.y0 <= edge + 2) for rr in rules)
                if gap > (40 if bridged else 16):
                    break
                if (TABLE_CAP.match(x["text"]) and x["first"]) or FIG_CAP.match(x["text"]):
                    break
                if _prose(x, body, widths) or _heading(x, body) or _sentence_end(x):
                    break
                got.append(x)
                edge = r.y1 if down else r.y0
            return got

        below, above = walk(True), walk(False)

        def score(got: list[dict]) -> int:
            if not got:
                return 0
            lo, hi = min(g["rect"].y0 for g in got), max(g["rect"].y1 for g in got)
            return len(got) + 3 * sum(1 for rr in rules if lo - 3 <= rr.y0 <= hi + 3)

        down = score(below) >= score(above)
        side = below if down else above
        # a ruled table ends at its outer rule; past it only rows packed right against it stay
        if side:
            lo, hi = min(g["rect"].y0 for g in side), max(g["rect"].y1 for g in side)
            inner = [rr.y0 for rr in rules if lo - 6 <= rr.y0 <= hi + 6]
            if len(inner) >= 2:
                keep = []
                if down:
                    edge = max(inner)
                    for g in sorted(side, key=lambda g: g["rect"].y0):
                        if g["rect"].y0 <= edge + 1 or g["rect"].y0 - edge < 7:
                            keep.append(g)
                            edge = max(edge, g["rect"].y1)
                        else:
                            break
                else:
                    edge = min(inner)
                    for g in sorted(side, key=lambda g: -g["rect"].y1):
                        if g["rect"].y1 >= edge - 1 or edge - g["rect"].y1 < 7:
                            keep.append(g)
                            edge = min(edge, g["rect"].y0)
                        else:
                            break
                side = keep
        if len(side) < 2:
            continue
        body_rect = pymupdf.Rect(side[0]["rect"])
        for x in side[1:]:
            body_rect |= x["rect"]
        for rr in rules:
            if body_rect.y0 - 4 <= rr.y0 <= body_rect.y1 + 4 or (down and cap.y1 - 2 <= rr.y0 <= body_rect.y0):
                body_rect |= rr
        rect = ((body_rect | cap) + (-4, -4, 4, 4)) & page.rect
        seen.add(m.group(1))
        out.append({
            "n": m.group(1),
            "page": page.number,
            "rect": [round(v, 1) for v in rect],
            "caption": re.sub(r"\s+", " ", " ".join(x["text"] for x in block)).strip(),
        })
    return out


def _wordsy(t: str) -> bool:
    """Running words rather than mathematics: four or more real words."""
    return len([w for w in re.findall(r"[A-Za-z]{3,}", t) if w.lower() not in MATH_WORDS]) >= 4


def _textual(ln: dict, font: str) -> bool:
    """Words in the text font: a line of the paragraph around an equation, not the equation."""
    if _wordsy(ln["text"]):
        return True
    total = sum(sum(ch.isalpha() for ch in sp["text"]) for sp in ln["spans"])
    plain = sum(sum(ch.isalpha() for ch in sp["text"]) for sp in ln["spans"] if sp["font"] == font)
    return total >= 4 and plain / total >= 0.6 and len(re.findall(r"[A-Za-z]{2,}", ln["text"])) >= 2


def _equations(page: pymupdf.Page, body: float, font: str) -> list[dict]:
    W = page.rect.width
    lines = _lines(page)
    widths = _widths(lines, body)
    numbers = [x for x in lines if EQ_NUM.match(x["text"])]
    out = []
    for num_line in numbers:
        num = num_line["rect"]
        right = num.x0 > W / 2
        # in a two-column page an equation in the right column starts at the middle
        two_col = any(x["rect"].x1 < W / 2 + 5 and abs(x["rect"].y0 - num.y0) < 200 for x in lines if _prose(x, body, widths))
        cx0 = W / 2 if (right and two_col) else 0

        others = [x["rect"] for x in numbers if x is not num_line and abs(x["rect"].x0 - num.x0) < 30]

        def owned(r: pymupdf.Rect) -> bool:
            """On the row of another numbered equation of the same display."""
            return any(r.y1 > o.y0 + 1 and r.y0 < o.y1 - 1 for o in others)

        band = [
            x for x in lines
            if x is not num_line
            and x["rect"].x1 <= num.x0 + 2
            and x["rect"].x0 >= cx0 - 2
            and x["rect"].y1 > num.y0 - 1
            and x["rect"].y0 < num.y1 + 1
            and not EQ_NUM.match(x["text"])
            and not _textual(x, font)
        ]
        if not band or any(_prose(x, body, widths) for x in band):
            continue
        rect = pymupdf.Rect(band[0]["rect"])
        for x in band[1:]:
            rect |= x["rect"]
        # lines stacked tightly above and below that are mathematics too (fractions, sums, aligned rows)
        grew = True
        while grew:
            grew = False
            for x in lines:
                r = x["rect"]
                if x is num_line or r in rect or r.x0 < cx0 - 2 or r.x1 > W - 20:
                    continue
                if r.x1 > num.x0 + 2 and r.y1 > num.y0 and r.y0 < num.y1:
                    continue
                near = (0 <= rect.y0 - r.y1 < 6) or (0 <= r.y0 - rect.y1 < 6) or (r.y1 > rect.y0 and r.y0 < rect.y1)
                if near and not _prose(x, body, widths) and not EQ_NUM.match(x["text"]) and not _textual(x, font) and not owned(r):
                    rect |= r
                    grew = True
        rect = ((rect + (-3, -3, 3, 3)) & page.rect) | num
        out.append({"n": EQ_NUM.match(num_line["text"]).group(1), "page": page.number, "rect": [round(v, 1) for v in rect]})
    return out


def locate(pdf_path: str) -> dict:
    """Every captioned table and numbered equation: number, page, box in PDF points (and a table's caption)."""
    doc = pymupdf.open(pdf_path)
    try:
        body, font = _body(doc)
        tables: list[dict] = []
        equations: list[dict] = []
        seen: set[str] = set()
        eq_seen: set[str] = set()
        for page in doc:
            try:
                if len(tables) < MAX_PER_KIND:
                    tables += _tables(page, body, seen)
                if len(equations) < MAX_PER_KIND:
                    for e in _equations(page, body, font):
                        # the same number twice (an appendix restarting the count) keeps the first
                        if e["n"] not in eq_seen:
                            eq_seen.add(e["n"])
                            equations.append(e)
            except Exception:  # noqa: BLE001  one odd page does not lose the rest
                continue
        return {"tables": tables[:MAX_PER_KIND], "equations": equations[:MAX_PER_KIND]}
    finally:
        doc.close()


def pieces(pdf_path: str, equations: list[dict], areas: list[dict], sentences) -> dict[str, list]:
    """Sentences that run into a numbered equation, a table or a figure, cut into their own words and
    the equations between them (what is written inside a table or figure is left to its picture):
    {sentence id: [["text", "We compute ..."], ["eq", "1"], ["text", "The two ..."]]}."""
    by_page: dict[int, list[dict]] = {}
    for e in equations:
        by_page.setdefault(e["page"], []).append(e)
    out: dict[str, list] = {}
    boxes: dict[int, list[pymupdf.Rect]] = {}
    for a in areas:
        boxes.setdefault(a["page"], []).append(pymupdf.Rect(a["rect"]))
    if not by_page and not boxes:
        return out
    doc = pymupdf.open(pdf_path)
    words: dict[int, list] = {}
    try:
        for s in sentences:
            if s.kind != "body":
                continue
            parts: list[list[str]] = []
            found = cut = False
            for page, x0, y0, x1, y1 in s.rects:
                box = pymupdf.Rect(x0, y0, x1, y1)
                eq = next((e for e in by_page.get(page, []) if _middle_in(box, pymupdf.Rect(e["rect"]))), None)
                if eq:
                    found = True
                    if ["eq", eq["n"]] not in parts:
                        parts.append(["eq", eq["n"]])
                    continue
                if any(_middle_in(box, a) for a in boxes.get(page, [])):
                    cut = True
                    continue
                if page not in words:
                    words[page] = doc[page].get_text("words", sort=False)
                text = " ".join(w[4] for w in words[page] if _middle_in(pymupdf.Rect(w[:4]), box))
                if not text:
                    continue
                if parts and parts[-1][0] == "text":
                    parts[-1][1] += " " + text
                else:
                    parts.append(["text", text])
            # a stray label beside a table is not a sentence
            if found or (cut and any(len(set(re.findall(r"[A-Za-z]{2,}", t))) > 2 for k, t in parts if k == "text")):
                out[s.id] = parts
    finally:
        doc.close()
    return out


def _middle_in(r: pymupdf.Rect, box: pymupdf.Rect) -> bool:
    x, y = (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2
    return box.x0 <= x <= box.x1 and box.y0 <= y <= box.y1
