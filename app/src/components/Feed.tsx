// The feed: about ten new papers a day, picked from the library and the reader's keywords.
// Papers left without a reaction stay for a week, then leave.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../engine";
import { openExternal } from "../lib/open";
import type { FeedItem, FeedView, FigureInfo } from "../types";
import { GMark, Icon } from "../ui";
import { FigureStrip, FigureViewer } from "./Figures";

type Pane = "today" | "later";

const KEEP_DAYS = 7;

function authorsOf(p: FeedItem): string {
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

function dayLabel(day: string, today: string): { title: string; note: string } {
  const a = new Date(day + "T00:00:00").getTime();
  const b = new Date(today + "T00:00:00").getTime();
  const age = Math.round((b - a) / 86400000);
  const left = KEEP_DAYS - 1 - age;
  const d = new Date(day + "T00:00:00");
  const title = age <= 0 ? "오늘" : age === 1 ? "어제" : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  const note = age <= 0 ? "" : left <= 0 ? "오늘이 지나면 사라져요" : `${left}일 뒤 사라져요`;
  return { title, note };
}

type FigSrc = ((pid: string, file: string) => string) | null;

function FeedCard(props: {
  item: FeedItem;
  pane: Pane;
  busy: boolean;
  onAct: (it: FeedItem, action: "later" | "dismiss" | "undo" | "add") => void;
  onOpen: (it: FeedItem) => void;
  onFigure: (it: FeedItem, figs: FigureInfo[], i: number) => void;
  figSrc: FigSrc;
  note?: string;
}) {
  const { item: p, pane } = props;
  const [open, setOpen] = useState(false);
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
      <article className="feed-card gone">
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
    <article className={`feed-card ${p.explore ? "explore" : ""}`}>
      <div className="fc-top">
        {p.topic && <span className="topic">{p.topic}</span>}
        {p.explore && <span className="topic far">조금 먼 논문</span>}
        <span className="when">{meta}</span>
      </div>
      <h2>{p.title}</h2>
      {authorsOf(p) && <p className="authors">{authorsOf(p)}</p>}
      {figs && figs.length > 0 && props.figSrc && (
        <FigureStrip figs={figs} src={(f) => props.figSrc!(p.paperId, f.file)} onOpen={(i) => props.onFigure(p, figs, i)} />
      )}
      {p.hook && <p className="hook">{p.hook}</p>}
      {p.reason && (
        <p className="reason">
          <GMark size={16} />
          <span>{p.reason}</span>
        </p>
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
          <button type="button" className="act primary-sm" disabled={props.busy} onClick={() => props.onAct(p, "add")}>
            <Icon name="document_add" size={16} />
            {props.busy ? "받는 중이에요" : "라이브러리에 추가"}
          </button>
        ) : null}
        {pane === "today" && p.state === "new" && (
          <button type="button" className="act" onClick={() => props.onAct(p, "later")}>
            <Icon name="bookmark" size={16} />
            나중에
          </button>
        )}
        {p.state !== "added" && (
          <button type="button" className="act" onClick={() => props.onAct(p, "dismiss")}>
            <Icon name="thumb_dislike" size={16} />
            {pane === "later" ? "빼기" : "관심 없음"}
          </button>
        )}
        <span className="grow" />
        {(p.web || p.s2) && (
          <button type="button" className="act" onClick={() => openExternal((p.web || p.s2)!)}>
            <Icon name="open" size={16} />
            논문 보기
          </button>
        )}
      </div>
    </article>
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
      load();
    }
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

  const items = view ? (pane === "today" ? view.items : view.later) : [];
  const groups: { day: string; items: FeedItem[] }[] = [];
  for (const it of items) {
    const g = groups[groups.length - 1];
    if (pane === "today" && g && g.day === it.day) g.items.push(it);
    else if (pane === "later" && g) g.items.push(it);
    else groups.push({ day: it.day, items: [it] });
  }
  const building = view?.status.state === "building";
  const newCount = view?.items.filter((i) => i.state === "new").length ?? 0;

  return (
    <>
      <aside className="sidebar lib-side feed-side" aria-label="피드 설정">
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
            <div className={`lib-folder top ${pane === "later" ? "active" : ""}`}>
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
      </aside>

      <main className="library feed" aria-label="피드">
        <div className="feed-inner">
          <header className="lib-head">
            <div className="lib-title">
              <h1>{pane === "today" ? "오늘의 논문" : "나중에 볼 논문"}</h1>
              <p className="lib-count">
                {pane === "today"
                  ? "라이브러리와 관심 키워드를 보고 매일 10편씩 골라요. 반응하지 않은 논문은 일주일 동안 남아 있다가 사라져요."
                  : "‘나중에’를 누른 논문이에요. 직접 빼기 전까지 남아 있어요."}
              </p>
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
                    act(message.undo!, "undo");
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
                <span style={{ width: `${Math.round((view?.status.progress ?? 0) * 100)}%` }} />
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
                    onAct={act}
                    figSrc={figSrc}
                    onFigure={(x, figs, i) => setViewer({ item: x, figs, i })}
                    onOpen={(x) => {
                      const sha = x.librarySha || notes[`sha:${x.paperId}`];
                      if (sha) props.onOpenPaper({ sha });
                    }}
                  />
                ))}
              </section>
            );
          })}
        </div>
      </main>
      {viewer && figSrc && (
        <FigureViewer
          figs={viewer.figs}
          start={viewer.i}
          title={viewer.item.title}
          src={(f) => figSrc(viewer.item.paperId, f.file)}
          onClose={() => setViewer(null)}
        />
      )}
    </>
  );
}
