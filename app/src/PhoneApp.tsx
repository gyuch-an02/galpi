// Galpi on the phone: the paired PC's library, feed and reader. Claude's work happens on the PC; the
// phone keeps each paper it opens, so those can be read while the PC is away.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, forgetPc, isTauri, loadPc, onLink, onUnpaired, OFFLINE, pairWith, type PcLink } from "./engine";
import type { Folder, Goal, LibraryPaper, OpenedPaper, ReadEvents, Session, TodayPick, TodaySummary } from "./types";
import { Library, type LibView } from "./components/Library";
import { Feed } from "./components/Feed";
import { PaperView } from "./PaperView";
import { Celebrate, RecordDialog, ReviewDialog, TodayPanel } from "./components/Today";
import { flushQueue, forgetKept, keptShas, keptSize, loadLibrary, loadPaper, loadToday, saveLibrary, savePaper, saveToday } from "./lib/offline";
import { loadPageTone } from "./lib/pagetone";
import { appVersion, checkUpdate, skipUpdate } from "./lib/phoneUpdate";
import { openExternal } from "./lib/open";
import { APK_URL } from "./components/PhoneLink";
import { Icon, Wordmark } from "./ui";
import { GuideToggles } from "./components/Guide";


type Theme = "system" | "light" | "dark";
function useTheme(): [Theme, (t: Theme) => void] {
  const [pref, setPref] = useState<Theme>(() => (localStorage.getItem("galpi:theme") as Theme) || "system");
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => (document.documentElement.dataset.theme = pref === "dark" || (pref === "system" && mq.matches) ? "dark" : "light");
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

/** What the phone calls itself on the PC's list: its model, as the browser reports it. */
function deviceName(): string {
  const m = navigator.userAgent.match(/Android [\d.]+; ([^;)]+?)(?: Build|\))/);
  const model = m?.[1]?.trim();
  return model && model !== "K" ? model : "안드로이드 폰";
}

/** The QR code that the PC shows: galpi://pair?h=ADDRESS&p=PORT&c=CODE&n=PC */
function readPairLink(text: string): { host: string; port: number; code: string } | null {
  const q = text.trim().split("?")[1];
  if (!text.trim().startsWith("galpi://pair") || !q) return null;
  const p = new URLSearchParams(q);
  const host = p.get("h");
  const code = p.get("c");
  const port = Number(p.get("p") || 47900);
  return host && code ? { host, port, code } : null;
}

async function scanQr(): Promise<string | null> {
  const bs = await import("@tauri-apps/plugin-barcode-scanner");
  let perm = await bs.checkPermissions();
  if (perm !== "granted") perm = await bs.requestPermissions();
  if (perm !== "granted") throw new Error("카메라를 쓸 수 없어요. 폰 설정에서 갈피의 카메라 권한을 켜거나, 주소와 코드를 직접 넣어 주세요.");
  const r = await bs.scan({ windowed: false, formats: [bs.Format.QRCode] });
  return r?.content ?? null;
}

function PairScreen(props: { onPaired: (pc: PcLink) => void }) {
  const [manual, setManual] = useState(!isTauri());
  const [addr, setAddr] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pair = async (host: string, port: number, c: string) => {
    setBusy(true);
    setErr("");
    try {
      props.onPaired(await pairWith(host, port, c.trim(), deviceName()));
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <main className="ph-pair">
      <Wordmark height={52} />
      <h1>PC의 갈피와 연결해요</h1>
      <ol>
        <li>PC의 갈피에서 설정을 열고 "폰에서 이 PC의 갈피 쓰기"를 켠 뒤 "폰 연결하기"를 눌러요.</li>
        <li>이 폰에 Tailscale을 깔고 PC와 같은 계정으로 로그인해요.</li>
        <li>PC 화면의 QR 코드를 찍어요.</li>
      </ol>
      {isTauri() && (
        <button
          type="button"
          className="ph-primary"
          disabled={busy}
          onClick={async () => {
            setErr("");
            try {
              const text = await scanQr();
              if (!text) return;
              const link = readPairLink(text);
              if (!link) return setErr("갈피의 연결 QR 코드가 아니에요. PC의 갈피 설정에서 띄운 코드를 찍어 주세요.");
              await pair(link.host, link.port, link.code);
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        >
          <Icon name="qr_code" size={20} />
          QR 코드 찍기
        </button>
      )}
      {manual ? (
        <form
          className="ph-manual"
          onSubmit={(e) => {
            e.preventDefault();
            const [host, port] = addr.trim().split(":");
            pair(host, Number(port || 47900), code);
          }}
        >
          <label>
            PC 주소
            <input inputMode="decimal" placeholder="100.101.102.103:47900" value={addr} onChange={(e) => setAddr(e.target.value)} autoComplete="off" />
          </label>
          <label>
            코드
            <input placeholder="PC 화면의 코드" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="off" />
          </label>
          <button type="submit" className="ph-primary" disabled={busy || !addr.trim() || !code.trim()}>
            연결하기
          </button>
        </form>
      ) : (
        <button type="button" className="ph-link" onClick={() => setManual(true)}>
          주소와 코드를 직접 넣기
        </button>
      )}
      {busy && <p role="status">PC에 연결하는 중이에요</p>}
      {err && (
        <p className="ph-error" role="alert">
          {err}
        </p>
      )}
    </main>
  );
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n > 100 * 1024 * 1024 ? 0 : 1)}MB`;

function SettingsTab(props: {
  pc: PcLink;
  online: boolean | null;
  theme: Theme;
  onTheme: (t: Theme) => void;
  onRecheck: () => void;
  onForget: () => void;
  onUpdate: (v: string) => void;
}) {
  const [size, setSize] = useState<number | null>(null);
  const [count, setCount] = useState(0);
  const [ask, setAsk] = useState(false);
  const measure = useCallback(async () => {
    setSize(await keptSize());
    setCount((await keptShas()).size);
  }, []);
  useEffect(() => {
    measure();
  }, [measure]);
  return (
    <div className="ph-settings">
      <section>
        <h2>연결한 PC</h2>
        <p>
          {props.pc.pc} ({props.pc.host}:{props.pc.port})
        </p>
        <p>{props.online === null ? "확인하는 중이에요." : props.online ? "지금 연결돼 있어요. 요약과 질문은 PC의 Claude가 처리해요." : OFFLINE}</p>
        <button type="button" className="ph-act" onClick={props.onRecheck}>
          다시 확인
        </button>
      </section>
      <section>
        <h2>화면</h2>
        <div className="seg" role="radiogroup" aria-label="화면 밝기">
          {(
            [
              ["system", "시스템"],
              ["light", "낮"],
              ["dark", "밤"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={props.theme === k} onClick={() => props.onTheme(k)}>
              {l}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h2>읽기 안내</h2>
        <GuideToggles />
      </section>
      <section>
        <h2>폰에 저장한 논문</h2>
        <p>
          한 번 연 논문은 폰에 저장돼서 PC가 꺼져 있어도 읽을 수 있어요.{" "}
          {size === null ? "" : count ? `지금 ${count}편, ${mb(size)}이에요.` : "아직 저장한 논문이 없어요."}
        </p>
        {count > 0 && (
          <button
            type="button"
            className="ph-act"
            onClick={async () => {
              await forgetKept();
              measure();
            }}
          >
            저장한 논문 지우기
          </button>
        )}
      </section>
      <AppVersion onFound={props.onUpdate} />
      <section>
        <h2>연결 끊기</h2>
        <p>이 폰에서 PC와의 연결을 지워요. 다시 쓰려면 PC에서 새 QR 코드를 띄워 연결해야 해요.</p>
        {ask ? (
          <div className="ph-row">
            <button type="button" className="ph-act danger" onClick={props.onForget}>
              연결 끊기
            </button>
            <button type="button" className="ph-act" onClick={() => setAsk(false)}>
              취소
            </button>
          </div>
        ) : (
          <button type="button" className="ph-act" onClick={() => setAsk(true)}>
            PC와 연결 끊기
          </button>
        )}
      </section>
    </div>
  );
}

function AppVersion(props: { onFound: (v: string) => void }) {
  const [version, setVersion] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    appVersion().then(setVersion);
  }, []);
  if (!version) return null;
  return (
    <section>
      <h2>앱 버전</h2>
      <p>
        이 폰의 갈피는 {version} 버전이에요. {note}
      </p>
      <button
        type="button"
        className="ph-act"
        onClick={async () => {
          setNote("확인하는 중이에요.");
          const v = await checkUpdate(true);
          if (v) {
            setNote(`새 버전(${v})이 있어요.`);
            props.onFound(v);
          } else setNote("지금이 최신 버전이에요.");
        }}
      >
        업데이트 확인
      </button>
    </section>
  );
}

export default function PhoneApp() {
  // the phone's own look (set here, not on import: the PC build loads this file too)
  useEffect(() => {
    document.documentElement.dataset.page = loadPageTone();
    document.documentElement.classList.add("phone");
  }, []);
  const [theme, setTheme] = useTheme();
  const [pc, setPc] = useState<PcLink | null>(loadPc);
  const [online, setOnline] = useState<boolean | null>(null);
  // a newer phone app on GitHub; asked at start, twice a day at most
  const [update, setUpdate] = useState<string | null>(null);
  useEffect(() => {
    checkUpdate().then(setUpdate);
  }, []);
  const [tab, setTab] = useState<"library" | "feed" | "settings">(() => (localStorage.getItem("galpi:phone-tab") as "feed") || "library");
  const [library, setLibrary] = useState<LibraryPaper[] | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [view, setView] = useState<LibView>("all");
  const [today, setToday] = useState<TodaySummary | null>(null);
  const [kept, setKept] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<OpenedPaper | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedCount, setFeedCount] = useState(0);
  const [recordOpen, setRecordOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [cheer, setCheer] = useState<string | null>(null);

  const go = (t: typeof tab) => {
    setTab(t);
    localStorage.setItem("galpi:phone-tab", t);
  };

  const refresh = useCallback(async () => {
    setKept(await keptShas());
    try {
      const [l, f] = await Promise.all([api.library(), api.folders()]);
      setLibrary(l.papers);
      setFolders(f.folders);
      saveLibrary(l.papers, f.folders);
      setOnline(true);
      const t = await api.today().catch(() => null);
      if (t) {
        setToday(t);
        saveToday(t);
      }
      const sent = await flushQueue();
      if (sent) setMessage({ text: `PC가 없는 동안 읽은 곳 ${sent}편을 PC에 맞췄어요.` });
    } catch (e) {
      if ((e as { kind?: string }).kind !== "offline") return;
      setOnline(false);
      const snap = await loadLibrary();
      if (snap) {
        setLibrary(snap.papers);
        setFolders(snap.folders);
      } else setLibrary([]);
      setToday((await loadToday()) ?? null);
    }
  }, []);

  useEffect(() => {
    if (!pc) return;
    refresh();
    const offs = [
      onLink((up) => setOnline((was) => (was === up ? was : up))),
      onUnpaired(() => {
        forgetPc();
        setPc(null);
      }),
    ];
    // coming back to the app: the PC may have woken up meanwhile
    const vis = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", vis);
    return () => {
      offs.forEach((f) => f());
      document.removeEventListener("visibilitychange", vis);
    };
  }, [pc, refresh]);

  // the PC came back: send what waited and fill in what is new
  const wasOnline = useRef<boolean | null>(null);
  useEffect(() => {
    if (online && wasOnline.current === false) refresh();
    wasOnline.current = online;
  }, [online, refresh]);

  // Android's back gesture: out of the paper, then back to the library, then out of the app
  const back = useRef<() => void>(() => {});
  back.current = () => {
    if (recordOpen) return setRecordOpen(false);
    if (reviewOpen) return setReviewOpen(false);
    if (opened) return closePaper();
    if (tab !== "library") return go("library");
    import("@tauri-apps/api/app").then((a) => a.exit(0)).catch(() => {});
  };
  useEffect(() => {
    if (!isTauri()) return;
    let un: { unregister: () => Promise<void> } | null = null;
    import("@tauri-apps/api/app")
      .then((a) => a.onBackButtonPress(() => back.current()))
      .then((l) => (un = l))
      .catch(() => {});
    return () => void un?.unregister();
  }, []);

  const openPaper = async ({ sha }: { sha: string }, at?: string) => {
    setMessage(null);
    setBusy("여는 중이에요");
    try {
      const p = await api.openSha(sha);
      const ready = at ? { ...p, reading: at } : p;
      await savePaper(ready);
      setOpened(ready);
    } catch (e) {
      const offline = (e as { kind?: string }).kind === "offline";
      const keptPaper = offline && (await keptShas()).has(sha) ? await loadPaper(sha) : null;
      if (keptPaper) setOpened(keptPaper);
      else
        setMessage({
          text: offline ? "PC가 꺼져 있어서 열 수 없어요. 한 번 연 논문은 폰에 저장돼서 PC 없이도 열려요." : (e as Error).message,
          error: true,
        });
    }
    setBusy(null);
  };
  const closePaper = () => {
    setOpened(null);
    setSession(null);
    refresh();
  };

  const onReadEvents = useCallback(async (ev: ReadEvents) => {
    if (!ev.goalJustMet && !ev.completed.length) return;
    const t = await api.today().catch(() => null);
    if (!t) return;
    setToday(t);
    if (ev.goalJustMet) setCheer(`오늘 목표를 채웠어요. ${t.streak.count}일 연속이에요.`);
  }, []);

  if (!pc) return <PairScreen onPaired={(p) => setPc(p)} />;

  if (opened) {
    return (
      <div className="app phone-app reading">
        <PaperView
          key={opened.sha}
          opened={opened}
          loggedIn={online !== false}
          onAuthProblem={() => {}}
          footer={null}
          onOpenPaper={(p) => openPaper(p)}
          session={session}
          onEndSession={() => setSession(null)}
          onReadEvents={onReadEvents}
          onBack={closePaper}
          onShowBookmarks={() => {
            setView("bookmarks");
            closePaper();
          }}
        />
        {cheer && <Celebrate text={cheer} onDone={() => setCheer(null)} />}
      </div>
    );
  }

  const status = online === false ? "PC에 닿지 않아요. 폰에 저장한 논문만 열려요." : null;

  return (
    <div className="app phone-app">
      <header className="ph-top">
        <Wordmark height={34} />
        <span className={`ph-pc ${online === false ? "off" : ""}`}>
          <span className="dot" aria-hidden="true" />
          {pc.pc}
        </span>
      </header>
      {status && (
        <p className="ph-status" role="status">
          {status}
        </p>
      )}
      {update && (
        <div className="ph-status ph-update" role="status">
          <span>새 버전({update})이 나왔어요.</span>
          <button type="button" className="ph-act primary" onClick={() => openExternal(APK_URL)}>
            새 버전 받기
          </button>
          <button
            type="button"
            className="ph-act"
            onClick={() => {
              skipUpdate(update);
              setUpdate(null);
            }}
          >
            나중에
          </button>
        </div>
      )}
      <div className="body ph-body">
        {tab === "library" ? (
          <Library
            papers={library}
            folders={folders}
            view={view}
            onView={setView}
            openShas={[]}
            busy={busy}
            message={message}
            notices={null}
            footer={null}
            canAdd={false}
            dragging={false}
            kept={kept}
            onAdd={() => {}}
            onImportFolder={() => {}}
            onOpen={(p) => (online === false && !kept.has(p.sha) ? setMessage({ text: "PC가 꺼져 있어서 열 수 없어요. 폰에 저장한 논문만 열려요.", error: true }) : openPaper(p))}
            onRemove={async (ps) => {
              for (const p of ps) await api.removePaper(p.sha).catch(() => {});
              refresh();
            }}
            onRelocate={() => setMessage({ text: "PC에서 이 논문의 파일을 찾을 수 없어요. PC의 갈피에서 파일을 다시 골라 주세요.", error: true })}
            onReveal={() => {}}
            onMovePapers={async (shas, folder) => {
              await api.movePapers(shas, folder).catch((e) => setMessage({ text: (e as Error).message, error: true }));
              refresh();
            }}
            onCreateFolder={async (name, parent) => {
              try {
                await api.createFolder(name, parent);
                refresh();
                return null;
              } catch (e) {
                return (e as Error).message;
              }
            }}
            onUpdateFolder={async (id, patch) => {
              try {
                await api.updateFolder(id, patch);
                refresh();
                return null;
              } catch (e) {
                return (e as Error).message;
              }
            }}
            onDeleteFolder={async (f) => {
              await api.deleteFolder(f.id).catch(() => {});
              refresh();
            }}
            onSkim={async (p, done) => {
              await api.skim(p.sha, done).catch(() => {});
              refresh();
            }}
            top={
              today && (library?.length ?? 0) > 0 ? (
                <TodayPanel
                  summary={today}
                  onStart={(p: TodayPick) => {
                    setSession({ sec: p.sec, first: p.first, secTitle: p.secTitle, question: p.question, minutes: p.minutes });
                    openPaper({ sha: p.sha }, p.first);
                  }}
                  onReroll={async () => {
                    await api.rerollPick().catch(() => {});
                    refresh();
                  }}
                  onGoal={async (g: Goal) => {
                    await api.setGoal(g).catch(() => {});
                    refresh();
                  }}
                  onReviews={() => setReviewOpen(true)}
                  onRecord={() => setRecordOpen(true)}
                  onRecapSeen={async () => {
                    await api.recapSeen().catch(() => {});
                    refresh();
                  }}
                />
              ) : null
            }
          />
        ) : tab === "feed" ? (
          online === false ? (
            <main className="ph-away">
              <p>피드는 PC가 켜져 있을 때 볼 수 있어요.</p>
            </main>
          ) : (
            <Feed footer={null} onOpenPaper={(p) => openPaper(p)} onCount={setFeedCount} />
          )
        ) : (
          <SettingsTab
            pc={pc}
            online={online}
            theme={theme}
            onTheme={setTheme}
            onRecheck={refresh}
            onUpdate={setUpdate}
            onForget={() => {
              forgetPc();
              setPc(null);
            }}
          />
        )}
      </div>
      <nav className="ph-tabs" aria-label="화면">
        {(
          [
            ["library", "library", "라이브러리"],
            ["feed", "news", "피드"],
            ["settings", "settings", "설정"],
          ] as const
        ).map(([k, icon, label]) => (
          <button key={k} type="button" aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>
            <span className="ic">
              <Icon name={icon} size={24} />
              {k === "feed" && feedCount > 0 && <span className="badge">{feedCount}</span>}
            </span>
            {label}
          </button>
        ))}
      </nav>
      {recordOpen && today && <RecordDialog summary={today} onClose={() => setRecordOpen(false)} />}
      {reviewOpen && (
        <ReviewDialog
          onClose={() => {
            setReviewOpen(false);
            refresh();
          }}
          onDone={() => {}}
          onOpen={(sha, sid) => {
            setReviewOpen(false);
            openPaper({ sha }, sid);
          }}
        />
      )}
      {cheer && <Celebrate text={cheer} onDone={() => setCheer(null)} />}
    </div>
  );
}
