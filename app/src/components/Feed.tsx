// The feed: about ten new papers a day, picked from the library and the reader's keywords.
// Papers left without a reaction stay for a week, then leave.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { api, isPhone } from "../engine";
import { openExternal } from "../lib/open";
import type { FeedItem, FeedView, FigureInfo } from "../types";
import { GMark, Icon, KeyHints } from "../ui";
import { FigureStrip, FigureViewer } from "./Figures";
import { S2Credit } from "./S2Credit";
import { StoryDeck } from "./Stories";
import { EASE_OUT, reducedMotion } from "../lib/motion";

type Pane = "today" | "later";

const KEEP_DAYS = 7;

export function authorsOf(p: FeedItem): string {
  const names = p.authors.map((a) => a.split(" ").pop() || a);
  const total = names.length + p.moreAuthors;
  if (!total) return "";
  if (total === 1) return names[0];
  if (total === 2) return `${names[0]}, ${names[1]}`;
  return `${names[0]} 외 ${total - 1}명`;
}

function longDate(iso: string | null, year: number | null): string {
  if (iso) {
    const d = new Date(iso + "T00:00:00");
    if (!isNaN(d.getTime())) return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
  }
  return year ? `${year}년` : "";
}

export function dayLabel(day: string, today: string): { title: string; note: string } {
  const a = new Date(day + "T00:00:00").getTime();
  const b = new Date(today + "T00:00:00").getTime();
  const age = Math.round((b - a) / 86400000);
  const left = KEEP_DAYS - 1 - age;
  const d = new Date(day + "T00:00:00");
  const title = age <= 0 ? "오늘" : age === 1 ? "어제" : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  const note = age <= 0 ? "" : left <= 0 ? "오늘이 지나면 사라져요" : `${left}일 뒤 사라져요`;
  return { title, note };
}

export type FigSrc = ((pid: string, file: string) => string) | null;

function FeedCard(props: {
  item: FeedItem;
  pane: Pane;
  busy: boolean;
  onAct: (it: FeedItem, action: "later" | "dismiss" | "undo" | "add") => void;
  onOpen: (it: FeedItem) => void;
  onFigure: (it: FeedItem, figs: FigureInfo[], i: number, from: HTMLElement | null) => void;
  figSrc: FigSrc;
  note?: string;
  current: boolean;
  register: (el: HTMLElement | null) => void;
  onFocusCard: () => void;
}) {
  const { item: p, pane } = props;
  const [open, setOpen] = useState(false);
  // when the card turns into the short "not interested" line (or back), its height eases between
  // the two instead of jumping, so the cards below slide up rather than teleport
  const el = useRef<HTMLElement | null>(null);
  const ref = (node: HTMLElement | null) => {
    el.current = node;
    props.register(node);
  };
  const shown = useRef(p.state);
  useLayoutEffect(() => {
    const node = el.current;
    if (!node || shown.current === p.state) return;
    shown.current = p.state;
    const from = Number(node.dataset.h || 0);
    delete node.dataset.h;
    if (!from || reducedMotion()) return;
    node.animate([{ height: `${from}px`, overflow: "hidden" }, { height: `${node.offsetHeight}px`, overflow: "hidden" }], { duration: 240, easing: EASE_OUT });
  }, [p.state]);
  const [figs, setFigs] = useState<FigureInfo[] | undefined>(p.figures);
  useEffect(() => {
    if (figs !== undefined || p.state === "dismissed") return;
    let dead = false;
    api
      .feedFigures(p.paperId)
      .then((r) => !dead && setFigs(r.figures))
      .catch(() => !dead && setFigs([]));
    return () => {
      dead = true;
    };
  }, [p.paperId, p.state, figs]);
  if (p.state === "dismissed") {
    return (
      <article ref={ref} className="feed-card gone">
        <p>
          ‘{p.title}’을 관심 없음으로 표시했어요. 비슷한 논문은 덜 보여 드릴게요.
        </p>
        <button type="button" className="act" onClick={() => props.onAct(p, "undo")}>
          되돌리기
        </button>
      </article>
    );
  }
  const meta = [p.venue, longDate(p.date, p.year)].filter(Boolean).join(", ");
  return (
    <article
      ref={ref}
      className={`feed-card ${p.explore ? "explore" : ""} ${props.current ? "current" : ""}`}
      onPointerDown={props.onFocusCard}
    >
      <div className="fc-top">
        {p.topic && <span className="topic">{p.topic}</span>}
        {p.explore && <span className="topic far">조금 먼 논문</span>}
        <span className="when">{meta}</span>
      </div>
      <h2>{p.title}</h2>
      {authorsOf(p) && <p className="authors">{authorsOf(p)}</p>}
      {p.story && <p className="cover-line">{p.story.cover}</p>}
      {p.hook && <p className="hook">{p.hook}</p>}
      {p.reason && (
        <p className="reason">
          <GMark size={16} />
          <span>{p.reason}</span>
        </p>
      )}
      {figs && figs.length > 0 && props.figSrc && (
        <FigureStrip figs={figs} src={(f) => props.figSrc!(p.paperId, f.file)} onOpen={(i, from) => props.onFigure(p, figs, i, from)} />
      )}
      {p.abstract && (
        <div className="abstract">
          <button type="button" className="abs-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <Icon name="chevron_down" size={14} />
            {open ? "초록 접기" : "초록 펼치기"}
          </button>
          {open && <p lang="en">{p.abstract}</p>}
        </div>
      )}
      {props.note && <p className="fc-note">{props.note}</p>}
      <div className="fc-actions">
        {p.state === "added" ? (
          <button type="button" className="act primary-sm" onClick={() => props.onOpen(p)}>
            <Icon name="open" size={16} />
            열기
          </button>
        ) : p.pdf ? (
          <button type="button" className="act primary-sm" title="라이브러리에 추가 (A)" aria-keyshortcuts="A" disabled={props.busy} onClick={() => props.onAct(p, "add")}>
            <Icon name="document_add" size={16} />
            {props.busy ? "받는 중이에요" : "라이브러리에 추가"}
          </button>
        ) : null}
        {pane === "today" && p.state === "new" && (
          <button type="button" className="act" title="나중에 (L)" aria-keyshortcuts="L" onClick={() => props.onAct(p, "later")}>
            <Icon name="bookmark" size={16} />
            나중에
          </button>
        )}
        {p.state !== "added" && (
          <button type="button" className="act" title={`${pane === "later" ? "빼기" : "관심 없음"} (X)`} aria-keyshortcuts="X" onClick={() => props.onAct(p, "dismiss")}>
            <Icon name="thumb_dislike" size={16} />
            {pane === "later" ? "빼기" : "관심 없음"}
          </button>
        )}
        <span className="grow" />
        {(p.web || p.s2) && (
          <button type="button" className="act" title="논문 보기 (O)" aria-keyshortcuts="O" onClick={() => openExternal((p.web || p.s2)!)}>
            <Icon name="open" size={16} />
            논문 보기
          </button>
        )}
      </div>
    </article>
  );
}

/** What just happened to a paper, for five seconds, with a way back. */
function DeckToast(props: { text: string; onUndo?: () => void; onGone: () => void }) {
  const gone = useRef(props.onGone);
  gone.current = props.onGone;
  useEffect(() => {
    const t = window.setTimeout(() => gone.current(), 5000);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="deck-toast" role="status">
      <span>{props.text}</span>
      {props.onUndo && (
        <button type="button" onClick={props.onUndo}>
          되돌리기
        </button>
      )}
    </div>
  );
}

export function Feed(props: { footer: ReactNode; onOpenPaper: (p: { sha: string; path?: string }) => void; onCount: (n: number) => void }) {
  const [view, setView] = useState<FeedView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>("today");
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; undo?: FeedItem } | null>(null);
  const [draft, setDraft] = useState("");
  const [figSrc, setFigSrc] = useState<FigSrc>(null);
  const [viewer, setViewer] = useState<{ item: FeedItem; figs: FigureInfo[]; i: number } | null>(null);
  const timer = useRef(0);
  useEffect(() => {
    api.figureBase().then((f) => setFigSrc(() => f));
  }, []);
  const { onCount } = props;

  const load = useCallback(async () => {
    try {
      const v = await api.feed();
      setView(v);
      setError(null);
      onCount(v.items.filter((i) => i.state === "new").length);
      window.clearTimeout(timer.current);
      if (v.status.state === "building") timer.current = window.setTimeout(load, 1500);
      else if (v.telling) timer.current = window.setTimeout(load, 4000);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [onCount]);

  useEffect(() => {
    load();
    return () => window.clearTimeout(timer.current);
  }, [load]);

  const act = async (it: FeedItem, action: "later" | "dismiss" | "undo" | "add") => {
    if (action === "add") setBusy(it.paperId);
    try {
      const r = await api.feedAction(it.paperId, action);
      if (action === "later") setMessage({ text: `‘${it.title}’을 나중에 볼 논문에 넣었어요.`, undo: it });
      else if (action === "add") setNotes((n) => ({ ...n, [it.paperId]: r.already ? "이미 라이브러리에 있어요." : "라이브러리에 추가했어요." }));
      else setMessage(null);
      if (action === "add" && r.sha) setNotes((n) => ({ ...n, [`sha:${it.paperId}`]: r.sha! }));
    } catch (e) {
      const err = e as Error & { kind?: string };
      if (err.kind === "pdf" && it.pdf) {
        await openExternal(it.pdf);
        setNotes((n) => ({ ...n, [it.paperId]: "PDF를 바로 받을 수 없어 브라우저에서 열었어요. 받은 파일을 갈피 창에 끌어 놓으면 라이브러리에 들어가요." }));
      } else {
        setNotes((n) => ({ ...n, [it.paperId]: err.message }));
      }
    } finally {
      setBusy(null);
      await load();
    }
  };

  // cards that leave the list (to "later", or out of it) fold away first, then go
  const cards = useRef(new Map<string, HTMLElement>());
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const react = (it: FeedItem, action: "later" | "dismiss" | "undo" | "add") => {
    const node = cards.current.get(it.paperId);
    // the keyboard moves on to the next card when this one is set aside
    if ((action === "later" || action === "dismiss") && cur === it.paperId) {
      const list = items.filter((i) => i.state !== "dismissed");
      const at = list.findIndex((i) => i.paperId === it.paperId);
      setCur(list[at + 1]?.paperId ?? list[at - 1]?.paperId ?? null);
    }
    const goesAway = action === "later" || (action === "dismiss" && pane === "later");
    if (!goesAway) {
      // the card changes in place; remember its height so the change can ease
      if (node && (action === "dismiss" || action === "undo")) node.dataset.h = String(node.offsetHeight);
      return act(it, action);
    }
    const finish = async () => {
      setLeaving((s) => new Set(s).add(it.paperId));
      await act(it, action);
      setLeaving((s) => {
        const n = new Set(s);
        n.delete(it.paperId);
        return n;
      });
    };
    if (!node || reducedMotion()) return finish();
    node.style.overflow = "hidden";
    node
      .animate(
        [
          { height: `${node.offsetHeight}px`, opacity: 1 },
          { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px" },
        ],
        { duration: 220, easing: EASE_OUT, fill: "forwards" },
      )
      .finished.then(finish);
  };

  const saveKeywords = async (words: string[]) => {
    try {
      const r = await api.feedKeywords(words);
      setView((v) => (v ? { ...v, keywords: r.keywords, canBuild: v.canBuild || r.keywords.length > 0 } : v));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const rebuild = async () => {
    try {
      const v = await api.feedBuild(true);
      setView(v);
      if (v.status.state === "building") timer.current = window.setTimeout(load, 1200);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const items = (view ? (pane === "today" ? view.items : view.later) : []).filter((i) => !leaving.has(i.paperId));

  // The figure viewer grows out of the thumbnail that was clicked and shrinks back into it
  // (a view transition between the two images, which share one name for the moment).
  type Viewer = { item: FeedItem; figs: FigureInfo[]; i: number };
  const morph = (change: () => void, from: HTMLElement | null) => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
    if (!doc.startViewTransition || !from || reducedMotion()) return change();
    from.style.viewTransitionName = "fig";
    return doc.startViewTransition(() => {
      from.style.viewTransitionName = "";
      flushSync(change);
    });
  };
  const openViewer = (v: Viewer, from: HTMLElement | null) => morph(() => setViewer(v), from);
  const closeViewer = (at: number) => {
    const v = viewer;
    const card = v ? cards.current.get(v.item.paperId) : null;
    const strip = card?.querySelector<HTMLElement>(".fig-strip");
    const thumb = card?.querySelectorAll<HTMLElement>(".fig-slide img")[at] ?? null;
    // only morph back into the thumbnail that is showing in its strip
    const showing = strip && Math.round(strip.scrollLeft / Math.max(strip.clientWidth, 1)) === at;
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
    if (!doc.startViewTransition || !thumb || !showing || reducedMotion()) return setViewer(null);
    const t = doc.startViewTransition(() => {
      flushSync(() => setViewer(null));
      thumb.style.viewTransitionName = "fig";
    });
    t.finished.finally(() => (thumb.style.viewTransitionName = ""));
  };

  // the keyboard: J and K move between cards, A adds, L keeps for later, X passes, O opens
  const [cur, setCur] = useState<string | null>(null);
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || viewer) return;
    if ((e.target as HTMLElement).closest?.("input, textarea, select, [contenteditable='true']")) return;
    const list = items.filter((i) => i.state !== "dismissed");
    if (!list.length) return;
    const at = list.findIndex((i) => i.paperId === cur);
    const k = e.key.toLowerCase();
    const go = (i: number) => {
      const it = list[Math.min(list.length - 1, Math.max(0, i))];
      setCur(it.paperId);
      cards.current.get(it.paperId)?.scrollIntoView({ block: "start" });
    };
    if (k === "j") return e.preventDefault(), go(at < 0 ? 0 : at + 1);
    if (k === "k") return e.preventDefault(), go(at < 0 ? 0 : at - 1);
    const it = at >= 0 ? list[at] : null;
    if (!it) return;
    if (k === "a" && it.pdf && it.state !== "added") react(it, "add");
    else if (k === "l" && pane === "today" && it.state === "new") react(it, "later");
    else if (k === "x" && it.state !== "added") react(it, "dismiss");
    else if (k === "o") {
      const sha = it.librarySha || notes[`sha:${it.paperId}`];
      if (it.state === "added" && sha) props.onOpenPaper({ sha });
      else if (it.web || it.s2) openExternal((it.web || it.s2)!);
      else return;
    } else return;
    e.preventDefault();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const groups: { day: string; items: FeedItem[] }[] = [];
  for (const it of items) {
    const g = groups[groups.length - 1];
    if (pane === "today" && g && g.day === it.day) g.items.push(it);
    else if (pane === "later" && g) g.items.push(it);
    else groups.push({ day: it.day, items: [it] });
  }
  const building = view?.status.state === "building";
  const newCount = view?.items.filter((i) => i.state === "new").length ?? 0;

  // on the phone the feed is a deck of story cards that fills the screen
  if (isPhone() && view && items.some((i) => i.state !== "dismissed")) {
    return (
      <>
        <main className="deck-main" aria-label="피드">
          <nav className="lib-chips deck-chips" aria-label="피드">
            <button type="button" aria-pressed={pane === "today"} onClick={() => setPane("today")}>
              오늘의 논문{newCount ? <span className="n">{newCount}</span> : null}
            </button>
            <button type="button" aria-pressed={pane === "later"} onClick={() => setPane("later")}>
              나중에 볼 논문{view.later.length ? <span className="n">{view.later.length}</span> : null}
            </button>
          </nav>
          <StoryDeck
            key={pane}
            items={items.filter((i) => i.state !== "dismissed")}
            pane={pane}
            today={view.today}
            busy={busy}
            notes={notes}
            figSrc={figSrc}
            building={building ? view.status.step || "오늘의 논문을 고르는 중이에요" : null}
            error={error ?? (view.status.state === "error" ? view.status.error : null)}
            canRebuild={pane === "today" && view.canBuild}
            onRebuild={rebuild}
            onAct={async (it, action) => {
              await act(it, action);
              // the next paper slides into its place, so say what happened and how to take it back
              if (action === "dismiss") setMessage({ text: pane === "later" ? "목록에서 뺐어요." : "비슷한 논문은 덜 보여 드릴게요.", undo: it });
              if (action === "later") setMessage({ text: "나중에 볼 논문에 넣었어요.", undo: it });
            }}
            onOpen={(it) => {
              const sha = it.librarySha || notes[`sha:${it.paperId}`];
              if (sha) props.onOpenPaper({ sha });
            }}
            onFigure={(it, figs, i, from) => openViewer({ item: it, figs, i }, from)}
          />
          {message && (
            <DeckToast key={message.undo?.paperId ?? message.text} text={message.text} onGone={() => setMessage(null)} onUndo={
              message.undo
                ? () => {
                    act(message.undo!, "undo");
                    setMessage(null);
                  }
                : undefined
            } />
          )}
        </main>
        {viewer && figSrc && (
          <FigureViewer figs={viewer.figs} start={viewer.i} title={viewer.item.title} src={(f) => figSrc(viewer.item.paperId, f.file)} onClose={() => setViewer(null)} />
        )}
      </>
    );
  }

  return (
    <>
      {!isPhone() && <aside className="sidebar lib-side feed-side" aria-label="피드 설정">
        <div className="scroll">
          <div className="paper">
            <h1>피드</h1>
          </div>
          <nav className="lib-nav">
            <div className={`lib-folder top ${pane === "today" ? "active" : ""}`}>
              <button type="button" className="name" aria-current={pane === "today" ? "page" : undefined} onClick={() => setPane("today")}>
                <Icon name="news" size={18} />
                <span className="label">오늘의 논문</span>
                <span className="count">{newCount || ""}</span>
              </button>
            </div>
            <div className={`lib-folder top ${pane === "later" ? "active" : ""}`} data-tour="later">
              <button type="button" className="name" aria-current={pane === "later" ? "page" : undefined} onClick={() => setPane("later")}>
                <Icon name="bookmark" size={18} />
                <span className="label">나중에 볼 논문</span>
                <span className="count">{view?.later.length || ""}</span>
              </button>
            </div>
          </nav>
          <section className="kw">
            <h2 className="side-head">관심 키워드</h2>
            <p className="kw-help">라이브러리와 함께 이 키워드로도 새 논문을 찾아요.</p>
            <ul className="kw-list">
              {view?.keywords.map((k) => (
                <li key={k}>
                  <span>{k}</span>
                  <button type="button" aria-label={`${k} 빼기`} onClick={() => saveKeywords(view.keywords.filter((x) => x !== k))}>
                    <Icon name="dismiss" size={12} />
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="kw-add"
              onSubmit={(e) => {
                e.preventDefault();
                const w = draft.trim();
                if (!w || !view) return;
                saveKeywords([...view.keywords, w]);
                setDraft("");
              }}
            >
              <input
                aria-label="관심 키워드 추가"
                placeholder="키워드를 적고 Enter"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && e.nativeEvent.isComposing && e.preventDefault()}
              />
            </form>
          </section>
          {view?.profile && (
            <section className="kw">
              <h2 className="side-head">갈피가 읽은 관심사</h2>
              <p className="profile">{view.profile}</p>
            </section>
          )}
        </div>
        <div className="side-foot">{props.footer}</div>
      </aside>}

      <main className="library feed" aria-label="피드">
        <div className="feed-inner">
          {isPhone() && (
            <nav className="lib-chips" aria-label="피드">
              <button type="button" aria-pressed={pane === "today"} onClick={() => setPane("today")}>
                오늘의 논문{newCount ? <span className="n">{newCount}</span> : null}
              </button>
              <button type="button" aria-pressed={pane === "later"} onClick={() => setPane("later")}>
                나중에 볼 논문{view?.later.length ? <span className="n">{view.later.length}</span> : null}
              </button>
            </nav>
          )}
          <header className="lib-head">
            <div className="lib-title">
              <h1>{pane === "today" ? "오늘의 논문" : "나중에 볼 논문"}</h1>
              <p className="lib-count">
                {pane === "today"
                  ? isPhone()
                    ? "라이브러리와 관심 키워드를 보고 매일 10편씩 골라요. 관심 키워드는 PC의 갈피에서 바꿔요."
                    : "라이브러리와 관심 키워드를 보고 매일 10편씩 골라요. 반응하지 않은 논문은 일주일 동안 남아 있다가 사라져요."
                  : "‘나중에’를 누른 논문이에요. 직접 빼기 전까지 남아 있어요."}
              </p>
              {!isPhone() && (
                <KeyHints
                  row
                  className="feed-keys"
                  items={[
                    { keys: ["J", "K"], label: "넘기기" },
                    { keys: ["A"], label: "추가" },
                    { keys: ["L"], label: "나중에" },
                    { keys: ["X"], label: "관심 없음" },
                    { keys: ["O"], label: "논문 보기" },
                  ]}
                />
              )}
            </div>
            {pane === "today" && view?.canBuild && (
              <div className="lib-head-actions">
                <button type="button" className="ghost" onClick={rebuild} disabled={building}>
                  <Icon name="arrow_clockwise" size={18} />
                  {view.builtToday ? "10편 더 고르기" : "지금 고르기"}
                </button>
              </div>
            )}
          </header>

          {error && <p className="lib-message error">{error}</p>}
          {message && (
            <p className="lib-message" role="status">
              {message.text}{" "}
              {message.undo && (
                <button
                  type="button"
                  className="inline-link"
                  onClick={() => {
                    react(message.undo!, "undo");
                    setMessage(null);
                  }}
                >
                  되돌리기
                </button>
              )}
            </p>
          )}

          {building && pane === "today" && (
            <div className="feed-progress" role="status">
              <div className="bar">
                <span style={{ transform: `scaleX(${view?.status.progress ?? 0})` }} />
              </div>
              <p>{view?.status.step || "오늘의 논문을 고르는 중이에요"}</p>
            </div>
          )}
          {view?.status.state === "error" && pane === "today" && (
            <div className="lib-confirm feed-error" role="alert">
              <p>{view.status.error}</p>
              <div>
                <button type="button" className="retry" onClick={rebuild}>
                  다시 고르기
                </button>
              </div>
            </div>
          )}

          {view && !view.canBuild && pane === "today" && (
            <div className="lib-empty">
              <p>라이브러리에 논문을 넣거나 왼쪽에 관심 키워드를 적으면, 매일 그에 맞는 새 논문 10편을 골라 드려요.</p>
              <p>많이 읽고 질문한 논문일수록, 같은 폴더에 모아 둔 논문일수록 추천에 크게 반영돼요.</p>
            </div>
          )}
          {view && view.canBuild && items.length === 0 && !building && (
            <p className="lib-empty">
              {pane === "today"
                ? view.builtToday
                  ? "지금은 새로 보여 드릴 논문이 없어요. 키워드를 더하거나 내일 다시 확인해 주세요."
                  : "아직 오늘의 논문을 고르지 않았어요."
                : "아직 나중에 보려고 넣어 둔 논문이 없어요."}
            </p>
          )}

          {groups.map((g) => {
            const label = pane === "today" ? dayLabel(g.day, view!.today) : null;
            return (
              <section key={g.day + pane} className="feed-day">
                {label && (
                  <h2 className="day-head">
                    {label.title}
                    {label.note && <span>{label.note}</span>}
                  </h2>
                )}
                {g.items.map((it) => (
                  <FeedCard
                    key={it.paperId}
                    item={it}
                    pane={pane}
                    busy={busy === it.paperId}
                    note={notes[it.paperId]}
                    onAct={react}
                    current={cur === it.paperId}
                    register={(node) => (node ? cards.current.set(it.paperId, node) : cards.current.delete(it.paperId))}
                    onFocusCard={() => setCur(it.paperId)}
                    figSrc={figSrc}
                    onFigure={(x, figs, i, from) => openViewer({ item: x, figs, i }, from)}
                    onOpen={(x) => {
                      const sha = x.librarySha || notes[`sha:${x.paperId}`];
                      if (sha) props.onOpenPaper({ sha });
                    }}
                  />
                ))}
              </section>
            );
          })}
          {groups.length > 0 && <S2Credit className="feed-credit" />}
        </div>
      </main>
      {viewer && figSrc && (
        <FigureViewer
          figs={viewer.figs}
          start={viewer.i}
          title={viewer.item.title}
          src={(f) => figSrc(viewer.item.paperId, f.file)}
          onClose={closeViewer}
        />
      )}
    </>
  );
}
