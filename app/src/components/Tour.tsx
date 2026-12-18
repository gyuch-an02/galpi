// Short tours over the real screen: a spotlight on one part at a time and a note beside it.
// Each screen has its own tour (library, feed, reading), shown once and replayable from help.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { KeyHints, useFocusTrap, type KeyHint } from "../ui";

export type TourName = "library" | "feed" | "reader";

interface Step {
  /** what to point at; a step whose target is not on screen is skipped */
  at: string;
  title: string;
  body: string;
  /** shortcuts for this part, each on a line of its own under the note */
  keys?: KeyHint[];
}

export const TOURS: Record<TourName, Step[]> = {
  library: [
    {
      at: '[data-tour="add"]',
      title: "논문 넣기",
      body: "PDF를 추가하거나 갈피 창에 끌어 놓으면 라이브러리에 들어가요. 폴더째 가져오면 폴더 구조도 그대로 따라와요.",
    },
    {
      at: '[data-tour="folders"]',
      title: "폴더",
      body: "주제별로 폴더를 만들고 논문을 끌어다 놓아 정리해요. 피드는 같은 폴더에 모인 논문을 보고 비슷한 새 논문을 골라요.",
    },
    {
      at: ".today-band",
      title: "오늘 읽을 것",
      body: "하루 목표, 오늘의 한 절, 다시 떠올릴 질문이 한 줄에 모여요. 오늘의 한 절은 오래 손대지 않은 논문에서 5분쯤 걸리는 절을 골라요.",
    },
    {
      at: ".lib-row",
      title: "논문 한 줄",
      body: "읽은 비율과 수준(훑어봄, 핵심 파악, 정독)이 보여요. 오른쪽 ⋯ 메뉴에서 폴더를 옮기거나 '훑은 걸로 끝내기'를 할 수 있어요.",
    },
    {
      at: '[data-tour="bookmarks"]',
      title: "책갈피함",
      body: "다 읽은 논문을 마무리하고 받은 책갈피가 여기 모여요. 오래 읽고 많이 물어본 논문일수록 더 좋은 책갈피예요.",
    },
    {
      at: '[data-tour="feed-tab"]',
      title: "피드",
      body: "라이브러리와 관심 키워드를 보고 매일 새 논문 10편을 골라 드려요.",
    },
    {
      at: '[data-tour="help"]',
      title: "도움말",
      body: "단축키와 기능 설명은 언제든 여기서 볼 수 있어요. 이 둘러보기도 여기서 다시 볼 수 있어요.",
      keys: [{ keys: ["F1"], label: "도움말 열기" }],
    },
  ],
  feed: [
    {
      at: ".feed-side .kw",
      title: "관심 키워드",
      body: "라이브러리와 함께 이 키워드로도 새 논문을 찾아요. 키워드가 구체적일수록 추천이 좁아져요.",
    },
    {
      at: "article.feed-card:not(.gone)",
      title: "오늘의 논문",
      body: "한 줄 요약, 내 라이브러리와 이어지는 이유, 그림을 보고 고르면 돼요. 그림을 누르면 크게 볼 수 있어요.",
    },
    {
      at: "article.feed-card:not(.gone) .fc-actions",
      title: "고르기",
      body: "라이브러리에 추가하거나, 나중에 보거나, 관심 없음으로 넘겨요. 관심 없음이 쌓일수록 비슷한 논문이 덜 나와요.",
      keys: [
        { keys: ["J", "K"], label: "다음 카드, 이전 카드" },
        { keys: ["A"], label: "라이브러리에 추가" },
        { keys: ["L"], label: "나중에" },
        { keys: ["X"], label: "관심 없음" },
      ],
    },
    {
      at: '[data-tour="later"]',
      title: "나중에 볼 논문",
      body: "반응하지 않은 논문은 일주일 뒤 사라지지만, 나중에 볼 논문은 직접 빼기 전까지 남아요.",
    },
  ],
  reader: [
    {
      at: ".sidebar .toc, .side-drawer .toc",
      title: "목차와 갈피끈",
      body: "절을 누르면 그 자리로 가요. 다 읽은 절에는 체크가 붙고, 페이지 오른쪽 여백의 갈피끈이 읽던 줄을 따라와요. 문장을 클릭해도 그곳을 읽는 중으로 표시해요.",
    },
    {
      at: ".finish-side",
      title: "마무리와 책갈피",
      body: "다 읽으면 여기서 마무리 문제 다섯 개를 풀어요. 모두 맞히고 메모를 남기면 그 메모가 적힌 책갈피를 받아요.",
    },
    {
      at: '[data-tour="hl"]',
      title: "하이라이트",
      body: "결과는 노랑, 방법은 초록, 새로운 점은 파랑, 한계는 점선 밑줄이에요. 얼마나 많이 칠할지는 이 메뉴에서 정해요.",
    },
    {
      at: ".desk .pages",
      title: "문장에 묻기",
      body: "문장을 누르면 고를 수 있고, 고른 문장으로 바로 묻거나 풀어 쓸 수 있어요. 인용 번호를 누르면 그 참고문헌을, 그림 옆의 G를 누르면 그 그림의 설명을 보여 줘요.",
    },
    {
      at: '[data-tour="tools"]',
      title: "번역과 집중",
      body: "번역은 고른 문장, 지금 읽는 절, 이 쪽, 논문 전체를 한국어로 옆에 보여 줘요. 집중은 지금 읽는 절이나 문단만 남기고 나머지를 흐리게 해요.",
    },
    {
      at: ".assistant",
      title: "도우미",
      body: "요약 탭 맨 위에는 지금 읽는 절의 설명이 따라오고, 그 아래에 논문 전체 요약이 있어요. 대화 탭에는 질문과 답이 남고, 답 속 인용을 누르면 그 문장으로 가요.",
    },
    {
      at: '[data-tour="zoom"]',
      title: "확대와 돌아가기",
      body: "커서를 중심으로 확대해요. 목차나 인용으로 이동했다가 읽던 줄로 돌아올 수 있어요.",
      keys: [
        { keys: ["Ctrl+휠", "터치패드 핀치"], label: "확대, 축소" },
        { keys: ["Alt+←"], label: "읽던 줄로 돌아가기" },
      ],
    },
  ],
};

export const tourSeen = (n: TourName) => localStorage.getItem(`galpi:tour:${n}`) === "1";
export const markTourSeen = (n: TourName) => localStorage.setItem(`galpi:tour:${n}`, "1");
/** after the welcome screen, each screen's tour runs by itself the first time; skipping turns that off */
export const toursAuto = () => localStorage.getItem("galpi:tours-auto") === "1";
export const setToursAuto = (on: boolean) => localStorage.setItem("galpi:tours-auto", on ? "1" : "0");

type Box = { top: number; left: number; width: number; height: number };

/** the part of an element that can be seen: cut by every scrolling box around it and by the window */
function visiblePart(el: HTMLElement): { top: number; bottom: number; left: number; right: number } {
  const r = el.getBoundingClientRect();
  let top = r.top;
  let bottom = r.bottom;
  let left = r.left;
  let right = r.right;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const cs = getComputedStyle(p);
    if (cs.overflowY === "visible" && cs.overflowX === "visible") continue;
    const b = p.getBoundingClientRect();
    top = Math.max(top, b.top);
    bottom = Math.min(bottom, b.bottom);
    left = Math.max(left, b.left);
    right = Math.min(right, b.right);
  }
  return { top: Math.max(top, 0), bottom: Math.min(bottom, window.innerHeight), left: Math.max(left, 0), right: Math.min(right, window.innerWidth) };
}

export function Tour(props: { name: TourName; onClose: () => void }) {
  const steps = TOURS[props.name];
  const [at, setAt] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [shown, setShown] = useState<number[]>([]);
  const card = useRef<HTMLDivElement>(null);
  useFocusTrap(card, []);

  // the steps whose targets are on screen right now
  useEffect(() => {
    setShown(steps.map((s, i) => (document.querySelector(s.at) ? i : -1)).filter((i) => i >= 0));
  }, [steps]);
  const index = shown[at];
  const step = index !== undefined ? steps[index] : null;

  const measure = useCallback(() => {
    if (!step) return;
    const el = document.querySelector<HTMLElement>(step.at);
    if (!el) return setBox(null);
    // the target is shown by the part of it that can be seen, so a long list or a box under the title bar
    // is outlined where it really is
    const v = visiblePart(el);
    const pad = 6;
    const top = Math.max(v.top - pad, 2);
    const bottom = Math.min(v.bottom + pad, window.innerHeight - 2);
    const left = Math.max(v.left - pad, 2);
    const right = Math.min(v.right + pad, window.innerWidth - 2);
    setBox({ top, left, width: Math.max(24, right - left), height: Math.max(24, bottom - top) });
  }, [step]);

  useLayoutEffect(() => {
    if (!step) return;
    const el = document.querySelector<HTMLElement>(step.at);
    if (el) {
      // scroll it into view when its scrolling box hides much of it
      const r = el.getBoundingClientRect();
      const v = visiblePart(el);
      if (v.bottom - v.top < Math.min(r.height, window.innerHeight * 0.6) - 4) el.scrollIntoView({ block: "center" });
    }
    measure();
  }, [step, measure]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [measure]);

  const finish = useCallback(
    (skip: boolean) => {
      markTourSeen(props.name);
      if (skip) setToursAuto(false);
      props.onClose();
    },
    [props],
  );
  const next = useCallback(() => (at + 1 >= shown.length ? finish(false) : setAt(at + 1)), [at, shown.length, finish]);
  const prev = useCallback(() => setAt((x) => Math.max(0, x - 1)), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish(true);
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [next, prev, finish]);

  if (!shown.length) return null;
  if (!step) return null;

  // the note goes below the target when there is room, else above, else beside it
  const W = 340;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let pos: React.CSSProperties = { left: 24, top: 80 };
  if (box) {
    const left = Math.min(Math.max(12, box.left + box.width / 2 - W / 2), vw - W - 12);
    if (box.top + box.height + 220 < vh) pos = { left, top: box.top + box.height + 12 };
    else if (box.top - 220 > 44) pos = { left, bottom: vh - box.top + 12 };
    else if (box.left + box.width + W + 24 < vw) pos = { left: box.left + box.width + 12, top: Math.min(Math.max(56, box.top), vh - 240) };
    else pos = { left: Math.max(12, box.left - W - 12), top: Math.min(Math.max(56, box.top), vh - 240) };
  }

  return (
    <div className="tour" role="presentation">
      <div className="tour-shade" />
      {box && <div className="tour-spot" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} />}
      <div ref={card} className="tour-card" role="dialog" aria-modal="true" aria-label={`둘러보기: ${step.title}`} style={pos}>
        <p className="tour-count">
          {at + 1} / {shown.length}
        </p>
        <h3>{step.title}</h3>
        <p className="tour-body">{step.body}</p>
        {step.keys && <KeyHints items={step.keys} className="tour-keys" />}
        <div className="tour-actions">
          <button type="button" className="inline-link" onClick={() => finish(true)}>
            그만 보기
          </button>
          <span className="grow" />
          {at > 0 && (
            <button type="button" className="ghost" onClick={prev}>
              이전
            </button>
          )}
          <button type="button" className="primary" onClick={next} autoFocus>
            {at + 1 >= shown.length ? "마치기" : "다음"}
          </button>
        </div>
      </div>
    </div>
  );
}
