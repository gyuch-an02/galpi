// The phone's other way to read: the paper's words in one large column, with the figures, tables and
// equations drawn from the page between them, and everything Galpi knows laid into the text.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useGuidePrefs } from "../lib/guideprefs";
import { useHideBar } from "../lib/hidebar";
import { buildFlow, plain, type Block, type Crop } from "../lib/flow";
import { reducedMotion } from "../lib/motion";
import { paperCitations, paperObjects, pdfBytes } from "../lib/offline";
import { loadPdf, renderCrop, type PDFDocumentProxy } from "../lib/pdf";
import { useTranslate, type Wanted } from "../lib/usetranslate";
import { useNotes } from "../lib/usenotes";
import { FACET_CLASS, textOf, visibleHighlights, type PaperIndex } from "../paper";
import type { Analysis, CitationMarker, Facet, GuideData, Note, ObjectKind, PaperObjects, RefEntry } from "../types";
import { GMark, Icon, IconButton, PopTextButton, useDismiss } from "../ui";
import { loadMarks, NO_OBJECTS, NOTE_NAME, placeObjects, saveMarks, type CiteMark } from "./Desk";
import { FigPop, OBJECT_NAME } from "./FigPop";
import { GuideSay, guideStops, useGuess, type GuideStop } from "./Guide";
import { NoteBody } from "./NoteBody";
import { RefPop } from "./RefPop";

const SIZES = [16, 18, 20, 22, 25, 29];

export function BigText(props: {
  sha: string;
  idx: PaperIndex;
  analysis: Analysis | null;
  facetsOn: Record<Facet, boolean>;
  readingSid: string | null;
  initialSid: string | null;
  onReading: (sid: string) => void;
  cites: CiteMark[];
  jump: { id: string; n: number; read: boolean } | null;
  pickMode: boolean;
  onPickSentence: (id: string) => void;
  onAsk: (ids: string[], question?: string) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  overlay?: React.ReactNode;
  guide: GuideData | null;
  onBack?: () => void;
  onAssistant?: () => void;
  onOpenPaper: (p: { sha: string; path?: string }) => void;
  /** back to the pages as printed, at a sentence */
  onPages: (sid: string | null) => void;
}) {
  const { sha, idx } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [objs, setObjs] = useState<PaperObjects | null>(null);
  const [step, setStep] = useState(() => {
    const kept = SIZES.indexOf(Number(localStorage.getItem("galpi:big-size")));
    return kept < 0 ? 2 : kept;
  });
  const [sel, setSel] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [dropAsk, setDropAsk] = useState(false);
  const [obj, setObj] = useState<{ kind: ObjectKind; n: string } | null>(null);
  const [cites, setCites] = useState<{ markers: CitationMarker[]; entries: Map<number, RefEntry> } | null>(null);
  const [refOpen, setRef] = useState<CitationMarker | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [marks, setMarks] = useState<Record<string, Facet>>(() => loadMarks(sha));
  const [share, setShare] = useState(0);
  const { notes, changeNotes, askInObject, askInNote, makeNote } = useNotes(sha);
  const bar = useHideBar();

  useEffect(() => {
    let dead = false;
    let loaded: PDFDocumentProxy | null = null;
    pdfBytes(sha)
      .then(loadPdf)
      .then(
        (d) => {
          if (dead) return void d.loadingTask.destroy();
          loaded = d;
          setDoc(d);
        },
        () => {}, // without the page, the words of an equation stand in for its picture
      );
    paperObjects(sha).then(
      (r) => !dead && setObjs(r),
      () => !dead && setObjs(NO_OBJECTS),
    );
    paperCitations(sha).then(
      (r) => !dead && setCites({ markers: r.markers, entries: new Map(r.refs.map((e) => [e.n, e])) }),
      () => {},
    );
    return () => {
      dead = true;
      loaded?.loadingTask.destroy();
    };
  }, [sha]);

  const { blocks, at } = useMemo(() => buildFlow(idx, placeObjects(idx, objs ?? NO_OBJECTS), objs?.math ?? {}), [idx, objs]);

  // ---- where things are on the screen ------------------------------------------------------
  const elOf = useCallback(
    (id: string) => {
      const box = scroller.current;
      const key = at.get(id);
      return box?.querySelector<HTMLElement>(key ? `[data-key="${CSS.escape(key)}"]` : `[data-sid="${CSS.escape(id)}"]`) ?? null;
    },
    [at],
  );
  const goTo = useCallback(
    (id: string, smooth: boolean) => {
      const box = scroller.current;
      const el = elOf(id);
      if (!box || !el) return;
      const top = el.getClientRects()[0].top - box.getBoundingClientRect().top + box.scrollTop - box.clientHeight * 0.28;
      box.scrollTo({ top: Math.max(0, top), behavior: smooth && !reducedMotion() ? "smooth" : "auto" });
    },
    [elOf],
  );
  /** the sentence on the reading line, 30% down the screen */
  const lineSid = useCallback((): string | null => {
    const box = scroller.current;
    if (!box) return null;
    const line = box.getBoundingClientRect().top + box.clientHeight * 0.3;
    let last: string | null = null;
    for (const block of box.querySelectorAll<HTMLElement>("[data-block]")) {
      if (block.getBoundingClientRect().bottom < line) {
        const all = block.querySelectorAll<HTMLElement>("[data-sid]");
        last = all[all.length - 1]?.dataset.sid ?? last;
        continue;
      }
      for (const el of block.querySelectorAll<HTMLElement>("[data-sid]")) if (el.getBoundingClientRect().bottom >= line) return el.dataset.sid!;
      return last;
    }
    return last;
  }, []);

  // first time: go to where reading stopped, once the figures are known (they push the text down)
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current || !objs) return;
    if (props.initialSid) goTo(props.initialSid, false);
    const t = window.setTimeout(() => (placed.current = true), 250);
    return () => window.clearTimeout(t);
  }, [objs, props.initialSid, goTo]);

  // ---- translation under each paragraph: one at a time, or all of them along the way ------------
  const [withKo, setWithKo] = useState(() => localStorage.getItem("galpi:big-ko") === "1");
  /** paragraphs that go against the setting: opened by hand, or closed by hand while all are open */
  const [flip, setFlip] = useState<Set<string>>(new Set());
  const koOpen = (key: string) => withKo !== flip.has(key);
  const tr = useTranslate(sha, withKo || flip.size > 0);
  const near = useRef(new Set<string>());
  const wantOf = useMemo(() => {
    const m = new Map<string, Wanted>();
    for (const b of blocks) {
      const ids = b.t === "object" ? b.caption : b.t === "mixed" ? [b.id] : b.t === "para" || b.t === "shape" || b.t === "caption" ? b.ids : [];
      if (ids.length) m.set(b.key, { key: b.key, ids });
    }
    return m;
  }, [blocks]);
  // with all of them on, ask for the paragraphs on the screen and a little below it
  const { want } = tr;
  const gate = useRef({ flip, failed: tr.failed });
  gate.current = { flip, failed: tr.failed };
  useEffect(() => {
    const box = scroller.current;
    if (!withKo || !box || !objs) return;
    let t = 0;
    const io = new IntersectionObserver(
      (es) => {
        for (const e of es) {
          const key = (e.target as HTMLElement).dataset.key!;
          if (e.isIntersecting) near.current.add(key);
          else near.current.delete(key);
        }
        window.clearTimeout(t);
        // a quick fling through the paper asks for nothing on its way
        t = window.setTimeout(() => {
          const g = gate.current;
          want([...wantOf.values()].filter((w) => near.current.has(w.key) && !g.flip.has(w.key) && !g.failed.has(w.key)), "instead");
        }, 350);
      },
      { root: box, rootMargin: "0px 0px 70% 0px" },
    );
    box.querySelectorAll("[data-block]").forEach((el) => io.observe(el));
    return () => {
      window.clearTimeout(t);
      io.disconnect();
      near.current.clear();
    };
  }, [withKo, objs, wantOf, want]);
  const flipOne = (key: string) => {
    const w = wantOf.get(key);
    if (!w) return;
    if (!koOpen(key)) want([w], "first");
    setFlip((f) => {
      const n = new Set(f);
      if (!n.delete(key)) n.add(key);
      return n;
    });
  };
  const flipAll = () => {
    hold();
    setFlip(new Set());
    setWithKo((v) => {
      localStorage.setItem("galpi:big-ko", v ? "0" : "1");
      return !v;
    });
  };

  // a new letter size keeps the sentence being read where it was
  const keep = useRef<{ el: HTMLElement; top: number } | null>(null);
  const hold = () => {
    const box = scroller.current;
    if (!box) return;
    const line = box.getBoundingClientRect().top + box.clientHeight * 0.3;
    // the first original thing at or under the reading line: a translation may be about to fold away
    for (const el of box.querySelectorAll<HTMLElement>("[data-sid], figure, .big-guide")) {
      if (el.getBoundingClientRect().bottom < line) continue;
      keep.current = { el, top: el.getClientRects()[0].top };
      return;
    }
  };
  const resize = (d: number) => {
    hold();
    setStep((s) => {
      const n = Math.min(SIZES.length - 1, Math.max(0, s + d));
      localStorage.setItem("galpi:big-size", String(SIZES[n]));
      return n;
    });
  };
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    const box = scroller.current;
    if (!k || !box) return;
    // the browser holds a spot of its own while the text reflows; only one of the two may move the page
    box.style.setProperty("overflow-anchor", "none");
    box.scrollTop += k.el.getClientRects()[0].top - k.top;
    const t = window.setTimeout(() => box.style.removeProperty("overflow-anchor"), 200);
    return () => window.clearTimeout(t);
  }, [step, withKo]);

  // ---- reading position ----------------------------------------------------------------------
  const timer = useRef(0);
  const pinned = useRef<number | null>(null);
  const jumping = useRef(false);
  const onReading = useRef(props.onReading);
  onReading.current = props.onReading;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const onScroll = () => {
    const box = scroller.current;
    if (!box) return;
    bar.track(box);
    setShare(Math.round((box.scrollTop / Math.max(1, box.scrollHeight - box.clientHeight)) * 100));
    if (!placed.current || jumping.current) return;
    if (pinned.current !== null) {
      if (Math.abs(box.scrollTop - pinned.current) < box.clientHeight * 0.5) return;
      pinned.current = null;
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const id = lineSid();
      if (id) onReading.current(id);
    }, 250);
  };

  // ---- jumps, and the way back -----------------------------------------------------------------
  const [from, setFrom] = useState<number | null>(null);
  const flashTimer = useRef(0);
  const visit = useCallback(
    (id: string) => {
      const box = scroller.current;
      if (box) setFrom(box.scrollTop);
      jumping.current = true;
      window.clearTimeout(timer.current);
      goTo(id, true);
      setFlash(id);
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => {
        setFlash(null);
        jumping.current = false;
      }, 1700);
    },
    [goTo],
  );
  const { jump } = props;
  useEffect(() => {
    if (!jump) return;
    if (jump.read) onReading.current(jump.id);
    visit(jump.id);
  }, [jump]); // eslint-disable-line react-hooks/exhaustive-deps
  const cite = useMemo(
    () => ({
      exists: (id: string) => idx.byId.has(id),
      onJump: (id: string) => {
        setOpen(null);
        setObj(null);
        setRef(null);
        visit(id);
      },
    }),
    [idx, visit],
  );

  // ---- marks and notes ---------------------------------------------------------------------------
  const look = useMemo(() => {
    const m = new Map<string, string>();
    const put = (id: string, c: string) => m.set(id, m.has(id) ? `${m.get(id)} ${c}` : c);
    const by = new Map(visibleHighlights(props.analysis, props.facetsOn, 2, true).map((h) => [h.id, h.facet]));
    for (const [id, f] of Object.entries(marks)) if (props.facetsOn[f]) by.set(id, f);
    for (const [id, f] of by) put(id, FACET_CLASS[f]);
    for (const c of props.cites) put(c.id, "cited");
    for (const id of sel) put(id, "picked");
    if (flash) put(flash, "flash");
    return m;
  }, [props.analysis, props.facetsOn, marks, props.cites, sel, flash]);
  const setMark = (f: Facet) => {
    const next = { ...marks };
    const same = sel.every((id) => next[id] === f);
    for (const id of sel) {
      if (same) delete next[id];
      else next[id] = f;
    }
    saveMarks(sha, next);
    setMarks(next);
  };
  /** notes on sentences, each at its last sentence */
  const chips = useMemo(() => {
    const m = new Map<string, Note[]>();
    for (const n of notes) {
      const id = n.ids[n.ids.length - 1];
      if (id && n.kind in NOTE_NAME) m.set(id, [...(m.get(id) ?? []), n]);
    }
    return m;
  }, [notes]);
  const note = open ? notes.find((n) => n.id === open) ?? null : null;

  const pick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest("button, input, .big-guide")) return;
    const id = t.closest<HTMLElement>("[data-sid]")?.dataset.sid ?? t.closest<HTMLElement>("[data-ko]")?.dataset.ko;
    if (!id) {
      if (sel.length) setSel([]);
      else bar.toggle();
      return;
    }
    if (props.pickMode) return props.onPickSentence(id);
    pinned.current = scroller.current?.scrollTop ?? null;
    window.clearTimeout(timer.current);
    onReading.current(id);
    setSel((s) => (s.includes(id) ? [] : [id]));
  };
  const paraIds = sel.length === 1 ? blocks.find((b) => b.t === "para" && b.ids.includes(sel[0])) : undefined;
  const run = (kind: "explain" | "translate") => {
    setDropAsk(false);
    makeNote(kind, sel, setOpen);
    setSel([]);
  };

  // ---- the companion: its cards stand before the paragraph they speak of ----------------------------
  const prefs = useGuidePrefs();
  const [guess, makeGuess] = useGuess(sha);
  const stopsAt = useMemo(() => {
    const m = new Map<string, GuideStop[]>();
    const where = new Map<string, string>();
    for (const b of blocks) for (const id of "ids" in b ? b.ids : "id" in b ? [b.id] : []) where.set(id, b.key);
    for (const g of guideStops(props.guide, prefs, idx, guess)) {
      const key = where.get(g.id) ?? at.get(g.id);
      if (key) m.set(key, [...(m.get(key) ?? []), g]);
    }
    return m;
  }, [blocks, at, props.guide, prefs, idx, guess]);
  const askFromGuide = (g: GuideStop) => {
    const have = notes.find((n) => n.kind === "guide" && n.ids[0] === g.id);
    const id = have?.id ?? `g${Date.now().toString(36)}`;
    if (!have) changeNotes((ns) => [...ns, { id, kind: "guide", ids: [g.id], text: g.text, thread: [], at: Date.now() }]);
    setDropAsk(false);
    setOpen(id);
  };

  const chipsOf = (id: string) =>
chips.get(id)?.map((n) => (
      <button key={n.id} type="button" className="big-chip" aria-label={`${NOTE_NAME[n.kind as "explain"]} 메모 열기`} onClick={() => setOpen(n.id)}>
        {n.kind === "translate" ? <Icon name="translate" size={13} /> : <GMark size={15} />}
        {n.thread.length > 0 && n.thread.length}
      </button>
    ));

  const words = (ids: string[]) =>
    ids.map((id) => (
      <span key={id}>
        <span data-sid={id} className={`bs ${look.get(id) ?? ""}`}>
          {cited(id, idx.byId.get(id)?.text ?? "")}
        </span>
        {chipsOf(id)}{" "}
      </span>
    ));

  const koButton = (key: string) => (
    <button type="button" className="ko-btn" aria-expanded={koOpen(key)} aria-label={koOpen(key) ? "문단 번역 접기" : "문단 번역 펼치기"} onClick={() => flipOne(key)}>
      <Icon name="translate" size={17} />
    </button>
  );
  /** a paragraph's translation, sentence by sentence, so a tap on one finds its original */
  const koUnder = (key: string) => {
    const w = wantOf.get(key);
    if (!w || !koOpen(key)) return null;
    const got = w.ids.filter((id) => tr.ko.has(id));
    const fail = tr.failed.get(key);
    if (!got.length && !fail && !tr.busy.has(key) && !flip.has(key)) return null;
    return (
      <div className="ko-under" lang="ko">
        {got.map((id) => (
          <span key={id} data-ko={id} className={`bs ${sel.includes(id) ? "picked" : ""}`}>
            {tr.ko.get(id)}{" "}
          </span>
        ))}
        {got.length < w.ids.length &&
          (fail ? (
            <span className="ko-fail">
              {fail}{" "}
              <button type="button" className="inline-link" onClick={() => want([w], "first")}>
                다시 시도
              </button>
            </span>
          ) : (
            <span className="ko-wait">번역하는 중이에요</span>
          ))}
      </div>
    );
  };

  // ---- citations: what the text cites opens from the text ------------------------------------------
  const spots = useMemo(() => {
    const m = new Map<string, Spot[]>();
    for (const k of cites?.markers ?? []) if (k.sid && k.span) m.set(k.sid, [...(m.get(k.sid) ?? []), { at: k.span[0], to: k.span[1], marker: k }]);
    for (const [id, list] of m) m.set(id, joinSpots(list, idx.byId.get(id)?.text ?? ""));
    return m;
  }, [cites, idx]);
  /** a sentence's words (or a run of them, starting at `from`), with its citations to tap */
  const cited = (id: string, raw: string, from = 0): React.ReactNode => {
    const out: React.ReactNode[] = [];
    let pos = 0;
    for (const s of spots.get(id) ?? []) {
      const [a, b] = [s.at - from, s.to - from];
      if (a < pos || b > raw.length) continue;
      const label = plain(raw.slice(a, b));
      const show = () => {
        setSel([]);
        setOpen(null);
        setObj(null);
        setRef(s.marker);
      };
      out.push(
        plain(raw.slice(pos, a)),
        <span
          key={a}
          role="button"
          tabIndex={0}
          className={`bc ${refOpen === s.marker ? "on" : ""}`}
          aria-label={`참고문헌 ${label} 보기`}
          onClick={(e) => {
            if (props.pickMode) return;
            e.stopPropagation();
            show();
          }}
          onKeyDown={(e) => e.key === "Enter" && show()}
        >
          {label}
        </span>,
      );
      pos = b;
    }
    out.push(plain(raw.slice(pos)));
    return out;
  };
  /** a sentence cut around its equations: each run of words is found again in the whole */
  const runs = (id: string, parts: ["text" | "eq", string][]) => {
    const whole = idx.byId.get(id)?.text ?? "";
    let from = 0;
    return parts.map(([kind, v]) => {
      if (kind !== "text") return -1;
      const k = whole.indexOf(v, from);
      if (k >= 0) from = k + v.length;
      return k;
    });
  };

  const gButton = (kind: ObjectKind, n: string) => (
    <button type="button" className="big-g" aria-label={`${OBJECT_NAME[kind](n)} 설명 보기`} onClick={() => setObj({ kind, n })}>
      <GMark size={20} />
    </button>
  );

  const draw = (b: Block) => {
    switch (b.t) {
      case "title":
        return (
          <h1 data-sid={b.id} className={`bs ${look.get(b.id) ?? ""}`}>
            {plain(idx.byId.get(b.id)?.text ?? "")}
          </h1>
        );
      case "heading":
        return (
          <h2 data-sid={b.id} className={`bs lv${Math.min(3, b.level)} ${look.get(b.id) ?? ""}`}>
            {plain(idx.byId.get(b.id)?.text ?? "")}
          </h2>
        );
      case "para":
        return (
          <p>
            {words(b.ids)}
            {koButton(b.key)}
          </p>
        );
      case "caption":
        return (
          <p className="big-caption">
            {words(b.ids)}
            {koButton(b.key)}
          </p>
        );
      case "shape":
        return (
          <div className={`big-shape ${b.eq ? "eq" : ""}`}>
            <div data-sid={b.id} className={`bs ${look.get(b.id) ?? ""}`}>
              {b.crops.map((c, i) => (
                <PageCrop key={i} doc={doc} crop={c} label={plain(idx.byId.get(b.id)?.text ?? "")} />
              ))}
            </div>
            {b.eq && gButton("equation", b.eq)}
            {b.ids.map((id) => chipsOf(id))}
            {koButton(b.key)}
          </div>
        );
      case "mixed": {
        const starts = runs(b.id, b.parts);
        return b.parts.map(([kind, v], i) => {
          const o = kind === "eq" ? b.eqs.find((e) => e.n === v) : undefined;
          return o ? (
            <div key={i} className="big-shape eq">
              <PageCrop doc={doc} crop={{ page: o.page, box: o.rect, hide: [] }} label={OBJECT_NAME.equation(o.n)} />
              {gButton("equation", o.n)}
            </div>
          ) : (
            <p key={i}>
              <span data-sid={b.id} className={`bs ${look.get(b.id) ?? ""}`}>
                {starts[i] >= 0 ? cited(b.id, v, starts[i]) : plain(v)}
              </span>
              {!b.parts.slice(i + 1).some((x) => x[0] === "text") && (
                <>
                  {chipsOf(b.id)} {koButton(b.key)}
                </>
              )}
            </p>
          );
        });
      }
      case "object":
        return (
          <figure className={`big-obj ${b.obj.kind}`}>
            <div className="big-pic">
              <PageCrop doc={doc} crop={{ page: b.obj.page, box: b.box, hide: [] }} label={OBJECT_NAME[b.obj.kind](b.obj.n)} />
              {gButton(b.obj.kind, b.obj.n)}
            </div>
            {b.caption.length > 0 && <figcaption>
                {b.caption.map((id) => (
                  <span key={id}>{cited(id, idx.byId.get(id)?.text ?? "")} </span>
                ))}
                {koButton(b.key)}
              </figcaption>}
          </figure>
        );
    }
  };

  const busy = sel.length > 0 || !!note || !!obj || !!refOpen;
  return (
    <main className="desk big" aria-label="논문">
      {props.overlay}
      {from !== null && (
        <button
          type="button"
          className="back-chip"
          onClick={() => {
            scroller.current?.scrollTo({ top: from });
            setFrom(null);
          }}
        >
          <Icon name="arrow_back" size={16} />
          읽던 곳으로
        </button>
      )}
      <div className={`dtool ${bar.hidden || busy ? "away" : ""}`} role="toolbar" aria-label="보기 도구">
        {props.onBack && <IconButton icon="chevron_left" label="라이브러리로" onClick={props.onBack} />}
        <IconButton icon="panel_left" label="목차 펴기" aria-expanded={props.sidebarOpen} onClick={props.onToggleSidebar} />
        <button type="button" className="tog" onClick={() => props.onPages(lineSid() ?? props.readingSid)}>
          <Icon name="document" size={18} />
          페이지
        </button>
        <span className="sep" aria-hidden="true" />
        <button type="button" className="big-a small" aria-label="글자 작게" disabled={step === 0} onClick={() => resize(-1)}>
          가
        </button>
        <button type="button" className="big-a" aria-label="글자 크게" disabled={step === SIZES.length - 1} onClick={() => resize(1)}>
          가
        </button>
        <button type="button" className="tog" aria-label="문단마다 번역 함께 보기" aria-pressed={withKo} onClick={flipAll}>
          <Icon name="translate" size={20} />
        </button>
        <span className="num big-share" aria-label={`${share}% 읽음`}>
          {share}%
        </span>
        {props.onAssistant && (
          <button type="button" className="tog g-tog" aria-label="도우미 열기" onClick={props.onAssistant}>
            <GMark size={20} />
          </button>
        )}
      </div>

      <div className="scroller" ref={scroller} onScroll={onScroll} onClick={pick}>
        <article className="big-text" lang="en" style={{ fontSize: SIZES[step] }}>
          {blocks.map((b) => (
            <div key={b.key} data-block="" data-key={b.key}>
              {stopsAt.get(b.key)?.map((g) => (
                <aside key={g.id} className="big-guide" lang="ko" aria-label="읽기 안내">
                  <GMark size={24} />
                  <GuideSay
                    stop={g}
                    guess={guess}
                    onGuess={makeGuess}
                    asked={notes.find((n) => n.kind === "guide" && n.ids[0] === g.id)?.thread.filter((t) => t.a).length ?? 0}
                    onAsk={() => askFromGuide(g)}
                    cite={cite}
                  />
                </aside>
              ))}
              {draw(b)}
              {koUnder(b.key)}
            </div>
          ))}
        </article>
      </div>

      {sel.length > 0 && (
        <div className="big-acts" role="toolbar" aria-label="고른 문장">
          <div className="big-row">
            <button type="button" onClick={() => run("explain")}>
              <GMark size={20} />
              풀어 쓰기
            </button>
            <button type="button" onClick={() => run("translate")}>
              <Icon name="translate" size={20} />
              번역
            </button>
            <button
              type="button"
              onClick={() => {
                props.onAsk(sel);
                setSel([]);
                props.onAssistant?.();
              }}
            >
              <Icon name="chat" size={20} />
              묻기
            </button>
            <button type="button" onClick={() => props.onPages(sel[0])}>
              <Icon name="document" size={20} />
              페이지에서
            </button>
          </div>
          <div className="big-row low">
            {(["result", "method", "novelty"] as const).map((f) => (
              <button key={f} type="button" className="dot" aria-label={`${{ result: "결과", method: "방법", novelty: "새로운 점" }[f]} 형광펜`} aria-pressed={sel.every((id) => marks[id] === f)} onClick={() => setMark(f)}>
                <span style={{ background: `var(--${FACET_CLASS[f]})` }} />
              </button>
            ))}
            {paraIds?.t === "para" && paraIds.ids.length > 1 && (
              <button type="button" className="wide" onClick={() => setSel(paraIds.ids)}>
                문단 전체 고르기
              </button>
            )}
            <IconButton icon="copy" label="복사" onClick={() => navigator.clipboard?.writeText(textOf(idx, sel))} />
            <IconButton icon="dismiss" label="고르기 취소" onClick={() => setSel([])} />
          </div>
        </div>
      )}

      {note && (
        <NoteSheet
          title={NOTE_NAME[note.kind as "explain"]}
          translate={note.kind === "translate"}
          onClose={() => setOpen(null)}
          onDelete={() => setDropAsk(true)}
        >
          <NoteBody
            key={note.id}
            note={note}
            cite={cite}
            dropAsk={dropAsk}
            onDropAsk={setDropAsk}
            onDrop={() => {
              changeNotes((ns) => ns.filter((x) => x.id !== note.id));
              setOpen(null);
            }}
            onChange={changeNotes}
            onAsk={askInNote}
          />
        </NoteSheet>
      )}

      {refOpen && cites && (
        <div className="big-pop">
          <RefPop
            key={refOpen.rects[0].join()}
            sha={sha}
            marker={refOpen}
            entries={cites.entries}
            left={0}
            k={1}
            onClose={() => setRef(null)}
            onOpenPaper={props.onOpenPaper}
            cite={cite}
          />
        </div>
      )}

      {obj && (
        <div className="big-pop">
          <FigPop
            key={`${obj.kind}${obj.n}`}
            sha={sha}
            kind={obj.kind}
            n={obj.n}
            thread={notes.find((x) => x.kind === obj.kind && x.n === obj.n)?.thread ?? []}
            onAsk={(q) => askInObject(obj.kind, obj.n, q)}
            onClearThread={() => changeNotes((ns) => ns.filter((x) => !(x.kind === obj.kind && x.n === obj.n)))}
            left={0}
            k={1}
            textOf={(id) => idx.byId.get(id)?.text ?? ""}
            exists={cite.exists}
            onHover={() => {}}
            onJump={cite.onJump}
            onClose={() => setObj(null)}
          />
        </div>
      )}
    </main>
  );
}

type Spot = { at: number; to: number; marker: CitationMarker };

/** Citations that lines or links cut in pieces, like "(Peters" + "et al., 2018a)", as one to tap. */
function joinSpots(list: Spot[], text: string): Spot[] {
  const out: Spot[] = [];
  for (const s of [...list].sort((a, b) => a.at - b.at)) {
    const last = out[out.length - 1];
    if (last && s.at < last.to) continue;
    const gap = last ? text.slice(last.to, s.at) : "";
    if (last && gap.length < 4 && /^[\s,;.\-–]*$/.test(gap)) {
      const refs = [...new Set([...last.marker.refs, ...s.marker.refs])];
      out[out.length - 1] = { at: last.at, to: s.to, marker: { ...last.marker, refs, rects: [...last.marker.rects, ...s.marker.rects] } };
    } else out.push(s);
  }
  return out;
}

/** A note comes up from the bottom, over the lower part of the text. */
function NoteSheet(props: { title: string; translate: boolean; onClose: () => void; onDelete: () => void; children: React.ReactNode }) {
  const ref = useDismiss(true, props.onClose);
  return (
    <div className="big-pop">
      <div ref={ref} className="pcard note-card" role="dialog" aria-label={props.title}>
        <div className="head">
          <h3>
            <span className="spark">{props.translate ? <Icon name="translate" size={16} /> : <GMark size={18} />}</span>
            {props.title}
          </h3>
          <div style={{ display: "flex", gap: 2 }}>
            <PopTextButton />
            <IconButton icon="delete" label="이 메모 지우기" size="sm" onClick={props.onDelete} />
            <IconButton icon="subtract" label="접기" size="sm" onClick={props.onClose} />
          </div>
        </div>
        {props.children}
      </div>
    </div>
  );
}

/** A piece of the page, drawn when it comes near the screen. Its room is kept from the start. */
const PageCrop = memo(function PageCrop({ doc, crop, label }: { doc: PDFDocumentProxy | null; crop: Crop; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [bad, setBad] = useState(false);
  const [x0, y0, x1, y1] = crop.box;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => setNear(es[es.length - 1].isIntersecting), { rootMargin: "900px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [bad]);
  const at = crop.hide.length + "," + crop.page + "," + crop.box.join();
  useEffect(() => {
    const el = ref.current;
    if (!doc || !near || !el) return;
    let dead = false;
    let task: { cancel: () => void } | null = null;
    renderCrop(doc, crop.page, crop.box, crop.hide, el, el.clientWidth || 360).then(
      (t) => {
        task = t;
        t.promise.catch(() => {});
        if (dead) t.cancel();
      },
      () => !dead && setBad(true),
    );
    return () => {
      dead = true;
      task?.cancel();
      // far from the screen the drawing is let go, so a long paper does not fill the phone's memory
      el.width = 0;
    };
  }, [doc, near, at]); // eslint-disable-line react-hooks/exhaustive-deps
  if (bad) return <span>{label}</span>;
  return <canvas ref={ref} role="img" aria-label={label} style={{ aspectRatio: `${x1 - x0} / ${y1 - y0}`, maxWidth: (x1 - x0) * 1.6 }} />;
});
