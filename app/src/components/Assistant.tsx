// The assistant card: the paper's summary, and the conversation with sentence citations.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { Analysis, Message } from "../types";
import { splitTitle, type PaperIndex } from "../paper";
import { Icon, IconButton, Menu, Ribbon } from "../ui";
import type { CiteMark } from "./Desk";

export type AskScope = { kind: "auto" } | { kind: "none" } | { kind: "section"; id: string } | { kind: "sentences"; ids: string[] };

export const MODELS = [
  { id: "sonnet", label: "Sonnet" },
  { id: "opus", label: "Opus" },
  { id: "haiku", label: "Haiku" },
];

const CITE = /\[(s\d{4})\]/g;

/** Turn an answer into paragraphs with numbered citation chips that stay on the line with the word before them. */
function renderAnswer(text: string, onHover: (c: CiteMark | null) => void, onClick: (id: string) => void, hovered: string | null): ReactNode[] {
  const numbers = new Map<string, number>();
  for (const m of text.matchAll(CITE)) if (!numbers.has(m[1])) numbers.set(m[1], numbers.size + 1);
  const chip = (id: string, key: string) => {
    const n = numbers.get(id)!;
    return (
      <button
        key={key}
        type="button"
        className={`cite ${hovered === id ? "on" : ""}`}
        aria-label={`근거 ${n}, 논문에서 보기`}
        onMouseEnter={() => onHover({ id, n })}
        onMouseLeave={() => onHover(null)}
        onFocus={() => onHover({ id, n })}
        onBlur={() => onHover(null)}
        onClick={() => onClick(id)}
      >
        {n}
      </button>
    );
  };
  const inline = (line: string, k: string): ReactNode[] => {
    const parts = line.split(/(\[s\d{4}\](?:\s*\[s\d{4}\])*)/);
    const out: ReactNode[] = [];
    parts.forEach((part, i) => {
      if (/^\[s\d{4}\]/.test(part)) {
        const ids = [...part.matchAll(CITE)].map((m) => m[1]);
        const prev = out.pop();
        let word: ReactNode = null;
        if (typeof prev === "string") {
          const m = prev.match(/^(.*?)(\S+\s?)$/s);
          if (m) {
            if (m[1]) out.push(m[1]);
            word = m[2].trimEnd();
          } else out.push(prev);
        } else if (prev !== undefined) out.push(prev);
        out.push(
          <span className="nb" key={`${k}n${i}`}>
            {word}
            {ids.map((id, j) => chip(id, `${k}c${i}${j}`))}
          </span>,
        );
      } else if (part) {
        // **bold**
        const bits = part.split(/\*\*(.+?)\*\*/g);
        bits.forEach((b, j) => {
          if (!b) return;
          if (j % 2) out.push(<strong key={`${k}b${i}${j}`}>{b}</strong>);
          else out.push(b);
        });
      }
    });
    return out;
  };
  return text
    .trim()
    .split(/\n{2,}/)
    .map((para, pi) => {
      const lines = para.split("\n");
      if (lines.every((l) => /^\s*([-•*]|\d+\.)\s+/.test(l))) {
        return (
          <ul key={pi} style={{ margin: 0, paddingLeft: 20, fontSize: 15, lineHeight: "26px" }}>
            {lines.map((l, li) => (
              <li key={li}>{inline(l.replace(/^\s*([-•*]|\d+\.)\s+/, ""), `${pi}.${li}`)}</li>
            ))}
          </ul>
        );
      }
      return (
        <p key={pi}>
          {lines.map((l, li) => (
            <Fragment key={li}>
              {li > 0 && <br />}
              {inline(l, `${pi}.${li}`)}
            </Fragment>
          ))}
        </p>
      );
    });
}

export function scopeLabel(idx: PaperIndex, scope: AskScope, currentSection: string | null): string | null {
  const sec = (id: string | null) => {
    const s = id ? idx.sectionById.get(id) : null;
    if (!s) return null;
    const { num, title } = splitTitle(s);
    return num ? `${num}절을 두고 묻기` : `‘${title}’ 안에서 묻기`;
  };
  if (scope.kind === "auto") return sec(currentSection);
  if (scope.kind === "section") return sec(scope.id);
  if (scope.kind === "sentences") return `고른 문장 ${scope.ids.length}개를 두고 묻기`;
  return null;
}

export function Assistant(props: {
  idx: PaperIndex;
  analysis: Analysis | null;
  analysisState: "idle" | "loading" | "ready" | "error";
  analysisError: string | null;
  loggedIn: boolean;
  onRetryAnalysis: () => void;
  tab: "요약" | "대화";
  setTab: (t: "요약" | "대화") => void;
  sectionSummary: string | null;
  onCloseSectionSummary: () => void;
  messages: Message[];
  busy: boolean;
  onSend: (q: string) => void;
  onRetryLast: () => void;
  onClearChat: () => void;
  scope: AskScope;
  setScope: (s: AskScope) => void;
  currentSection: string | null;
  pickMode: boolean;
  setPickMode: (v: boolean) => void;
  model: string;
  setModel: (m: string) => void;
  onCiteHover: (c: CiteMark | null) => void;
  onCiteClick: (id: string) => void;
  draftRef: React.MutableRefObject<((text: string) => void) | null>;
}) {
  const { idx, analysis, analysisState, tab, setTab, messages, busy, scope } = props;
  const [draft, setDraft] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  props.draftRef.current = (text: string) => {
    setDraft(text);
    setTimeout(() => input.current?.focus(), 0);
  };

  useEffect(() => {
    if (tab === "대화" && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [messages, tab]);

  const send = (q?: string) => {
    const text = (q ?? draft).trim();
    if (!text || busy) return;
    props.onSend(text);
    setDraft("");
    setTab("대화");
  };

  const hover = (c: CiteMark | null) => {
    setHovered(c?.id ?? null);
    props.onCiteHover(c);
  };

  const label = scopeLabel(idx, scope, props.currentSection);
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const sec = props.sectionSummary ? idx.sectionById.get(props.sectionSummary) : null;
  const secSum = props.sectionSummary ? analysis?.sections.find((x) => x.id === props.sectionSummary) : null;

  return (
    <aside className="assistant" aria-label="도우미">
      <div className="a-head">
        <div className="seg" role="tablist" aria-label="도우미">
          {(["요약", "대화"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} style={{ padding: "0 14px", height: 30, fontSize: 14 }}>
              {t}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 2 }}>
          <IconButton icon="more_horizontal" label="더 보기" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)} />
        </div>
        <Menu open={moreOpen} onClose={() => setMoreOpen(false)} label="더 보기">
          <button
            type="button"
            role="menuitem"
            disabled={!messages.length || busy}
            onClick={() => {
              setMoreOpen(false);
              props.onClearChat();
            }}
          >
            <Icon name="delete" size={16} />
            대화 지우기
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={analysisState === "loading" || !props.loggedIn}
            onClick={() => {
              setMoreOpen(false);
              props.onRetryAnalysis();
            }}
          >
            <Icon name="arrow_sync" size={16} />
            요약 다시 만들기
          </button>
        </Menu>
      </div>

      <div className="a-body" ref={body}>
        {tab === "요약" ? (
          <>
            {sec && (
              <section className="blk section" aria-label="이 절 요약">
                <h3>
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ color: "var(--accent)", display: "flex" }}>
                      <Icon name="sparkle" size={16} />
                    </span>
                    {sec.title}
                  </span>
                  <IconButton icon="dismiss" label="이 절 요약 닫기" size="sm" onClick={props.onCloseSectionSummary} />
                </h3>
                <p>{secSum?.summary || (analysisState === "loading" ? "아직 요약하는 중이에요." : "이 절의 요약이 없어요.")}</p>
              </section>
            )}
            {analysisState === "ready" && analysis ? (
              <>
                <p className="claim">{analysis.core_claim}</p>
                {(
                  [
                    ["무엇이 문제였나", analysis.summary.problem],
                    ["어떻게 했나", analysis.summary.method],
                    ["무엇을 찾았나", analysis.summary.findings],
                    ["어디까지 믿을까", analysis.summary.limits],
                  ] as const
                ).map(([h, t]) =>
                  t ? (
                    <section key={h} className="blk">
                      <h3>{h}</h3>
                      <p>{t}</p>
                    </section>
                  ) : null,
                )}
              </>
            ) : analysisState === "error" ? (
              <>
                <p className="error-line">{props.analysisError || "요약을 만들지 못했어요."}</p>
                <button type="button" className="retry" onClick={props.onRetryAnalysis}>
                  다시 시도
                </button>
              </>
            ) : !props.loggedIn ? (
              <p className="muted">Claude에 로그인하면 이 자리에 논문 요약이 나와요.</p>
            ) : (
              <p className="muted">논문을 처음부터 끝까지 읽고 요약하는 중이에요. 논문마다 한 번만 하고, 보통 1–2분쯤 걸려요. 그동안 원문을 읽고 있어도 돼요.</p>
            )}
          </>
        ) : (
          <>
            {!messages.length && (
              <>
                <p className="muted">이 논문에 대해 무엇이든 물어보세요. 답에는 근거가 된 문장 번호가 붙고, 번호에 마우스를 올리면 논문에서 그 문장이 표시돼요.</p>
                {analysis?.questions.length ? (
                  <section className="followups" aria-label="먼저 생각해볼 질문">
                    <h3>먼저 생각해볼 질문</h3>
                    {analysis.questions.map((q) => (
                      <button key={q.question} type="button" onClick={() => send(q.question)} disabled={busy}>
                        {q.question}
                      </button>
                    ))}
                  </section>
                ) : null}
              </>
            )}
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={m.id ?? i} className="bubble">
                  {m.content}
                </div>
              ) : (
                <article key={m.id ?? i} className="answer" aria-label="Claude의 답">
                  <div className="who">
                    <span>
                      <Icon name="sparkle" size={16} />
                    </span>
                    Claude
                  </div>
                  {m.error ? (
                    <p className="err">{m.error}</p>
                  ) : m.content ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }} className={m.pending ? "streaming" : ""}>
                      {renderAnswer(m.content, hover, props.onCiteClick, hovered)}
                    </div>
                  ) : (
                    <p className="muted caret-blink">논문에서 근거를 찾는 중이에요</p>
                  )}
                  {!m.pending && (
                    <div className="acts">
                      <IconButton icon="copy" label="답 복사" size="sm" iconSize={16} onClick={() => navigator.clipboard?.writeText(m.content.replace(CITE, "").replace(/\s+([.,])/g, "$1"))} />
                      {m === lastAssistant && <IconButton icon="arrow_counterclockwise" label="다시 답하기" size="sm" iconSize={16} disabled={busy} onClick={props.onRetryLast} />}
                    </div>
                  )}
                  {m === lastAssistant && !m.pending && (m.meta.followups?.length ?? 0) > 0 && (
                    <section className="followups" aria-label="이어서 물어보기" style={{ marginTop: 8 }}>
                      <h3>이어서 물어보기</h3>
                      {m.meta.followups!.map((f) => (
                        <button key={f} type="button" disabled={busy} onClick={() => send(f)}>
                          {f}
                        </button>
                      ))}
                    </section>
                  )}
                </article>
              ),
            )}
          </>
        )}
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="box">
          {props.pickMode && <p className="pick-hint">논문에서 물어볼 문장을 눌러 고르세요. 여러 문장을 고를 수 있어요.</p>}
          {label ? (
            <span className="chip">
              <Ribbon w={7} h={12} />
              {label}
              <button
                type="button"
                aria-label="범위 지우기"
                onClick={() => {
                  props.setScope({ kind: "none" });
                  props.setPickMode(false);
                }}
              >
                <Icon name="dismiss" size={12} />
              </button>
            </span>
          ) : props.currentSection ? (
            <button type="button" className="chip" style={{ border: 0, cursor: "pointer", paddingRight: 9 }} onClick={() => props.setScope({ kind: "auto" })}>
              지금 읽는 절로 좁혀 묻기
            </button>
          ) : null}
          <label htmlFor="ask" className="sr-only">
            질문
          </label>
          <textarea
            id="ask"
            ref={input}
            rows={2}
            placeholder={props.loggedIn ? "이 논문에 대해 물어보세요" : "Claude에 로그인하면 물어볼 수 있어요"}
            value={draft}
            disabled={!props.loggedIn}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="row">
            <IconButton icon="cursor_click" label="논문에서 문장 고르기" aria-pressed={props.pickMode} onClick={() => props.setPickMode(!props.pickMode)} />
            <div className="right">
              <button type="button" className="model" aria-haspopup="menu" aria-expanded={modelOpen} onClick={() => setModelOpen((v) => !v)}>
                {MODELS.find((m) => m.id === props.model)?.label ?? props.model}
                <Icon name="chevron_down" size={12} />
              </button>
              <Menu open={modelOpen} onClose={() => setModelOpen(false)} label="대화 모델">
                {MODELS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={props.model === m.id}
                    onClick={() => {
                      props.setModel(m.id);
                      setModelOpen(false);
                    }}
                  >
                    {m.label}
                  </button>
                ))}
              </Menu>
              <button type="submit" className="send lg" aria-label="보내기" disabled={!draft.trim() || busy || !props.loggedIn}>
                <Icon name="arrow_up" size={16} />
              </button>
            </div>
          </div>
        </div>
      </form>
    </aside>
  );
}
