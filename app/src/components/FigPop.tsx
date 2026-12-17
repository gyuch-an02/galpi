// What a figure shows, how to read it and what it supports, from Claude looking at the figure itself.
import { useEffect, useState } from "react";
import { api } from "../engine";
import type { FigureBox, FigureExplain } from "../types";
import { GMark, IconButton, PopTextButton, paperPopStyle, useDismiss, useFloating, usePopText } from "../ui";
import { Cited } from "./Cited";
import type { CiteMark } from "./Desk";

const PARTS: [keyof FigureExplain, string][] = [
  ["what", "무엇을 보여 주나"],
  ["read", "어떻게 읽나"],
  ["finding", "핵심 결과"],
  ["caveat", "조심할 점"],
];

export function FigPop(props: {
  sha: string;
  fig: FigureBox;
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
}) {
  const { sha, fig } = props;
  const ref = useDismiss(true, props.onClose);
  const float = useFloating("figure", ref, { w: 320, h: 200 });
  const [textSize] = usePopText();
  const [data, setData] = useState<FigureExplain | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let dead = false;
    setError(null);
    api.explainFigure(sha, fig.n).then(
      (r) => !dead && setData(r),
      (e) => !dead && setError((e as Error).message),
    );
    return () => {
      dead = true;
    };
  }, [sha, fig.n, attempt]);

  const cite = { numbers: new Map<string, number>(), exists: props.exists, onHover: props.onHover, onJump: props.onJump };
  return (
    <section
      ref={ref}
      className="ref-pop fig-pop"
      aria-label={`Figure ${fig.n} 설명`}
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
          Figure {fig.n}
        </h3>
        <span className="pop-tools">
          <PopTextButton />
          <IconButton icon="dismiss" label="닫기" size="sm" onClick={props.onClose} />
        </span>
      </div>
      <div className="fig-body">
        {error ? (
          <div className="ref-fail">
            <p>{error}</p>
            <button type="button" className="linkish" onClick={() => setAttempt((n) => n + 1)}>
              다시 시도
            </button>
          </div>
        ) : !data ? (
          <p className="wait">그림을 읽는 중이에요</p>
        ) : (
          <>
            {PARTS.map(([k, label]) =>
              data[k] ? (
                <div key={k} className="fig-part">
                  <h4>{label}</h4>
                  <p>
                    <Cited text={data[k] as string} cite={cite} />
                  </p>
                </div>
              ) : null,
            )}
            {data.mentions.length > 0 && (
              <div className="fig-part">
                <h4>본문에서 이 그림을 말하는 곳</h4>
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
      </div>
      {float.grip}
    </section>
  );
}
