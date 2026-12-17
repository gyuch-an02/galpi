// Reading today's section: a small bar over the paper with how far along the section is,
// the question to think about first, and the check quiz once the section is read.
import { useEffect, useRef, useState } from "react";
import { api } from "../engine";
import type { Quiz, Session } from "../types";
import { GMark, Icon, IconButton, useFocusTrap } from "../ui";

export function SessionBar(props: {
  session: Session;
  read: number;
  done: boolean;
  inside: boolean;
  quizzed: boolean;
  onQuiz: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const { session: s } = props;
  const [ask, setAsk] = useState(!!s.question);
  return (
    <div className="session" role="region" aria-label="오늘의 한 절">
      {ask && s.question && !props.done && (
        <div className="session-q">
          <GMark size={16} />
          <p>
            <b>읽기 전에 생각해 보세요.</b> {s.question}
          </p>
          <IconButton icon="dismiss" label="질문 접기" size="sm" onClick={() => setAsk(false)} />
        </div>
      )}
      <div className="session-row">
        <span className="session-label">오늘의 한 절</span>
        <span className="session-sec">{s.secTitle}</span>
        <div className="session-bar" aria-label={`${Math.round(props.read * 100)}% 읽음`}>
          <span style={{ transform: `scaleX(${(Math.round(Math.min(1, props.done ? 1 : props.read) * 100)) / 100})` }} />
        </div>
        {props.quizzed ? (
          <span className="session-done">
            <Icon name="checkmark" size={16} />
            확인 문제까지 마쳤어요
          </span>
        ) : props.done ? (
          <button type="button" className="act primary-sm" onClick={props.onQuiz}>
            확인 문제 풀기
          </button>
        ) : !props.inside && props.read > 0.6 ? (
          <>
            <span className="session-hint">이 절에서 조금 더 머물러 읽으면 다 읽은 걸로 쳐요</span>
            <button type="button" className="act" onClick={props.onBack}>
              이 절로 돌아가기
            </button>
          </>
        ) : (
          <span className="session-hint">약 {s.minutes}분, 다 읽으면 확인 문제가 나와요</span>
        )}
        {!ask && s.question && !props.done && (
          <button type="button" className="act" onClick={() => setAsk(true)}>
            질문 보기
          </button>
        )}
        <IconButton icon="dismiss" label="오늘의 한 절 닫기" size="sm" onClick={props.onClose} />
      </div>
    </div>
  );
}

export function QuizDialog(props: {
  sha: string;
  sec: string;
  title: string;
  onClose: () => void;
  onAnswered: (correct: boolean) => void;
  onEvidence: (sid: string) => void;
}) {
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let dead = false;
    setError(null);
    api
      .quiz(props.sha, props.sec)
      .then((q) => !dead && setQuiz(q))
      .catch((e) => !dead && setError((e as Error).message));
    return () => {
      dead = true;
    };
  }, [props.sha, props.sec, attempt]);
  const box = useRef<HTMLDivElement>(null);
  useFocusTrap(box);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [props]);
  const pick = (i: number) => {
    if (chosen !== null || !quiz) return;
    setChosen(i);
    props.onAnswered(i === quiz.answer);
  };
  return (
    <div className="modal-back" role="presentation" onClick={props.onClose}>
      <div ref={box} className="modal quiz" role="dialog" aria-modal="true" aria-label="확인 문제" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>확인 문제</h2>
          <IconButton icon="dismiss" label="닫기" size="sm" onClick={props.onClose} />
        </div>
        <p className="quiz-sec">{props.title}</p>
        {!quiz && !error && <p className="muted">문제를 만드는 중이에요</p>}
        {error && (
          <div className="ref-fail">
            <p>{error}</p>
            <button type="button" className="retry" onClick={() => setAttempt((x) => x + 1)}>
              다시 만들기
            </button>
          </div>
        )}
        {quiz && (
          <>
            <p className="quiz-q">{quiz.question}</p>
            <div className="quiz-options">
              {quiz.options.map((o, i) => {
                const state = chosen === null ? "" : i === quiz.answer ? "right" : i === chosen ? "wrong" : "dim";
                return (
                  <button key={i} type="button" className={`quiz-opt ${state}`} disabled={chosen !== null} onClick={() => pick(i)}>
                    <span className="quiz-mark" aria-hidden="true">
                      {state === "right" ? <Icon name="checkmark" size={16} /> : state === "wrong" ? <Icon name="dismiss" size={14} /> : null}
                    </span>
                    {o}
                  </button>
                );
              })}
            </div>
            {chosen !== null && (
              <div className="quiz-explain">
                <p className="quiz-verdict">{chosen === quiz.answer ? "맞았어요." : "아쉬워요, 표시한 보기가 답이에요."}</p>
                <p>{quiz.explanation}</p>
                <div className="pick-actions">
                  {quiz.evidence[0] && (
                    <button
                      type="button"
                      className="act"
                      onClick={() => {
                        props.onEvidence(quiz.evidence[0]);
                        props.onClose();
                      }}
                    >
                      근거 문장 보기
                    </button>
                  )}
                  <button type="button" className="act primary-sm" onClick={props.onClose}>
                    마치기
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
