import { useMemo, useState } from "react";
import type { Analysis, AuthStatus, Facet } from "../types";
import { FACETS, FACET_CLASS, FACET_LABEL, splitTitle, type PaperIndex } from "../paper";
import { Icon, IconButton, Menu, Ribbon, useDismiss } from "../ui";
import type { UpdateInfo } from "../lib/updater";
import { api } from "../engine";

export type ThemePref = "system" | "light" | "dark";

export function Sidebar(props: {
  idx: PaperIndex;
  analysis: Analysis | null;
  analysisState: "idle" | "loading" | "ready" | "error";
  readingSid: string | null;
  currentSection: string | null;
  facetsOn: Record<Facet, boolean>;
  onToggleFacet: (f: Facet) => void;
  onJumpSentence: (id: string, read: boolean) => void;
  footer: React.ReactNode;
}) {
  const { idx, analysis, analysisState, readingSid, currentSection, facetsOn, onToggleFacet, onJumpSentence } = props;
  const [hlOpen, setHlOpen] = useState(false);
  const readingOrder = readingSid ? idx.order.get(readingSid) ?? -1 : -1;
  const gist = (id: string) => analysis?.sections.find((s) => s.id === id)?.gist;

  const rows = useMemo(() => {
    const secs = idx.sections;
    const cur = currentSection ? secs.findIndex((s) => s.id === currentSection) : -1;
    return secs.map((s, i) => {
      let state: "read" | "now" | "open" = "open";
      if (i === cur) state = "now";
      else if (cur >= 0 && i < cur) {
        // an ancestor of the current section is still open, not read
        const between = secs.slice(i + 1, cur + 1);
        const ancestor = s.level < secs[cur].level && between.every((b) => b.level > s.level);
        state = ancestor ? "open" : "read";
      }
      return { s, state };
    });
  }, [idx, currentSection]);

  const questions = (analysis?.questions ?? []).map((q) => {
    const ids = q.answer_ids;
    let state: "done" | "now" | "todo" = "todo";
    if (ids.length && currentSection && ids.some((i) => idx.sectionOf.get(i) === currentSection)) state = "now";
    else if (ids.length && ids.every((i) => (idx.order.get(i) ?? Infinity) < readingOrder)) state = "done";
    return { ...q, state };
  });

  const highlights = analysis?.highlights ?? [];

  return (
    <aside className="sidebar" aria-label="논문 탐색">
      <div className="scroll">
        <div className="paper">
          <h1>{idx.map.title || "제목 없는 논문"}</h1>
        </div>
        <div className="toc-head">
          <h2 className="side-head">목차</h2>
          <div style={{ display: "flex", gap: 2, position: "relative" }}>
            <IconButton
              icon="highlight"
              label="하이라이트 모아 보기"
              size="sm"
              style={{ color: "var(--ink3)" }}
              aria-expanded={hlOpen}
              disabled={!highlights.length}
              onClick={() => setHlOpen((v) => !v)}
            />
            <Menu open={hlOpen} onClose={() => setHlOpen(false)} label="하이라이트" className="hl-list">
              <div style={{ maxHeight: 420, overflowY: "auto", width: 340 }}>
                {highlights.map((h) => {
                  const s = idx.byId.get(h.id);
                  if (!s) return null;
                  return (
                    <button
                      key={h.id}
                      role="menuitem"
                      style={{ height: "auto", alignItems: "flex-start", whiteSpace: "normal", padding: "8px 10px", lineHeight: "20px", width: "100%" }}
                      onClick={() => {
                        setHlOpen(false);
                        onJumpSentence(h.id, false);
                      }}
                    >
                      <span
                        className={`sw ${FACET_CLASS[h.facet]}`}
                        aria-label={FACET_LABEL[h.facet]}
                        style={{
                          width: 10,
                          height: 10,
                          marginTop: 5,
                          borderRadius: 3,
                          flex: "none",
                          background: h.facet === "limitation" ? "transparent" : `var(--${FACET_CLASS[h.facet]})`,
                          borderTop: h.facet === "limitation" ? "2px dashed var(--lim)" : undefined,
                        }}
                      />
                      <span style={{ fontSize: 13.5, color: "var(--ink)" }}>{s.text.length > 140 ? s.text.slice(0, 138) + "…" : s.text}</span>
                    </button>
                  );
                })}
              </div>
            </Menu>
          </div>
        </div>
        <nav aria-label="목차" className="toc">
          {rows.map(({ s, state }) => {
            const { num, title } = splitTitle(s);
            const g = state === "now" ? gist(s.id) : undefined;
            return (
              <button
                key={s.id}
                type="button"
                className={`toc-row ${state === "read" ? "read" : ""}`}
                aria-current={state === "now" ? "location" : undefined}
                style={{ paddingLeft: 10 + Math.min(2, s.level - 1) * 14 }}
                onClick={() => onJumpSentence(s.id, true)}
              >
                <span className="num">{num}</span>
                <span className="title">
                  {title}
                  {g && <span className="gist">{g}</span>}
                  {state === "now" && !g && analysisState === "loading" && <span className="gist">읽는 중이에요</span>}
                </span>
                {state === "read" && (
                  <span className="tail" role="img" aria-label="읽음">
                    <Icon name="checkmark" size={16} />
                  </span>
                )}
                {state === "now" && (
                  <span className="tail ribbon">
                    <Ribbon w={10} h={22} />
                  </span>
                )}
              </button>
            );
          })}
          {!rows.length && <p className="muted" style={{ padding: "0 10px" }}>이 논문에서는 절 제목을 찾지 못했어요.</p>}
        </nav>

        {questions.length > 0 && (
          <section className="questions" aria-label="먼저 생각해볼 질문">
            <h2 className="side-head">먼저 생각해볼 질문</h2>
            {questions.map((q, i) => (
              <button key={i} type="button" className={`q ${q.state}`} onClick={() => q.answer_ids[0] && onJumpSentence(q.answer_ids[0], false)}>
                <span className="ic">
                  {q.state === "done" && <Icon name="checkmark_circle" size={16} />}
                  {q.state === "now" && <Ribbon w={9} h={17} style={{ marginTop: -1 }} />}
                  {q.state === "todo" && <Icon name="circle" size={16} />}
                </span>
                <span>
                  {q.question}
                  {q.state === "now" && <span className="sub">지금 읽는 절에 답이 있어요</span>}
                </span>
              </button>
            ))}
          </section>
        )}
      </div>

      <div className="side-foot">
        <div className="legend" role="group" aria-label="하이라이트 종류">
          {FACETS.map((f) => (
            <button key={f} type="button" aria-pressed={facetsOn[f]} onClick={() => onToggleFacet(f)}>
              <span className={`sw ${f === "limitation" ? "dash" : ""}`} style={f === "limitation" ? undefined : { background: `var(--${FACET_CLASS[f]})` }} aria-hidden="true" />
              {FACET_LABEL[f]}
            </button>
          ))}
        </div>
        {props.footer}
      </div>
    </aside>
  );
}

/** Account status, settings and the update notice at the foot of the sidebar. */
export function SideFooter(props: {
  auth: AuthStatus | null;
  onLogin: () => void;
  theme: ThemePref;
  onTheme: (t: ThemePref) => void;
  update: UpdateInfo | null;
  onCheckUpdate: () => Promise<string>;
  version: string;
}) {
  const { auth, onLogin, theme, onTheme, update } = props;
  const [open, setOpen] = useState(false);
  const [checkMsg, setCheckMsg] = useState("");
  const [installing, setInstalling] = useState<string | null>(null);
  const ref = useDismiss(open, () => setOpen(false));
  const on = !!auth?.loggedIn;
  const label = on
    ? "내 Claude 계정으로 연결됨"
    : auth?.reason === "missing_cli" || auth?.reason === "npm_only"
      ? "Claude Code를 찾지 못했어요"
      : "Claude 로그인이 필요해요";
  const [logMsg, setLogMsg] = useState("");

  return (
    <>
      {update && (
        <div className="update" role="status">
          <span>{installing ?? `새 버전 ${update.version}이 나왔어요`}</span>
          <button
            type="button"
            disabled={!!installing}
            onClick={async () => {
              setInstalling("내려받는 중이에요");
              try {
                await update.install((done, total) => total && setInstalling(`내려받는 중이에요 ${Math.round((done / total) * 100)}%`));
              } catch {
                setInstalling(null);
              }
            }}
          >
            설치하고 다시 열기
          </button>
        </div>
      )}
      <div className="status-row">
        <button type="button" className={`status ${on ? "" : "off"}`} onClick={() => !on && onLogin()} disabled={on} style={{ cursor: on ? "default" : "pointer" }}>
          <span className="dot" aria-hidden="true" />
          <span className="label" title={label}>
            {label}
          </span>
        </button>
        <IconButton icon="settings" label="설정" size="sm" style={{ color: "var(--ink3)" }} aria-expanded={open} onClick={() => setOpen((v) => !v)} />
      </div>
      {open && (
        <div ref={ref} className="menu settings" role="dialog" aria-label="설정">
          <h3>화면</h3>
          <div className="seg" role="radiogroup" aria-label="화면 밝기">
            {(
              [
                ["system", "시스템"],
                ["light", "낮"],
                ["dark", "밤"],
              ] as const
            ).map(([k, l]) => (
              <button key={k} type="button" role="radio" aria-checked={theme === k} onClick={() => onTheme(k)}>
                {l}
              </button>
            ))}
          </div>
          <h3 style={{ marginTop: 4 }}>Claude 계정</h3>
          <p className="settings line" style={{ margin: 0 }}>
            {on ? "이 PC의 Claude Code 로그인을 써요. 질문과 요약은 내 구독 한도 안에서 처리돼요." : label}
          </p>
          <button type="button" className="action" onClick={onLogin}>
            {on ? "다른 계정으로 로그인" : "로그인"}
          </button>
          <h3 style={{ marginTop: 4 }}>버전 {props.version}</h3>
          <button
            type="button"
            className="action"
            onClick={async () => {
              setCheckMsg("확인하는 중이에요");
              setCheckMsg(await props.onCheckUpdate());
            }}
          >
            업데이트 확인
          </button>
          {checkMsg && <p className="line" style={{ margin: 0 }}>{checkMsg}</p>}
          <h3 style={{ marginTop: 4 }}>문제가 생겼을 때</h3>
          <button
            type="button"
            className="action"
            onClick={async () => {
              try {
                const { log } = await api.debugLog();
                await navigator.clipboard.writeText(log || "(기록 없음)");
                setLogMsg("오류 기록을 복사했어요. 대화창에 붙여 넣어 주세요.");
              } catch (e) {
                setLogMsg(`기록을 가져오지 못했어요: ${(e as Error).message}`);
              }
            }}
          >
            오류 기록 복사
          </button>
          {logMsg && <p className="line" style={{ margin: 0 }}>{logMsg}</p>}
        </div>
      )}
    </>
  );
}
