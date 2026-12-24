// The paper as one running column: paragraphs put back together across columns and pages, with
// figures and tables between them. Text whose shape matters (equations, matrices, loose tables)
// is kept as a piece of the page, since its letters alone would not say what it means.
import type { Placed } from "../components/Desk";
import { isReadable, paragraphs, rectsOn, type PaperIndex } from "../paper";
import type { Rect, Sentence } from "../types";

export type Box = [number, number, number, number];

/** A piece of a page, with the lines on it that belong to other sentences and must not show. */
export interface Crop {
  page: number;
  box: Box;
  hide: Box[];
}

export type Block =
  | { t: "title" | "heading"; key: string; id: string; level: number }
  | { t: "para"; key: string; ids: string[] }
  | { t: "shape"; key: string; id: string; ids: string[]; crops: Crop[]; eq?: string }
  /** a sentence with equations in it: its words large, the equations as printed */
  | { t: "mixed"; key: string; id: string; parts: ["text" | "eq", string][]; eqs: Placed[] }
  | { t: "object"; key: string; obj: Placed; box: Box; caption: string[]; ids: string[] }
  | { t: "caption"; key: string; ids: string[] };

const over = (r: Rect, page: number, b: Box, pad = 0) => r[0] === page && r[1] < b[2] + pad && r[3] > b[0] - pad && r[2] < b[3] + pad && r[4] > b[1] - pad;
const mid = (r: Rect, page: number, b: Box) => r[0] === page && (r[1] + r[3]) / 2 > b[0] && (r[1] + r[3]) / 2 < b[2] && (r[2] + r[4]) / 2 > b[1] && (r[2] + r[4]) / 2 < b[3];

/** Text that lost its shape on the way out of the PDF. */
function broken(text: string): boolean {
  if (/[\uFFFD\uE000-\uF8FF]/.test(text)) return true;
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 7) return false;
  const words = tokens.filter((w) => /^[([“"'‘]?[A-Za-z][A-Za-z’'\-ﬀ-ﬄ]{2,}[.,;:)\]”"’']*$/.test(w)).length;
  const signs = (text.match(/[∈∑∏∫∥]/g) ?? []).length;
  // prose with a few symbols stays text; it reads better large than as a small picture
  return 1 - words / tokens.length > (signs > 1 ? 0.6 : 0.74);
}

/** the sentence's place on the page, one piece per column */
function cropsOf(idx: PaperIndex, ids: string[], eqs: Placed[]): Crop[] {
  const out: { page: number; box: Box }[] = [];
  const add = (page: number, b: Box) => {
    const same = out.find((c) => c.page === page && Math.min(c.box[2], b[2]) - Math.max(c.box[0], b[0]) > -25 && b[1] - c.box[3] < 60 && c.box[1] - b[3] < 60);
    if (same) same.box = [Math.min(same.box[0], b[0]), Math.min(same.box[1], b[1]), Math.max(same.box[2], b[2]), Math.max(same.box[3], b[3])];
    else out.push({ page, box: [...b] });
  };
  // wide lines first, so that a short piece joins the column it is in
  const mine = ids.flatMap((id) => idx.byId.get(id)?.rects ?? []);
  for (const r of [...mine].sort((a, b) => b[3] - b[1] - (a[3] - a[1]))) add(r[0], [r[1], r[2], r[3], r[4]]);
  for (const e of eqs) add(e.page, e.rect);
  // pieces that grew until they touch become one
  for (let i = 0; i < out.length; i++)
    for (let j = i + 1; j < out.length; j++) {
      const [a, b] = [out[i], out[j]];
      if (a.page !== b.page || Math.min(a.box[2], b.box[2]) - Math.max(a.box[0], b.box[0]) < -25 || Math.max(a.box[1], b.box[1]) - Math.min(a.box[3], b.box[3]) > 60) continue;
      a.box = [Math.min(a.box[0], b.box[0]), Math.min(a.box[1], b.box[1]), Math.max(a.box[2], b.box[2]), Math.max(a.box[3], b.box[3])];
      out.splice(j, 1);
      i = -1;
      break;
    }
  const own = new Set(mine);
  return out
    .sort((a, b) => a.page - b.page || (Math.min(a.box[2], b.box[2]) > Math.max(a.box[0], b.box[0]) ? a.box[1] - b.box[1] : a.box[0] - b.box[0]))
    .map(({ page, box }) => {
      const pad: Box = [box[0] - 3, box[1] - 2, box[2] + 3, box[3] + 2];
      const hide: Box[] = [];
      for (const x of idx.byPage[page] ?? []) {
        if (ids.includes(x.id)) continue;
        for (const r of rectsOn(x.rects, page)) {
          if (own.has(r) || !over(r, page, pad) || eqs.some((e) => mid(r, e.page, e.rect))) continue;
          hide.push([r[1], r[2], r[3], r[4]]);
        }
      }
      return { page, box: pad, hide };
    });
}

/** the object's box less its own caption, which is set as text under it */
function withoutCaption(idx: PaperIndex, o: Placed, caption: string[]): Box {
  let [x0, , x1] = o.rect;
  let [, y0, , y1] = o.rect;
  const middle = (y0 + y1) / 2;
  for (const id of caption)
    for (const r of rectsOn(idx.byId.get(id)?.rects ?? [], o.page)) {
      if (!over(r, o.page, o.rect)) continue;
      if (r[4] < middle) y0 = Math.max(y0, r[4] + 2);
      else if (r[2] > middle) y1 = Math.min(y1, r[2] - 2);
    }
  // labels at a figure's sides can fall outside its found box: give it room up to its column's edges
  if (o.kind === "figure")
    for (const r of rectsOn(o.near ? idx.byId.get(o.near)?.rects ?? [] : [], o.page)) {
      if (Math.min(r[3], x1) <= Math.max(r[1], x0)) continue;
      let left = Math.max(r[1], o.rect[0] - 40);
      let right = Math.min(r[3], o.rect[2] + 40);
      // but not into lines of text that run beside it
      for (const x of idx.byPage[o.page] ?? [])
        for (const q of rectsOn(x.rects, o.page)) {
          if (q[3] - q[1] < 60 || q[4] < o.rect[1] || q[2] > o.rect[3]) continue;
          if (q[3] <= o.rect[0] + 4) left = Math.max(left, Math.min(q[3] + 2, o.rect[0]));
          else if (q[1] >= o.rect[2] - 4) right = Math.min(right, Math.max(q[1] - 2, o.rect[2]));
        }
      x0 = Math.min(x0, left);
      x1 = Math.max(x1, right);
    }
  return y1 - y0 > 12 ? [x0, y0, x1, y1] : o.rect;
}

export function buildFlow(idx: PaperIndex, placed: Placed[], math: Record<string, ["text" | "eq", string][]>): { blocks: Block[]; at: Map<string, string> } {
  const areas = placed.filter((o) => o.kind !== "equation");
  const eqs = placed.filter((o) => o.kind === "equation");
  /** sentences shown inside something else: which block to go to for them */
  const at = new Map<string, string>();
  const keyOf = (o: Placed) => `obj-${o.kind}-${o.n}`;

  const flow: Sentence[] = [];
  const objs = new Map<Placed, { after: string | null; caption: string[]; ids: string[] }>();
  const loose = new Map<string | null, string[][]>();
  let last: string | null = null;
  let cap: Placed | null = null;
  for (const s of idx.map.sentences) {
    if (!isReadable(s)) continue;
    if (s.kind === "caption") {
      const m = /^(Fig(?:ure)?|Table|Tab)\.?\s*(\d{1,2}|[IVX]{1,4})/i.exec(s.text);
      if (m) {
        const kind = /^t/i.test(m[1]) ? "table" : "figure";
        cap = areas.find((o) => o.kind === kind && o.n.toUpperCase() === m[2].toUpperCase()) ?? null;
        if (cap && !objs.has(cap)) objs.set(cap, { after: last, caption: [], ids: [] });
        if (!cap) loose.set(last, [...(loose.get(last) ?? []), []]);
      }
      if (cap) {
        objs.get(cap)!.caption.push(s.id);
        at.set(s.id, keyOf(cap));
      } else {
        const list = loose.get(last) ?? [[]];
        list[list.length - 1].push(s.id);
        loose.set(last, list);
      }
      continue;
    }
    cap = null;
    const inside = s.kind === "body" && !math[s.id] ? areas.find((o) => s.rects.filter((r) => mid(r, o.page, o.rect)).length > s.rects.length / 2) : undefined;
    if (inside) {
      at.set(s.id, keyOf(inside));
      continue;
    }
    flow.push(s);
    last = s.id;
  }
  // a figure without a caption in the text goes after the line beside it
  const inFlow = new Set(flow.map((s) => s.id));
  for (const o of areas) {
    if (objs.has(o)) continue;
    let after = o.near;
    if (!after || !inFlow.has(after)) after = flow.filter((s) => s.page <= o.page).at(-1)?.id ?? null;
    objs.set(o, { after, caption: [], ids: [] });
  }

  const eqOf = new Map<string, Placed[]>();
  for (const e of eqs) {
    const host = flow.find((s) => s.kind === "body" && s.rects.some((r) => mid(r, e.page, e.rect)));
    if (host) eqOf.set(host.id, [...(eqOf.get(host.id) ?? []), e]);
    else if (e.near && inFlow.has(e.near)) objs.set(e, { after: e.near, caption: [], ids: [] });
  }

  const paraOf = paragraphs(flow);
  const blocks: Block[] = [];
  const waiting = new Map<string | null, Placed[]>();
  for (const [o, v] of objs) waiting.set(v.after, [...(waiting.get(v.after) ?? []), o]);
  let held: Block[] = [];
  const hold = (id: string | null) => {
    for (const o of waiting.get(id) ?? []) held.push({ t: "object", key: keyOf(o), obj: o, box: withoutCaption(idx, o, objs.get(o)!.caption), caption: objs.get(o)!.caption, ids: [] });
    for (const ids of loose.get(id) ?? []) if (ids.length) held.push({ t: "caption", key: `cap-${ids[0]}`, ids });
  };
  hold(null);
  let para = -1;
  const shown = new Set<string>();
  for (const s of flow) {
    const p = paraOf.get(s.id)!;
    // figures wait for the paragraph to end, so that no sentence run is cut by one
    if (p !== para) {
      blocks.push(...held);
      held = [];
    }
    if (s.kind === "title" || s.kind === "heading") {
      blocks.push({ t: s.kind, key: s.id, id: s.id, level: idx.sectionById.get(s.id)?.level ?? 1 });
    } else {
      const mine = eqOf.get(s.id) ?? [];
      const prev = blocks[blocks.length - 1];
      // an equation that two sentences touch shows once, in the first
      const parts = (math[s.id] ?? []).filter(([k, v]) => k === "text" || !shown.has(v));
      if (parts.length) {
        const here = eqs.filter((e) => parts.some(([k, v]) => k === "eq" && v === e.n));
        here.forEach((e) => shown.add(e.n));
        blocks.push({ t: "mixed", key: s.id, id: s.id, parts, eqs: here });
      } else if (mine.length || broken(s.text)) {
        // one picture for sentences that follow on each other, so what they share is not cut apart
        if (prev?.t === "shape" && !prev.eq && !mine.length) {
          prev.ids.push(s.id);
          prev.crops = cropsOf(idx, prev.ids, []);
          at.set(s.id, prev.key);
        } else blocks.push({ t: "shape", key: s.id, id: s.id, ids: [s.id], crops: cropsOf(idx, [s.id], mine), eq: mine[0]?.n });
      } else if (p === para && prev?.t === "para") prev.ids.push(s.id);
      else blocks.push({ t: "para", key: s.id, ids: [s.id] });
    }
    para = p;
    // an equation of its own does not wait: the next words lean on it
    for (const o of (waiting.get(s.id) ?? []).filter((x) => x.kind === "equation")) blocks.push({ t: "object", key: keyOf(o), obj: o, box: o.rect, caption: [], ids: [] });
    waiting.set(s.id, (waiting.get(s.id) ?? []).filter((x) => x.kind !== "equation"));
    hold(s.id);
  }
  blocks.push(...held);
  return { blocks, at };
}

/** The words as they read, without what typesetting put between the letters. */
export const plain = (t: string) =>
  t
    .replace(/[\uFB00-\uFB06]/g, (c) => c.normalize("NFKC"))
    .replace(/([a-z])- ([a-z])/g, (m, a: string, b: string, i: number, all: string) => (/^- (and|or|to)\b/.test(all.slice(i + 1)) ? m : a + b));
