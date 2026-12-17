import { useCallback, useEffect, useState } from "react";
import { api, connect, isTauri } from "./engine";
import type { AuthStatus, OpenedPaper, RecentPaper } from "./types";
import { TitleBar } from "./components/TitleBar";
import { SideFooter, type ThemePref } from "./components/Sidebar";
import { PaperView } from "./PaperView";
import { checkForUpdate, type UpdateInfo } from "./lib/updater";
import { Icon } from "./ui";

const TABS_KEY = "galpi:tabs";

function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(() => (localStorage.getItem("galpi:theme") as ThemePref) || "system");
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = pref === "dark" || (pref === "system" && mq.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [pref]);
  return [
    pref,
    (t) => {
      localStorage.setItem("galpi:theme", t);
      setPref(t);
    },
  ];
}

async function pickPdf(): Promise<string | null> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ multiple: false, directory: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    return typeof r === "string" ? r : null;
  }
  return window.prompt("열 PDF의 경로");
}

export default function App() {
  const [theme, setTheme] = useTheme();
  const [engineError, setEngineError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [waitingLogin, setWaitingLogin] = useState(false);
  const [tabs, setTabs] = useState<OpenedPaper[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentPaper[]>([]);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [version, setVersion] = useState("dev");
  const [dragging, setDragging] = useState(false);

  const refreshAuth = useCallback(async () => {
    try {
      const a = await api.authStatus();
      setAuth(a);
      return a;
    } catch {
      return null;
    }
  }, []);

  const openPath = useCallback(async (path: string) => {
    setOpening(true);
    setOpenError(null);
    try {
      const p = await api.open(path);
      setTabs((t) => (t.some((x) => x.sha === p.sha) ? t.map((x) => (x.sha === p.sha ? p : x)) : [...t, p]));
      setActive(p.sha);
      return p;
    } catch (e) {
      setOpenError((e as Error).message);
      return null;
    } finally {
      setOpening(false);
    }
  }, []);

  // start: engine, account, the papers that were open last time
  useEffect(() => {
    (async () => {
      try {
        await connect();
        setConnected(true);
      } catch (e) {
        setEngineError((e as Error).message);
        return;
      }
      refreshAuth();
      api.recent().then((r) => setRecent(r.papers)).catch(() => {});
      const q = new URLSearchParams(location.search).get("open");
      let saved: { paths: string[]; active: string | null } = { paths: [], active: null };
      try {
        saved = JSON.parse(localStorage.getItem(TABS_KEY) || "") ?? saved;
      } catch {
        /* nothing saved */
      }
      const paths = q ? [q] : saved.paths;
      let last: string | null = null;
      for (const path of paths) {
        const p = await api.open(path).catch(() => null);
        if (p) {
          setTabs((t) => (t.some((x) => x.sha === p.sha) ? t : [...t, p]));
          if (!last || path === saved.active) last = p.sha;
        }
      }
      if (last) setActive(last);
      if (isTauri()) {
        const { getVersion } = await import("@tauri-apps/api/app");
        setVersion(await getVersion());
        setTimeout(async () => setUpdate(await checkForUpdate()), 4000);
      }
    })();
  }, [refreshAuth]);

  // remember open tabs
  useEffect(() => {
    if (!connected) return;
    const paths = tabs.map((t) => t.path);
    localStorage.setItem(TABS_KEY, JSON.stringify({ paths, active: tabs.find((t) => t.sha === active)?.path ?? null }));
  }, [tabs, active, connected]);

  // while the sign-in window is open, check every few seconds
  useEffect(() => {
    if (!waitingLogin) return;
    const t = setInterval(async () => {
      const a = await refreshAuth();
      if (a?.loggedIn) setWaitingLogin(false);
    }, 3000);
    return () => clearInterval(t);
  }, [waitingLogin, refreshAuth]);

  // drop a PDF onto the window
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | undefined;
    (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      un = await getCurrentWebview().onDragDropEvent((e) => {
        if (e.payload.type === "over" || e.payload.type === "enter") setDragging(true);
        else if (e.payload.type === "leave") setDragging(false);
        else if (e.payload.type === "drop") {
          setDragging(false);
          e.payload.paths.filter((p) => p.toLowerCase().endsWith(".pdf")).forEach((p) => openPath(p));
        }
      });
    })();
    return () => un?.();
  }, [openPath]);

  const login = async () => {
    try {
      await api.login();
      setWaitingLogin(true);
    } catch (e) {
      setAuth((a) => ({ ...(a ?? { cli: null, loggedIn: false }), reason: (e as Error & { kind?: string }).kind === "missing_cli" ? "missing_cli" : "logged_out" }));
    }
  };

  const openDialog = async () => {
    const path = await pickPdf();
    if (path) {
      const p = await openPath(path);
      if (p) api.recent().then((r) => setRecent(r.papers)).catch(() => {});
    }
  };

  const closeTab = (sha: string) => {
    setTabs((t) => {
      const i = t.findIndex((x) => x.sha === sha);
      const next = t.filter((x) => x.sha !== sha);
      if (active === sha) setActive(next[Math.min(i, next.length - 1)]?.sha ?? null);
      return next;
    });
    api.recent().then((r) => setRecent(r.papers)).catch(() => {});
  };

  const selectTab = async (sha: string) => {
    if (sha === active) return;
    const path = tabs.find((t) => t.sha === sha)?.path;
    setActive(sha);
    // fetch the latest reading position and conversation for that paper
    if (path) {
      const p = await api.open(path).catch(() => null);
      if (p) setTabs((t) => t.map((x) => (x.sha === sha ? p : x)));
    }
  };

  const loggedIn = !!auth?.loggedIn;
  const current = tabs.find((t) => t.sha === active) ?? null;
  const footer = (
    <SideFooter
      auth={auth}
      onLogin={login}
      theme={theme}
      onTheme={setTheme}
      update={update}
      version={version}
      onCheckUpdate={async () => {
        if (!isTauri()) return "개발 모드에서는 업데이트를 확인하지 않아요.";
        const u = await checkForUpdate();
        setUpdate(u);
        return u ? `새 버전 ${u.version}이 있어요.` : "최신 버전이에요.";
      }}
    />
  );

  return (
    <div className="app">
      <TitleBar tabs={tabs.map((t) => ({ sha: t.sha, title: t.map.title || "제목 없는 논문" }))} active={active} onSelect={selectTab} onClose={closeTab} onOpen={openDialog} />
      {current ? (
        <PaperView key={current.sha + ":" + (current.reading ?? "")} opened={current} loggedIn={loggedIn} onAuthProblem={refreshAuth} footer={footer} />
      ) : (
        <div className="body no-side">
          <Welcome
            engineError={engineError}
            connected={connected}
            auth={auth}
            waitingLogin={waitingLogin}
            onLogin={login}
            onOpen={openDialog}
            opening={opening}
            openError={openError}
            recent={recent}
            onRecent={(r) => openPath(r.path)}
            dragging={dragging}
            theme={theme}
            footer={footer}
          />
        </div>
      )}
    </div>
  );
}

function Welcome(props: {
  engineError: string | null;
  connected: boolean;
  auth: AuthStatus | null;
  waitingLogin: boolean;
  onLogin: () => void;
  onOpen: () => void;
  opening: boolean;
  openError: string | null;
  recent: RecentPaper[];
  onRecent: (r: RecentPaper) => void;
  dragging: boolean;
  theme: ThemePref;
  footer: React.ReactNode;
}) {
  const { auth } = props;
  return (
    <main className={`welcome ${props.dragging ? "drop" : ""}`} aria-label="시작">
      <div className="inner">
        <h1>논문을 열어 주세요</h1>
        <p className="lead">
          PDF를 열면 갈피가 중요한 문장에 색을 칠하고, 요약과 먼저 생각해볼 질문을 만들어 둬요. 원문은 그대로 두고, 그 위에서 읽으면서 물어보면 돼요.
        </p>
        {props.engineError && (
          <div className="notice" role="alert">
            <h2>갈피 엔진이 시작되지 않았어요</h2>
            <p>{props.engineError}</p>
            <p>앱을 닫았다가 다시 열어 보세요. 그래도 안 되면 백신 프로그램이 galpi-engine.exe를 막고 있지 않은지 확인해 주세요.</p>
          </div>
        )}
        {props.connected && auth?.reason === "npm_only" && (
          <div className="notice">
            <h2>Claude Code를 네이티브 버전으로 설치해 주세요</h2>
            <p>이 PC에는 npm으로 설치한 Claude Code(claude.cmd)만 있어요. Windows에서는 보안 문제로 갈피가 이 방식의 Claude Code를 실행할 수 없어요.</p>
            <p>
              Windows PowerShell에서 <code>irm https://claude.ai/install.ps1 | iex</code> 를 실행해 네이티브 버전을 설치한 뒤 갈피를 다시 열어 주세요.
            </p>
          </div>
        )}
        {props.connected && auth?.reason === "missing_cli" && (
          <div className="notice">
            <h2>Claude Code가 필요해요</h2>
            <p>갈피는 이 PC에 설치된 Claude Code의 로그인으로 내 Claude 구독을 써요. Claude Code를 설치한 뒤 갈피를 다시 열어 주세요.</p>
            <p>
              Windows PowerShell에서 <code>irm https://claude.ai/install.ps1 | iex</code> 를 실행하면 설치돼요.
            </p>
          </div>
        )}
        {props.connected && auth && !auth.loggedIn && auth.reason !== "missing_cli" && auth.reason !== "npm_only" && (
          <div className="notice">
            <h2>Claude 계정으로 로그인해 주세요</h2>
            <p>
              {props.waitingLogin
                ? "열린 창에서 로그인을 마치면 여기가 저절로 바뀌어요."
                : "로그인은 Anthropic의 로그인 창에서 해요. 갈피는 비밀번호나 토큰을 받지도, 저장하지도 않아요."}
            </p>
            <button type="button" className="primary" onClick={props.onLogin} disabled={props.waitingLogin}>
              <Icon name="person" size={18} />
              {props.waitingLogin ? "로그인 기다리는 중" : "Claude로 로그인"}
            </button>
          </div>
        )}
        <button type="button" className="primary" onClick={props.onOpen} disabled={!props.connected || props.opening}>
          <Icon name="folder_open" size={18} />
          {props.opening ? "여는 중이에요" : "PDF 열기"}
        </button>
        <p className="muted" style={{ marginTop: -8 }}>
          PDF 파일을 이 창으로 끌어 놓아도 열려요.
        </p>
        {props.openError && <p className="error-line">{props.openError}</p>}
        {props.recent.length > 0 && (
          <section className="recent" aria-label="최근에 연 논문">
            <h2>최근에 연 논문</h2>
            {props.recent.slice(0, 8).map((r) => (
              <button key={r.sha} type="button" onClick={() => props.onRecent(r)}>
                <span className="t">{r.title || r.path.split(/[\\/]/).pop()}</span>
                <span className="p">{r.path}</span>
              </button>
            ))}
          </section>
        )}
      </div>
      {props.connected && <div className="welcome-foot side-foot">{props.footer}</div>}
    </main>
  );
}
