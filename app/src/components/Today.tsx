// Reading habits on the library's front: the streak, today's goal, today's section and recall,
// plus the record (calendar and the week in numbers) and the recall session.
import { useEffect, useState } from "react";
import { api } from "../engine";
import type { Goal, ReviewItem, TodayPick, TodaySummary, WeekStats } from "../types";
import { GMark, Icon, IconButton, Menu, useDismiss } from "../ui";

export const goalUnit = (g: Goal) => (g.kind === "section" ? "절" : g.kind === "minutes" ? "분" : "편");
export const goalLabel = (g: Goal) =>
  g.kind === "section" ? `하루 ${g.amount}절 읽기` : g.kind === "minutes" ? `하루 ${g.amount}분 읽기` : `하루 ${g.amount}편 훑기`;

const GOALS: Goal[] = [
  { kind: "section", amount: 1, weekends: false },
  { kind: "section", amount: 2, weekends: false },
  { kind: "minutes", amount: 15, weekends: false },
  { kind: "minutes", amount: 30, weekends: false },
  { kind: "skim", amount: 1, weekends: false },
];

export function TodayPanel(props: {
  summary: TodaySummary;
  onStart: (p: TodayPick) => void;
  onReroll: () => void;
  onGoal: (g: Goal) => void;
  onReviews: () => void;
  onRecord: () => void;
  onRecapSeen: () => void;
}) {
  const { summary: s } = props;
  const [goalMenu, setGoalMenu] = useState(false);
  const pct = Math.min(100, Math.round((s.value / Math.max(s.goal.amount, 1)) * 100));
  const met = s.streak.todayMet;
  const shown = s.goal.kind === "minutes" ? Math.floor(s.value) : s.value;
  return (
    <section className="today" aria-label="오늘의 읽기">
      {s.showRecap && (
        <div className="recap-banner">
          <p>
            지난주에는 {s.lastWeek.papers}편에서 {s.lastWeek.sections}개 절을 {s.lastWeek.minutes}분 동안 읽었어요. 목표를 채운 날은 {s.lastWeek.daysMet}일이에요.
          </p>
          <div>
            <button type="button" className="act" onClick={props.onRecord}>
              자세히 보기
            </button>
            <IconButton icon="dismiss" label="지난주 돌아보기 닫기" size="sm" onClick={props.onRecapSeen} />
          </div>
        </div>
      )}
      <div className="today-row">
        <button type="button" className={`streak ${met ? "met" : ""}`} onClick={props.onRecord} title="기록 보기">
          <Icon name={met ? "fire_filled" : "fire"} size={22} />
          <span className="streak-n">{s.streak.count}일 연속</span>
          <span className="streak-sub">{met ? "오늘 목표를 채웠어요" : s.streak.count ? "오늘 채우면 이어져요" : "오늘부터 시작해요"}</span>
        </button>

        <div className="goal">
          <div className="goal-top">
            <span className="goal-name">{goalLabel(s.goal)}</span>
            <div style={{ position: "relative" }}>
              <button type="button" className="goal-edit" aria-expanded={goalMenu} onClick={() => setGoalMenu((v) => !v)}>
                바꾸기
              </button>
              <Menu open={goalMenu} onClose={() => setGoalMenu(false)} label="하루 목표" className="goal-menu">
                {GOALS.map((g) => (
                  <button
                    key={goalLabel(g)}
                    type="button"
                    role="menuitemradio"
                    aria-checked={g.kind === s.goal.kind && g.amount === s.goal.amount}
                    onClick={() => {
                      setGoalMenu(false);
                      props.onGoal({ ...g, weekends: s.goal.weekends });
                    }}
                  >
                    {goalLabel(g)}
                  </button>
                ))}
                <div className="menu-sep" role="separator" />
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={s.goal.weekends}
                  onClick={() => {
                    setGoalMenu(false);
                    props.onGoal({ ...s.goal, weekends: !s.goal.weekends });
                  }}
                >
                  <span style={{ width: 16, display: "flex" }}>{s.goal.weekends && <Icon name="checkmark" size={16} />}</span>
                  주말에는 쉬어도 이어지게
                </button>
              </Menu>
            </div>
          </div>
          <div className="goal-bar" aria-label={`${shown}/${s.goal.amount}${goalUnit(s.goal)}`}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="goal-text">
            {met ? "오늘 목표를 다 채웠어요." : `${shown}/${s.goal.amount}${goalUnit(s.goal)} ${s.goal.kind === "skim" ? "훑었어요" : "읽었어요"}.`}
            {s.streak.freezes > 0 && ` 쉬는 날 카드가 ${s.streak.freezes}장 있어요.`}
          </p>
        </div>
      </div>

      <div className="today-cards">
        {s.pick ? (
          <div className={`pick ${s.pick.done ? "done" : ""}`}>
            <p className="pick-label">오늘의 한 절{s.pick.done ? ", 다 읽었어요" : `, 약 ${s.pick.minutes}분`}</p>
            <p className="pick-sec">{s.pick.secTitle}</p>
            <p className="pick-paper">{s.pick.paperTitle}</p>
            {s.pick.question && !s.pick.done && (
              <p className="pick-q">
                <GMark size={16} />
                <span>{s.pick.question}</span>
              </p>
            )}
            <div className="pick-actions">
              <button type="button" className="act primary-sm" onClick={() => props.onStart(s.pick!)}>
                <Icon name="open" size={16} />
                {s.pick.done ? "다시 열기" : s.pick.read > 0.05 ? "이어 읽기" : "읽기 시작"}
              </button>
              {!s.pick.done && (
                <button type="button" className="act" onClick={props.onReroll}>
                  <Icon name="arrow_clockwise" size={16} />
                  다른 절
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="pick empty">
            <p className="pick-label">오늘의 한 절</p>
            <p className="pick-paper">라이브러리에 논문이 생기면, 오래 손대지 않은 논문에서 5분짜리 절을 골라 드려요.</p>
          </div>
        )}
        <div className={`recall ${s.reviewsDue ? "" : "none"}`}>
          <p className="pick-label">다시 떠올리기</p>
          {s.reviewsDue ? (
            <>
              <p className="pick-sec">떠올릴 질문 {s.reviewsDue}개</p>
              <p className="pick-paper">읽은 논문의 핵심을 기억하고 있는지, 답을 보기 전에 먼저 떠올려 보세요.</p>
              <div className="pick-actions">
                <button type="button" className="act primary-sm" onClick={props.onReviews}>
                  시작
                </button>
              </div>
            </>
          ) : (
            <p className="pick-paper">핵심을 파악한 논문은 3일, 10일, 30일 뒤에 질문 하나로 다시 찾아와요.</p>
          )}
        </div>
      </div>
    </section>
  );
}

const KO_DAYS = ["월", "화", "수", "목", "금", "토", "일"];

function WeekTable({ week, last }: { week: WeekStats; last: WeekStats }) {
  const rows: [string, (w: WeekStats) => string][] = [
    ["읽은 절", (w) => `${w.sections}개`],
    ["읽은 시간", (w) => `${w.minutes}분`],
    ["다룬 논문", (w) => `${w.papers}편`],
    ["질문", (w) => `${w.questions}개`],
    ["확인 문제", (w) => (w.quizzes ? `${w.correct}/${w.quizzes} 맞힘` : "0개")],
    ["다시 떠올리기", (w) => `${w.reviews}번`],
    ["목표 채운 날", (w) => `${w.daysMet}일`],
  ];
  return (
    <table className="week-table">
      <thead>
        <tr>
          <th scope="col" />
          <th scope="col">이번 주</th>
          <th scope="col">지난주</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, f]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td>{f(week)}</td>
            <td>{f(last)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RecordDialog({ summary: s, onClose }: { summary: TodaySummary; onClose: () => void }) {
  const ref = useDismiss(true, onClose);
  const first = new Date(s.calendar[0].day + "T00:00:00");
  const lead = (first.getDay() + 6) % 7; // Monday first
  const stateLabel = { met: "목표 채움", freeze: "쉬는 날 카드", rest: "주말 쉼", miss: "못 채움", today: "오늘" } as const;
  return (
    <div className="modal-back" role="presentation">
      <div ref={ref} className="modal record" role="dialog" aria-modal="true" aria-label="읽기 기록">
        <div className="modal-head">
          <h2>읽기 기록</h2>
          <IconButton icon="dismiss" label="닫기" size="sm" onClick={onClose} />
        </div>
        <p className="record-lead">
          지금 {s.streak.count}일 연속이고, 가장 길었던 기록은 {s.streak.best}일이에요.
          {s.streak.freezes > 0 ? ` 목표를 못 채운 날을 메워 줄 쉬는 날 카드가 ${s.streak.freezes}장 있어요. 7일 연속마다 한 장씩, 최대 두 장까지 모여요.` : " 7일 연속으로 채우면 쉬는 날 카드를 한 장 받아요."}
        </p>
        <div className="cal" aria-label="최근 5주">
          {KO_DAYS.map((d) => (
            <span key={d} className="cal-h">
              {d}
            </span>
          ))}
          {Array.from({ length: lead }).map((_, i) => (
            <span key={`l${i}`} />
          ))}
          {s.calendar.map((c) => (
            <span key={c.day} className={`cal-d ${c.state}`} title={`${c.day} ${stateLabel[c.state]}`}>
              {Number(c.day.slice(8))}
            </span>
          ))}
        </div>
        <div className="cal-legend">
          <span>
            <i className="cal-d met" />
            목표 채움
          </span>
          <span>
            <i className="cal-d freeze" />
            쉬는 날 카드
          </span>
          <span>
            <i className="cal-d rest" />
            주말 쉼
          </span>
        </div>
        <h3>이번 주와 지난주</h3>
        <WeekTable week={s.week} last={s.lastWeek} />
      </div>
    </div>
  );
}

export function ReviewDialog(props: { onClose: () => void; onOpen: (sha: string, sid: string) => void; onDone: () => void }) {
  const ref = useDismiss(true, props.onClose);
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [at, setAt] = useState(0);
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .reviews()
      .then((r) => setItems(r.items))
      .catch((e) => setError((e as Error).message));
  }, []);
  const it = items?.[at];
  const grade = async (g: "good" | "hard" | "again") => {
    if (!it) return;
    try {
      await api.reviewAnswer(it.sha, it.qi, g);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    setShown(false);
    setAt((x) => x + 1);
    props.onDone();
  };
  return (
    <div className="modal-back" role="presentation">
      <div ref={ref} className="modal review" role="dialog" aria-modal="true" aria-label="다시 떠올리기">
        <div className="modal-head">
          <h2>다시 떠올리기{items && items.length > 0 && at < items.length ? ` ${at + 1}/${items.length}` : ""}</h2>
          <IconButton icon="dismiss" label="닫기" size="sm" onClick={props.onClose} />
        </div>
        {error && <p className="lib-message error">{error}</p>}
        {!items && !error && <p className="muted">질문을 불러오는 중이에요</p>}
        {items && at >= items.length && (
          <div className="review-end">
            <p>오늘 떠올릴 질문을 다 봤어요. 기억난 질문은 더 긴 간격을 두고, 가물가물했던 질문은 곧 다시 찾아와요.</p>
            <button type="button" className="act primary-sm" onClick={props.onClose}>
              닫기
            </button>
          </div>
        )}
        {it && (
          <div className="review-card">
            <p className="review-paper">{it.paperTitle}</p>
            <p className="review-q">{it.question}</p>
            {!shown ? (
              <>
                <p className="muted">답을 보기 전에 먼저 머릿속으로 떠올려 보세요.</p>
                <button type="button" className="act primary-sm" onClick={() => setShown(true)}>
                  답 보기
                </button>
              </>
            ) : (
              <>
                <blockquote lang="en">{it.answer.join(" ")}</blockquote>
                <button type="button" className="inline-link" onClick={() => it.answerIds[0] && props.onOpen(it.sha, it.answerIds[0])}>
                  논문에서 이 부분 보기
                </button>
                <p className="muted">얼마나 기억났나요?</p>
                <div className="grades">
                  <button type="button" className="act" onClick={() => grade("again")}>
                    기억 안 났어요
                  </button>
                  <button type="button" className="act" onClick={() => grade("hard")}>
                    가물가물했어요
                  </button>
                  <button type="button" className="act primary-sm" onClick={() => grade("good")}>
                    기억났어요
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function Celebrate({ text, onDone }: { text: string; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 6000);
    return () => clearTimeout(t);
  }, [onDone]);
  return (
    <div className="celebrate" role="status">
      <Icon name="fire_filled" size={22} />
      <span>{text}</span>
    </div>
  );
}
