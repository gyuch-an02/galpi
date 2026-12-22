// The reading companion: cards that talk the reader through the paper, a guess to make before the
// results, the story so far on coming back, and a map of where the cards are.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../engine";
import { setGuidePrefs, useGuidePrefs, type GuidePrefs } from "../lib/guideprefs";
import { isReadable, type PaperIndex } from "../paper";
import type { GuideData, GuidePart, Predict } from "../types";
import { GMark, Icon, IconButton, Toggle, paperPopStyle, usePopText } from "../ui";
import { Cited, type CiteHandlers } from "./Cited";

/** Everything the companion has to say at one sentence. */
export interface GuideStop {
  id: string;
  part: GuidePart;
  text?: string;
  /** the guess to make here */
  predict?: Predict;
  /** how the guess turned out, once one was made */
  reveal?: { guess: string; right: boolean; text: string };
}

export function guideStops(guide: GuideData | null, prefs: GuidePrefs, idx: PaperIndex, guess: number | null): GuideStop[] {
  if (!guide) return [];
  const by = new Map<string, GuideStop>();
  if (prefs.cards) for (const c of guide.cards) by.set(c.id, { id: c.id, part: c.part, text: c.text });
  const p = prefs.predict ? guide.predict : null;
  if (p) {
    by.set(p.before, { ...(by.get(p.before) ?? { id: p.before, part: "result" }), predict: p });
    if (guess !== null && p.options[guess] !== undefined) {
      // a card within a few sentences of the result tells it too, so the two do not push each other away
      const at = idx.order.get(p.result) ?? -99;
      const near = [...by.keys()]
        .filter((id) => id !== p.before && Math.abs((idx.order.get(id) ?? -999) - at) <= 3)
        .sort((a, b) => Math.abs(idx.order.get(a)! - at) - Math.abs(idx.order.get(b)! - at))[0];
      const id = near ?? p.result;
      by.set(id, { ...(by.get(id) ?? { id, part: "result" }), reveal: { guess: p.options[guess], right: guess === p.answer, text: p.reveal } });
    }
  }
  return [...by.values()].filter((x) => idx.byId.has(x.id)).sort((a, b) => idx.order.get(a.id)! - idx.order.get(b.id)!);
}

/** The guess made for a paper, kept on this device. */
export function useGuess(sha: string): [number | null, (n: number) => void] {
  const key = `galpi:guess:${sha}`;
  const read = () => {
    const v = localStorage.getItem(key);
    return v === null ? null : Number(v);
  };
  const [guess, setGuess] = useState<number | null>(read);
  useEffect(() => setGuess(read()), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return [
    guess,
    (n) => {
      localStorage.setItem(key, String(n));
      setGuess(n);
    },
  ];
}

export const GUIDE_W = 372;

/** What the companion says at a stop, without the card around it. */
export function GuideSay(props: {
  stop: GuideStop;
  guess: number | null;
  onGuess: (n: number) => void;
  asked: number;
  onAsk?: () => void;
  cite: Omit<CiteHandlers, "numbers">;
}) {
  const { stop } = props;
  const cite = { ...props.cite, numbers: new Map<string, number>() };
  const p = stop.predict;
  return (
    <div className="guide-say" aria-live="polite">
      {stop.reveal && (
        <p>
          아까 "{stop.reveal.guess}" 쪽으로 예상하셨죠? <strong>{stop.reveal.right ? "맞았어요!" : "결과는 달랐어요."}</strong> {stop.reveal.text}
        </p>
      )}
      {stop.text && (
        <p>
          <Cited text={stop.text} cite={cite} />
        </p>
      )}
      {p && (
        <>
          <p>{p.question}</p>
          <div className="guide-options" role="radiogroup" aria-label="예상 고르기">
            {p.options.map((o, i) => (
              <button key={i} type="button" role="radio" aria-checked={props.guess === i} onClick={() => props.onGuess(i)}>
                {o}
              </button>
            ))}
          </div>
          {props.guess !== null && <p>기억해 둘게요. 그 결과가 나오는 곳에서 맞았는지 알려 드릴게요.</p>}
        </>
      )}
      {props.onAsk && stop.text && (
        <button type="button" className="inline-link guide-ask" onClick={props.onAsk}>
          {props.asked ? `물은 것 ${props.asked}개 보기` : "더 물어보기"}
        </button>
      )}
    </div>
  );
}

/** One card. It rests on its sentence and rises over the lines already read, so nothing ahead is covered. */
export function GuideCard(props: {
  stop: GuideStop;
  left: number;
  bottom: number;
  width: number;
  k: number;
  tail: number;
  guess: number | null;
  onGuess: (n: number) => void;
  asked: number;
  onAsk?: () => void;
  onFold: () => void;
  cite: Omit<CiteHandlers, "numbers">;
}) {
  const [textSize] = usePopText();
  return (
    <aside
      className="guide-card"
      aria-label="읽기 안내"
      style={{ left: props.left, bottom: props.bottom, width: props.width, ...paperPopStyle(props.k, textSize, "0 100%"), ["--tail" as string]: `${props.tail}px` }}
      onClick={(e) => e.stopPropagation()}
    >
      <span className="guide-face" aria-hidden="true">
        <GMark size={24} />
      </span>
      <GuideSay {...props} />
      <IconButton icon="subtract" label="안내 접기" size="sm" onClick={props.onFold} />
    </aside>
  );
}

const PART_NAME: Record<GuidePart, string> = { question: "질문", method: "방법", result: "결과", other: "그 밖의 안내" };

/** The paper from top to bottom as a thin rail, with a mark where each card is. */
export function StoryMap(props: { stops: { stop: GuideStop; at: number }[]; here: number | null; current: string | null; onGo: (id: string) => void }) {
  const [on, setOn] = useState<string | null>(null);
  // marks that would sit on each other are moved apart, so each can be pointed at
  const stops = useMemo(() => {
    const gap = Math.min(0.026, 1 / Math.max(1, props.stops.length));
    const at = props.stops.map((x) => x.at);
    for (let i = 1; i < at.length; i++) at[i] = Math.max(at[i], at[i - 1] + gap);
    for (let i = at.length - 1; i >= 0; i--) at[i] = Math.min(at[i], i === at.length - 1 ? 1 : at[i + 1] - gap);
    return props.stops.map((x, i) => ({ stop: x.stop, at: at[i] }));
  }, [props.stops]);
  if (!stops.length) return null;
  const shown = stops.find((x) => x.stop.id === on);
  return (
    <nav className="story-map" aria-label="이야기 지도" onPointerLeave={() => setOn(null)}>
      {props.here !== null && <span className="story-here" style={{ height: `${props.here * 100}%` }} aria-hidden="true" />}
      {stops.map(({ stop, at }) => (
        <button
          key={stop.id}
          type="button"
          className={`story-dot part-${stop.part} ${stop.predict ? "guess" : ""} ${props.current === stop.id ? "on" : ""}`}
          style={{ top: `${at * 100}%` }}
          aria-label={`${PART_NAME[stop.part]}: ${(stop.predict?.question ?? stop.text ?? "예상한 결과").replace(/\s*\[s\d{4}\]/g, "")}`}
          onPointerEnter={() => setOn(stop.id)}
          onFocus={() => setOn(stop.id)}
          onBlur={() => setOn(null)}
          onClick={() => props.onGo(stop.id)}
        />
      ))}
      {shown && (
        <div className="story-tip" style={{ top: `${Math.min(0.86, Math.max(0.04, shown.at)) * 100}%` }} aria-hidden="true">
          <span className={`story-key part-${shown.stop.part}`}>{shown.stop.predict ? "결과 예측" : PART_NAME[shown.stop.part]}</span>
          <p>{(shown.stop.predict?.question ?? shown.stop.text ?? "예상한 결과를 확인하는 곳이에요.").replace(/\s*\[s\d{4}\]/g, "")}</p>
        </div>
      )}
    </nav>
  );
}

const AWAY = 8 * 3600; // seconds away before the story is worth retelling
const told = new Set<string>(); // papers already retold since Galpi started

function awayFor(seconds: number): string {
  const days = Math.round(seconds / 86400);
  if (days < 1) return "아까";
  if (days === 1) return "어제";
  if (days < 14) return `${days}일 전`;
  if (days < 60) return `${Math.round(days / 7)}주 전`;
  return `${Math.round(days / 30)}달 전`;
}

/** On coming back to a paper after a while: where the reader was, and the story up to there. */
export function Recap(props: { sha: string; idx: PaperIndex; sid: string | null; lastRead: number | null | undefined; ready: boolean }) {
  const { sha, idx, sid } = props;
  const prefs = useGuidePrefs();
  const away = useRef(props.lastRead ? Date.now() / 1000 - props.lastRead : 0).current;
  const due = useMemo(() => {
    if (!sid || told.has(sha) || away < AWAY) return false;
    const ids = idx.map.sentences.filter(isReadable).map((x) => x.id);
    const i = ids.indexOf(sid);
    // enough read to have a story, and enough left to go on with
    return i >= 12 && i < ids.length * 0.95;
  }, [sha, sid, idx, away]);
  const [open, setOpen] = useState(due);
  const [got, setGot] = useState<{ story: string; next: string } | null>(null);
  const want = open && prefs.recap && props.ready;
  useEffect(() => {
    if (!want || !sid) return;
    let dead = false;
    api.recap(sha, sid).then(
      (r) => !dead && setGot(r),
      () => !dead && setOpen(false), // the reminder is a kindness, not worth an error
    );
    return () => {
      dead = true;
    };
  }, [want, sha, sid]);
  if (!want) return null;
  const sec = idx.sectionOf.get(sid!);
  const title = sec ? idx.sectionById.get(sec)?.title : null;
  return (
    <aside className="recap" aria-label="지난번에 읽은 곳까지의 이야기">
      <GMark size={26} />
      <div>
        <p>
          <strong>다시 오셨네요.</strong> {awayFor(away)}에 {title ? <>「{title}」까지</> : "여기까지"} 읽으셨어요.
        </p>
        {got ? (
          <>
            <p>{got.story}</p>
            {got.next && <p>{got.next}</p>}
          </>
        ) : (
          <p role="status" className="recap-wait">
            그때까지의 이야기를 떠올리는 중이에요.
          </p>
        )}
        <button
          type="button"
          className="primary"
          onClick={() => {
            told.add(sha);
            setOpen(false);
          }}
        >
          이어 읽기
        </button>
      </div>
      <IconButton
        icon="dismiss"
        label="닫기"
        size="sm"
        onClick={() => {
          told.add(sha);
          setOpen(false);
        }}
      />
    </aside>
  );
}

/** The switches for each part, in the settings of the PC and of the phone. */
export function GuideToggles() {
  const p = useGuidePrefs();
  return (
    <>
      <Toggle label="읽는 곳마다 안내 카드 띄우기" checked={p.cards} onChange={(v) => setGuidePrefs({ cards: v })} />
      <Toggle label="결과를 보기 전에 예상해 보기" checked={p.predict} onChange={(v) => setGuidePrefs({ predict: v })} />
      <Toggle label="다시 열면 지난 이야기 들려주기" checked={p.recap} onChange={(v) => setGuidePrefs({ recap: v })} />
      <Toggle label="논문 옆에 이야기 지도 보이기" checked={p.map} onChange={(v) => setGuidePrefs({ map: v })} />
    </>
  );
}

/** A folded card: a small mark in the margin beside its sentence. */
export function GuideChip(props: { stop: GuideStop; x: number; y: number; asked: number; onOpen: () => void }) {
  const label = `${props.stop.predict ? "결과 예측" : "읽기 안내"} 펼치기${props.asked ? `, 물은 것 ${props.asked}개` : ""}`;
  return (
    <button
      type="button"
      className={`note-chip guide-chip part-${props.stop.part}`}
      aria-label={label}
      title={label}
      style={{ left: props.x, top: props.y }}
      onClick={(e) => {
        e.stopPropagation();
        props.onOpen();
      }}
    >
      <Icon name="chat" size={14} />
      {props.asked > 0 && <span className="note-count">{props.asked}</span>}
    </button>
  );
}
