// The desk: the real PDF pages, and everything Galpi lays on them (highlights, the ribbon,
// cited sentences, terms, the picked sentence with its toolbar and card, translations, focus veil).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, isPhone } from "../engine";
import { pdfBytes } from "../lib/offline";
import { boxesOnPage, loadPdf, renderPage, type PDFDocumentProxy } from "../lib/pdf";
import { FACET_CLASS, hitTest, isReadable, range, rectsOn, textOf, visibleHighlights, type Density, type PaperIndex } from "../paper";
import type { Analysis, CitationMarker, Facet, GuideData, Note, ObjectKind, PaperObjects, Rect, RefEntry, WholeTranslation } from "../types";
import { GMark, Icon, IconButton, Menu, PAPER_REF_SCALE, PopTextButton, paperPopStyle, useDismiss, useFloating, usePopText } from "../ui";
import { Cited, type CiteHandlers } from "./Cited";
import { RefPop } from "./RefPop";
import { FigPop, OBJECT_NAME } from "./FigPop";
import { GUIDE_W, GuideCard, GuideChip, StoryMap, guideStops, useGuess, type GuideStop } from "./Guide";
import { useGuidePrefs } from "../lib/guideprefs";
import { reducedMotion } from "../lib/motion";

export interface CiteMark {
  id: string;
  n: number;
}

const NOTE_NAME = { explain: "풀어 쓰기", translate: "번역", guide: "읽기 안내" };

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

type TrPanel = {
  title: string;
  ids: string[];
  items?: Map<string, string>;
  error?: string;
  /** the whole paper, translated in the background: how far it has got */
  whole?: { state: WholeTranslation["state"]; done: number; total: number };
};

const GAP = 28;
const PAD_TOP = 72;
const PAD_BOTTOM = 48;
const BAR_W = 376;
const CARD_W = 408;

function bbox(rects: Rect[]) {
  return {
    x0: Math.min(...rects.map((r) => r[1])),
    y0: Math.min(...rects.map((r) => r[2])),
    x1: Math.max(...rects.map((r) => r[3])),
    y1: Math.max(...rects.map((r) => r[4])),
  };
}

const marksKey = (sha: string) => `galpi:marks:${sha}`;
function loadMarks(sha: string): Record<string, Facet> {
  try {
    return JSON.parse(localStorage.getItem(marksKey(sha)) || "{}");
  } catch {
    return {};
  }
}

type FocusUnit = "section" | "paragraph";
const NO_OBJECTS: PaperObjects = { figures: [], tables: [], equations: [] };

/** A figure, table or equation, with the sentence nearest to it and the sentences that name it. */
type Placed = { kind: ObjectKind; n: string; page: number; rect: [number, number, number, number]; near: string | null; mentions: string[] };

const NAMED: Record<ObjectKind, RegExp> = {
  figure: /\bFig(?:ure)?s?\.?\s*(\d{1,2})(?![0-9])/gi,
  table: /\bTab(?:le)?s?\.?\s*(\d{1,2}|[IVX]{1,4})(?![0-9])/gi,
  equation: /\b(?:Eqs?|Eqns?|Equations?)\.?\s*\(?(\d{1,3}[a-z]?)\)?/gi,
};

function placeObjects(idx: PaperIndex, objs: PaperObjects): Placed[] {
  const all: Omit<Placed, "near" | "mentions">[] = [
    ...objs.figures.map((o) => ({ kind: "figure" as const, n: o.n, page: o.page, rect: o.rect })),
    ...objs.tables.map((o) => ({ kind: "table" as const, n: o.n, page: o.page, rect: o.rect })),
    ...objs.equations.map((o) => ({ kind: "equation" as const, n: o.n, page: o.page, rect: o.rect })),
  ];
  if (!all.length) return [];
  const named = new Map<string, string[]>();
  for (const x of idx.map.sentences) {
    // a caption names its own figure or table at its start, so reading the caption keeps the picture clear
    if (x.kind === "caption") {
      const m = /^(Fig(?:ure)?|Table|Tab)\.?\s*(\d{1,2}|[IVX]{1,4})/i.exec(x.text);
      if (m) {
        const key = `${/^t/i.test(m[1]) ? "table" : "figure"}:${m[2].toUpperCase()}`;
        named.set(key, [...(named.get(key) ?? []), x.id]);
      }
      continue;
    }
    if (x.kind !== "body") continue;
    for (const kind of ["figure", "table", "equation"] as const) {
      for (const m of x.text.matchAll(NAMED[kind])) {
        const key = `${kind}:${m[1].toUpperCase()}`;
        const list = named.get(key) ?? [];
        if (list[list.length - 1] !== x.id) list.push(x.id);
        named.set(key, list);
      }
    }
  }
  return all.map((o) => {
    // the body line closest to the object on its page, counting only lines beside it in its column
    let near: string | null = null;
    let best = Infinity;
    const [x0, y0, x1, y1] = o.rect;
    for (const x of idx.byPage[o.page] ?? []) {
      if (x.kind !== "body") continue;
      for (const r of x.rects) {
        if (r[0] !== o.page || Math.min(r[3], x1) - Math.max(r[1], x0) <= 0) continue;
        const d = r[4] < y0 ? y0 - r[4] : r[2] > y1 ? r[2] - y1 : 0;
        if (d < best) {
          best = d;
          near = x.id;
        }
      }
    }
    return { ...o, near, mentions: named.get(`${o.kind}:${o.n.toUpperCase()}`) ?? [] };
  });
}

/** A sentence line lies inside an object's box. */
const within = (r: Rect, box: [number, number, number, number]) => r[1] >= box[0] - 2 && r[3] <= box[2] + 2 && r[2] >= box[1] - 2 && r[4] <= box[3] + 2;

export function Desk(props: {
  sha: string;
  idx: PaperIndex;
  analysis: Analysis | null;
  facetsOn: Record<Facet, boolean>;
  readingSid: string | null;
  initialSid: string | null;
  currentSection: string | null;
  onReading: (sid: string) => void;
  cites: CiteMark[];
  jump: { id: string; n: number; read: boolean } | null;
  pickMode: boolean;
  onPickSentence: (id: string) => void;
  onAsk: (ids: string[], question?: string) => void;
  onSectionSummary: (sectionId: string) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpenPaper: (p: { sha: string; path?: string }) => void;
  overlay?: React.ReactNode;
  /** the companion's cards for this paper */
  guide: GuideData | null;
  /** on the phone: a way back to the library, and a button that brings up the assistant */
  onBack?: () => void;
  onAssistant?: () => void;
}) {
  const { sha, idx, analysis, facetsOn, readingSid, currentSection, cites, pickMode } = props;
  const pages = idx.map.pages;
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scale, setScale] = useState<number | null>(null);
  const [visible, setVisible] = useState<Set<number>>(new Set([0, 1]));
  const [pageNo, setPageNo] = useState(0);
  const [hlAll, setHlAll] = useState(true);
  const [density, setDensity] = useState<Density>(2);
  const [hlMenu, setHlMenu] = useState(false);
  const [trMenu, setTrMenu] = useState(false);
  const [focus, setFocus] = useState(false);
  const [focusMenu, setFocusMenu] = useState(false);
  const [focusUnit, setFocusUnitState] = useState<FocusUnit>(() => (localStorage.getItem("galpi:focus-unit") === "paragraph" ? "paragraph" : "section"));
  const setFocusUnit = (u: FocusUnit) => {
    setFocusUnitState(u);
    localStorage.setItem("galpi:focus-unit", u);
  };
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [findAt, setFindAt] = useState(-1);
  const [sel, setSel] = useState<string[]>([]);
  // notes on the page: the open one is a card, the rest sit folded as a chip beside their sentences
  const [notes, setNotes] = useState<Note[]>([]);
  const [openNote, setOpenNote] = useState<string | null>(null);
  const [dropAsk, setDropAsk] = useState(false);
  const [more, setMore] = useState("");
  const notesLoaded = useRef<string | null>(null);
  const noteTimer = useRef<number | undefined>(undefined);
  const notePending = useRef<(() => void) | null>(null);
  useEffect(() => {
    let dead = false;
    notesLoaded.current = null;
    setNotes([]);
    setOpenNote(null);
    api.notes(sha).then(
      (ns) => {
        if (dead) return;
        setNotes(ns.map((n) => ({ ...n, thread: n.thread ?? [] })));
        notesLoaded.current = sha;
      },
      () => {
        if (!dead) notesLoaded.current = sha;
      },
    );
    return () => {
      dead = true;
      // a change still waiting to be kept goes out now, before another paper takes over
      window.clearTimeout(noteTimer.current);
      notePending.current?.();
      notePending.current = null;
    };
  }, [sha]);
  /** change the notes and keep them, a moment later, with the paper */
  const changeNotes = useCallback(
    (f: (ns: Note[]) => Note[]) => {
      setNotes((ns) => {
        const next = f(ns);
        if (notesLoaded.current === sha) {
          const keep = () => {
            notePending.current = null;
            api.saveNotes(sha, next.map(({ error: _e, ...n }) => ({ ...n, thread: n.thread.filter((t) => t.a) }))).catch(() => {});
          };
          notePending.current = keep;
          window.clearTimeout(noteTimer.current);
          noteTimer.current = window.setTimeout(keep, 500);
        }
        return next;
      });
    },
    [sha],
  );
  const note = openNote ? notes.find((n) => n.id === openNote) ?? null : null;
  const [term, setTerm] = useState<{ i: number; text?: string } | null>(null);
  const [refData, setRefData] = useState<{ markers: CitationMarker[]; entries: Map<number, RefEntry> } | null>(null);
  const [refPop, setRefPop] = useState<number | null>(null);
  const [tr, setTr] = useState<TrPanel | null>(null);
  const [trHover, setTrHover] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null);
  const [marks, setMarks] = useState<Record<string, Facet>>(() => loadMarks(sha));
  const ready = useRef(false);

  // ---- load the PDF -------------------------------------------------------
  useEffect(() => {
    let dead = false;
    let loaded: PDFDocumentProxy | null = null;
    (async () => {
      try {
        // the phone reads the PDF from what it keeps, or fetches it from the PC and keeps it
        const d = await loadPdf(isPhone() ? await pdfBytes(sha) : await api.fileUrl(sha));
        if (dead) return void d.loadingTask.destroy();
        loaded = d;
        setDoc(d);
      } catch (e) {
        if (!dead) setLoadError(`PDF를 열지 못했어요: ${(e as Error).message}`);
      }
    })();
    return () => {
      dead = true;
      loaded?.loadingTask.destroy();
    };
  }, [sha]);

  // ---- citations in the text (found once per paper by the engine) --------------
  useEffect(() => {
    let dead = false;
    api
      .citations(sha)
      .then((r) => !dead && setRefData({ markers: r.markers, entries: new Map(r.refs.map((e) => [e.n, e])) }))
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [sha]);
  const markersByPage = useMemo(() => {
    const m = new Map<number, number[]>();
    refData?.markers.forEach((mk, i) => m.set(mk.page, [...(m.get(mk.page) ?? []), i]));
    return m;
  }, [refData]);

  // ---- layout ---------------------------------------------------------------
  const maxW = useMemo(() => Math.max(...pages.map((p) => p[0])), [pages]);
  useLayoutEffect(() => {
    if (scale !== null || !scroller.current) return;
    // the phone fits the page to the screen's width (fingers zoom in); the PC keeps text readable at 80%
    const phone = isPhone();
    const w = scroller.current.clientWidth - (phone ? 16 : 48);
    setScale(Math.min(1.6, Math.max(phone ? 0.4 : 0.8, w / maxW)));
  }, [scale, maxW]);
  const s = scale ?? 1;
  const offsets = useMemo(() => {
    const out: number[] = [];
    let y = PAD_TOP;
    for (const [, h] of pages) {
      out.push(y);
      y += h * s + GAP;
    }
    return out;
  }, [pages, s]);

  const pageAt = useCallback(
    (y: number) => {
      let p = 0;
      for (let i = 0; i < offsets.length; i++) if (offsets[i] <= y) p = i;
      return p;
    },
    [offsets],
  );

  const scrollToSentence = useCallback(
    (id: string, frac = 0.3, smooth = true) => {
      const el = scroller.current;
      const sent = idx.byId.get(id);
      if (!el || !sent?.rects.length) return;
      const r = sent.rects[0];
      const top = offsets[r[0]] + r[2] * s - el.clientHeight * frac;
      el.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
    },
    [idx, offsets, s],
  );

  // first time: go back to where the user stopped
  useEffect(() => {
    if (ready.current || scale === null || !doc) return;
    if (props.initialSid) scrollToSentence(props.initialSid, 0.3, false);
    const t = setTimeout(() => (ready.current = true), 300);
    return () => clearTimeout(t);
  }, [scale, doc, props.initialSid, scrollToSentence]);

  // keep a point of the paper in place while zooming: the reading line, or the pointer when pinching
  const anchor = useRef<{ page: number; pt: number; frac: number; x?: number; ratio?: number } | null>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const zoomTo = useCallback(
    (next: number, at?: { x: number; y: number }) => {
      const el = scroller.current;
      const target = Math.min(3, Math.max(0.5, Math.round(next * 100) / 100));
      if (el && scale) {
        const frac = at ? at.y / el.clientHeight : 0.3;
        const line = el.scrollTop + el.clientHeight * frac;
        const p = pageAt(line);
        anchor.current = { page: p, pt: (line - offsets[p]) / scale, frac, x: at?.x, ratio: target / scale };
      }
      setScale(target);
    },
    [scale, pageAt, offsets],
  );
  useLayoutEffect(() => {
    const a = anchor.current;
    const el = scroller.current;
    // a pinch shows its zoom as a transform until the pages are drawn at the new size
    if (pagesRef.current) pagesRef.current.style.transform = "";
    if (!a || !el) return;
    anchor.current = null;
    el.scrollTop = offsets[a.page] + a.pt * s - el.clientHeight * a.frac;
    if (a.x !== undefined && a.ratio) el.scrollLeft = (el.scrollLeft + a.x) * a.ratio - a.x;
  }, [offsets, s]);

  // Pinch (the touchpad sends it as Ctrl+wheel) and Ctrl+mouse wheel. While the fingers move, the
  // pages follow them as a transform around the pointer; once they rest, the pages are drawn again
  // at the new size, with the same spot under the pointer.
  const pinch = useRef<{ factor: number; x: number; y: number; timer: number } | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const cur = scale ?? 1;
      const box = el.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      // a touchpad sends many small steps; a mouse wheel sends one notch of about 100
      const step = Math.abs(e.deltaY) < 50 && e.deltaMode === 0 ? Math.exp(-e.deltaY / 100) : e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const pages = pagesRef.current;
      let g = pinch.current;
      if (!g) {
        // the point the pages grow around is fixed when the gesture starts, before any transform
        g = { factor: 1, x, y, timer: 0 };
        if (pages) {
          const pb = pages.getBoundingClientRect();
          pages.style.transformOrigin = `${e.clientX - pb.left}px ${e.clientY - pb.top}px`;
        }
      }
      g.factor = Math.min(3 / cur, Math.max(0.5 / cur, g.factor * step));
      window.clearTimeout(g.timer);
      pinch.current = g;
      if (pages) pages.style.transform = `scale(${g.factor})`;
      g.timer = window.setTimeout(() => {
        const done = pinch.current;
        pinch.current = null;
        if (!done) return;
        if (Math.abs(done.factor - 1) < 0.01) {
          if (pagesRef.current) pagesRef.current.style.transform = "";
          return;
        }
        zoomTo(cur * done.factor, { x: done.x, y: done.y });
      }, 160);
    };
    el.addEventListener("wheel", wheel, { passive: false });

    // two fingers on a touch screen: the same pinch, around the point between the fingers
    let touch: { d: number; x: number; y: number; factor: number } | null = null;
    const spread = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const tstart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      const box = el.getBoundingClientRect();
      const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const my = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      touch = { d: spread(e.touches), x: mx - box.left, y: my - box.top, factor: 1 };
      const pages = pagesRef.current;
      if (pages) {
        const pb = pages.getBoundingClientRect();
        pages.style.transformOrigin = `${mx - pb.left}px ${my - pb.top}px`;
      }
    };
    const tmove = (e: TouchEvent) => {
      if (!touch || e.touches.length !== 2) return;
      e.preventDefault();
      const cur = scale ?? 1;
      touch.factor = Math.min(3 / cur, Math.max(0.5 / cur, spread(e.touches) / touch.d));
      if (pagesRef.current) pagesRef.current.style.transform = `scale(${touch.factor})`;
    };
    const tend = (e: TouchEvent) => {
      if (!touch || e.touches.length >= 2) return;
      const done = touch;
      touch = null;
      if (Math.abs(done.factor - 1) < 0.01) {
        if (pagesRef.current) pagesRef.current.style.transform = "";
        return;
      }
      zoomTo((scale ?? 1) * done.factor, { x: done.x, y: done.y });
    };
    el.addEventListener("touchstart", tstart, { passive: true });
    el.addEventListener("touchmove", tmove, { passive: false });
    el.addEventListener("touchend", tend);
    el.addEventListener("touchcancel", tend);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchstart", tstart);
      el.removeEventListener("touchmove", tmove);
      el.removeEventListener("touchend", tend);
      el.removeEventListener("touchcancel", tend);
    };
  }, [zoomTo, scale]);

  // ---- scrolling: visible pages, page number, reading position ----------------
  const saveTimer = useRef<number>(0);
  const [ahead, setAhead] = useState<string | null>(null);
  // Two columns: going back up a page after its lower part means the right column is being read.
  const turn = useRef<{ page: number; low: number; right: boolean }>({ page: -1, low: 0, right: false });
  const jumping = useRef(false);
  const onReadingRef = useRef(props.onReading);
  onReadingRef.current = props.onReading;
  const settleRef = useRef<() => void>(() => {});
  // After the reader clicks a sentence, the guess from the scroll position waits until they have
  // scrolled half a screen away from where they clicked.
  const pinned = useRef<{ top: number } | null>(null);
  const pinReading = (id: string) => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = { top: el.scrollTop };
    window.clearTimeout(saveTimer.current);
    onReadingRef.current(id);
  };
  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const top = el.scrollTop;
    const bottom = top + el.clientHeight;
    const vis = new Set<number>();
    pages.forEach(([, h], i) => {
      const a = offsets[i];
      const b = a + h * s;
      if (b > top - 900 && a < bottom + 900) vis.add(i);
    });
    setVisible((old) => (old.size === vis.size && [...vis].every((v) => old.has(v)) ? old : vis));
    settleRef.current();
    const line = top + el.clientHeight * 0.3;
    const p = pageAt(line);
    setPageNo(p);
    if (!ready.current) return;
    const t = turn.current;
    if (t.page !== p) turn.current = { page: p, low: top, right: false };
    else {
      t.low = Math.max(t.low, top);
      if (t.low - top > el.clientHeight * 0.25) t.right = true;
    }
    const mid = pages[p][0] / 2 - 4;
    const turned = turn.current.right && (idx.byPage[p] ?? []).filter((x) => isReadable(x) && rectsOn(x.rects, p).some((q) => q[1] >= mid)).length > 5;
    const inColumn = (x: { rects: Rect[] }) => !turned || rectsOn(x.rects, p).some((q) => q[1] >= mid);
    // the companion speaks a little ahead of the reading line, while its card still has room above
    const aheadY = top + el.clientHeight * 0.46;
    const ap = pageAt(aheadY);
    const aheadPt = (aheadY - offsets[ap]) / s;
    const next = (idx.byPage[ap] ?? []).find((x) => isReadable(x) && (ap !== p || inColumn(x)) && rectsOn(x.rects, ap).some((q) => q[4] >= aheadPt && (ap !== p || !turned || q[1] >= mid)));
    if (next) setAhead(next.id);
    if (pinned.current) {
      if (Math.abs(top - pinned.current.top) < el.clientHeight * 0.5) return;
      pinned.current = null;
    }
    const ptY = (line - offsets[p]) / s;
    const cands = (idx.byPage[p] ?? []).filter((x) => isReadable(x) && inColumn(x));
    let pick = cands[cands.length - 1];
    for (const c of cands) {
      const rs = rectsOn(c.rects, p);
      if (rs.length && Math.max(...rs.map((r) => r[4])) >= ptY) {
        pick = c;
        break;
      }
    }
    // On a page, the ribbon only moves forward: with two columns the line on screen cannot tell
    // which column is being read, so going back up to the top of the next column keeps the mark.
    // Moving to an earlier page, or jumping there, moves it back.
    const cur = readingSid ? idx.byId.get(readingSid) : null;
    if (jumping.current) return window.clearTimeout(saveTimer.current);
    if (pick && cur && cur.rects[0]?.[0] === p && (idx.order.get(pick.id) ?? 0) < (idx.order.get(cur.id) ?? 0)) return;
    if (pick && pick.id !== readingSid) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => onReadingRef.current(pick.id), 250);
    }
  }, [pages, offsets, s, pageAt, idx, readingSid]);
  useEffect(() => {
    onScroll();
  }, [offsets, onScroll]);

  // ---- coming back after a jump ----------------------------------------------------
  // Before a jump (contents, a cited sentence, search, translation) the spot on screen is kept,
  // so Alt+←, the mouse's back button or the chip on the desk return to it; Alt+→ goes forward again.
  type Spot = { page: number; pt: number };
  const backStack = useRef<Spot[]>([]);
  const fwdStack = useRef<Spot[]>([]);
  const lastJump = useRef(0);
  const [backN, setBackN] = useState(0);
  const spotNow = useCallback((): Spot | null => {
    const el = scroller.current;
    if (!el || !offsets.length) return null;
    const p = pageAt(el.scrollTop);
    return { page: p, pt: (el.scrollTop - offsets[p]) / s };
  }, [pageAt, offsets, s]);
  const spotY = useCallback((sp: Spot) => (offsets[sp.page] ?? 0) + sp.pt * s, [offsets, s]);
  const remember = useCallback(() => {
    const el = scroller.current;
    const sp = spotNow();
    if (!el || !sp) return;
    lastJump.current = Date.now();
    const top = backStack.current[backStack.current.length - 1];
    if (top && Math.abs(spotY(top) - spotY(sp)) < el.clientHeight * 0.5) return;
    backStack.current = [...backStack.current, sp].slice(-20);
    fwdStack.current = [];
    setBackN(backStack.current.length);
  }, [spotNow, spotY]);
  const travel = useCallback(
    (dir: "back" | "forward") => {
      const from = dir === "back" ? backStack : fwdStack;
      const to = dir === "back" ? fwdStack : backStack;
      const sp = from.current.pop();
      const el = scroller.current;
      if (!sp || !el) return;
      const here = spotNow();
      if (here) to.current.push(here);
      lastJump.current = Date.now();
      el.scrollTo({ top: spotY(sp), behavior: "auto" });
      setBackN(backStack.current.length);
    },
    [spotNow, spotY],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      travel(e.key === "ArrowLeft" ? "back" : "forward");
    };
    // the mouse's side buttons
    const mouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      travel(e.button === 3 ? "back" : "forward");
    };
    window.addEventListener("keydown", key);
    window.addEventListener("mouseup", mouse);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("mouseup", mouse);
    };
  }, [travel]);
  // scrolling back to the kept spot by hand counts as coming back
  const settleBack = useCallback(() => {
    const el = scroller.current;
    const top = backStack.current[backStack.current.length - 1];
    if (!el || !top || Date.now() - lastJump.current < 1200) return;
    if (Math.abs(spotY(top) - el.scrollTop) < el.clientHeight * 0.25) {
      backStack.current = backStack.current.slice(0, -1);
      setBackN(backStack.current.length);
    }
  }, [spotY]);
  settleRef.current = settleBack;

  // ---- jumps from the sidebar and the chat --------------------------------------
  useEffect(() => {
    if (!props.jump) return;
    remember();
    pinned.current = null;
    // a jump from the contents moves the bookmark; a look at a cited sentence does not
    jumping.current = true;
    window.clearTimeout(saveTimer.current);
    if (props.jump.read) onReadingRef.current(props.jump.id);
    scrollToSentence(props.jump.id, 0.3);
    setFlash({ id: props.jump.id, n: props.jump.n });
    const t = setTimeout(() => setFlash(null), 1700);
    const u = setTimeout(() => (jumping.current = false), 1000);
    return () => {
      clearTimeout(t);
      clearTimeout(u);
      jumping.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.jump, scrollToSentence]);

  // ---- selection ----------------------------------------------------------------
  const clearSel = useCallback(() => {
    setSel([]);
    // the open note folds into its chip instead of going away
    setOpenNote(null);
    setDropAsk(false);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        clearSel();
        setTerm(null);
        setRefPop(null);
        setFigPop(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFinding(true);
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        zoomTo(s + 0.1);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "-") {
        e.preventDefault();
        zoomTo(s - 0.1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [clearSel, zoomTo, s]);

  const onPageClick = (page: number, e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button, input, textarea, .pcard, .term-pop, .ref-pop, .pickbar, .note-chip, .guide-card")) return;
    setFigPop(null);
    const box = e.currentTarget.getBoundingClientRect();
    const hit = hitTest(idx, page, (e.clientX - box.left) / s, (e.clientY - box.top) / s);
    setTerm(null);
    setRefPop(null);
    if (!hit) return clearSel();
    if (pickMode) return props.onPickSentence(hit.id);
    // a click says "I am reading here": the ribbon and the current section move to this sentence
    pinReading(hit.id);
    if (e.shiftKey && sel.length) setSel(range(idx, sel[0], hit.id));
    else setSel(sel.length === 1 && sel[0] === hit.id ? [] : [hit.id]);
    setOpenNote(null);
    setDropAsk(false);
  };

  const runCard = async (kind: Note["kind"]) => {
    const ids = sel;
    if (!ids.length) return;
    setSel([]);
    setDropAsk(false);
    // the same sentences asked the same way open the note they already have
    const have = notes.find((n) => n.kind === kind && sameIds(n.ids, ids));
    if (have) {
      setOpenNote(have.id);
      if (!have.error) return;
    }
    const id = have?.id ?? `n${Date.now().toString(36)}`;
    if (!have) changeNotes((ns) => [...ns, { id, kind, ids, thread: [], at: Date.now() }]);
    else changeNotes((ns) => ns.map((n) => (n.id === id ? { ...n, error: undefined } : n)));
    setOpenNote(id);
    setMore("");
    try {
      if (kind === "explain") {
        const r = await api.explain(sha, ids);
        changeNotes((ns) => ns.map((n) => (n.id === id ? { ...n, text: r.text } : n)));
      } else {
        const r = await api.translate(sha, ids);
        changeNotes((ns) => ns.map((n) => (n.id === id ? { ...n, items: r.items } : n)));
      }
    } catch (e) {
      changeNotes((ns) => ns.map((n) => (n.id === id ? { ...n, error: (e as Error).message } : n)));
    }
  };

  /** ask about a figure, table or equation in its pop-up: the thread is kept as a note on that object */
  const askInObject = async (kind: ObjectKind, n: string, question: string) => {
    const q = question.trim();
    if (!q) return;
    const have = notes.find((x) => x.kind === kind && x.n === n);
    const id = have?.id ?? `o${kind[0]}${n}-${Date.now().toString(36)}`;
    const before = have?.thread.filter((t) => t.a) ?? [];
    const at = have ? have.thread.length : 0;
    changeNotes((ns) =>
      have ? ns.map((x) => (x.id === id ? { ...x, thread: [...x.thread, { q }] } : x)) : [...ns, { id, kind, n, ids: [], thread: [{ q }], at: Date.now() }],
    );
    try {
      const r = await api.objectAsk(sha, kind, n, before, q);
      changeNotes((ns) => ns.map((x) => (x.id === id ? { ...x, thread: x.thread.map((t, i) => (i === at ? { q, a: r.text } : t)) } : x)));
    } catch (e) {
      changeNotes((ns) => ns.map((x) => (x.id === id ? { ...x, thread: x.thread.map((t, i) => (i === at ? { q, error: (e as Error).message } : t)) } : x)));
    }
  };

  /** ask a question inside a note: the answer comes back into the note, not the side chat */
  const askInNote = async (n: Note, question: string) => {
    const q = question.trim();
    if (!q) return;
    setMore("");
    const at = n.thread.length;
    changeNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, thread: [...x.thread, { q }] } : x)));
    const base = n.kind !== "translate" ? n.text ?? "" : (n.items ?? []).map((x) => x.ko).join(" ");
    try {
      const r = await api.noteAsk(sha, n.ids, base, n.thread.filter((t) => t.a), q);
      changeNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, thread: x.thread.map((t, i) => (i === at ? { q, a: r.text } : t)) } : x)));
    } catch (e) {
      changeNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, thread: x.thread.map((t, i) => (i === at ? { q, error: (e as Error).message } : t)) } : x)));
    }
  };

  const setMark = (f: Facet) => {
    setMarks((m) => {
      const next = { ...m };
      const same = sel.every((id) => m[id] === f);
      for (const id of sel) {
        if (same) delete next[id];
        else next[id] = f;
      }
      localStorage.setItem(marksKey(sha), JSON.stringify(next));
      return next;
    });
  };

  // ---- translation of a section or a page -----------------------------------------------
  const translateIds = async (title: string, ids: string[]) => {
    setTrMenu(false);
    if (!ids.length) return;
    setTr({ title, ids });
    try {
      const r = await api.translate(sha, ids);
      setTr((t) => (t && t.ids === ids ? { ...t, items: new Map(r.items.map((x) => [x.id, x.ko])) } : t));
    } catch (e) {
      setTr((t) => (t && t.ids === ids ? { ...t, error: (e as Error).message } : t));
    }
  };

  // ---- sentence links inside pop-ups: hover shows the sentence, click goes there -----------
  const [popCite, setPopCite] = useState<CiteMark | null>(null);
  const goSentence = (id: string) => {
    remember();
    scrollToSentence(id, 0.35);
    setFlash({ id, n: Date.now() });
  };
  const popLinks = { exists: (id: string) => idx.byId.has(id), onHover: setPopCite, onJump: goSentence } satisfies Omit<CiteHandlers, "numbers">;

  // ---- figures: a G at each one's corner opens Claude's explanation -----------------------
  const [objs, setObjs] = useState<PaperObjects>(NO_OBJECTS);
  // which explanation is open (a figure, table or equation), and which way it opens so it stays on screen
  const [figPop, setFigPop] = useState<{ kind: ObjectKind; n: string; up: boolean; room: number } | null>(null);
  useEffect(() => {
    let dead = false;
    setObjs(NO_OBJECTS);
    setFigPop(null);
    api.paperFigures(sha).then(
      (r) => !dead && setObjs({ figures: r.figures ?? [], tables: r.tables ?? [], equations: r.equations ?? [] }),
      () => {},
    );
    return () => {
      dead = true;
    };
  }, [sha]);
  // every object with where it sits in the text: the sentence nearest to it and the sentences that name it
  const placed = useMemo(() => placeObjects(idx, objs), [idx, objs]);

  const layerRef = useRef(new Map<number, HTMLDivElement>());
  // pop-ups lie on the paper like sticky notes: they grow and shrink with it
  const popK = s / PAPER_REF_SCALE;
  /** a pop-up's left edge on page p, kept inside the part of the page that is on screen */
  const popLeft = (p: number, want: number, width: number) => {
    const sc = scroller.current;
    const page = pagesRef.current?.children[p] as HTMLElement | undefined;
    const pw = pages[p][0] * s;
    const a = sc && page ? sc.scrollLeft - page.offsetLeft : 0;
    const b = sc && page ? a + sc.clientWidth : pw;
    const lo = Math.max(8, a + 8);
    const hi = Math.min(pw, b) - width - 8;
    return Math.max(lo, Math.min(want, hi));
  };
  /** which way a pop-up opened from this element has room on screen, below the toolbar */
  const roomFrom = (el: Element, tall: number) => {
    const b = el.getBoundingClientRect();
    const v = scroller.current!.getBoundingClientRect();
    const below = v.bottom - b.bottom - 12;
    const above = b.top - v.top - 72;
    const up = below < tall && above > below;
    return { up, room: Math.max(260, Math.min(560, up ? above : below)) };
  };
  const refPlace = useRef({ up: false, room: 500 });

  // ---- the whole paper -----------------------------------------------------------------
  const allIds = useMemo(() => idx.map.sentences.filter(isReadable).map((x) => x.id), [idx]);
  const takeWhole = (w: WholeTranslation) =>
    setTr((t) =>
      t && t.whole
        ? { ...t, items: new Map(Object.entries(w.items)), whole: { state: w.state, done: w.done, total: w.total }, error: w.state === "error" ? (w.error ?? "번역하다 멈췄어요.") : undefined }
        : t,
    );
  const translateWhole = async () => {
    setTrMenu(false);
    setTr({ title: "논문 전체 번역", ids: allIds, items: new Map(), whole: { state: "running", done: 0, total: allIds.length } });
    try {
      takeWhole(await api.translateAll(sha));
    } catch (e) {
      setTr((t) => (t && t.whole ? { ...t, error: (e as Error).message, whole: { ...t.whole, state: "error" } } : t));
    }
  };
  const wholeRunning = tr?.whole?.state === "running";
  useEffect(() => {
    if (!wholeRunning) return;
    const t = window.setInterval(() => {
      api.translations(sha).then(takeWhole, () => {});
    }, 2500);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wholeRunning, sha]);
  // the panel keeps the section being read in view, unless the reader is busy in the panel
  const trList = useRef<HTMLOListElement>(null);
  const trBusy = useRef(false);
  const alignTr = (smooth: boolean) => {
    if (!currentSection || trBusy.current) return;
    const box = trList.current;
    const head = box?.querySelector<HTMLElement>(`[data-sec="${CSS.escape(currentSection)}"]`);
    if (!box || !head) return;
    const top = head.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 6;
    box.scrollTo({ top, behavior: smooth && !reducedMotion() ? "smooth" : "auto" });
  };
  // when the reader moves to another section, glide there
  useEffect(() => {
    if (tr?.whole) alignTr(true);
  }, [currentSection, !!tr?.whole]); // eslint-disable-line react-hooks/exhaustive-deps
  // translations arriving change the heights above: keep the section where it was
  const trCount = tr?.whole ? (tr.items?.size ?? 0) : -1;
  useLayoutEffect(() => {
    if (trCount >= 0) alignTr(false);
  }, [trCount]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- search ---------------------------------------------------------------------
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return idx.map.sentences.filter((x) => x.text.toLowerCase().includes(q)).map((x) => x.id);
  }, [query, idx]);
  useEffect(() => setFindAt(-1), [query]);
  const goFind = (d: number) => {
    if (!matches.length) return;
    const i = findAt < 0 ? (d < 0 ? matches.length - 1 : 0) : (findAt + d + matches.length) % matches.length;
    if (findAt < 0) remember();
    setFindAt(i);
    scrollToSentence(matches[i], 0.35);
  };

  // ---- the companion: the last card reached while reading unfolds; the rest wait as marks --------
  const gprefs = useGuidePrefs();
  const [guess, makeGuess] = useGuess(sha);
  const stops = useMemo(() => guideStops(props.guide, gprefs, idx, guess), [props.guide, gprefs, idx, guess]);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [handGuide, setHandGuide] = useState<string | null>(null);
  const reachedGuide = useMemo(() => {
    if (!readingSid) return null;
    const at = Math.max(idx.order.get(readingSid) ?? -1, ahead ? idx.order.get(ahead) ?? -1 : -1);
    let last: GuideStop | null = null;
    for (const g of stops) if (idx.order.get(g.id)! <= at) last = g;
    // a card stays a few sentences, then folds by itself
    return last && at - idx.order.get(last.id)! <= 8 ? last.id : null;
  }, [stops, readingSid, ahead, idx]);
  // a card opened by hand gives way when reading goes on to a later one; the cards that the page
  // passes on its way to a mark clicked on the map do not count
  const handAt = useRef(0);
  const openByHand = (id: string) => {
    handAt.current = Date.now();
    setHandGuide(id);
  };
  useEffect(() => {
    if (Date.now() - handAt.current < 1500) return;
    setHandGuide((h) => (h && reachedGuide && idx.order.get(reachedGuide)! > idx.order.get(h)! ? null : h));
  }, [reachedGuide, idx]);
  // one thing at a time on the page: a picked sentence or an open pop-up folds the card
  const pageBusy = sel.length > 0 || !!openNote || !!term || refPop !== null || !!figPop || pickMode;
  const openGuide = pageBusy ? null : (handGuide ?? (reachedGuide && !folded.has(reachedGuide) ? reachedGuide : null));
  const foldGuide = (id: string) => {
    setHandGuide(null);
    setFolded((f) => new Set(f).add(id));
  };
  const guideNote = (id: string) => notes.find((n) => n.kind === "guide" && n.ids[0] === id);
  /** go on asking from a card: the thread is a note on the card's sentence */
  const askFromGuide = (g: GuideStop) => {
    const have = guideNote(g.id);
    const id = have?.id ?? `g${Date.now().toString(36)}`;
    if (!have) changeNotes((ns) => [...ns, { id, kind: "guide", ids: [g.id], text: g.text, thread: [], at: Date.now() }]);
    setMore("");
    setDropAsk(false);
    setOpenNote(id);
  };
  const mapH = offsets.length ? offsets[offsets.length - 1] + pages[pages.length - 1][1] * s + PAD_BOTTOM : 1;
  const mapAt = (id: string) => {
    const r = idx.byId.get(id)?.rects[0];
    return r ? (offsets[r[0]] + r[2] * s) / mapH : null;
  };
  const guideUi = (p: number) => {
    const g = openGuide ? stops.find((x) => x.id === openGuide) : null;
    const first = g ? idx.byId.get(g.id)?.rects[0] : undefined;
    if (!g || !first || first[0] !== p) return null;
    // on the phone the page is small, so the card keeps a size that can be read
    const k = Math.max(popK, isPhone() ? 0.95 : 0.75);
    const room = Math.min(pages[p][0] * s, scroller.current?.clientWidth ?? Infinity) - 16;
    // no wider than the column it is in, so the other column stays readable
    const col = Math.max(0, ...(idx.byPage[p] ?? []).flatMap((x) => rectsOn(x.rects, p).filter((r) => Math.abs(r[1] - first[1]) < 14).map((r) => r[3] - r[1])));
    const width = Math.min(GUIDE_W, room / k, Math.max(280, (col * s + 24) / k));
    const left = popLeft(p, first[1] * s - 12, width * k);
    return (
      <GuideCard
        key={g.id}
        stop={g}
        left={left}
        bottom={pages[p][1] * s - first[2] * s + 9}
        width={width}
        k={k}
        tail={Math.max(16, Math.min(width - 30, (first[1] * s - left) / k + 10))}
        guess={guess}
        onGuess={makeGuess}
        asked={guideNote(g.id)?.thread.filter((t) => t.a).length ?? 0}
        onAsk={() => askFromGuide(g)}
        onFold={() => foldGuide(g.id)}
        cite={popLinks}
      />
    );
  };

  // ---- what goes on each page ---------------------------------------------------------
  const hl = visibleHighlights(analysis, facetsOn, density, hlAll);
  const hlById = new Map(hl.map((h) => [h.id, h.facet]));
  for (const [id, f] of Object.entries(marks)) if (facetsOn[f]) hlById.set(id, f);
  const citeById = new Map((popCite ? [...cites, popCite] : cites).map((c) => [c.id, c.n]));
  const matchSet = new Set(matches);
  const selSet = new Set(sel);
  const readingPara = readingSid ? idx.paraOf.get(readingSid) : undefined;
  const inFocus = (id: string) =>
    !focus || (focusUnit === "paragraph" ? readingPara !== undefined && idx.paraOf.get(id) === readingPara : idx.sectionOf.get(id) === currentSection);
  // a figure, table or equation stays clear when it sits in the part being read or that part names it
  const objInFocus = (o: Placed) => !focus || (o.near !== null && inFocus(o.near)) || o.mentions.some(inFocus);
  const readingSent = readingSid ? idx.byId.get(readingSid) : null;
  const curHeading = currentSection ? idx.byId.get(currentSection) : null;

  const selFirst = sel.length ? idx.byId.get(sel[0]) : null;
  const selLast = sel.length ? idx.byId.get(sel[sel.length - 1]) : null;

  const layer = (p: number) => {
    const [pw] = pages[p];
    const out: React.ReactNode[] = [];
    const sents = idx.byPage[p] ?? [];
    const pageObjs = placed.filter((o) => o.page === p);
    if (focus) {
      for (const o of pageObjs) {
        if (objInFocus(o)) continue;
        const [x0, y0, x1, y1] = o.rect;
        out.push(<div key={`vo${o.kind}${o.n}`} className="veil" style={{ left: x0 * s, top: y0 * s, width: (x1 - x0) * s, height: (y1 - y0) * s }} />);
      }
    }
    for (const x of sents) {
      const rs = rectsOn(x.rects, p);
      const f = hlById.get(x.id);
      const cite = citeById.get(x.id);
      const strong = cite !== undefined || trHover === x.id;
      // text inside a table or equation follows that object, which is veiled (or not) as a whole
      const inside = focus && rs.length > 0 && pageObjs.some((o) => rs.every((r) => within(r, o.rect)));
      if (focus && !inside && !inFocus(x.id)) {
        boxesOnPage(rs, p, s, 2).forEach((b, i) => out.push(<div key={`v${x.id}${i}`} className="veil" style={b} />));
        continue;
      }
      if (f && f !== "limitation") {
        boxesOnPage(rs, p, s, 0).forEach((b, i) =>
          out.push(
            <div
              key={`h${x.id}${i}`}
              className={`mark ${FACET_CLASS[f]}`}
              style={{ left: b.left - 1.5, top: b.top + 0.5, width: b.width + 3, height: b.height, opacity: strong ? 0.78 : 0.45 }}
            />,
          ),
        );
      } else if (strong) {
        boxesOnPage(rs, p, s, 0).forEach((b, i) => out.push(<div key={`c${x.id}${i}`} className="mark cite" style={{ left: b.left - 1.5, top: b.top + 0.5, width: b.width + 3, height: b.height }} />));
      }
      if (f === "limitation") {
        boxesOnPage(rs, p, s, 0).forEach((b, i) => out.push(<div key={`l${x.id}${i}`} className="underline lim" style={{ left: b.left, top: b.top + b.height - 0.5, width: b.width }} />));
      }
      if (matchSet.has(x.id)) {
        boxesOnPage(rs, p, s, 1).forEach((b, i) => out.push(<div key={`f${x.id}${i}`} className="mark find" style={{ ...b, opacity: matches[findAt] === x.id ? 1 : 0.45 }} />));
      }
      if (flash?.id === x.id) {
        boxesOnPage(rs, p, s, 1).forEach((b, i) => out.push(<div key={`fl${flash.n}${x.id}${i}`} className="mark flash" style={b} />));
      }
      if (note && !selSet.has(x.id) && note.ids.includes(x.id)) {
        boxesOnPage(rs, p, s, 0).forEach((b, i) => out.push(<div key={`n${x.id}${i}`} className="sel note-on" style={{ left: b.left - 1, top: b.top, width: b.width + 2, height: b.height + 1 }} />));
      }
      if (selSet.has(x.id)) {
        boxesOnPage(rs, p, s, 0).forEach((b, i) => out.push(<div key={`s${x.id}${i}`} className="sel" style={{ left: b.left - 1, top: b.top, width: b.width + 2, height: b.height + 1 }} />));
      }
      if (cite !== undefined && rs.length && x.rects[0][0] === p) {
        const bb = bbox(rs);
        out.push(
          <span key={`b${x.id}`} className="cite-badge" style={{ left: Math.min(bb.x1 * s + 3, pw * s - 20), top: rs[0][2] * s - 2 }} aria-hidden="true">
            {cite}
          </span>,
        );
      }
    }
    // in-text citations: open the reference pop-up (not in pick mode, where clicks choose sentences)
    if (!pickMode) {
      for (const i of markersByPage.get(p) ?? []) {
        const mk = refData!.markers[i];
        mk.rects.forEach((r, k) => {
          if (r[0] !== p) return;
          out.push(
            <button
              key={`r${i}-${k}`}
              type="button"
              className={`ref-hit ${refPop === i ? "on" : ""}`}
              aria-label={`참고문헌 ${mk.refs.map((n) => refData!.entries.get(n)?.label ?? n).join(", ")} 보기`}
              style={{ left: r[1] * s - 1.5, top: r[2] * s - 1, width: (r[3] - r[1]) * s + 3, height: (r[4] - r[2]) * s + 2 }}
              onClick={(e) => {
                e.stopPropagation();
                clearSel();
                setTerm(null);
                if (refPop !== i) refPlace.current = roomFrom(e.currentTarget, 420 * popK);
                setRefPop(refPop === i ? null : i);
              }}
            />,
          );
        });
      }
    }
    // terms
    analysis?.terms.forEach((t, i) => {
      if (!inFocus(t.id)) return;
      for (const b of boxesOnPage(t.rects ?? [], p, s, 0)) {
        out.push(
          <button
            key={`t${i}${b.left}`}
            type="button"
            className="term-hit"
            aria-label={`${t.term} 뜻 보기`}
            style={{ left: b.left, top: b.top, width: b.width, height: b.height + 1 }}
            onClick={async (e) => {
              e.stopPropagation();
              clearSel();
              setTerm({ i, text: t.definition || undefined });
              if (!t.definition) {
                try {
                  const r = await api.define(sha, t.term, t.id);
                  setTerm((cur) => (cur && cur.i === i ? { i, text: r.text } : cur));
                } catch (err) {
                  setTerm((cur) => (cur && cur.i === i ? { i, text: (err as Error).message } : cur));
                }
              }
            }}
          />,
        );
      }
    });
    // section summary button next to the heading being read
    if (curHeading && analysis) {
      const rs = rectsOn(curHeading.rects, p);
      if (rs.length) {
        const bb = bbox(rs);
        // after the heading if that spot is free (a run-in heading has text right after it), else before it, else above it
        const size = 24 / s;
        const spots = [
          { x: bb.x1 + 6 / s, y: bb.y0 - 5 / s },
          { x: bb.x0 - size - 6 / s, y: bb.y0 - 5 / s },
          { x: bb.x0, y: bb.y0 - size - 4 / s },
        ];
        const free = (c: { x: number; y: number }) =>
          c.x >= 0 &&
          c.x + size <= pw &&
          !sents.some(
            (o) => o.id !== curHeading.id && rectsOn(o.rects, p).some((r) => r[1] < c.x + size && r[3] > c.x && r[2] < c.y + size && r[4] > c.y),
          );
        const spot = spots.find(free) ?? spots[0];
        out.push(
          <button
            key="spark"
            type="button"
            className="sec-spark"
            aria-label="이 절 요약 보기"
            title="이 절 요약 보기"
            style={{ left: Math.min(spot.x * s, pw * s - 28), top: spot.y * s }}
            onClick={(e) => {
              e.stopPropagation();
              props.onSectionSummary(curHeading.id);
            }}
          >
            <GMark size={22} />
          </button>,
        );
      }
    }
    // a G at the top-left corner of each figure, table and equation: in the margin beside it if that
    // is empty, else just above it, else inside the corner
    for (const f of pageObjs) {
      const size = 30 / s;
      const [x0, y0] = f.rect;
      const spots = [
        { x: x0 - size - 4 / s, y: y0 + 2 / s },
        { x: x0, y: y0 - size - 4 / s },
        { x: x0 + 4 / s, y: y0 + 4 / s },
      ];
      const free = (c: { x: number; y: number }) =>
        c.x >= 2 / s &&
        c.y >= 2 / s &&
        !sents.some((o) => rectsOn(o.rects, p).some((r) => r[1] < c.x + size && r[3] > c.x && r[2] < c.y + size && r[4] > c.y));
      const spot = spots.find(free) ?? spots[2];
      const open = figPop?.kind === f.kind && figPop.n === f.n;
      const asked = notes.find((x) => x.kind === f.kind && x.n === f.n)?.thread.filter((t) => t.a).length ?? 0;
      const label = `${OBJECT_NAME[f.kind](f.n)} 설명 보기${asked ? `, 물은 것 ${asked}개` : ""}`;
      out.push(
        <button
          key={`${f.kind}${f.n}`}
          type="button"
          className={`fig-g ${open ? "on" : ""}`}
          aria-label={label}
          aria-expanded={open}
          title={label}
          style={{ left: spot.x * s, top: spot.y * s }}
          onClick={(e) => {
            e.stopPropagation();
            clearSel();
            setTerm(null);
            setRefPop(null);
            if (open) return setFigPop(null);
            setFigPop({ kind: f.kind, n: f.n, ...roomFrom(e.currentTarget, 420 * popK) });
          }}
        >
          <GMark size={22} />
          {asked > 0 && <span className="fig-g-count">{asked}</span>}
        </button>,
      );
    }
    // folded notes: a chip in the margin beside the first line of their sentences
    const placedChips: { x: number; y: number }[] = [];
    for (const g of stops) {
      if (g.id === openGuide) continue;
      const rs = rectsOn(idx.byId.get(g.id)!.rects, p);
      if (!rs.length || idx.byId.get(g.id)!.rects[0][0] !== p) continue;
      const size = 26;
      let x = Math.min(...rs.map((q) => q[1])) * s - size - 6;
      if (x < 2) x = 2;
      const y = rs[0][2] * s + ((rs[0][4] - rs[0][2]) * s - size) / 2;
      placedChips.push({ x, y });
      out.push(
        <GuideChip
          key={`guide${g.id}`}
          stop={g}
          x={x}
          y={y}
          asked={guideNote(g.id)?.thread.filter((t) => t.a).length ?? 0}
          onOpen={() => {
            clearSel();
            setTerm(null);
            setRefPop(null);
            setFigPop(null);
            openByHand(g.id);
          }}
        />,
      );
    }
    for (const n of notes) {
      // a question asked from a card is counted on the card's own mark
      if (n.id === openNote || (n.kind === "guide" && stops.some((g) => g.id === n.ids[0]))) continue;
      const first = idx.byId.get(n.ids[0]);
      const r = first?.rects.find((q) => q[0] === p);
      if (!first || !r || first.rects[0][0] !== p) continue;
      const lineRs = n.ids.flatMap((id) => rectsOn(idx.byId.get(id)?.rects ?? [], p));
      const x0 = Math.min(...lineRs.map((q) => q[1]));
      const size = 26;
      // the margin to the left of the text, or past its right end when there is no room there
      let x = x0 * s - size - 6;
      if (x < 2) x = Math.max(...lineRs.map((q) => q[3])) * s + 6;
      let y = r[2] * s + ((r[4] - r[2]) * s - size) / 2;
      while (placedChips.some((c) => Math.abs(c.x - x) < size && Math.abs(c.y - y) < size)) y += size + 4;
      placedChips.push({ x, y });
      const asked = n.thread.filter((t) => t.a).length;
      const label = `${NOTE_NAME[n.kind as "explain"]} 메모 펼치기${asked ? `, 질문 ${asked}개` : ""}`;
      out.push(
        <button
          key={`chip${n.id}`}
          type="button"
          className={`note-chip ${asked ? "has-q" : ""}`}
          aria-label={label}
          title={label}
          style={{ left: x, top: y }}
          onClick={(e) => {
            e.stopPropagation();
            setSel([]);
            setTerm(null);
            setRefPop(null);
            setFigPop(null);
            setDropAsk(false);
            setMore("");
            setOpenNote(n.id);
          }}
        >
          {n.kind !== "translate" ? <GMark size={14} /> : <Icon name="translate" size={13} />}
          {asked > 0 && <span className="note-count">{asked}</span>}
        </button>,
      );
    }
    // the ribbon runs down the right margin to the line being read
    if (readingSent && !focus) {
      const rs = rectsOn(readingSent.rects, p);
      if (rs.length) {
        const end = Math.max(...rs.map((r) => r[4])) * s + 6;
        out.push(
          <div key="ribbon" className="page-ribbon" role="img" aria-label="여기까지 읽음" style={{ left: (pw - 18) * s, height: Math.round(end) }} />,
        );
      }
    }
    return out;
  };

  const pickUi = (p: number) => {
    if (!selFirst || !selLast) return null;
    const out: React.ReactNode[] = [];
    const [pw] = pages[p];
    const firstRs = rectsOn(selFirst.rects, p);
    if (firstRs.length && selFirst.rects[0][0] === p) {
      const bb = bbox(sel.flatMap((id) => rectsOn(idx.byId.get(id)?.rects ?? [], p)));
      const left = Math.max(8, Math.min(bb.x1 * s - BAR_W, pw * s - BAR_W - 8));
      const top = Math.max(8, firstRs[0][2] * s - 50);
      out.push(
        <div key="bar" className="pickbar" role="toolbar" aria-label="고른 문장" style={{ left, top }} onClick={(e) => e.stopPropagation()}>
          <button type="button" className="item" onClick={() => runCard("explain")}>
            <GMark size={16} />
            풀어 쓰기
          </button>
          <button type="button" className="item" onClick={() => runCard("translate")}>
            <Icon name="translate" size={16} />
            번역
          </button>
          <button
            type="button"
            className="item"
            onClick={() => {
              props.onAsk(sel);
              clearSel();
            }}
          >
            <Icon name="chat" size={16} />
            묻기
          </button>
          <span className="sep" aria-hidden="true" />
          {(["result", "method", "novelty"] as Facet[]).map((f) => (
            <button key={f} type="button" className="dot" aria-label={`${{ result: "결과", method: "방법", novelty: "새로운 점" }[f as "result"]} 형광펜`} onClick={() => setMark(f)}>
              <span style={{ background: `var(--${FACET_CLASS[f]})` }} />
            </button>
          ))}
          <span className="sep" aria-hidden="true" />
          <button
            type="button"
            className="item"
            aria-label="복사"
            title="복사"
            style={{ width: 32, padding: 0, justifyContent: "center" }}
            onClick={() => navigator.clipboard?.writeText(textOf(idx, sel))}
          >
            <Icon name="copy" size={16} />
          </button>
        </div>,
      );
    }
    return out;
  };

  // the open note: under its sentences, holding the explanation and every question asked in it
  const noteUi = (p: number) => {
    if (!note) return null;
    const last = idx.byId.get(note.ids[note.ids.length - 1]);
    if (!last) return null;
    const lastRs = rectsOn(last.rects, p);
    const lastPage = last.rects[last.rects.length - 1]?.[0];
    if (!lastRs.length || lastPage !== p) return null;
    const bb = bbox(note.ids.flatMap((id) => rectsOn(idx.byId.get(id)?.rects ?? [], p)));
    const left = popLeft(p, bb.x1 * s - CARD_W * popK, CARD_W * popK);
    const top = Math.max(...lastRs.map((r) => r[4])) * s + 12;
    const title = NOTE_NAME[note.kind as "explain"];
    const n = note;
    const waiting = n.thread.some((t) => !t.a && !t.error);
    const cite = { ...popLinks, numbers: new Map<string, number>() };
    return (
      <Floating key={`note${n.id}`} kind="explain" className="pcard note-card" label={title} style={{ left, top }} k={popK}
        head={<>
          <h3>
            <span className="spark">{n.kind !== "translate" ? <GMark size={18} /> : <Icon name="translate" size={16} />}</span>
            {title}
          </h3>
          <div style={{ display: "flex", gap: 2 }}>
            <IconButton
              icon="panel_right"
              label="옆 대화에서 묻기"
              size="sm"
              onClick={() => {
                props.onAsk(n.ids);
                setOpenNote(null);
              }}
            />
            <PopTextButton />
            <IconButton icon="delete" label="이 메모 지우기" size="sm" onClick={() => setDropAsk(true)} />
            <IconButton icon="subtract" label="접기" size="sm" onClick={() => setOpenNote(null)} />
          </div>
        </>}
      >
        {dropAsk && (
          <div className="note-drop" role="alertdialog" aria-label="메모 지우기">
            <span>{n.thread.length ? "이 메모와 그 안의 질문을 모두 지울까요?" : "이 메모를 지울까요?"}</span>
            <button
              type="button"
              className="act danger"
              onClick={() => {
                changeNotes((ns) => ns.filter((x) => x.id !== n.id));
                setOpenNote(null);
                setDropAsk(false);
              }}
            >
              지우기
            </button>
            <button type="button" className="act" onClick={() => setDropAsk(false)}>
              취소
            </button>
          </div>
        )}
        <div className="note-body">
          {n.error ? (
            <p className="text" style={{ color: "var(--warn)" }}>{n.error}</p>
          ) : n.kind !== "translate" ? (
            n.text ? (
              <p className="text">
                <Cited text={n.text} cite={cite} />
              </p>
            ) : <p className="text wait">풀어 쓰는 중이에요</p>
          ) : n.items ? (
            <p className="text">{n.items.map((x) => x.ko).join(" ")}</p>
          ) : (
            <p className="text wait">번역하는 중이에요</p>
          )}
          {n.thread.length > 0 && (
            <ol className="note-thread" aria-label="이 메모에서 물은 것">
              {n.thread.map((t, i) => (
                <li key={i}>
                  <p className="note-q">{t.q}</p>
                  {t.a ? (
                    <p className="note-a">
                      <Cited text={t.a} cite={cite} />
                    </p>
                  ) : t.error ? (
                    <p className="note-a err">
                      {t.error}{" "}
                      <button
                        type="button"
                        className="inline-link"
                        onClick={() => {
                          changeNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, thread: x.thread.filter((_, j) => j !== i) } : x)));
                          askInNote({ ...n, thread: n.thread.filter((_, j) => j !== i) }, t.q);
                        }}
                      >
                        다시 묻기
                      </button>
                    </p>
                  ) : (
                    <p className="note-a wait">답하는 중이에요</p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="more">
          <label htmlFor="more-q" className="sr-only">
            이 문장에 대해 더 묻기
          </label>
          <input
            id="more-q"
            placeholder={n.thread.length ? "이어서 묻기" : "이 문장에 대해 더 묻기"}
            value={more}
            onChange={(e) => setMore(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && !waiting && askInNote(n, more)}
          />
          <button type="button" className="send" aria-label="보내기" disabled={!more.trim() || waiting} onClick={() => askInNote(n, more)}>
            <Icon name="arrow_up" size={14} />
          </button>
        </div>
      </Floating>
    );
  };

  const refUi = (p: number) => {
    if (refPop === null || !refData) return null;
    const mk = refData.markers[refPop];
    if (!mk || mk.page !== p) return null;
    const [pw, ph] = pages[p];
    const r = mk.rects[0];
    void pw;
    const width = 420 * popK;
    // it opens toward the side with more room on screen
    const { up, room } = refPlace.current;
    return (
      <RefPop
        key={`ref${refPop}`}
        sha={sha}
        marker={mk}
        entries={refData.entries}
        left={popLeft(p, r[1] * s - 24, width)}
        top={up ? undefined : r[4] * s + 8}
        bottom={up ? ph * s - r[2] * s + 8 : undefined}
        maxHeight={room / popK}
        k={popK}
        onClose={() => setRefPop(null)}
        onOpenPaper={props.onOpenPaper}
        cite={popLinks}
      />
    );
  };

  const figUi = (p: number) => {
    const f = figPop ? placed.find((x) => x.kind === figPop.kind && x.n === figPop.n) : undefined;
    if (!f || !figPop || f.page !== p) return null;
    const [pw, ph] = pages[p];
    const btn = layerRef.current.get(p)?.querySelector<HTMLElement>(`.fig-g[aria-expanded="true"]`);
    const bx = btn ? btn.offsetLeft : f.rect[0] * s;
    const by = btn ? btn.offsetTop : f.rect[1] * s;
    void pw;
    const left = popLeft(p, bx, 440 * popK);
    return (
      <FigPop
        key={`${f.kind}${f.n}`}
        sha={sha}
        kind={f.kind}
        n={f.n}
        thread={notes.find((x) => x.kind === f.kind && x.n === f.n)?.thread ?? []}
        onAsk={(q) => askInObject(f.kind, f.n, q)}
        onClearThread={() => changeNotes((ns) => ns.filter((x) => !(x.kind === f.kind && x.n === f.n)))}
        left={left}
        top={figPop.up ? undefined : by + 36}
        bottom={figPop.up ? ph * s - by + 6 : undefined}
        maxHeight={figPop.room / popK}
        k={popK}
        textOf={(id) => idx.byId.get(id)?.text ?? ""}
        {...popLinks}
        onClose={() => setFigPop(null)}
      />
    );
  };

  const termUi = (p: number) => {
    if (!term || !analysis) return null;
    const t = analysis.terms[term.i];
    const r = t?.rects?.find((x) => x[0] === p);
    if (!t || !r) return null;
    return (
      <TermPop
        key="term"
        left={popLeft(p, r[1] * s, 300 * popK)}
        k={popK}
        top={r[4] * s + 8}
        term={t.term}
        text={term.text}
        onClose={() => setTerm(null)}
        cite={popLinks}
      />
    );
  };

  const sectionIds = (secId: string | null) => (secId ? (idx.sectionSentences.get(secId) ?? []).filter((id) => isReadable(idx.byId.get(id)!)) : []);
  const pageIds = (p: number) => idx.map.sentences.filter((x) => isReadable(x) && x.rects[0]?.[0] === p).map((x) => x.id);
  const curSecTitle = currentSection ? idx.sectionById.get(currentSection)?.title : null;

  return (
    <main className="desk" aria-label="논문">
      {props.overlay}
      {backN > 0 && (
        <button type="button" className="back-chip" onClick={() => travel("back")} title="Alt+← 또는 마우스 뒤로 버튼">
          <Icon name="arrow_back" size={16} />
          읽던 곳으로
          <kbd>Alt ←</kbd>
        </button>
      )}
      <div className="dtool" role="toolbar" aria-label="보기 도구">
        {props.onBack && <IconButton icon="chevron_left" label="라이브러리로" onClick={props.onBack} />}
        <IconButton icon="panel_left" label={props.sidebarOpen ? "목차 접기" : "목차 펴기"} aria-expanded={props.sidebarOpen} onClick={props.onToggleSidebar} />
        {!isPhone() && (
          <>
            <span className="sep" aria-hidden="true" />
            <div className="tgroup" data-tour="zoom">
              <IconButton icon="zoom_out" label="축소" onClick={() => zoomTo(s - 0.1)} />
              <button type="button" className="num" style={{ minWidth: 46 }} title="폭에 맞추기" onClick={() => setScale(null)}>
                {Math.round(s * 100)}%
              </button>
              <IconButton icon="zoom_in" label="확대" onClick={() => zoomTo(s + 0.1)} />
            </div>
          </>
        )}
        <span className="sep pageno" aria-hidden="true" />
        <span className="num pageno" style={{ minWidth: 52 }} aria-label={`${pages.length}쪽 중 ${pageNo + 1}쪽`}>
          {pageNo + 1} / {pages.length}
        </span>
        <span className="sep" aria-hidden="true" />
        {finding ? (
          <div className="find">
            <label htmlFor="find-q" className="sr-only">
              논문에서 찾기
            </label>
            <input
              id="find-q"
              autoFocus
              placeholder="논문에서 찾기"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) goFind(e.shiftKey ? -1 : 1);
                if (e.key === "Escape") {
                  setFinding(false);
                  setQuery("");
                }
              }}
            />
            <span className="count">{query.trim().length >= 2 ? (matches.length ? (findAt < 0 ? `${matches.length}곳` : `${findAt + 1}/${matches.length}`) : "없음") : ""}</span>
            <IconButton icon="chevron_up" label="이전" size="sm" disabled={!matches.length} onClick={() => goFind(-1)} />
            <IconButton icon="chevron_down" label="다음" size="sm" disabled={!matches.length} onClick={() => goFind(1)} />
            <IconButton
              icon="dismiss"
              label="찾기 닫기"
              size="sm"
              onClick={() => {
                setFinding(false);
                setQuery("");
              }}
            />
          </div>
        ) : (
          <>
            <div style={{ position: "relative" }} data-tour="hl">
              <button type="button" className="tog" title="하이라이트" aria-pressed={hlAll} aria-expanded={hlMenu} onClick={() => setHlMenu((v) => !v)}>
                <Icon name="highlight" size={18} />
                <span className="tlabel">하이라이트</span>
                <span className="caret">
                  <Icon name="chevron_down" size={12} />
                </span>
              </button>
              <Menu open={hlMenu} onClose={() => setHlMenu(false)} label="하이라이트" className="below">
                <button type="button" role="menuitemcheckbox" aria-checked={hlAll} onClick={() => setHlAll((v) => !v)}>
                  <span style={{ width: 16, display: "flex" }}>{hlAll && <Icon name="checkmark" size={16} />}</span>
                  하이라이트 보이기
                </button>
                <div className="seg" role="radiogroup" aria-label="하이라이트 양" style={{ margin: "4px 4px 2px" }}>
                  {(
                    [
                      [1, "적게"],
                      [2, "보통"],
                      [3, "많이"],
                    ] as const
                  ).map(([d, l]) => (
                    <button
                      key={d}
                      type="button"
                      role="radio"
                      aria-checked={density === d}
                      onClick={() => {
                        setDensity(d);
                        setHlAll(true);
                      }}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </Menu>
            </div>
            <div className="tgroup" data-tour="tools">
            <div style={{ position: "relative" }}>
              <button type="button" className="tog" title="번역" aria-pressed={!!tr} aria-expanded={trMenu} onClick={() => setTrMenu((v) => !v)}>
                <Icon name="translate" size={18} />
                <span className="tlabel">번역</span>
              </button>
              <Menu open={trMenu} onClose={() => setTrMenu(false)} label="번역" className="below">
                {sel.length > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setTrMenu(false);
                      runCard("translate");
                    }}
                  >
                    고른 문장 번역
                  </button>
                )}
                <button type="button" role="menuitem" disabled={!currentSection} onClick={() => translateIds(curSecTitle ? `${curSecTitle} 번역` : "이 절 번역", sectionIds(currentSection))}>
                  지금 읽는 절 번역
                </button>
                <button type="button" role="menuitem" onClick={() => translateIds(`${pageNo + 1}쪽 번역`, pageIds(pageNo))}>
                  이 쪽 번역
                </button>
                <button type="button" role="menuitem" onClick={translateWhole}>
                  논문 전체 번역
                </button>
                {tr && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setTr(null);
                      setTrMenu(false);
                    }}
                  >
                    번역 닫고 원문만 보기
                  </button>
                )}
              </Menu>
            </div>
            <div style={{ position: "relative" }}>
              <button
                type="button"
                className="tog"
                title={focusUnit === "paragraph" ? "읽는 문단만 남기고 흐리게" : "읽는 절만 남기고 흐리게"}
                aria-pressed={focus}
                aria-expanded={focusMenu}
                disabled={!currentSection}
                onClick={() => setFocusMenu((v) => !v)}
              >
                <Icon name="eye_tracking" size={18} />
                <span className="tlabel">집중</span>
                <span className="caret">
                  <Icon name="chevron_down" size={12} />
                </span>
              </button>
              <Menu open={focusMenu} onClose={() => setFocusMenu(false)} label="집중" className="below focus-menu">
                <button type="button" role="menuitemcheckbox" aria-checked={focus} onClick={() => setFocus((v) => !v)}>
                  <span style={{ width: 16, display: "flex" }}>{focus && <Icon name="checkmark" size={16} />}</span>
                  읽는 곳만 남기기
                </button>
                <div className="seg" role="radiogroup" aria-label="남길 범위" style={{ margin: "4px 4px 2px" }}>
                  {(
                    [
                      ["section", "절"],
                      ["paragraph", "문단"],
                    ] as const
                  ).map(([u, l]) => (
                    <button
                      key={u}
                      type="button"
                      role="radio"
                      aria-checked={focusUnit === u}
                      onClick={() => {
                        setFocusUnit(u);
                        setFocus(true);
                      }}
                    >
                      {l}
                    </button>
                  ))}
                </div>
                <p className="menu-note">다른 곳의 그림과 표도 흐려지고, 읽는 곳에서 말하는 그림과 표는 남아요.</p>
              </Menu>
            </div>
            </div>
            <span className="sep" aria-hidden="true" />
            <IconButton icon="search" label="찾기" onClick={() => setFinding(true)} />
            {props.onAssistant && (
              <button type="button" className="tog g-tog" aria-label="도우미 열기" title="도우미" onClick={props.onAssistant}>
                <GMark size={20} />
              </button>
            )}
          </>
        )}
      </div>

      <div className="scroller" ref={scroller} onScroll={onScroll}>
        {scale !== null && (
          <div className="pages" ref={pagesRef}>
            {pages.map(([pw, ph], p) => (
              <div key={p} className="page" style={{ width: pw * s, height: ph * s }}>
                <PageCanvas doc={doc} page={p} scale={s} active={visible.has(p)} />
                {visible.has(p) && (
                  <div
                    className={`layer ${pickMode ? "pick" : ""}`}
                    ref={(el) => {
                      if (el) layerRef.current.set(p, el);
                      else layerRef.current.delete(p);
                    }}
                    onClick={(e) => onPageClick(p, e)}
                  >
                    {layer(p)}
                    {guideUi(p)}
                    {pickUi(p)}
                    {noteUi(p)}
                    {termUi(p)}
                    {refUi(p)}
                    {figUi(p)}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <div style={{ height: PAD_BOTTOM }} />
      </div>

      {gprefs.map && scale !== null && !tr && (
        <StoryMap
          stops={stops.flatMap((stop) => {
            const at = mapAt(stop.id);
            return at === null ? [] : [{ stop, at }];
          })}
          here={readingSid ? mapAt(readingSid) : null}
          current={openGuide}
          onGo={(id) => {
            clearSel();
            goSentence(id);
            openByHand(id);
          }}
        />
      )}

      {tr && (
        <section className="trpanel" aria-label={tr.title}>
          <div className="head">
            <h3>{tr.title}</h3>
            <IconButton icon="dismiss" label="번역 닫기" size="sm" onClick={() => setTr(null)} />
          </div>
          {tr.error && (
            <p className="wait" style={{ color: "var(--warn)" }}>
              {tr.error}
              {tr.whole && (
                <>
                  {" "}
                  <button type="button" className="linkish" onClick={translateWhole}>
                    이어서 번역
                  </button>
                </>
              )}
            </p>
          )}
          {tr.whole && tr.whole.state !== "done" && !tr.error && (
            <div className="tr-progress" role="status">
              <span>
                번역하는 중이에요 · {tr.whole.done}/{tr.whole.total} 문장
              </span>
              <span className="bar" aria-hidden>
                <span style={{ transform: `scaleX(${tr.whole.total ? tr.whole.done / tr.whole.total : 0})` }} />
              </span>
            </div>
          )}
          {tr.whole && tr.items && (
            <ol
              ref={trList}
              className="whole"
              onPointerEnter={() => (trBusy.current = true)}
              onPointerLeave={() => (trBusy.current = false)}
            >
              {tr.ids.map((id, i) => {
                const x = idx.byId.get(id)!;
                const prev = i ? idx.byId.get(tr.ids[i - 1]) : undefined;
                const sec = x.section ? idx.sectionById.get(x.section) : undefined;
                const opens = sec && (!prev || prev.section !== x.section);
                if (x.kind === "heading" && sec && sec.id === id) {
                  return (
                    <li key={id} data-sec={sec.id} className="tr-sec">
                      <button
                        type="button"
                        onClick={() => {
                          remember();
                          pinned.current = null;
                          scrollToSentence(sec.id, 0.3);
                        }}
                      >
                        {tr.items?.get(id) ?? sec.title}
                      </button>
                    </li>
                  );
                }
                const ko = tr.items?.get(id);
                return (
                  <li key={id} data-sec={opens ? sec!.id : undefined}>
                    <button
                      type="button"
                      className={ko ? undefined : "pending"}
                      onMouseEnter={() => setTrHover(id)}
                      onMouseLeave={() => setTrHover(null)}
                      onFocus={() => setTrHover(id)}
                      onBlur={() => setTrHover(null)}
                      onClick={() => {
                        remember();
                        scrollToSentence(id, 0.35);
                      }}
                    >
                      {ko ?? x.text}
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          {!tr.whole && !tr.items && !tr.error && <p className="wait">번역하는 중이에요</p>}
          {!tr.whole && tr.items && (
            <ol>
              {tr.ids.map((id) => (
                <li key={id}>
                  <button
                    type="button"
                    onMouseEnter={() => setTrHover(id)}
                    onMouseLeave={() => setTrHover(null)}
                    onFocus={() => setTrHover(id)}
                    onBlur={() => setTrHover(null)}
                    onClick={() => {
                      remember();
                      scrollToSentence(id, 0.35);
                    }}
                  >
                    {tr.items?.get(id) ?? idx.byId.get(id)?.text}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {!doc && !loadError && <div className="loading">논문을 펼치는 중이에요</div>}
      {loadError && (
        <div className="loading" style={{ color: "var(--warn)" }}>
          {loadError}
        </div>
      )}
    </main>
  );
}

function PageCanvas({ doc, page, scale, active }: { doc: PDFDocumentProxy | null; page: number; scale: number; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const done = useRef<number | null>(null);
  useEffect(() => {
    if (!doc || !active || !ref.current || done.current === scale) return;
    let task: { cancel: () => void } | null = null;
    let dead = false;
    const t = setTimeout(async () => {
      try {
        const r = await renderPage(doc, page, ref.current!, scale);
        if (dead) {
          // a render cancelled before anyone waited on it rejects too; that is expected, not an error
          r.task.promise.catch(() => {});
          return r.task.cancel();
        }
        task = r.task;
        await r.task.promise;
        done.current = scale;
      } catch {
        /* cancelled */
      }
    }, 40);
    return () => {
      dead = true;
      clearTimeout(t);
      task?.cancel();
    };
  }, [doc, page, scale, active]);
  return <canvas ref={ref} aria-label={`${page + 1}쪽`} role="img" />;
}

function TermPop({ left, top, term, text, onClose, cite, k }: { left: number; top: number; term: string; text?: string; onClose: () => void; cite: Omit<CiteHandlers, "numbers">; k: number }) {
  const ref = useDismiss(true, onClose);
  const float = useFloating("term", ref, { w: 220, h: 90 });
  const [textSize] = usePopText();
  return (
    <div ref={ref} className="term-pop" role="dialog" aria-label={term} style={{ left, top, ...paperPopStyle(k, textSize, "0 0"), ...float.style }} onClick={(e) => e.stopPropagation()}>
      <div className="term-head movable" onPointerDown={float.onHeadDown}>
        <h3>{term}</h3>
        <PopTextButton />
      </div>
      <p>{text ? <Cited text={text} cite={{ ...cite, numbers: new Map() }} /> : "뜻을 찾는 중이에요"}</p>
      {float.grip}
    </div>
  );
}

/** a pop-up card the reader can move by its header and resize from its corner */
function Floating(props: { kind: string; className: string; label: string; style: React.CSSProperties; k: number; head: React.ReactNode; children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const float = useFloating(props.kind, ref);
  const [textSize] = usePopText();
  return (
    <section
      ref={ref}
      className={props.className}
      aria-label={props.label}
      style={{ ...props.style, ...paperPopStyle(props.k, textSize, "0 0"), ...float.style }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="head movable" onPointerDown={float.onHeadDown}>
        {props.head}
      </div>
      {props.children}
      {float.grip}
    </section>
  );
}
