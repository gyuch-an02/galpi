// The phone's feed: each paper is a run of cards that fills the screen. Swipe sideways through a
// paper, up for the next one. The cover asks, the last cards answer and say why it is for you.
import { useEffect, useRef, useState } from "react";
import { api } from "../engine";
import { openExternal } from "../lib/open";
import { reducedMotion } from "../lib/motion";
import type { FeedItem, FeedStory, FigureInfo } from "../types";
import { GMark, Icon } from "../ui";
import { authorsOf, dayLabel, type FigSrc } from "./Feed";
import { S2Credit } from "./S2Credit";

type Action = "later" | "dismiss" | "undo" | "add";

const INKS = 5;
/** Papers on the same topic share a colour. */
function inkOf(it: FeedItem): number {
  let h = 7;
  for (const c of it.topic || it.paperId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % INKS;
}

function Story(props: {
  item: FeedItem;
  ink: number;
  pane: "today" | "later";
  today: string;
  busy: boolean;
  note?: string;
  figSrc: FigSrc;
  near: boolean;
  onAct: (it: FeedItem, a: Action) => void;
  onOpen: (it: FeedItem) => void;
  onFigure: (it: FeedItem, figs: FigureInfo[], i: number, from: HTMLElement | null) => void;
}) {
  const p = props.item;
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const [abstract, setAbstract] = useState(false);
  const [figs, setFigs] = useState<FigureInfo[]>(p.figures ?? []);
  useEffect(() => {
    if (p.figures) return setFigs(p.figures);
    if (!props.near) return;
    let dead = false;
    api.feedFigures(p.paperId).then(
      (r) => !dead && setFigs(r.figures),
      () => {},
    );
    return () => {
      dead = true;
    };
  }, [p.paperId, p.figures, props.near]);

  const cards: FeedStory["cards"] = p.story?.cards ?? [];
  const total = cards.length + 2; // the cover, and why it is for this reader
  const go = (i: number) => {
    const el = track.current;
    el?.scrollTo({ left: Math.max(0, Math.min(total - 1, i)) * el.clientWidth, behavior: reducedMotion() ? "auto" : "smooth" });
  };
  const day = dayLabel(p.day, props.today);
  const cover = p.story?.cover || p.hook || p.title;
  return (
    <article className={`story ink-${props.ink}`} aria-label={p.title}>
      <div className={`story-bars ${at === 0 ? "on-ink" : cards[at - 1]?.kind === "finding" ? "on-ink" : ""}`} aria-label={`${total}장 중 ${at + 1}번째`} role="img">
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={i <= at ? "on" : ""} />
        ))}
      </div>
      <div
        ref={track}
        className="story-track"
        onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}
        onClick={(e) => {
          // a tap on the right half turns the card, on the left edge goes back
          if ((e.target as HTMLElement).closest("button, a")) return;
          const r = e.currentTarget.getBoundingClientRect();
          const x = (e.clientX - r.left) / r.width;
          if (x > 0.5) go(at + 1);
          else if (x < 0.25) go(at - 1);
        }}
      >
        <section className="story-card inked cover">
          <p className="story-topic">
            {p.topic}
            {p.explore && <span>{p.topic ? ", " : ""}조금 먼 논문</span>}
          </p>
          <p className={`story-cover ${cover.length > 60 ? "long" : cover.length > 32 ? "mid" : ""}`}>{cover}</p>
          <div className="story-paper">
            <h2 lang="en">{p.title}</h2>
            <p>
              {[authorsOf(p), p.venue].filter(Boolean).join(", ")}
              {props.pane === "today" && day.note && <span className="until">{day.note}</span>}
            </p>
          </div>
        </section>
        {cards.map((c) => {
          const fig = c.figure !== undefined ? figs[c.figure] : undefined;
          return (
            <section key={c.kind} className={`story-card ${c.kind === "finding" ? "inked" : ""} ${fig && props.figSrc ? "with-fig" : ""}`}>
              {fig && props.figSrc && (
                <div className="story-fig">
                  <img src={props.figSrc(p.paperId, fig.file)} alt={fig.caption || "논문 그림"} loading="lazy" draggable={false} />
                  <button
                    type="button"
                    aria-label="그림 크게 보기"
                    onClick={(e) => props.onFigure(p, figs, c.figure!, e.currentTarget.parentElement!.querySelector("img"))}
                  >
                    <Icon name="zoom_in" size={20} />
                  </button>
                </div>
              )}
              <p className="story-head">{c.head}</p>
              {c.text && <p className="story-text">{c.text}</p>}
            </section>
          );
        })}
        <section className="story-card because">
          <p className="story-head">
            <GMark size={30} />
            이 논문을 고른 이유
          </p>
          <p className="story-text">{p.reason || "관심사와 가까운 새 논문이에요."}</p>
          {p.story && p.hook && <p className="story-text">{p.hook}</p>}
          <div className="story-links">
            {p.abstract && (
              <button type="button" aria-expanded={abstract} onClick={() => setAbstract((v) => !v)}>
                {abstract ? "초록 접기" : "초록 읽기"}
              </button>
            )}
            {figs.length > 0 && (
              <button type="button" onClick={() => props.onFigure(p, figs, 0, null)}>
                그림 {figs.length}장
              </button>
            )}
            {(p.web || p.s2) && (
              <button type="button" onClick={() => openExternal((p.web || p.s2)!)}>
                논문 보기
              </button>
            )}
          </div>
          {abstract && (
            <p className="story-abstract" lang="en">
              {p.abstract}
            </p>
          )}
        </section>
      </div>
      {props.note && (
        <p className="story-note" role="status">
          {props.note}
        </p>
      )}
      <div className="story-actions">
        {p.state === "added" ? (
          <button type="button" className="main" onClick={() => props.onOpen(p)}>
            <Icon name="open" size={18} />
            지금 읽기
          </button>
        ) : p.pdf ? (
          <button type="button" className="main" disabled={props.busy} onClick={() => props.onAct(p, "add")}>
            <Icon name="document_add" size={18} />
            {props.busy ? "받는 중이에요" : "라이브러리에 추가"}
          </button>
        ) : (
          <button type="button" className="main" onClick={() => openExternal((p.web || p.s2)!)} disabled={!p.web && !p.s2}>
            <Icon name="open" size={18} />
            논문 보기
          </button>
        )}
        {props.pane === "today" && p.state === "new" && (
          <button type="button" aria-label="나중에 볼 논문에 넣기" onClick={() => props.onAct(p, "later")}>
            <Icon name="bookmark" size={20} />
            나중에
          </button>
        )}
        {p.state !== "added" && (
          <button type="button" aria-label={props.pane === "later" ? "목록에서 빼기" : "관심 없음"} onClick={() => props.onAct(p, "dismiss")}>
            <Icon name="thumb_dislike" size={20} />
            {props.pane === "later" ? "빼기" : "별로"}
          </button>
        )}
      </div>
    </article>
  );
}

export function StoryDeck(props: {
  items: FeedItem[];
  pane: "today" | "later";
  today: string;
  busy: string | null;
  notes: Record<string, string>;
  figSrc: FigSrc;
  building: string | null;
  error: string | null;
  canRebuild: boolean;
  onRebuild: () => void;
  onAct: (it: FeedItem, a: Action) => void;
  onOpen: (it: FeedItem) => void;
  onFigure: (it: FeedItem, figs: FigureInfo[], i: number, from: HTMLElement | null) => void;
}) {
  const [here, setHere] = useState(0);
  // neighbours never share a colour, so each paper reads as a new one
  const inks: number[] = [];
  for (const it of props.items) {
    let k = inkOf(it);
    if (k === inks[inks.length - 1]) k = (k + 1) % INKS;
    inks.push(k);
  }
  return (
    <div className="deck" onScroll={(e) => setHere(Math.round(e.currentTarget.scrollTop / Math.max(1, e.currentTarget.clientHeight)))}>
      {props.items.map((it, i) => (
        <Story
          key={it.paperId}
          item={it}
          ink={inks[i]}
          pane={props.pane}
          today={props.today}
          busy={props.busy === it.paperId}
          note={props.notes[it.paperId]}
          figSrc={props.figSrc}
          near={Math.abs(i - here) <= 1}
          onAct={props.onAct}
          onOpen={props.onOpen}
          onFigure={props.onFigure}
        />
      ))}
      <section className="deck-end">
        <p className="story-head">{props.pane === "today" ? "여기까지 다 보셨어요" : "넣어 둔 논문은 여기까지예요"}</p>
        {props.error ? (
          <p className="story-text">{props.error}</p>
        ) : props.building ? (
          <p className="story-text" role="status">
            {props.building}
          </p>
        ) : (
          <p className="story-text">
            {props.pane === "today" ? "내일 새 논문 10편을 골라 둘게요. 관심 키워드는 PC의 갈피에서 바꿀 수 있어요." : "직접 빼기 전까지 남아 있어요."}
          </p>
        )}
        {props.canRebuild && !props.building && (
          <button type="button" className="primary" onClick={props.onRebuild}>
            <Icon name="arrow_clockwise" size={18} />
            지금 10편 더 고르기
          </button>
        )}
        <S2Credit />
      </section>
    </div>
  );
}
