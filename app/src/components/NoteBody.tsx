// What a note holds: the explanation or translation, every question asked in it, and a place to ask more.
import { useState } from "react";
import type { Note } from "../types";
import { Icon } from "../ui";
import { Cited, type CiteHandlers } from "./Cited";

export function NoteBody(props: {
  note: Note;
  cite: Omit<CiteHandlers, "numbers">;
  dropAsk: boolean;
  onDropAsk: (v: boolean) => void;
  onDrop: () => void;
  onChange: (f: (ns: Note[]) => Note[]) => void;
  onAsk: (n: Note, q: string) => void;
}) {
  const n = props.note;
  const [more, setMore] = useState("");
  const waiting = n.thread.some((t) => !t.a && !t.error);
  const cite = { ...props.cite, numbers: new Map<string, number>() };
  const ask = () => {
    if (!more.trim() || waiting) return;
    props.onAsk(n, more);
    setMore("");
  };
  return (
    <>
      {props.dropAsk && (
        <div className="note-drop" role="alertdialog" aria-label="메모 지우기">
          <span>{n.thread.length ? "이 메모와 그 안의 질문을 모두 지울까요?" : "이 메모를 지울까요?"}</span>
          <button
            type="button"
            className="act danger"
            onClick={() => {
              props.onDrop();
              props.onDropAsk(false);
            }}
          >
            지우기
          </button>
          <button type="button" className="act" onClick={() => props.onDropAsk(false)}>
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
          ) : (
            <p className="text wait">풀어 쓰는 중이에요</p>
          )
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
                        const rest = n.thread.filter((_, j) => j !== i);
                        props.onChange((ns) => ns.map((x) => (x.id === n.id ? { ...x, thread: x.thread.filter((_, j) => j !== i) } : x)));
                        props.onAsk({ ...n, thread: rest }, t.q);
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
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && ask()}
        />
        <button type="button" className="send" aria-label="보내기" disabled={!more.trim() || waiting} onClick={ask}>
          <Icon name="arrow_up" size={14} />
        </button>
      </div>
    </>
  );
}
