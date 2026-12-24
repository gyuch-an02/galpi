// One open paper: the sidebar, the desk and the assistant, and the state they share.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, chat, isPhone } from "./engine";
import { queueReading, savePaper } from "./lib/offline";
import { buildIndex } from "./paper";
import type { Analysis, Facet, FinishState, GuideData, Message, OpenedPaper, ReadEvents, Scope, Session } from "./types";
import { Sidebar } from "./components/Sidebar";
import { Desk, type CiteMark } from "./components/Desk";
import { BigText } from "./components/BigText";
import { Assistant, type AskScope } from "./components/Assistant";
import { Resizer, useDismiss } from "./ui";
import { QuizDialog, SessionBar } from "./components/Session";
import { FinishDialog, FinishSide } from "./components/Finish";
import { Recap } from "./components/Guide";
import { useGuidePrefs } from "./lib/guideprefs";

const ALL_ON: Record<Facet, boolean> = { result: true, method: true, novelty: true, limitation: true };

// Panel widths: what each starts at, how narrow it may get, and how much room the paper keeps.
const SIDE = { fallback: 256, min: 200, max: 440 };
const ASST = { fallback: 392, min: 320, max: 720 };
const DESK_MIN = 420;
// Below this the paper gets cramped: the contents panel floats over it instead of taking its room.
const DESK_COMFORT = 600;

function loadPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function PaperView(props: {
  opened: OpenedPaper;
  loggedIn: boolean;
  onAuthProblem: () => void;
  footer: React.ReactNode;
  onOpenPaper: (p: { sha: string; path?: string }) => void;
  session?: Session | null;
  onEndSession: () => void;
  onReadEvents: (ev: ReadEvents) => void;
  /** on the phone: the way back to the library (the paper fills the screen) */
  onBack?: () => void;
  /** after a bookmark: show the library's bookmark box */
  onShowBookmarks?: () => void;
}) {
  const { opened, loggedIn } = props;
  const phone = isPhone();
  // on the phone the assistant comes up from the bottom over the paper
  const [sheet, setSheet] = useState(false);
  const sha = opened.sha;
  const idx = useMemo(() => buildIndex(opened.map), [opened.map]);

  const [analysis, setAnalysis] = useState<Analysis | null>(opened.analysis);
  const [analysisState, setAnalysisState] = useState<"idle" | "loading" | "ready" | "error">(opened.analysis ? "ready" : "idle");
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [readingSid, setReadingSid] = useState<string | null>(opened.reading);
  const [facetsOn, setFacetsOn] = useState<Record<Facet, boolean>>(() => loadPref("galpi:facets", ALL_ON));
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sideW, setSideW] = useState<number>(() => loadPref("galpi:sidew", SIDE.fallback));
  const [asstW, setAsstW] = useState<number>(() => loadPref("galpi:asstw", ASST.fallback));
  const bodyRef = useRef<HTMLDivElement>(null);
  const commitSide = (w: number) => {
    setSideW(w);
    bodyRef.current?.style.setProperty("--side-w", `${w}px`);
    localStorage.setItem("galpi:sidew", JSON.stringify(w));
  };
  const commitAsst = (w: number) => {
    setAsstW(w);
    bodyRef.current?.style.setProperty("--asst-w", `${w}px`);
    localStorage.setItem("galpi:asstw", JSON.stringify(w));
  };
  // the room a panel may take: the window less the other panel, the gaps and the paper's share
  const roomFor = (body: HTMLElement, other: number) => body.clientWidth - other - DESK_MIN - 32;

  // narrow windows: the contents panel becomes a drawer over the paper, and the assistant gives way
  const [bodyW, setBodyW] = useState(0);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBodyW(el.clientWidth));
    ro.observe(el);
    setBodyW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const narrow = phone || (bodyW > 0 && bodyW - sideW - asstW - 24 < DESK_COMFORT);
  const asstShown = narrow ? Math.max(ASST.min, Math.min(asstW, bodyW - DESK_COMFORT - 16)) : asstW;
  const [drawer, setDrawer] = useState(false);
  useEffect(() => {
    if (!narrow) setDrawer(false);
  }, [narrow]);
  const drawerRef = useDismiss(narrow && drawer, () => setDrawer(false));
  const showSide = narrow ? drawer : sidebarOpen;
  const [hoverCite, setHoverCite] = useState<CiteMark | null>(null);
  const [jump, setJump] = useState<{ id: string; n: number; read: boolean } | null>(null);
  // the phone can read the words in one large column instead of the pages; the choice is kept
  const [big, setBig] = useState<boolean>(() => phone && loadPref<boolean>("galpi:bigtext", false));
  const [entry, setEntry] = useState<string | null>(opened.reading);
  const showBig = (on: boolean, sid: string | null) => {
    setEntry(sid ?? readingRef.current);
    // an old jump must not be made again by the view that comes up
    setJump(null);
    setBig(on);
    localStorage.setItem("galpi:bigtext", JSON.stringify(on));
  };
  const [pickMode, setPickMode] = useState(false);
  const [scope, setScope] = useState<AskScope>({ kind: "auto" });
  const [tab, setTab] = useState<"요약" | "대화">(opened.messages.length ? "대화" : "요약");
  const [sectionSummary, setSectionSummary] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>(opened.messages);
  const [busy, setBusy] = useState(false);
  const [model, setModelState] = useState<string>(() => loadPref("galpi:model", "sonnet"));
  const draftRef = useRef<((text: string) => void) | null>(null);
  const tempId = useRef(-1);

  const currentSection = readingSid ? idx.sectionOf.get(readingSid) ?? null : null;

  const setModel = (m: string) => {
    setModelState(m);
    localStorage.setItem("galpi:model", JSON.stringify(m));
  };

  // ---- analysis --------------------------------------------------------------
  const analyze = useCallback(
    async (force = false) => {
      setAnalysisState("loading");
      setAnalysisError(null);
      try {
        const a = await api.analyze(sha, force);
        setAnalysis(a);
        if (phone) savePaper({ ...opened, analysis: a, reading: readingRef.current ?? opened.reading });
        setAnalysisState("ready");
      } catch (e) {
        const err = e as Error & { kind?: string };
        setAnalysisError(err.message);
        setAnalysisState("error");
        if (err.kind === "auth" || err.kind === "missing_cli") props.onAuthProblem();
      }
    },
    [sha, props],
  );
  useEffect(() => {
    if (loggedIn && analysisState === "idle") analyze(false);
  }, [loggedIn, analysisState, analyze]);

  // ---- the reading companion: made once per paper, after the summary, if any part of it is on ------
  const [guide, setGuide] = useState<GuideData | null>(opened.guide ?? null);
  const prefs = useGuidePrefs();
  const wantGuide = prefs.cards || prefs.predict || prefs.map;
  useEffect(() => {
    if (guide || !wantGuide || !loggedIn || analysisState !== "ready") return;
    let dead = false;
    api.guide(sha).then(
      (g) => {
        if (dead) return;
        setGuide(g);
        if (phone) savePaper({ ...opened, analysis, guide: g, reading: readingRef.current ?? opened.reading });
      },
      () => {}, // reading goes on without it; it is tried again the next time the paper is opened
    );
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guide, wantGuide, loggedIn, analysisState, sha]);

  // ---- reading position -------------------------------------------------------
  const saveTimer = useRef(0);
  const readingRef = useRef(readingSid);
  readingRef.current = readingSid;
  const [doneSecs, setDoneSecs] = useState<Set<string>>(new Set());
  const [quizOpen, setQuizOpen] = useState(false);
  // finishing the paper: the five questions and the bookmark
  const [finish, setFinish] = useState<FinishState | null>(null);
  const [finishOpen, setFinishOpen] = useState(false);
  const loadFinish = useCallback(() => {
    api.finishState(sha).then(setFinish).catch(() => {});
  }, [sha]);
  useEffect(loadFinish, [loadFinish]);
  const [quizzed, setQuizzed] = useState(false);
  const { onReadEvents } = props;
  const handleEvents = useCallback(
    (ev: ReadEvents) => {
      if (ev.completed.length) setDoneSecs((s) => new Set([...s, ...ev.completed]));
      onReadEvents(ev);
    },
    [onReadEvents],
  );
  const onReading = useCallback(
    (sid: string) => {
      setReadingSid(sid);
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(
        () =>
          api
            .reading(sha, sid)
            .then(handleEvents)
            // on the phone with the PC away, the place waits on the phone
            .catch((e) => (phone && e.kind === "offline" ? queueReading(sha, sid) : undefined)),
        1200,
      );
    },
    [sha, handleEvents],
  );
  // while the reader stays on the page (and has touched it in the last two minutes), time keeps counting
  const lastTouch = useRef(Date.now());
  useEffect(() => {
    const mark = () => (lastTouch.current = Date.now());
    const evs = ["pointermove", "keydown", "wheel", "pointerdown"] as const;
    evs.forEach((n) => window.addEventListener(n, mark, { passive: true }));
    const beat = window.setInterval(() => {
      if (readingRef.current && document.hasFocus() && !document.hidden && Date.now() - lastTouch.current < 120_000) {
        api.reading(sha, readingRef.current, true).then(handleEvents).catch(() => {});
      }
    }, 30_000);
    return () => {
      evs.forEach((n) => window.removeEventListener(n, mark));
      window.clearInterval(beat);
    };
  }, [sha, handleEvents]);

  // ---- asking -------------------------------------------------------------------
  const apiScope = (s: AskScope): Scope | undefined => {
    if (s.kind === "auto") return currentSection ? { section: currentSection } : undefined;
    if (s.kind === "section") return { section: s.id };
    if (s.kind === "sentences") return { sentences: s.ids };
    return undefined;
  };

  const send = useCallback(
    async (question: string, sc: AskScope = scope) => {
      if (busy) return;
      setBusy(true);
      setTab("대화");
      const scopeObj = apiScope(sc);
      const userMsg: Message = { id: tempId.current--, role: "user", content: question, meta: { scope: scopeObj } };
      const aid = tempId.current--;
      setMessages((m) => [...m, userMsg, { id: aid, role: "assistant", content: "", meta: {}, pending: true }]);
      const patch = (fn: (m: Message) => Message) => setMessages((list) => list.map((x) => (x.id === aid ? fn(x) : x)));
      try {
        for await (const ev of chat(sha, question, scopeObj, model)) {
          if (ev.type === "delta") patch((m) => ({ ...m, content: m.content + ev.text }));
          else if (ev.type === "done") patch(() => ({ id: ev.id, role: "assistant", content: ev.text, meta: { cites: ev.cites, followups: ev.followups, model } }));
          else if (ev.type === "error") {
            patch((m) => ({ ...m, pending: false, error: ev.message }));
            if (ev.kind === "auth" || ev.kind === "missing_cli") props.onAuthProblem();
          }
        }
      } catch (e) {
        patch((m) => ({ ...m, pending: false, error: (e as Error).message }));
      } finally {
        patch((m) => ({ ...m, pending: false }));
        setBusy(false);
        if (sc.kind === "sentences") setScope({ kind: "auto" });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [busy, scope, sha, model, currentSection],
  );

  const retryLast = () => {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    const s = lastUser.meta.scope;
    send(lastUser.content, s?.sentences ? { kind: "sentences", ids: s.sentences } : s?.section ? { kind: "section", id: s.section } : { kind: "none" });
  };

  const onAsk = (ids: string[], question?: string) => {
    const sc: AskScope = { kind: "sentences", ids };
    setScope(sc);
    setPickMode(false);
    if (question) send(question, sc);
    else {
      setTab("대화");
      draftRef.current?.("");
    }
  };

  const onPickSentence = (id: string) => {
    setScope((s) => {
      const ids = s.kind === "sentences" ? s.ids : [];
      const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].sort((a, b) => (idx.order.get(a) ?? 0) - (idx.order.get(b) ?? 0));
      return next.length ? { kind: "sentences", ids: next } : { kind: "none" };
    });
  };

  const jumpTo = (id: string, read = true) => setJump((j) => ({ id, n: (j?.n ?? 0) + 1, read }));

  // today's section: how much of it has been passed, and whether the engine counted it read
  const session = props.session ?? null;
  const sessionIds = session ? idx.sectionSentences.get(session.sec) ?? [] : [];
  const sessionRead = session && readingSid && sessionIds.includes(readingSid) ? (sessionIds.indexOf(readingSid) + 1) / Math.max(sessionIds.length, 1) : 0;
  const [sessionFar, setSessionFar] = useState(0);
  useEffect(() => setSessionFar((f) => Math.max(f, sessionRead)), [sessionRead]);
  const sessionDone = !!session && doneSecs.has(session.sec);
  const overlay = session ? (
    <SessionBar
      session={session}
      read={sessionFar}
      done={sessionDone}
      inside={!!readingSid && sessionIds.includes(readingSid)}
      quizzed={quizzed}
      onQuiz={() => setQuizOpen(true)}
      onBack={() => session && jumpTo(session.first, false)}
      onClose={props.onEndSession}
    />
  ) : null;

  const deskOverlay = (
    <>
      {overlay}
      <Recap sha={sha} idx={idx} sid={opened.reading} lastRead={opened.lastRead} ready={loggedIn} />
    </>
  );

  // cited sentences marked on the page while the pointer is on a citation, or while picking sentences
  const cites: CiteMark[] = hoverCite ? [hoverCite] : scope.kind === "sentences" && pickMode ? scope.ids.map((id, i) => ({ id, n: i + 1 })) : [];

  return (
    <div
      ref={bodyRef}
      className={`body ${phone ? "narrow phone-paper" : narrow ? "narrow" : sidebarOpen ? "" : "no-side"}`}
      style={{ "--side-w": `${sideW}px`, "--asst-w": `${asstShown}px` } as React.CSSProperties}
    >
      {showSide && (
        <SideWrap narrow={narrow} drawerRef={drawerRef}>
        <Sidebar
          sha={sha}
          onOpenPaper={(p) => {
            if (narrow) setDrawer(false);
            props.onOpenPaper(p);
          }}
          idx={idx}
          analysis={analysis}
          analysisState={analysisState}
          readingSid={readingSid}
          currentSection={currentSection}
          facetsOn={facetsOn}
          onToggleFacet={(f) =>
            setFacetsOn((o) => {
              const n = { ...o, [f]: !o[f] };
              localStorage.setItem("galpi:facets", JSON.stringify(n));
              return n;
            })
          }
          onJumpSentence={(id, read) => {
            jumpTo(id, read);
            if (narrow) setDrawer(false);
          }}
          finish={(nearEnd) => (
            <FinishSide
              state={finish}
              nearEnd={nearEnd}
              onOpen={() => {
                if (narrow) setDrawer(false);
                setFinishOpen(true);
              }}
            />
          )}
          footer={props.footer}
        />
        </SideWrap>
      )}
      {!narrow && sidebarOpen && (
        <Resizer
          label="목차 패널 폭"
          host={() => bodyRef.current}
          cssVar="--side-w"
          width={sideW}
          min={SIDE.min}
          max={(b) => Math.min(SIDE.max, roomFor(b, asstW))}
          grow={1}
          fallback={SIDE.fallback}
          onCommit={commitSide}
        />
      )}
      {big ? (
        <BigText
          sha={sha}
          idx={idx}
          analysis={analysis}
          facetsOn={facetsOn}
          readingSid={readingSid}
          initialSid={entry}
          onReading={onReading}
          cites={cites}
          jump={jump}
          pickMode={pickMode}
          onPickSentence={onPickSentence}
          onAsk={onAsk}
          sidebarOpen={showSide}
          onToggleSidebar={() => setDrawer((v) => !v)}
          overlay={deskOverlay}
          guide={guide}
          onBack={props.onBack}
          onAssistant={() => setSheet(true)}
          onOpenPaper={props.onOpenPaper}
          onPages={(sid) => showBig(false, sid)}
        />
      ) : (
      <Desk
        sha={sha}
        idx={idx}
        analysis={analysis}
        facetsOn={facetsOn}
        readingSid={readingSid}
        initialSid={entry}
        currentSection={currentSection}
        onReading={onReading}
        cites={cites}
        jump={jump}
        pickMode={pickMode}
        onPickSentence={onPickSentence}
        onAsk={onAsk}
        onSectionSummary={(id) => {
          setSectionSummary(id);
          setTab("요약");
        }}
        sidebarOpen={showSide}
        onToggleSidebar={() => (narrow ? setDrawer((v) => !v) : setSidebarOpen((v) => !v))}
        onOpenPaper={props.onOpenPaper}
        overlay={deskOverlay}
        guide={guide}
        onBack={props.onBack}
        onBigText={phone ? () => showBig(true, readingRef.current) : undefined}
        onAssistant={phone ? () => setSheet(true) : undefined}
      />
      )}
      {!phone && <Resizer
        label="도우미 패널 폭"
        host={() => bodyRef.current}
        cssVar="--asst-w"
        width={asstShown}
        min={ASST.min}
        max={(b) => Math.min(ASST.max, roomFor(b, !narrow && sidebarOpen ? sideW : 0))}
        grow={-1}
        fallback={ASST.fallback}
        onCommit={commitAsst}
      />}
      <AsstWrap phone={phone} open={sheet} onClose={() => setSheet(false)}>
      <Assistant
        sha={sha}
        idx={idx}
        analysis={analysis}
        analysisState={analysisState}
        analysisError={analysisError}
        loggedIn={loggedIn}
        onRetryAnalysis={() => analyze(true)}
        tab={tab}
        setTab={setTab}
        sectionSummary={sectionSummary}
        onCloseSectionSummary={() => setSectionSummary(null)}
        messages={messages}
        busy={busy}
        onSend={(q) => send(q)}
        onRetryLast={retryLast}
        onClearChat={async () => {
          await api.clearChat(sha).catch(() => {});
          setMessages([]);
        }}
        scope={scope}
        setScope={setScope}
        currentSection={currentSection}
        pickMode={pickMode}
        setPickMode={(v) => {
          setPickMode(v);
          if (v) setScope((s) => (s.kind === "sentences" ? s : { kind: "none" }));
        }}
        model={model}
        setModel={setModel}
        onCiteHover={setHoverCite}
        onCiteClick={(id) => {
          jumpTo(id, false);
          // on the phone the sheet steps aside so the sentence can be seen
          if (phone) setSheet(false);
        }}
        draftRef={draftRef}
      />
      </AsstWrap>
      {finishOpen && (
        <FinishDialog
          sha={sha}
          title={idx.map.title || "제목 없는 논문"}
          onClose={() => {
            setFinishOpen(false);
            loadFinish();
          }}
          onEvidence={(sid) => {
            setFinishOpen(false);
            loadFinish();
            jumpTo(sid, false);
          }}
          onShowBookmarks={() => {
            setFinishOpen(false);
            loadFinish();
            props.onShowBookmarks?.();
          }}
        />
      )}
      {quizOpen && session && (
        <QuizDialog
          sha={sha}
          sec={session.sec}
          title={session.secTitle}
          onClose={() => setQuizOpen(false)}
          onAnswered={(correct) => {
            setQuizzed(true);
            api
              .quizAnswer(sha, session.sec, correct)
              .then((r) => handleEvents({ completed: [], goalJustMet: r.goalJustMet }))
              .catch(() => {});
          }}
          onEvidence={(sid) => jumpTo(sid, false)}
        />
      )}
    </div>
  );
}

/** On the phone the assistant is a sheet over the lower part of the paper, opened from the toolbar. */
function AsstWrap(props: { phone: boolean; open: boolean; onClose: () => void; children: React.ReactNode }) {
  if (!props.phone) return <>{props.children}</>;
  return (
    <div className={`asst-sheet ${props.open ? "open" : ""}`} role="dialog" aria-label="도우미" aria-hidden={!props.open}>
      <button type="button" className="sheet-grip" aria-label="도우미 닫기" onClick={props.onClose}>
        <span aria-hidden="true" />
      </button>
      {props.children}
    </div>
  );
}

/** In a narrow window the contents panel floats over the paper as a drawer. */
function SideWrap(props: { narrow: boolean; drawerRef: React.RefObject<HTMLDivElement | null>; children: React.ReactNode }) {
  if (!props.narrow) return <>{props.children}</>;
  return (
    <div ref={props.drawerRef} className="side-drawer" role="dialog" aria-label="목차">
      {props.children}
    </div>
  );
}
