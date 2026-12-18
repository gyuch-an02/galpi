// Finishing a paper: five questions on the whole paper, all of which must be answered right
// (wrong ones are marked and tried again), then a note, then a bookmark with that note on it.
// The bookmark's material says how hard the paper was worked on: paper, ribbon, leather, gold.
import { useEffect, useRef, useState } from "react";
import { api } from "../engine";
import type { Bookmark, BookmarkGrade, Effort, FinishQuiz, FinishState } from "../types";
import { Icon, IconButton, useFocusTrap } from "../ui";

export const GRADES: BookmarkGrade[] = ["paper", "ribbon", "leather", "gold"];
export const GRADE_NAME: Record<BookmarkGrade, string> = {
  paper: "종이 책갈피",
  ribbon: "리본 책갈피",
  leather: "가죽 책갈피",
  gold: "금박 책갈피",
};
const GRADE_LINE: Record<BookmarkGrade, string> = {
  paper: "끝까지 읽고 다섯 문제를 모두 맞혔어요.",
  ribbon: "시간을 들이거나 물어 가며 읽은 논문이에요.",
  leather: "오래 붙잡고 물어 가며 읽은 논문이에요.",
  gold: "시간을 들여 깊이 파고든 논문이에요.",
};
const MEMO_MAX = 140;

const dateOf = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
};
const dayOf = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
};

/** How the time and the questions went into the grade, in a sentence. */
function effortLine(e: { minutes: number; asked: number }): string {
  const read = e.minutes > 0 ? `이 논문을 ${e.minutes}분 동안 읽었고` : "이 논문을 읽은 시간이 아직 짧고";
  const asked = e.asked > 0 ? `${e.asked}번 물어봤어요.` : e.minutes > 0 ? "아직 물어본 것은 없어요." : "물어본 것도 없어요.";
  return `${read} ${asked}`;
}

/** What it takes to reach the next grade, if there is one. */
function nextLine(e: Effort): string | null {
  const n = e.next;
  if (!n) return null;
  const name = GRADE_NAME[n.grade];
  if (n.either) return `${n.minutes}분 더 읽거나 질문을 ${n.asked}개 더 하면 ${name}가 돼요.`;
  if (n.minutes > 0 && n.asked > 0) return `${n.minutes}분 더 읽고 질문을 ${n.asked}개 더 하면 ${name}가 돼요.`;
  if (n.minutes > 0) return `${n.minutes}분 더 읽으면 ${name}가 돼요.`;
  if (n.asked > 0) return `질문을 ${n.asked}개 더 하면 ${name}가 돼요.`;
  return null;
}

/** A bookmark as an object: its material is its grade, the reader's note is written on it. */
export function BookmarkCard(props: {
  b: { title: string; memo: string; grade: BookmarkGrade; at?: number };
  size?: "full" | "mini";
  reveal?: boolean;
}) {
  const { b } = props;
  const size = props.size ?? "full";
  return (
    <figure className={`bm bm-${b.grade} bm-${size} ${props.reveal ? "reveal" : ""}`} aria-label={`${GRADE_NAME[b.grade]}: ${b.title}`}>
      <svg className="bm-cord" viewBox="0 0 80 64" aria-hidden="true">
        <path className="bm-string" d="M30 64 C30 47 37 35 49 27" />
        <g transform="translate(50 26) rotate(52)">
          <ellipse className="bm-knot" cx="0" cy="0" rx="3.6" ry="3" />
          <path className="bm-tassel" d="M-2.6 -2 C-3.6 -9 -4.6 -15 -5.6 -21 L5.6 -21 C4.6 -15 3.6 -9 2.6 -2 Z" />
          <path className="bm-fringe" d="M-4.6 -21 V-25 M-2.3 -21 V-26 M0 -21 V-26 M2.3 -21 V-26 M4.6 -21 V-25" />
        </g>
      </svg>
      <div className="bm-body">
        <p className="bm-grade">{GRADE_NAME[b.grade]}</p>
        <p className={`bm-memo ${b.memo ? "" : "none"}`}>{b.memo || "메모 없이 꽂은 책갈피"}</p>
        <div className="bm-foot">
          <p className="bm-title">{b.title}</p>
          {b.at ? <p className="bm-date">{dateOf(b.at)}</p> : null}
        </div>
      </div>
    </figure>
  );
}

/** The finishing part of the paper's sidebar: where it stands, and the way in. */
export function FinishSide(props: { state: FinishState | null; nearEnd: boolean; onOpen: () => void }) {
  const st = props.state;
  if (!st) return null;
  const b = st.bookmark;
  const q = st.quiz;
  const solved = q ? q.questions.filter((x) => x.solved).length : 0;
  return (
    <section className="finish-side" aria-label="마무리">
      <h2 className="side-head">마무리</h2>
      {b ? (
        <button type="button" className={`finish-have bm-chip-${b.grade}`} onClick={props.onOpen}>
          <span className="finish-chip-wrap" aria-hidden="true">
            <span className="finish-chip" />
          </span>
          <span className="finish-have-text">
            <span className="name">{GRADE_NAME[b.grade]}를 받았어요</span>
            <span className="memo">{b.memo || "메모 없이 꽂은 책갈피"}</span>
          </span>
        </button>
      ) : (
        <div className="finish-go">
          <p>
            {q?.passed
              ? "다섯 문제를 모두 맞혔어요. 메모를 남기면 책갈피를 받아요."
              : q && q.rounds > 0
                ? `다섯 문제 중 ${solved}개를 맞혔어요. 틀린 문제를 다시 풀어 보세요.`
                : props.nearEnd
                  ? "거의 다 읽었어요. 다섯 문제를 모두 맞히면 책갈피를 받아요."
                  : "다 읽었다면 다섯 문제를 풀어 보세요. 모두 맞히면 책갈피를 받아요."}
          </p>
          <button type="button" className={props.nearEnd || q ? "primary" : "ghost"} onClick={props.onOpen}>
            <Icon name="bookmark" size={18} />
            {q?.passed ? "책갈피 받기" : q && q.rounds > 0 ? "이어서 풀기" : "마무리하기"}
          </button>
        </div>
      )}
    </section>
  );
}

type Step = "loading" | "quiz" | "memo" | "reward" | "view";
type Mode = "solve" | "result" | "retry";

export function FinishDialog(props: {
  sha: string;
  title: string;
  onClose: () => void;
  onEvidence: (sid: string) => void;
  onShowBookmarks: () => void;
}) {
  const [step, setStep] = useState<Step>("loading");
  const [state, setState] = useState<FinishState | null>(null);
  const [quiz, setQuiz] = useState<FinishQuiz | null>(null);
  const [mode, setMode] = useState<Mode>("solve");
  const [picks, setPicks] = useState<Record<number, number>>({});
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [got, setGot] = useState<Bookmark | null>(null);
  const [saved, setSaved] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useFocusTrap(box, [step]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [props]);

  useEffect(() => {
    let dead = false;
    setError(null);
    setStep("loading");
    (async () => {
      try {
        const st = await api.finishState(props.sha);
        if (dead) return;
        setState(st);
        if (st.bookmark) {
          setMemo(st.bookmark.memo);
          setStep("view");
          return;
        }
        const q = st.quiz ?? (await api.finishQuiz(props.sha));
        if (dead) return;
        setQuiz(q);
        if (q.passed) setStep("memo");
        else {
          setMode(q.rounds > 0 ? "retry" : "solve");
          setStep("quiz");
        }
      } catch (e) {
        if (!dead) setError((e as Error).message);
      }
    })();
    return () => {
      dead = true;
    };
  }, [props.sha, attempt]);

  const toTop = () => body.current?.scrollTo({ top: 0 });
  const open = quiz ? quiz.questions.map((q, i) => (q.solved ? -1 : i)).filter((i) => i >= 0) : [];
  const solvedCount = quiz ? quiz.questions.filter((q) => q.solved).length : 0;
  const ready = open.length > 0 && open.every((i) => picks[i] !== undefined);

  const mark = async () => {
    if (!quiz || !ready) return;
    setBusy(true);
    try {
      const q = await api.finishAnswer(props.sha, picks);
      setQuiz(q);
      setPicks({});
      setMode("result");
      toTop();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toMemo = async () => {
    // reading time and questions may have grown since the dialog opened
    const st = await api.finishState(props.sha).catch(() => null);
    if (st) setState(st);
    setStep("memo");
  };

  const award = async () => {
    setBusy(true);
    try {
      const b = await api.finishBookmark(props.sha, memo);
      setGot(b);
      setStep("reward");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveMemo = async () => {
    setBusy(true);
    try {
      const b = await api.finishBookmark(props.sha, memo);
      setState((s) => (s ? { ...s, bookmark: b } : s));
      setSaved(true);
      setTimeout(() => setSaved(false), 1600);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const evidence = (sid?: string) =>
    sid ? (
      <button type="button" className="inline-link" onClick={() => props.onEvidence(sid)}>
        근거 문장 보기
      </button>
    ) : null;

  const effort = state?.effort;
  const heading =
    step === "view" ? "받은 책갈피" : step === "reward" ? "책갈피를 꽂았어요" : step === "memo" ? "메모를 남기고 책갈피 받기" : "마무리 문제";

  return (
    <div className="modal-back" role="presentation" onClick={props.onClose}>
      <div
        ref={box}
        className={`modal finish at-${step}`}
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>{heading}</h2>
          <IconButton icon="dismiss" label="닫기" size="sm" onClick={props.onClose} />
        </div>
        <p className="finish-paper">{props.title}</p>

        {error && (
          <div className="ref-fail">
            <p>{error}</p>
            <button
              type="button"
              className="retry"
              onClick={() => {
                setError(null);
                if (step === "loading") setAttempt((x) => x + 1);
              }}
            >
              {step === "loading" ? "다시 만들기" : "확인"}
            </button>
          </div>
        )}

        {step === "loading" && !error && (
          <p className="finish-wait" role="status">
            <span className="si-spin" aria-hidden="true" />
            논문 전체를 보고 마무리 문제 다섯 개를 만드는 중이에요.
          </p>
        )}

        {step === "quiz" && quiz && (
          <>
            <div className="finish-progress">
              <span className="finish-dots" aria-hidden="true">
                {quiz.questions.map((q, i) => (
                  <span key={i} className={q.solved ? "on" : q.tried.length ? "miss" : ""} />
                ))}
              </span>
              <span>
                {mode === "solve"
                  ? "다섯 문제를 모두 맞히면 책갈피를 받아요."
                  : quiz.passed
                    ? "다섯 문제를 모두 맞혔어요."
                    : `다섯 문제 중 ${solvedCount}개를 맞혔어요.`}
              </span>
            </div>
            <div ref={body} className="finish-body">
              {quiz.questions.map((q, i) => {
                if (q.solved && mode === "retry") {
                  return (
                    <div key={i} className="fq done-line">
                      <span className="fq-n solved" aria-hidden="true">
                        <Icon name="checkmark" size={14} />
                      </span>
                      <p>{q.question}</p>
                    </div>
                  );
                }
                const locked = q.solved || mode === "result";
                const missed = !q.solved && q.tried.length > 0;
                return (
                  <div key={i} className={`fq ${q.solved ? "solved" : missed ? "missed" : ""}`}>
                    <div className="fq-head">
                      <span className={`fq-n ${q.solved ? "solved" : missed && mode === "result" ? "missed" : ""}`} aria-hidden="true">
                        {q.solved ? <Icon name="checkmark" size={14} /> : i + 1}
                      </span>
                      <p className="fq-q">{q.question}</p>
                    </div>
                    <div className="quiz-options" role="radiogroup" aria-label={`${i + 1}번 문제 보기`}>
                      {q.options.map((o, j) => {
                        const right = q.solved && j === q.answer;
                        const wrong = !q.solved && q.tried.includes(j);
                        const picked = picks[i] === j;
                        const cls = right ? "right" : wrong ? "wrong" : q.solved ? "dim" : picked ? "picked" : "";
                        return (
                          <button
                            key={j}
                            type="button"
                            role="radio"
                            aria-checked={right || picked}
                            className={`quiz-opt ${cls}`}
                            disabled={locked || wrong}
                            onClick={() => setPicks((p) => ({ ...p, [i]: j }))}
                          >
                            <span className="quiz-mark" aria-hidden="true">
                              {right ? <Icon name="checkmark" size={16} /> : wrong ? <Icon name="dismiss" size={14} /> : picked ? <span className="quiz-dot" /> : null}
                            </span>
                            <span className={wrong ? "struck" : ""}>{o}</span>
                          </button>
                        );
                      })}
                    </div>
                    {q.solved && mode === "result" && (
                      <div className="fq-note right">
                        <p>
                          <strong>맞았어요.</strong> {q.explanation}
                        </p>
                        {evidence(q.evidence?.[0])}
                      </div>
                    )}
                    {missed && (
                      <div className="fq-note miss">
                        <p>
                          {mode === "result" ? <strong>틀렸어요.</strong> : null}{" "}
                          {mode === "result" ? "근거 문장을 다시 읽고 풀어 보세요." : "표시한 보기는 답이 아니에요."}
                        </p>
                        {evidence(q.evidence?.[0])}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="finish-actions">
              {mode !== "result" ? (
                <>
                  <span className="finish-hint">{ready ? "" : `${open.filter((i) => picks[i] === undefined).length}문제를 더 골라 주세요.`}</span>
                  <button type="button" className="primary" disabled={!ready || busy} onClick={mark}>
                    {busy ? "채점하는 중이에요" : mode === "retry" ? "다시 채점하기" : "채점하기"}
                  </button>
                </>
              ) : quiz.passed ? (
                <>
                  <span className="finish-hint">{quiz.rounds === 1 ? "한 번에 다 맞혔어요." : `${quiz.rounds}번 만에 다 맞혔어요.`}</span>
                  <button type="button" className="primary" onClick={toMemo}>
                    메모 남기고 책갈피 받기
                  </button>
                </>
              ) : (
                <>
                  <span className="finish-hint">틀린 {open.length}문제만 다시 풀면 돼요.</span>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      setMode("retry");
                      toTop();
                    }}
                  >
                    틀린 문제 다시 풀기
                  </button>
                </>
              )}
            </div>
          </>
        )}

        {step === "memo" && effort && (
          <div className="finish-memo">
            <BookmarkCard b={{ title: props.title, memo: memo.trim(), grade: effort.grade }} />
            <div className="finish-memo-side">
              <label htmlFor="finish-memo-text">이 논문에 남길 메모</label>
              <textarea
                id="finish-memo-text"
                rows={4}
                maxLength={MEMO_MAX}
                value={memo}
                autoFocus
                placeholder="이 논문에서 오래 기억하고 싶은 것을 한두 문장으로 남겨 보세요."
                onChange={(e) => setMemo(e.target.value)}
              />
              <span className="finish-count">
                {memo.length}/{MEMO_MAX}
              </span>
              <p>
                {effortLine(effort)} 지금 받으면 <strong>{GRADE_NAME[effort.grade]}</strong>예요.
              </p>
              {nextLine(effort) && <p>{nextLine(effort)} 더 읽고 나중에 받아도 돼요.</p>}
              <div className="finish-actions inline">
                <button type="button" className="primary" disabled={busy} onClick={award}>
                  <Icon name="bookmark" size={18} />
                  책갈피 받기
                </button>
                <button type="button" className="ghost" onClick={props.onClose}>
                  나중에 받기
                </button>
              </div>
            </div>
          </div>
        )}

        {step === "reward" && got && (
          <div className="finish-reward">
            <BookmarkCard b={got} reveal />
            <p className="finish-reward-line">{GRADE_LINE[got.grade]}</p>
            <p>받은 책갈피는 라이브러리의 책갈피함에 모여요.</p>
            <div className="finish-actions inline center">
              <button type="button" className="primary" onClick={props.onShowBookmarks}>
                책갈피함 보기
              </button>
              <button type="button" className="ghost" onClick={props.onClose}>
                닫기
              </button>
            </div>
          </div>
        )}

        {step === "view" && state?.bookmark && (
          <div className="finish-memo">
            <BookmarkCard b={{ ...state.bookmark, memo: memo.trim() }} />
            <div className="finish-memo-side">
              <p className="finish-got">
                {dayOf(state.bookmark.at)}에 받은 <strong>{GRADE_NAME[state.bookmark.grade]}</strong>예요. {GRADE_LINE[state.bookmark.grade]}
              </p>
              <p>{effortLine(state.bookmark)}</p>
              <label htmlFor="finish-memo-text">책갈피에 적은 메모</label>
              <textarea id="finish-memo-text" rows={4} maxLength={MEMO_MAX} value={memo} onChange={(e) => setMemo(e.target.value)} />
              <span className="finish-count">
                {memo.length}/{MEMO_MAX}
              </span>
              <div className="finish-actions inline">
                <button type="button" className="primary" disabled={busy || memo.trim() === state.bookmark.memo} onClick={saveMemo}>
                  {saved ? "저장했어요" : "메모 저장"}
                </button>
                <button type="button" className="ghost" onClick={props.onShowBookmarks}>
                  책갈피함 보기
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** The library's bookmark box: every bookmark earned, newest first. */
export function BookmarkBox(props: { items: Bookmark[] | null; onOpen: (b: Bookmark) => void }) {
  const items = props.items;
  const tally = GRADES.slice()
    .reverse()
    .map((g) => [g, items?.filter((b) => b.grade === g).length ?? 0] as const)
    .filter(([, n]) => n > 0);
  return (
    <section className="bm-box" aria-label="책갈피함">
      <header className="lib-head">
        <div className="lib-title">
          <h1>책갈피함</h1>
          <p className="lib-count">
            {items === null
              ? "불러오는 중이에요"
              : items.length === 0
                ? "아직 받은 책갈피가 없어요"
                : `책갈피 ${items.length}개, ` + tally.map(([g, n]) => `${GRADE_NAME[g].replace(" 책갈피", "")} ${n}`).join(", ")}
          </p>
        </div>
      </header>
      {items && items.length === 0 && (
        <div className="bm-empty">
          <BookmarkCard b={{ title: "다 읽은 논문의 제목이 여기 적혀요", memo: "다섯 문제를 모두 맞히고 남긴 메모가 여기 적혀요", grade: "paper" }} size="mini" />
          <p>
            논문을 다 읽고 왼쪽 목차 아래의 "마무리하기"에서 다섯 문제를 모두 맞히면 책갈피를 받아요. 오래 읽고 많이 물어본 논문일수록 종이, 리본, 가죽, 금박 순으로 더 좋은 책갈피가 돼요.
          </p>
        </div>
      )}
      {items && items.length > 0 && (
        <ul className="bm-grid">
          {items.map((b) => (
            <li key={b.sha}>
              <button
                type="button"
                className="bm-open"
                disabled={!b.inLibrary}
                title={b.inLibrary ? `${b.title} 열기` : "라이브러리에서 뺀 논문이에요"}
                onClick={() => props.onOpen(b)}
              >
                <BookmarkCard b={b} size="mini" />
              </button>
              <p className="bm-under">{b.inLibrary ? `${b.minutes}분 읽고 ${b.asked}번 물어봄` : "라이브러리에서 뺀 논문"}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
