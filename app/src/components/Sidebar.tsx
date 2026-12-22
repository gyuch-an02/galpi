import { useEffect, useMemo, useState } from "react";
import type { Analysis, AuthStatus, Facet } from "../types";
import { FACETS, FACET_CLASS, FACET_LABEL, splitTitle, type PaperIndex } from "../paper";
import { Icon, IconButton, Menu, Ribbon, useDismiss, Toggle } from "../ui";
import { autostartEnabled, loadNotify, notify, saveNotify, setAutostart, type NotifyPrefs } from "../lib/notify";
import type { UpdateInfo } from "../lib/updater";
import { api, isTauri } from "../engine";
import { openExternal } from "../lib/open";
import { applyPageTone, loadPageTone, type PageTone } from "../lib/pagetone";
import { accountLabel } from "./Welcome";
import { PhoneDialog, PhoneSettings } from "./PhoneLink";
import { RelatedPapers } from "./Related";
import { GuideToggles } from "./Guide";

export type ThemePref = "system" | "light" | "dark";

export function Sidebar(props: {
  sha: string;
  onOpenPaper: (p: { sha: string; path?: string }) => void;
  idx: PaperIndex;
  analysis: Analysis | null;
  analysisState: "idle" | "loading" | "ready" | "error";
  readingSid: string | null;
  currentSection: string | null;
  facetsOn: Record<Facet, boolean>;
  onToggleFacet: (f: Facet) => void;
  onJumpSentence: (id: string, read: boolean) => void;
  /** finishing the paper: the five questions and the bookmark */
  finish?: (nearEnd: boolean) => React.ReactNode;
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
  // near the end: reading one of the last two sections, or the discussion or conclusion
  const nearEnd = useMemo(() => {
    const secs = idx.sections;
    const cur = currentSection ? secs.findIndex((s) => s.id === currentSection) : -1;
    if (cur < 0) return false;
    return cur >= secs.length - 2 || /discussion|conclusion|결론|고찰/i.test(secs[cur].title);
  }, [idx, currentSection]);

  return (
    <aside className="sidebar" aria-label="논문 탐색">
      <div className="scroll">
        <div className="paper">
          <h1 title={idx.map.title || undefined}>{idx.map.title || "제목 없는 논문"}</h1>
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

        {props.finish?.(nearEnd)}

        <RelatedPapers sha={props.sha} onOpenPaper={props.onOpenPaper} />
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
  onLogout: () => Promise<void>;
  theme: ThemePref;
  onTheme: (t: ThemePref) => void;
  update: UpdateInfo | null;
  onCheckUpdate: () => Promise<string>;
  version: string;
}) {
  const [phoneOpen, setPhoneOpen] = useState(false);
  const { auth, onLogin, theme, onTheme, update } = props;
  const [open, setOpen] = useState(false);
  const [askOut, setAskOut] = useState(false);
  const [outMsg, setOutMsg] = useState("");
  const who = accountLabel(auth);
  const switching = auth?.loggedIn && auth.signin?.state === "waiting";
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
  const [s2Set, setS2Set] = useState<boolean | null>(null);
  const [s2Edit, setS2Edit] = useState(false);
  const [s2Draft, setS2Draft] = useState("");
  useEffect(() => {
    if (open && s2Set === null) api.s2Key().then((r) => setS2Set(r.set)).catch(() => {});
  }, [open, s2Set]);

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
          <PageToneSetting />
          <h3 style={{ marginTop: 4 }}>읽기 안내</h3>
          <GuideToggles />
          <p className="line" style={{ margin: 0 }}>
            안내 카드는 논문을 처음 열 때 Claude가 한 번 만들어 저장해요. 카드와 예상, 지도를 모두 끄면 만들지 않아요.
          </p>
          <NotifySettings />
          <PhoneSettings
            onPair={() => {
              setOpen(false);
              setPhoneOpen(true);
            }}
          />
          <h3 style={{ marginTop: 4 }}>Claude 계정</h3>
          <p className="line" style={{ margin: 0 }}>
            {on ? `${who ? `${who} 계정으로 연결돼 있어요. ` : ""}이 PC의 Claude Code 로그인을 써요. 질문과 요약은 내 구독 한도 안에서 처리돼요.` : label}
          </p>
          {switching ? (
            <p className="line" style={{ margin: 0 }} role="status">
              브라우저에서 다른 계정으로 로그인을 마치면 바뀌어요.
            </p>
          ) : null}
          {on ? (
            <div className="key-row">
              <button type="button" className="action" onClick={onLogin} disabled={switching}>
                다른 계정으로 로그인
              </button>
              <button type="button" className="action" onClick={() => setAskOut(true)}>
                <Icon name="sign_out" size={16} />
                로그아웃
              </button>
            </div>
          ) : (
            <button type="button" className="action" onClick={onLogin}>
              로그인
            </button>
          )}
          {askOut && (
            <div className="confirm-out" role="alertdialog" aria-label="로그아웃 확인">
              <p className="line" style={{ margin: 0 }}>
                이 PC의 Claude Code에서도 로그아웃돼요. 다시 쓰려면 로그인해야 해요. 로그아웃할까요?
              </p>
              <div className="key-row">
                <button
                  type="button"
                  className="action danger"
                  onClick={async () => {
                    try {
                      await props.onLogout();
                      setOutMsg("");
                    } catch (e) {
                      setOutMsg((e as Error).message);
                    }
                    setAskOut(false);
                  }}
                >
                  로그아웃
                </button>
                <button type="button" className="action" onClick={() => setAskOut(false)}>
                  취소
                </button>
              </div>
            </div>
          )}
          {outMsg && <p className="line" style={{ margin: 0 }}>{outMsg}</p>}
          <h3 style={{ marginTop: 4 }}>Semantic Scholar</h3>
          <p className="line" style={{ margin: 0 }}>
            인용한 논문의 정보를 찾을 때 써요. 키 없이도 되지만, 무료 API 키를 넣으면 기다리는 일이 줄어요.
          </p>
          {s2Set === true && !s2Edit ? (
            <div className="key-row">
              <span className="line">키를 넣어 두었어요.</span>
              <button type="button" className="action" onClick={() => setS2Edit(true)}>
                바꾸기
              </button>
              <button
                type="button"
                className="action"
                onClick={async () => {
                  const r = await api.setS2Key(null).catch(() => null);
                  if (r) setS2Set(r.set);
                }}
              >
                지우기
              </button>
            </div>
          ) : (
            <form
              className="key-row"
              onSubmit={async (e) => {
                e.preventDefault();
                const r = await api.setS2Key(s2Draft.trim() || null).catch(() => null);
                if (r) {
                  setS2Set(r.set);
                  setS2Edit(false);
                  setS2Draft("");
                }
              }}
            >
              <input type="password" aria-label="Semantic Scholar API 키" placeholder="API 키" value={s2Draft} onChange={(e) => setS2Draft(e.target.value)} autoComplete="off" />
              <button type="submit" className="action" disabled={!s2Draft.trim()}>
                저장
              </button>
            </form>
          )}
          <button type="button" className="action link" onClick={() => openExternal("https://www.semanticscholar.org/product/api")}>
            무료 API 키 받는 곳 열기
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
      {phoneOpen && <PhoneDialog onClose={() => setPhoneOpen(false)} />}
    </>
  );
}

/** Reminders, and keeping Galpi around so they can arrive. */
function NotifySettings() {
  const [p, setP] = useState<NotifyPrefs>(loadNotify);
  const [auto, setAuto] = useState<boolean | null>(null);
  const [msg, setMsg] = useState("");
  const desktop = isTauri();
  useEffect(() => {
    autostartEnabled().then(setAuto);
  }, []);
  const set = (patch: Partial<NotifyPrefs>) => {
    const next = { ...p, ...patch };
    setP(next);
    saveNotify(next);
  };
  return (
    <>
      <h3 style={{ marginTop: 4 }}>알림</h3>
      <Toggle label="목표를 못 채운 날 알려 주기" checked={p.reminder} onChange={(v) => set({ reminder: v })} />
      {p.reminder && (
        <label className="time-row">
          <span className="line">알릴 시각</span>
          <input type="time" value={p.time} onChange={(e) => e.target.value && set({ time: e.target.value })} />
        </label>
      )}
      <Toggle label="오늘의 논문이 오면 알려 주기" checked={p.feed} onChange={(v) => set({ feed: v })} />
      <Toggle label="창을 닫아도 트레이에서 실행" checked={p.background} onChange={(v) => set({ background: v })} />
      <Toggle
        label="Windows 시작 시 트레이에서 켜기"
        checked={!!auto}
        disabled={!desktop || auto === null}
        onChange={async (v) => {
          try {
            setAuto(await setAutostart(v));
            setMsg("");
          } catch (e) {
            setMsg(`바꾸지 못했어요: ${(e as Error).message}`);
          }
        }}
      />
      <p className="line" style={{ margin: 0 }}>
        {p.background || auto ? "알림은 갈피가 켜져 있을 때 와요. 트레이 아이콘을 누르면 창이 다시 열려요." : "알림은 갈피가 켜져 있을 때만 와요. 창을 닫으면 알림도 멈춰요."}
      </p>
      {msg && <p className="line" style={{ margin: 0 }}>{msg}</p>}
      <button
        type="button"
        className="action"
        onClick={async () => {
          const ok = await notify("갈피 알림을 확인해요", "이렇게 보이면 알림이 잘 와요.");
          setMsg(ok ? "" : "Windows 설정에서 갈피의 알림이 꺼져 있어요.");
        }}
      >
        알림 미리 보기
      </button>
    </>
  );
}

/** How PDF pages look in the dark theme. */
function PageToneSetting() {
  const [tone, setTone] = useState<PageTone>(loadPageTone);
  return (
    <>
      <h3 style={{ marginTop: 4 }}>밤 모드의 PDF 페이지</h3>
      <div className="seg" role="radiogroup" aria-label="밤 모드의 PDF 페이지">
        {(
          [
            ["plain", "원본"],
            ["soft", "은은하게"],
            ["invert", "어둡게 반전"],
          ] as const
        ).map(([k, l]) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={tone === k}
            onClick={() => {
              setTone(k);
              applyPageTone(k);
            }}
          >
            {l}
          </button>
        ))}
      </div>
    </>
  );
}
