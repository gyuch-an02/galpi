import { useCallback, useEffect, useRef, useState } from "react";
import { useReminders } from "./lib/notify";
import { loadPageTone } from "./lib/pagetone";
import { api, connect, isTauri } from "./engine";
import type { AuthStatus, Folder, Goal, LibraryPaper, OpenedPaper, ReadEvents, Session, TodayPick, TodaySummary } from "./types";
import { TitleBar } from "./components/TitleBar";
import { SideFooter, type ThemePref } from "./components/Sidebar";
import { PaperView } from "./PaperView";
import { Library, type LibMessage, type LibView } from "./components/Library";
import { Feed } from "./components/Feed";
import { Celebrate, RecordDialog, ReviewDialog, TodayPanel } from "./components/Today";
import { SignInPanel, Welcome, useSignInWatch } from "./components/Welcome";
import { Tour, setToursAuto, tourSeen, toursAuto, type TourName } from "./components/Tour";
import { HelpDialog } from "./components/Help";
import { Key } from "./ui";
import { checkForUpdate, type UpdateInfo } from "./lib/updater";

const TABS_KEY = "galpi:tabs";

document.documentElement.dataset.page = loadPageTone();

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

async function pickFolders(): Promise<string[]> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ multiple: true, directory: true });
    return r === null ? [] : Array.isArray(r) ? r : [r];
  }
  const p = window.prompt("폴더 경로");
  return p ? [p.trim()] : [];
}

const errText = (e: unknown) => (e as Error).message;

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
  const [tabs, setTabs] = useState<OpenedPaper[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [library, setLibrary] = useState<LibraryPaper[] | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [home, setHomeState] = useState<"library" | "feed">(() => (localStorage.getItem("galpi:home") === "feed" ? "feed" : "library"));
  const [feedCount, setFeedCount] = useState(0);
  const [today, setToday] = useState<TodaySummary | null>(null);
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const [recordOpen, setRecordOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [cheer, setCheer] = useState<string | null>(null);
  const refreshToday = useCallback(async () => {
    try {
      const t = await api.today();
      setToday(t);
      return t;
    } catch {
      return null;
    }
  }, []);
  const goHome = (h: "library" | "feed") => {
    setHomeState(h);
    localStorage.setItem("galpi:home", h);
    setActive(null);
  };
  const [libView, setLibViewState] = useState<LibView>(() => {
    const v = localStorage.getItem("galpi:libview");
    return v === "none" || v === "bookmarks" ? v : v && /^\d+$/.test(v) ? Number(v) : "all";
  });
  const [libMessage, setLibMessageRaw] = useState<LibMessage>(null);
  const setLibMessage = useCallback((text: string | null, error = false) => setLibMessageRaw(text ? { text, error } : null), []);
  const setLibView = useCallback(
    (v: LibView) => {
      setLibViewState(v);
      setLibMessage(null);
      localStorage.setItem("galpi:libview", String(v));
    },
    [setLibMessage],
  );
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

  const refreshLibrary = useCallback(async () => {
    try {
      const [l, f] = await Promise.all([api.library(), api.folders()]);
      setLibrary(l.papers);
      setFolders(f.folders);
      // a folder that is gone (deleted elsewhere) falls back to every paper
      setLibViewState((v) => (typeof v === "number" && !f.folders.some((x) => x.id === v) ? "all" : v));
    } catch {
      /* the engine is restarting; the next refresh fills it in */
    }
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
      setLibMessage(errText(e), true);
      setActive(null);
      return null;
    } finally {
      setBusy(null);
    }
  }, [setLibMessage]);

  /**
   * Add dropped or chosen paths. On the library they go into the folder being shown; a disk folder
   * becomes a Galpi folder. On a paper, a single PDF opens in a new tab.
   */
  const addPaths = useCallback(
    async (paths: string[], openSingle: boolean, folder: number | null) => {
      const pdfs = paths.filter((p) => p.toLowerCase().endsWith(".pdf"));
      if (openSingle) {
        if (pdfs.length === 1) {
          await openPath(pdfs[0]);
          refreshLibrary();
          return;
        }
        paths = pdfs;
        folder = null;
      }
      if (!paths.length) return;
      setBusy(pdfs.length === paths.length ? `${pdfs.length}편 추가하는 중이에요` : "폴더를 가져오는 중이에요");
      setLibMessage(null);
      try {
        const r = await api.addPapers(paths, folder);
        const made = r.folders ? `폴더 ${r.folders}개를 만들고 ` : "";
        const fail = r.failed.length ? ` ${r.failed.length}편은 열 수 없었어요: ${r.failed.slice(0, 5).map((f) => f.path.split(/[\\/]/).pop()).join(", ")}${r.failed.length > 5 ? " 외" : ""}` : "";
        if (!r.added.length && !r.failed.length) setLibMessage("가져올 PDF가 없었어요. PDF가 든 폴더인지 확인해 주세요.", true);
        else setLibMessage(`${made}${r.added.length}편을 라이브러리에 추가했어요.${fail}`, r.added.length === 0);
      } catch (e) {
        setLibMessage(errText(e), true);
      } finally {
        setBusy(null);
        refreshLibrary();
      }
    },
    [openPath, refreshLibrary, setLibMessage],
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
      refreshToday();
      // the day's feed is picked in the background as soon as the app opens
      api
        .feed()
        .then((v) => setFeedCount(v.items.filter((i) => i.state === "new").length))
        .catch(() => {});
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
    if (connected && active === null) {
      refreshLibrary();
      refreshToday();
    }
  }, [connected, active, refreshLibrary, refreshToday]);

  // reminders and the feed notice, also while the window is closed to the tray
  useReminders({ connected, onToday: setToday, onFeedCount: setFeedCount });

  // remember open tabs
  useEffect(() => {
    if (!connected) return;
    const paths = tabs.map((t) => t.path);
    localStorage.setItem(TABS_KEY, JSON.stringify({ paths, active: tabs.find((t) => t.sha === active)?.path ?? null }));
  }, [tabs, active, connected]);

  // while a sign-in is open on Anthropic's page, check whether it finished
  useSignInWatch(auth, refreshAuth);

  // help and the tours: F1 or ? opens help; each screen's tour runs once after the welcome screen
  const [helpOpen, setHelpOpen] = useState(false);
  const [tour, setTour] = useState<TourName | null>(null);
  const [tourOffer, setTourOffer] = useState(() => localStorage.getItem("galpi:tour-offer") === "1");
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.("input, textarea, [contenteditable='true']");
      if (e.key === "F1" || (e.key === "?" && !typing && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        setHelpOpen(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  // a new install starts on the welcome screen; someone who already reads with Galpi does not
  const [welcome, setWelcome] = useState(false);
  useEffect(() => {
    if (!connected || !auth || library === null || localStorage.getItem("galpi:welcomed")) return;
    if (auth.loggedIn && library.length > 0) {
      localStorage.setItem("galpi:welcomed", "1");
      localStorage.setItem("galpi:tour-offer", "1");
      setTourOffer(true);
    } else setWelcome(true);
  }, [connected, auth, library]);

  // the first visit to the feed or to a paper brings its tour, once the screen has settled
  const screen: TourName = active ? "reader" : home === "feed" ? "feed" : "library";
  useEffect(() => {
    if (welcome || tour || helpOpen || !toursAuto() || tourSeen(screen)) return;
    const t = setTimeout(() => setTour(screen), screen === "library" ? 500 : 1800);
    return () => clearTimeout(t);
  }, [screen, welcome, tour, helpOpen]);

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
          // on the library, dropped PDFs and folders are added; on a paper, one dropped PDF opens in a new tab
          const v = libViewRef.current;
          addPaths(e.payload.paths, activeRef.current !== null, typeof v === "number" ? v : null);
        }
      });
    })();
    return () => un?.();
  }, [addPaths]);
  const activeRef = useRef(active);
  activeRef.current = active;
  const libViewRef = useRef(libView);
  libViewRef.current = libView;

  const login = async () => {
    try {
      await api.login();
    } catch {
      /* the panel shows what went wrong from the status */
    }
    await refreshAuth();
  };
  const logout = async () => {
    await api.logout();
    await refreshAuth();
  };

  const viewFolder = typeof libView === "number" ? libView : null;

  /** Open a paper at a sentence: the reading position moves there first, so the tab opens on it. */
  const openAt = async (sha: string, sid: string) => {
    try {
      await api.reading(sha, sid);
      const p = (await api.library()).papers.find((x) => x.sha === sha);
      if (p) await openPath(p.path);
    } catch {
      /* the paper may have been removed */
    }
  };

  const startPick = async (p: TodayPick) => {
    setSessions((s) => ({ ...s, [p.sha]: { sec: p.sec, first: p.first, secTitle: p.secTitle, question: p.question, minutes: p.minutes } }));
    await openAt(p.sha, p.first);
  };

  const onReadEvents = useCallback(
    async (ev: ReadEvents) => {
      if (!ev.goalJustMet && !ev.completed.length) return;
      const t = await refreshToday();
      if (ev.goalJustMet && t) setCheer(`오늘 목표를 채웠어요. ${t.streak.count}일 연속이에요.`);
    },
    [refreshToday],
  );

  const setGoal = async (g: Goal) => {
    await api.setGoal(g).catch(() => {});
    refreshToday();
  };

  const skimPaper = async (p: LibraryPaper, done: boolean) => {
    try {
      const r = await api.skim(p.sha, done);
      setLibMessage(done ? `‘${p.title || "제목 없는 논문"}’을 훑은 걸로 끝냈어요. 오늘의 한 절에서 빠져요.` : "훑고 끝 표시를 지웠어요.");
      if (r.goalJustMet) onReadEvents({ completed: [], goalJustMet: true });
    } catch (e) {
      setLibMessage(errText(e), true);
    }
    refreshLibrary();
    refreshToday();
  };

  /** Open a library paper in a tab: by its path, or by looking the path up from its sha. */
  const openPaper = async ({ sha, path }: { sha: string; path?: string }) => {
    if (tabs.some((t) => t.sha === sha)) return setActive(sha);
    let p = path;
    if (!p) {
      try {
        p = (await api.library()).papers.find((x) => x.sha === sha)?.path;
      } catch {
        /* handled below */
      }
    }
    if (p) await openPath(p);
    refreshLibrary();
  };

  const addDialog = async () => {
    const paths = await pickPdfs(true);
    if (paths.length) addPaths(paths, active !== null, active === null ? viewFolder : null);
  };

  const importFolderDialog = async () => {
    const paths = await pickFolders();
    if (paths.length) addPaths(paths, false, viewFolder);
  };

  const removePapers = async (ps: LibraryPaper[]) => {
    let done = 0;
    for (const p of ps) {
      if (tabs.some((t) => t.sha === p.sha)) closeTab(p.sha);
      try {
        await api.removePaper(p.sha);
        localStorage.removeItem(`galpi:marks:${p.sha}`);
        done++;
      } catch (e) {
        setLibMessage(errText(e), true);
      }
    }
    if (done) setLibMessage(ps.length === 1 ? `‘${ps[0].title || "제목 없는 논문"}’을 라이브러리에서 뺐어요.` : `${done}편을 라이브러리에서 뺐어요.`);
    refreshLibrary();
  };

  const folderName = (id: number | null) => (id === null ? null : folders.find((f) => f.id === id)?.name ?? null);

  const movePapers = async (shas: string[], folder: number | null) => {
    try {
      await api.movePapers(shas, folder);
      const where = folderName(folder);
      setLibMessage(`${shas.length === 1 ? "논문을" : `${shas.length}편을`} ${where ? `‘${where}’ 폴더로 옮겼어요.` : "폴더 밖으로 꺼냈어요."}`);
    } catch (e) {
      setLibMessage(errText(e), true);
    }
    refreshLibrary();
  };

  const createFolder = async (name: string, parent: number | null) => {
    try {
      await api.createFolder(name, parent);
      await refreshLibrary();
      return null;
    } catch (e) {
      return errText(e);
    }
  };

  const updateFolder = async (id: number, patch: { name?: string; parent?: number | null }) => {
    try {
      await api.updateFolder(id, patch);
      if ("parent" in patch) {
        const where = folderName(patch.parent ?? null);
        setLibMessage(`‘${folderName(id)}’ 폴더를 ${where ? `‘${where}’ 안으로` : "맨 위로"} 옮겼어요.`);
      }
      await refreshLibrary();
      return null;
    } catch (e) {
      if ("parent" in patch) setLibMessage(errText(e), true);
      return errText(e);
    }
  };

  const deleteFolder = async (f: Folder) => {
    try {
      await api.deleteFolder(f.id);
      // showing the deleted folder, or one inside it: go to where its contents went
      if (typeof libView === "number") {
        let at: number | null = libView;
        while (at !== null && at !== f.id) at = folders.find((x) => x.id === at)?.parent ?? null;
        if (at === f.id) setLibView(f.parent ?? "all");
      }
      setLibMessage(`‘${f.name}’ 폴더를 지웠어요. 안에 있던 논문은 그대로 있어요.`);
    } catch (e) {
      setLibMessage(errText(e), true);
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
      setLibMessage(errText(e), true);
    }
    refreshLibrary();
  };

  const reveal = async (p: LibraryPaper) => {
    if (!isTauri()) return;
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(p.path).catch((e) => setLibMessage(String(e), true));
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
      onLogout={logout}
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
      {connected && auth && !auth.loggedIn && !welcome && (
        <div className="notice">
          <h2>{auth.reason === "missing_cli" || auth.reason === "npm_only" ? "Claude Code가 필요해요" : "Claude 계정으로 로그인해 주세요"}</h2>
          <SignInPanel auth={auth} onRefresh={refreshAuth} compact />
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
        onLibrary={() => goHome("library")}
        onFeed={() => goHome("feed")}
        home={home}
        feedCount={feedCount}
        streak={today ? { count: today.streak.count, met: today.streak.todayMet } : null}
        onStreak={() => refreshToday().then(() => setRecordOpen(true))}
        onHelp={() => setHelpOpen(true)}
      />
      {current ? (
        <PaperView
          key={current.sha + ":" + (current.reading ?? "")}
          opened={current}
          loggedIn={loggedIn}
          onAuthProblem={refreshAuth}
          footer={footer}
          onOpenPaper={openPaper}
          session={sessions[current.sha] ?? null}
          onEndSession={() =>
            setSessions((s) => {
              const n = { ...s };
              delete n[current.sha];
              return n;
            })
          }
          onReadEvents={onReadEvents}
          onShowBookmarks={() => {
            setLibView("bookmarks");
            goHome("library");
          }}
        />
      ) : home === "feed" ? (
        <div className="body">
          <Feed footer={connected ? footer : null} onOpenPaper={openPaper} onCount={setFeedCount} />
        </div>
      ) : (
        <div className="body">
          <Library
            papers={library}
            folders={folders}
            view={libView}
            onView={setLibView}
            openShas={tabs.map((t) => t.sha)}
            busy={busy}
            message={libMessage}
            notices={notices}
            footer={connected ? footer : null}
            canAdd={connected}
            dragging={dragging}
            onAdd={addDialog}
            onImportFolder={importFolderDialog}
            onOpen={(p) => openPath(p.path).then(() => refreshLibrary())}
            onRemove={removePapers}
            onRelocate={relocate}
            onReveal={reveal}
            onMovePapers={movePapers}
            onCreateFolder={createFolder}
            onUpdateFolder={updateFolder}
            onDeleteFolder={deleteFolder}
            onSkim={skimPaper}
            top={
              today && connected && (library?.length ?? 0) > 0 ? (
                <TodayPanel
                  summary={today}
                  onStart={startPick}
                  onReroll={async () => {
                    await api.rerollPick().catch(() => {});
                    refreshToday();
                  }}
                  onGoal={setGoal}
                  onReviews={() => setReviewOpen(true)}
                  onRecord={() => refreshToday().then(() => setRecordOpen(true))}
                  onRecapSeen={async () => {
                    await api.recapSeen().catch(() => {});
                    refreshToday();
                  }}
                />
              ) : null
            }
          />
        </div>
      )}
      {recordOpen && today && (
        <RecordDialog
          summary={today}
          onClose={() => {
            setRecordOpen(false);
            if (today.showRecap) api.recapSeen().then(refreshToday).catch(() => {});
          }}
        />
      )}
      {reviewOpen && (
        <ReviewDialog
          onClose={() => {
            setReviewOpen(false);
            refreshToday();
          }}
          onDone={() => {}}
          onOpen={(sha, sid) => {
            setReviewOpen(false);
            openAt(sha, sid);
          }}
        />
      )}
      {cheer && <Celebrate text={cheer} onDone={() => setCheer(null)} />}
      {welcome && (
        <Welcome
          auth={auth}
          onRefresh={refreshAuth}
          onAddPdf={addDialog}
          onDone={(withTour) => {
            localStorage.setItem("galpi:welcomed", "1");
            setToursAuto(withTour);
            setWelcome(false);
          }}
        />
      )}
      {tourOffer && !welcome && !tour && screen === "library" && (
        <div className="tour-offer" role="status">
          <span>
            새로 생긴 둘러보기로 갈피의 기능을 1분 안에 볼 수 있어요. 도움말은 <Key>F1</Key>을 누르면 열려요.
          </span>
          <button
            type="button"
            className="primary"
            onClick={() => {
              localStorage.removeItem("galpi:tour-offer");
              setTourOffer(false);
              setToursAuto(true);
              setTour("library");
            }}
          >
            둘러보기
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => {
              localStorage.removeItem("galpi:tour-offer");
              setTourOffer(false);
            }}
          >
            닫기
          </button>
        </div>
      )}
      {tour && <Tour key={tour} name={tour} onClose={() => setTour(null)} />}
      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} onTour={(t) => setTimeout(() => setTour(t), 150)} readerOpen={!!active} />}
    </div>
  );
}
