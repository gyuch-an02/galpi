// What a figure, table or equation says, from Claude looking at it in the paper.
import { useEffect, useState } from "react";
import { api } from "../engine";
import type { EquationExplain, FigureExplain, Note, ObjectKind } from "../types";
import { GMark, Icon, IconButton, PopTextButton, paperPopStyle, useDismiss, useFloating, usePopText } from "../ui";
import { Cited } from "./Cited";
import type { CiteMark } from "./Desk";

const PARTS: Record<"figure" | "table", [keyof FigureExplain, string][]> = {
  figure: [
    ["what", "무엇을 보여 주나"],
    ["read", "어떻게 읽나"],
    ["finding", "핵심 결과"],
    ["caveat", "조심할 점"],
  ],
  table: [
    ["what", "무엇을 정리했나"],
    ["read", "어떻게 읽나"],
    ["finding", "핵심 결과"],
    ["caveat", "조심할 점"],
  ],
};

const EQ_PARTS: [keyof EquationExplain, string][] = [
  ["what", "무엇을 계산하나"],
  ["read", "어떻게 읽나"],
  ["role", "논문에서 쓰이는 곳"],
];

export const OBJECT_NAME: Record<ObjectKind, (n: string) => string> = {
  figure: (n) => `Figure ${n}`,
  table: (n) => `Table ${n}`,
  equation: (n) => `식 (${n})`,
};

const WAIT: Record<ObjectKind, string> = {
  figure: "그림을 읽는 중이에요",
  table: "표를 읽는 중이에요",
  equation: "식을 읽는 중이에요",
};

const MENTIONS: Record<ObjectKind, string> = {
  figure: "본문에서 이 그림을 말하는 곳",
  table: "본문에서 이 표를 말하는 곳",
  equation: "본문에서 이 식을 말하는 곳",
};

/** A symbol as Claude writes it in plain text (d_k, x^2, W_{q}), with its sub- and superscripts set. */
export function MathText(props: { text: string }) {
  const out: React.ReactNode[] = [];
  const re = /([_^])(\{([^}]*)\}|([A-Za-z0-9]+|[^\s]))/g;
  let at = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(props.text))) {
    if (m.index > at) out.push(props.text.slice(at, m.index));
    const body = m[3] ?? m[4] ?? "";
    out.push(m[1] === "_" ? <sub key={k++}>{body}</sub> : <sup key={k++}>{body}</sup>);
    at = m.index + m[0].length;
  }
  if (at < props.text.length) out.push(props.text.slice(at));
  return <>{out}</>;
}

export function FigPop(props: {
  sha: string;
  kind: ObjectKind;
  n: string;
  left: number;
  top?: number;
  bottom?: number;
  /** how much the paper is zoomed relative to the size pop-ups are drawn at */
  k: number;
  maxHeight?: number;
  textOf: (id: string) => string;
  exists: (id: string) => boolean;
  onHover: (c: CiteMark | null) => void;
  onJump: (id: string) => void;
  onClose: () => void;
  /** questions already asked about this one, and how to ask another or clear them */
  thread: Note["thread"];
  onAsk: (question: string) => void;
  onClearThread: () => void;
}) {
  const { sha, kind, n } = props;
  const [q, setQ] = useState("");
  const [dropAsk, setDropAsk] = useState(false);
  const waiting = props.thread.some((t) => !t.a && !t.error);
  const ask = () => {
    if (!q.trim() || waiting) return;
    props.onAsk(q.trim());
    setQ("");
  };
  const thing = { figure: "그림", table: "표", equation: "식" }[kind];
  const thingObj = { figure: "그림을", table: "표를", equation: "식을" }[kind];
  const ref = useDismiss(true, props.onClose);
  const float = useFloating(kind, ref, { w: 320, h: 200 });
  const [textSize] = usePopText();
  const [data, setData] = useState<FigureExplain | EquationExplain | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let dead = false;
    setError(null);
    setData(null);
    const ask = kind === "figure" ? api.explainFigure(sha, n) : kind === "table" ? api.explainTable(sha, n) : api.explainEquation(sha, n);
    ask.then(
      (r) => !dead && setData(r),
      (e) => !dead && setError((e as Error).message),
    );
    return () => {
      dead = true;
    };
  }, [sha, kind, n, attempt]);

  const cite = { numbers: new Map<string, number>(), exists: props.exists, onHover: props.onHover, onJump: props.onJump };
  const name = OBJECT_NAME[kind](n);

  const body = () => {
    if (!data) return null;
    if (kind === "equation") {
      const eq = data as EquationExplain;
      return (
        <>
          {eq.what && (
            <div className="fig-part">
              <h4>{EQ_PARTS[0][1]}</h4>
              <p>
                <Cited text={eq.what} cite={cite} />
              </p>
            </div>
          )}
          {eq.symbols.length > 0 && (
            <div className="fig-part">
              <h4>기호</h4>
              <dl className="eq-symbols">
                {eq.symbols.map((x, i) => (
                  <div key={i}>
                    <dt>
                      <MathText text={x.symbol} />
                    </dt>
                    <dd>
                      <Cited text={x.meaning} cite={cite} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          {EQ_PARTS.slice(1).map(([key, label]) =>
            eq[key] ? (
              <div key={key} className="fig-part">
                <h4>{label}</h4>
                <p>
                  <Cited text={eq[key] as string} cite={cite} />
                </p>
              </div>
            ) : null,
          )}
        </>
      );
    }
    const fx = data as FigureExplain;
    return PARTS[kind].map(([key, label]) =>
      fx[key] ? (
        <div key={key} className="fig-part">
          <h4>{label}</h4>
          <p>
            <Cited text={fx[key] as string} cite={cite} />
          </p>
        </div>
      ) : null,
    );
  };

  return (
    <section
      ref={ref}
      className="ref-pop fig-pop"
      aria-label={`${name} 설명`}
      style={{
        left: props.left,
        top: props.top,
        bottom: props.bottom,
        maxHeight: props.maxHeight,
        ...paperPopStyle(props.k, textSize, props.bottom !== undefined ? "0 100%" : "0 0"),
        ...float.style,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ref-head movable" onPointerDown={float.onHeadDown}>
        <h3>
          <GMark size={18} />
          {name}
        </h3>
        <span className="pop-tools">
          <PopTextButton />
          {props.thread.length > 0 && <IconButton icon="delete" label="물은 것 지우기" size="sm" onClick={() => setDropAsk(true)} />}
          <IconButton icon="subtract" label="접기" size="sm" onClick={props.onClose} />
        </span>
      </div>
      <div className="fig-body">
        {error ? (
          <div className="ref-fail">
            <p>{error}</p>
            <button type="button" className="linkish" onClick={() => setAttempt((x) => x + 1)}>
              다시 시도
            </button>
          </div>
        ) : !data ? (
          <p className="wait">{WAIT[kind]}</p>
        ) : (
          <>
            {body()}
            {data.mentions.length > 0 && (
              <div className="fig-part">
                <h4>{MENTIONS[kind]}</h4>
                <ul className="fig-mentions">
                  {data.mentions.slice(0, 8).map((id) => (
                    <li key={id}>
                      <button type="button" onClick={() => props.onJump(id)}>
                        <span>{props.textOf(id)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        {dropAsk && (
          <div className="note-drop" role="alertdialog" aria-label="물은 것 지우기">
            <span>이 {thing}에 대해 물은 것을 모두 지울까요? 설명은 남아요.</span>
            <button
              type="button"
              className="act danger"
              onClick={() => {
                props.onClearThread();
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
        {props.thread.length > 0 && (
          <ol className="note-thread fig-thread" aria-label={`이 ${thing}에 대해 물은 것`}>
            {props.thread.map((t, i) => (
              <li key={i}>
                <p className="note-q">{t.q}</p>
                {t.a ? (
                  <p className="note-a">
                    <Cited text={t.a} cite={cite} />
                  </p>
                ) : t.error ? (
                  <p className="note-a err">{t.error}</p>
                ) : (
                  <p className="note-a wait">{thingObj} 다시 보며 답하는 중이에요</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="more fig-more">
        <label htmlFor={`ask-${kind}-${n}`} className="sr-only">
          이 {thing}에 대해 더 묻기
        </label>
        <input
          id={`ask-${kind}-${n}`}
          placeholder={props.thread.length ? "이어서 묻기" : `이 ${thing}에 대해 더 묻기`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && ask()}
        />
        <button type="button" className="send" aria-label="보내기" disabled={!q.trim() || waiting} onClick={ask}>
          <Icon name="arrow_up" size={14} />
        </button>
      </div>
      {float.grip}
    </section>
  );
}
