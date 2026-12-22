// Lookups built once per paper: sentence order, sentences per page, sections and their sentences.
import type { Analysis, Facet, PaperMap, Rect, Sentence, Section } from "./types";

export interface PaperIndex {
  map: PaperMap;
  byId: Map<string, Sentence>;
  order: Map<string, number>;
  byPage: Sentence[][];
  sections: Section[];
  sectionOf: Map<string, string | null>;
  sectionSentences: Map<string, string[]>;
  sectionById: Map<string, Section>;
  /** which paragraph each sentence belongs to (a heading or caption is a paragraph of its own) */
  paraOf: Map<string, number>;
}

const READABLE = new Set(["title", "heading", "body", "caption"]);

export function buildIndex(map: PaperMap): PaperIndex {
  const byId = new Map<string, Sentence>();
  const order = new Map<string, number>();
  const byPage: Sentence[][] = map.pages.map(() => []);
  const sectionOf = new Map<string, string | null>();
  const sectionSentences = new Map<string, string[]>();
  map.sentences.forEach((s, i) => {
    byId.set(s.id, s);
    order.set(s.id, i);
    sectionOf.set(s.id, s.section);
    for (const p of new Set(s.rects.map((r) => r[0]))) byPage[p]?.push(s);
    if (s.section) {
      const list = sectionSentences.get(s.section) ?? [];
      list.push(s.id);
      sectionSentences.set(s.section, list);
    }
  });
  return {
    map,
    byId,
    order,
    byPage,
    sections: map.sections,
    sectionOf,
    sectionSentences,
    sectionById: new Map(map.sections.map((s) => [s.id, s])),
    paraOf: paragraphs(map.sentences),
  };
}

type Line = [number, number, number, number, number];

/** Paragraphs from the page layout alone: a new one starts on a fresh line after a short last line,
 *  an indent or a wider gap. */
export function paragraphs(sentences: Sentence[]): Map<string, number> {
  // the body lines of each page, to find the edges of the column a line sits in
  const lines = new Map<number, Line[]>();
  for (const s of sentences) {
    if (s.kind !== "body") continue;
    for (const r of s.rects) {
      const list = lines.get(r[0]) ?? [];
      list.push(r as Line);
      lines.set(r[0], list);
    }
  }
  const edges = (r: Line) => {
    let left = r[1];
    let right = r[3];
    for (const o of lines.get(r[0]) ?? []) {
      const overlap = Math.min(o[3], r[3]) - Math.max(o[1], r[1]);
      if (overlap > Math.min(o[3] - o[1], r[3] - r[1]) * 0.5) {
        left = Math.min(left, o[1]);
        right = Math.max(right, o[3]);
      }
    }
    return { left, right };
  };
  const out = new Map<string, number>();
  let n = 0;
  let prev: Sentence | null = null;
  for (const s of sentences) {
    if (s.kind !== "body" || !s.rects.length) {
      out.set(s.id, ++n);
      n++;
      prev = null;
      continue;
    }
    if (prev && breaks(prev.rects[prev.rects.length - 1] as Line, s.rects[0] as Line, edges)) n++;
    out.set(s.id, n);
    prev = s;
  }
  return out;
}

function breaks(a: Line, b: Line, edges: (r: Line) => { left: number; right: number }): boolean {
  const lh = Math.max(4, a[4] - a[2]);
  // the next sentence goes on along the same line
  if (a[0] === b[0] && Math.abs(a[2] - b[2]) < lh * 0.5 && b[1] >= a[3] - 2) return false;
  const short = a[3] < edges(a).right - Math.max(12, lh * 1.2);
  const indent = b[1] > edges(b).left + Math.max(5, lh * 0.5);
  const sameColumn = a[0] === b[0] && b[2] > a[2] && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 20;
  const gap = sameColumn && b[2] - a[4] > lh * 0.75;
  return short || indent || gap;
}

export const isReadable = (s: Sentence) => READABLE.has(s.kind);

/** Section number and title apart, so the number can sit in its own column. */
export function splitTitle(sec: Section): { num: string; title: string } {
  let title = sec.title;
  if (sec.number && title.startsWith(sec.number)) title = title.slice(sec.number.length).replace(/^[.\s]+/, "");
  if (/^abstract$/i.test(title)) title = "초록";
  return { num: sec.number ?? "", title };
}

/** The sentence under a point on a page (points, page coordinates). A click between two lines goes to the nearer one. */
export function hitTest(idx: PaperIndex, page: number, x: number, y: number, tolX = 3, tolY = 6): Sentence | null {
  let best: Sentence | null = null;
  let bestDist = Infinity;
  for (const s of idx.byPage[page] ?? []) {
    if (!isReadable(s)) continue;
    for (const [p, x0, y0, x1, y1] of s.rects) {
      if (p !== page || x < x0 - tolX || x > x1 + tolX) continue;
      const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
      if (dy <= tolY && dy < bestDist) {
        best = s;
        bestDist = dy;
      }
    }
  }
  return best;
}

/** Ids from a to b in reading order. */
export function range(idx: PaperIndex, a: string, b: string): string[] {
  const i = idx.order.get(a) ?? 0;
  const j = idx.order.get(b) ?? 0;
  const [lo, hi] = i <= j ? [i, j] : [j, i];
  return idx.map.sentences.slice(lo, hi + 1).filter(isReadable).map((s) => s.id);
}

export const FACET_CLASS: Record<Facet, string> = { result: "res", method: "meth", novelty: "nov", limitation: "lim" };
export const FACET_LABEL: Record<Facet, string> = { result: "결과", method: "방법", novelty: "새로운 점", limitation: "한계" };
export const FACETS: Facet[] = ["result", "method", "novelty", "limitation"];

export type Density = 1 | 2 | 3;

export function visibleHighlights(a: Analysis | null, on: Record<Facet, boolean>, density: Density, all: boolean) {
  if (!a || !all) return [];
  return a.highlights.filter((h) => on[h.facet] && h.level <= density);
}

export function rectsOn(rects: Rect[], page: number) {
  return rects.filter((r) => r[0] === page);
}

export function textOf(idx: PaperIndex, ids: string[]) {
  return ids
    .map((i) => idx.byId.get(i)?.text ?? "")
    .filter(Boolean)
    .join(" ");
}
