import { useCallback, useEffect, useRef, useState } from "react";
import { api, connect, isTauri } from "./engine";
import type { AuthStatus, LibraryPaper, OpenedPaper } from "./types";
import { TitleBar } from "./components/TitleBar";
import { SideFooter, type ThemePref } from "./components/Sidebar";
import { PaperView } from "./PaperView";
import { Library } from "./components/Library";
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

async function pickPdfs(multiple: boolean): Promise<string[]> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ multiple, directory: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    return r === null ? [] : Array.isArray(r) ? r : [r];
  }
  const p = window.prompt("PDF 경로 (여러 개면 줄바꿈 없이 | 로 나눠 주세요)");
  return p ? p.split("|").map((x) => x.trim()).filter(Boolean) : [];
}

export default function App() {
  const [theme, setTheme] = useTheme();
  const [engineError, setEngineError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [waitingLogin, setWaitingLogin] = useState(false);
  const [tabs, setTabs] = useState<OpenedPaper[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [library, setLibrary] = useState<LibraryPaper[] | null>(null);
  const [libMessage, setLibMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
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

  const refreshLibrary = useCallback(() => {
    api
      .library()
      .then((r) => setLibrary(r.papers))
      .catch(() => {});
  }, []);

  const openPath = useCallback(async (path: string) => {
    setBusy("여는 중이에요");
    setLibMessage(null);
    try {
      const p = await api.open(path);
      setTabs((t) => (t.some((x) => x.sha === p.sha) ? t.map((x) => (x.sha === p.sha ? p : x)) : [...t, p]));
      setActive(p.sha);
      return p;
    } catch (e) {
      setLibMessage((e as Error).message);
      setActive(null);
      return null;
    } finally {
      setBusy(null);
    }
  }, []);

  /** Add PDFs to the library without opening them; open the paper right away when there is only one. */
  const addPaths = useCallback(
    async (paths: string[], openSingle: boolean) => {
      const pdfs = paths.filter((p) => p.toLowerCase().endsWith(".pdf"));
      if (!pdfs.length) return;
      if (pdfs.length === 1 && openSingle) {
        await openPath(pdfs[0]);
        refreshLibrary();
        return;
      }
      setBusy(`${pdfs.length}편 추가하는 중이에요`);
      setLibMessage(null);
      try {
        const r = await api.addPapers(pdfs);
        const fail = r.failed.length ? ` ${r.failed.length}편은 열 수 없었어요: ${r.failed.map((f) => f.path.split(/[\\/]/).pop()).join(", ")}` : "";
        setLibMessage(`${r.added.length}편을 라이브러리에 추가했어요.${fail}`);
      } catch (e) {
        setLibMessage((e as Error).message);
      } finally {
        setBusy(null);
        refreshLibrary();
      }
    },
    [openPath, refreshLibrary],
  );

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
      refreshLibrary();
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
  }, [refreshAuth, refreshLibrary]);

  // the library is fresh whenever it is shown
  useEffect(() => {
    if (connected && active === null) refreshLibrary();
  }, [connected, active, refreshLibrary]);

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
          // on the library, dropped PDFs are added; on a paper, one dropped PDF opens in a new tab
          addPaths(e.payload.paths, activeRef.current !== null);
        }
      });
    })();
    return () => un?.();
  }, [addPaths]);
  const activeRef = useRef(active);
  activeRef.current = active;

  const login = async () => {
    try {
      await api.login();
      setWaitingLogin(true);
    } catch (e) {
      setAuth((a) => ({ ...(a ?? { cli: null, loggedIn: false }), reason: (e as Error & { kind?: string }).kind === "missing_cli" ? "missing_cli" : "logged_out" }));
    }
  };

  const addDialog = async () => {
    const paths = await pickPdfs(true);
    if (paths.length) addPaths(paths, active !== null);
  };

  const removePaper = async (p: LibraryPaper) => {
    if (tabs.some((t) => t.sha === p.sha)) closeTab(p.sha);
    try {
      await api.removePaper(p.sha);
      localStorage.removeItem(`galpi:marks:${p.sha}`);
      setLibMessage(`‘${p.title || "제목 없는 논문"}’을 라이브러리에서 뺐어요.`);
    } catch (e) {
      setLibMessage((e as Error).message);
    }
    refreshLibrary();
  };

  const relocate = async (p: LibraryPaper) => {
    const [path] = await pickPdfs(false);
    if (!path) return;
    try {
      await api.relocate(p.sha, path);
      setLibMessage("파일 위치를 고쳤어요.");
    } catch (e) {
      setLibMessage((e as Error).message);
    }
    refreshLibrary();
  };

  const reveal = async (p: LibraryPaper) => {
    if (!isTauri()) return;
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(p.path).catch((e) => setLibMessage(String(e)));
  };

  const closeTab = (sha: string) => {
    setTabs((t) => {
      const i = t.findIndex((x) => x.sha === sha);
      const next = t.filter((x) => x.sha !== sha);
      if (active === sha) setActive(next[Math.min(i, next.length - 1)]?.sha ?? null);
      return next;
    });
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

  const notices = (
    <>
      {engineError && (
        <div className="notice" role="alert">
          <h2>갈피 엔진이 시작되지 않았어요</h2>
          <p>{engineError}</p>
          <p>앱을 닫았다가 다시 열어 보세요. 그래도 안 되면 백신 프로그램이 galpi-engine.exe를 막고 있지 않은지 확인해 주세요.</p>
        </div>
      )}
      {connected && auth?.reason === "npm_only" && (
        <div className="notice">
          <h2>Claude Code를 네이티브 버전으로 설치해 주세요</h2>
          <p>이 PC에는 npm으로 설치한 Claude Code(claude.cmd)만 있어요. Windows에서는 보안 문제로 갈피가 이 방식의 Claude Code를 실행할 수 없어요.</p>
          <p>
            Windows PowerShell에서 <code>irm https://claude.ai/install.ps1 | iex</code> 를 실행해 네이티브 버전을 설치한 뒤 갈피를 다시 열어 주세요.
          </p>
        </div>
      )}
      {connected && auth?.reason === "missing_cli" && (
        <div className="notice">
          <h2>Claude Code가 필요해요</h2>
          <p>갈피는 이 PC에 설치된 Claude Code의 로그인으로 내 Claude 구독을 써요. Claude Code를 설치한 뒤 갈피를 다시 열어 주세요.</p>
          <p>
            Windows PowerShell에서 <code>irm https://claude.ai/install.ps1 | iex</code> 를 실행하면 설치돼요.
          </p>
        </div>
      )}
      {connected && auth && !auth.loggedIn && auth.reason !== "missing_cli" && auth.reason !== "npm_only" && (
        <div className="notice">
          <h2>Claude 계정으로 로그인해 주세요</h2>
          <p>
            {waitingLogin
              ? "열린 창에서 로그인을 마치면 여기가 저절로 바뀌어요."
              : "로그인은 Anthropic의 로그인 창에서 해요. 갈피는 비밀번호나 토큰을 받지도, 저장하지도 않아요."}
          </p>
          <button type="button" className="primary" onClick={login} disabled={waitingLogin}>
            <Icon name="person" size={18} />
            {waitingLogin ? "로그인 기다리는 중" : "Claude로 로그인"}
          </button>
        </div>
      )}
    </>
  );

  return (
    <div className="app">
      <TitleBar
        tabs={tabs.map((t) => ({ sha: t.sha, title: t.map.title || "제목 없는 논문" }))}
        active={active}
        onSelect={selectTab}
        onClose={closeTab}
        onOpen={addDialog}
        onLibrary={() => setActive(null)}
      />
      {current ? (
        <PaperView key={current.sha + ":" + (current.reading ?? "")} opened={current} loggedIn={loggedIn} onAuthProblem={refreshAuth} footer={footer} />
      ) : (
        <div className="body no-side">
          <Library
            papers={library}
            openShas={tabs.map((t) => t.sha)}
            busy={busy}
            message={libMessage}
            notices={notices}
            canAdd={connected}
            dragging={dragging}
            onAdd={addDialog}
            onOpen={(p) => openPath(p.path).then(() => refreshLibrary())}
            onRemove={removePaper}
            onRelocate={relocate}
            onReveal={reveal}
          />
          {connected && <div className="welcome-foot side-foot">{footer}</div>}
        </div>
      )}
    </div>
  );
}
