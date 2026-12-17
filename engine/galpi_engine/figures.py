"""Figures for feed cards, up to ten per paper.

arXiv papers: the figures of the paper's HTML version on arxiv.org, with their captions.
Other papers with an open PDF: the areas above each 'Figure N' caption, cut out of the PDF.
Everything is saved under the data folder and served to the app by the engine.
"""
from __future__ import annotations

import logging
import re
import tempfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin

import aiohttp
import pymupdf

log = logging.getLogger("galpi.figures")

MAX_FIGURES = 10
MAX_IMAGE = 8 * 1024 * 1024
MAX_PDF = 40 * 1024 * 1024
CAPTION = re.compile(r"^(?:Figure|FIGURE|Fig\.?)\s*(\d{1,2})[a-z]?\s*[.:|]", re.U)


class _ArxivFigures(HTMLParser):
    """Collects top-level <figure class="ltx_figure"> images and captions (tables are skipped)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.figs: list[dict] = []
        self.depth = 0  # figure nesting
        self.cur: dict | None = None
        self.in_cap = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "figure":
            cls = a.get("class", "")
            if self.depth == 0:
                self.cur = {"imgs": [], "caption": "", "table": "ltx_table" in cls}
            self.depth += 1
        elif tag == "img" and self.cur is not None and a.get("src"):
            self.cur["imgs"].append(a["src"])
        elif tag == "figcaption" and self.cur is not None:
            self.in_cap += 1

    def handle_endtag(self, tag):
        if tag == "figcaption" and self.in_cap:
            self.in_cap -= 1
        elif tag == "figure" and self.depth:
            self.depth -= 1
            if self.depth == 0 and self.cur is not None:
                if not self.cur["table"] and self.cur["imgs"]:
                    self.figs.append(self.cur)
                self.cur = None

    def handle_data(self, data):
        # keep only the top-level caption: nested captions name sub-panels like (a), (b)
        if self.cur is not None and self.in_cap and self.depth == 1:
            self.cur["caption"] += data


def _clean(t: str) -> str:
    return re.sub(r"\s+", " ", t).strip()[:400]


def _size(data: bytes) -> tuple[int, int] | None:
    try:
        pix = pymupdf.Pixmap(data)
        return pix.width, pix.height
    except Exception:  # noqa: BLE001  not a picture PyMuPDF can read
        return None


async def _get(session: aiohttp.ClientSession, url: str, limit: int) -> tuple[bytes, str, str] | None:
    try:
        async with session.get(url, allow_redirects=True) as r:
            if r.status >= 400:
                return None
            body = bytearray()
            async for chunk in r.content.iter_chunked(1 << 16):
                body += chunk
                if len(body) > limit:
                    return None
            return bytes(body), r.headers.get("Content-Type", ""), str(r.url)
    except (aiohttp.ClientError, TimeoutError):
        return None


async def from_arxiv(session: aiohttp.ClientSession, arxiv_id: str, dest: Path) -> list[dict]:
    got = await _get(session, f"https://arxiv.org/html/{arxiv_id}", 15 * 1024 * 1024)
    if not got or "html" not in got[1]:
        return []
    html, _, base = got
    p = _ArxivFigures()
    p.feed(html.decode("utf-8", "replace"))
    out: list[dict] = []
    for n, fig in enumerate(p.figs):
        caption = _clean(fig["caption"])
        for k, src in enumerate(fig["imgs"][:3]):
            if len(out) >= MAX_FIGURES:
                return out
            url = src if src.startswith("http") else urljoin(base, src)
            if not re.search(r"\.(png|jpe?g|gif|webp)(\?|$)", url, re.I):
                continue
            img = await _get(session, url, MAX_IMAGE)
            if not img or not img[1].startswith("image/"):
                continue
            wh = _size(img[0])
            if not wh or min(wh) < 120:
                continue
            ext = re.search(r"\.(png|jpe?g|gif|webp)", url, re.I).group(1).lower().replace("jpeg", "jpg")
            name = f"{len(out) + 1:02d}.{ext}"
            (dest / name).write_bytes(img[0])
            out.append({"file": name, "caption": caption, "w": wh[0], "h": wh[1], "part": k if len(fig["imgs"]) > 1 else None})
    return out


def _graphics(page: pymupdf.Page) -> list[pymupdf.Rect]:
    """Where a page has pictures: embedded images and clusters of vector drawing."""
    area = page.rect.width * page.rect.height
    out = []
    try:
        for im in page.get_image_info():
            r = pymupdf.Rect(im["bbox"]) & page.rect
            if r.width * r.height > area * 0.005:
                out.append(r)
    except Exception:  # noqa: BLE001
        pass
    try:
        rects = [pymupdf.Rect(d["rect"]) for d in page.get_drawings()]
    except Exception:  # noqa: BLE001
        rects = []
    rects = [r for r in rects if r.width < page.rect.width * 0.97 and (r.width > 2 or r.height > 2)]
    clusters: list[list] = []
    for r in rects:
        grown = r + (-6, -6, 6, 6)
        hit = [c for c in clusters if c[0].intersects(grown)]
        if hit:
            base = hit[0]
            base[0] |= r
            base[1] += 1
            for c in hit[1:]:
                base[0] |= c[0]
                base[1] += c[1]
                clusters.remove(c)
        else:
            clusters.append([pymupdf.Rect(r), 1])
    out += [rect for rect, n in clusters if n >= 4 and rect.width * rect.height > area * 0.01]
    return out


def _figure_boxes(page: pymupdf.Page, seen: set[str]):
    """Each 'Figure N' caption on the page with the picture above it: (number, clip, caption)."""
    regions = None
    texts: list = []
    for b in page.get_text("dict")["blocks"]:
        lines = b.get("lines", [])
        if not lines:
            continue
        first = "".join(s["text"] for s in lines[0]["spans"]).strip()
        m = CAPTION.match(first)
        if not m or m.group(1) in seen:
            continue
        if regions is None:
            regions = _graphics(page)
            texts = [pymupdf.Rect(x["bbox"]) for x in page.get_text("dict")["blocks"] if x.get("lines")]
        cap = pymupdf.Rect(b["bbox"])
        # pictures sitting above the caption, overlapping it sideways
        above = [r for r in regions if r.y1 <= cap.y0 + 4 and cap.y0 - r.y1 < 80 and r.x1 > cap.x0 - 20 and r.x0 < cap.x1 + 20]
        if above:
            clip = pymupdf.Rect(above[0])
            for r in above[1:]:
                clip |= r
            # grow to the other panels of the same figure: stacked close above it, or level with it
            grown = True
            while grown:
                grown = False
                for r in regions:
                    if r in clip or r.y1 > cap.y0 + 4:
                        continue
                    level = r.y0 < clip.y1 and r.y1 > clip.y0
                    stacked = clip.y0 - r.y1 < 40 and r.y1 <= clip.y0 + 4 and r.x1 > clip.x0 and r.x0 < clip.x1
                    if level or stacked or r.intersects(clip + (-12, -12, 12, 12)):
                        clip |= r
                        grown = True
            # short label lines just above the picture (panel titles, column headers) belong to it
            for t in sorted(texts, key=lambda t: -t.y1):
                if t.y1 <= clip.y0 + 2 and clip.y0 - t.y1 < 12 and t.height < 30 and t.x1 > clip.x0 and t.x0 < clip.x1 and t.width <= clip.width * 1.05:
                    clip |= t
        else:
            # no drawing found: take the empty-of-body-text band between the text above and the caption
            prev = [t for t in texts if t.y1 <= cap.y0 - 2 and t.x1 > cap.x0 and t.x0 < cap.x1 and t.height > 18 and t.width > cap.width * 0.6]
            top = max((t.y1 for t in prev), default=page.rect.height * 0.06)
            clip = pymupdf.Rect(cap.x0, top + 2, cap.x1, cap.y0 - 2)
            if clip.height < 80:
                continue
        clip = (clip + (-4, -4, 4, 4)) & page.rect
        if clip.width < 60 or clip.height < 40:
            continue
        seen.add(m.group(1))
        caption = _clean(" ".join("".join(s["text"] for s in ln["spans"]) for ln in lines))
        yield m.group(1), clip, caption


def locate(pdf_path: str, limit: int = 80) -> list[dict]:
    """Where each figure sits in the PDF: its number, page, box (PDF points) and caption."""
    out: list[dict] = []
    seen: set[str] = set()
    doc = pymupdf.open(pdf_path)
    try:
        for page in doc:
            for n, clip, caption in _figure_boxes(page, seen):
                out.append({"n": n, "page": page.number, "rect": [round(clip.x0, 1), round(clip.y0, 1), round(clip.x1, 1), round(clip.y1, 1)], "caption": caption})
                if len(out) >= limit:
                    return out
    finally:
        doc.close()
    return out


def render(pdf_path: str, page: int, rect: list[float], longest: int = 1568) -> bytes:
    """One figure as a PNG, sized for Claude to read its labels."""
    doc = pymupdf.open(pdf_path)
    try:
        clip = pymupdf.Rect(rect)
        zoom = min(3.0, longest / max(clip.width, clip.height, 1))
        return doc[page].get_pixmap(clip=clip, matrix=pymupdf.Matrix(zoom, zoom), alpha=False).tobytes("png")
    finally:
        doc.close()


def _cut_figures(pdf_path: str, dest: Path) -> list[dict]:
    """Render the picture above each 'Figure N' caption."""
    out: list[dict] = []
    seen: set[str] = set()
    doc = pymupdf.open(pdf_path)
    try:
        for page in doc:
            if len(out) >= MAX_FIGURES:
                break
            for _n, clip, caption in _figure_boxes(page, seen):
                zoom = min(2.5, 1400 / max(clip.width, 1))
                pix = page.get_pixmap(clip=clip, matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
                name = f"{len(out) + 1:02d}.png"
                pix.save(str(dest / name))
                out.append({"file": name, "caption": caption, "w": pix.width, "h": pix.height, "part": None})
                if len(out) >= MAX_FIGURES:
                    break
    finally:
        doc.close()
    return out


async def from_pdf(session: aiohttp.ClientSession, urls: list[str], dest: Path) -> list[dict]:
    import asyncio

    for url in urls:
        got = await _get(session, re.sub(r"arxiv\.org/abs/", "arxiv.org/pdf/", url), MAX_PDF)
        if not got or not got[0].startswith(b"%PDF-"):
            continue
        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as f:
            f.write(got[0])
            tmp = f.name
        try:
            return await asyncio.get_running_loop().run_in_executor(None, _cut_figures, tmp, dest)
        finally:
            Path(tmp).unlink(missing_ok=True)
    return []


async def fetch(session: aiohttp.ClientSession, paper: dict, dest: Path) -> list[dict]:
    dest.mkdir(parents=True, exist_ok=True)
    for old in dest.iterdir():
        old.unlink()
    figs: list[dict] = []
    if paper.get("arxiv"):
        figs = await from_arxiv(session, paper["arxiv"], dest)
    if not figs:
        urls = paper.get("pdfs") or ([paper["pdf"]] if paper.get("pdf") else [])
        if urls:
            figs = await from_pdf(session, urls, dest)
    return figs
