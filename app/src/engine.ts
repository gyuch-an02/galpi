// Talks to the Galpi engine: on the PC, the Python program the app starts on 127.0.0.1;
// on the phone, the same engine on the paired PC, reached over Tailscale with the phone's own token.
import type { Analysis, AuthStatus, CitationMarker, FeedView, FigureInfo, Folder, Goal, Quiz, ReadEvents, ReviewItem, TodayPick, TodaySummary, LibraryPaper, OpenedPaper, RecentPaper, RefEntry, ResolvedRef, Scope, WholeTranslation, FigureExplain, SectionExplain, RemoteStatus, PaperObjects, EquationExplain, Related, Note, ObjectKind, Bookmark, FinishQuiz, FinishState, GuideData } from "./types";

export interface EngineInfo {
  /** e.g. http://127.0.0.1:47813, or the PC's Tailscale address on the phone */
  base: string;
  token: string;
}

/** The Android app (or a browser at ?phone for development): Galpi on the phone, talking to the PC. */
export const isPhone = () =>
  typeof navigator !== "undefined" && (/Android/i.test(navigator.userAgent) || new URLSearchParams(location.search).has("phone"));

/** The PC this phone is paired with. */
export type PcLink = { host: string; port: number; token: string; pc: string; id: string };
const PC_KEY = "galpi:pc";
export function loadPc(): PcLink | null {
  try {
    const v = JSON.parse(localStorage.getItem(PC_KEY) || "null");
    return v && v.host && v.token ? v : null;
  } catch {
    return null;
  }
}
export function forgetPc() {
  localStorage.removeItem(PC_KEY);
  infoPromise = null;
}

/** Pair with a PC by the one-time code that its Galpi shows, and keep the token it gives. */
export async function pairWith(host: string, port: number, code: string, name: string): Promise<PcLink> {
  let res: Response;
  try {
    res = await fetch(`http://${host}:${port}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new EngineError("PC에 닿지 않아요. 폰과 PC 모두 Tailscale이 켜져 있는지, PC에서 갈피가 실행 중인지 확인해 주세요.", "offline");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new EngineError(data.error || `연결하지 못했어요 (${res.status})`, data.kind || "pair");
  const pc: PcLink = { host, port, token: data.token, pc: data.pc || "PC", id: data.id };
  localStorage.setItem(PC_KEY, JSON.stringify(pc));
  infoPromise = null;
  return pc;
}

export class EngineError extends Error {
  kind: string;
  constructor(message: string, kind = "error") {
    super(message);
    this.kind = kind;
  }
}

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function engineInfo(): Promise<EngineInfo> {
  if (isPhone()) {
    const pc = loadPc();
    if (!pc) throw new EngineError("PC와 아직 연결하지 않았어요.", "unpaired");
    return { base: `http://${pc.host}:${pc.port}`, token: pc.token };
  }
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    for (let i = 0; i < 200; i++) {
      const info = await invoke<{ port: number; token: string } | null>("engine_info");
      if (info) return { base: `http://127.0.0.1:${info.port}`, token: info.token };
      const err = await invoke<string | null>("engine_error");
      if (err) throw new EngineError(err, "engine");
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new EngineError("엔진이 시작되지 않았어요.", "engine");
  }
  // in a plain browser (development): ?engine=PORT&token=TOKEN
  const q = new URLSearchParams(location.search);
  const port = Number(q.get("engine") || import.meta.env.VITE_ENGINE_PORT);
  const token = q.get("token") || import.meta.env.VITE_ENGINE_TOKEN || "";
  if (!port) throw new EngineError("엔진 주소가 없어요.", "engine");
  return { base: `http://127.0.0.1:${port}`, token };
}

let infoPromise: Promise<EngineInfo> | null = null;
export const connect = () => (infoPromise ??= engineInfo());

/** The engine went away (the app starts it again): forget its address so the next call asks anew. */
function reconnect() {
  infoPromise = null;
}

const LOST = "갈피 엔진과 연결이 끊겼어요. 엔진을 다시 시작했으니 한 번 더 시도해 주세요.";
export const OFFLINE = "PC에 닿지 않아요. PC에서 갈피가 켜져 있고, 폰과 PC 모두 Tailscale이 켜져 있는지 확인해 주세요.";

/** Lets the phone app hear when the PC stops or starts answering. */
type LinkListener = (online: boolean) => void;
const linkListeners = new Set<LinkListener>();
export function onLink(f: LinkListener) {
  linkListeners.add(f);
  return () => linkListeners.delete(f);
}
const tellLink = (online: boolean) => linkListeners.forEach((f) => f(online));

async function send(method: string, path: string, body?: unknown, retry = true): Promise<Response> {
  const { base, token } = await connect();
  const phone = isPhone();
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Galpi-Token": token },
      body: body === undefined ? undefined : JSON.stringify(body),
      // over the network a reading can hang: give up on it, but let Claude's work take its time
      signal: phone && method === "GET" ? AbortSignal.timeout(15000) : undefined,
    });
    if (phone) tellLink(true);
    return res;
  } catch {
    if (phone) {
      tellLink(false);
      throw new EngineError(OFFLINE, "offline");
    }
    // connection refused or dropped: the engine stopped
    reconnect();
    if (retry && method === "GET") return send(method, path, body, false);
    throw new EngineError(LOST, "engine");
  }
}

/** The PC cut this phone off (or forgot it): the phone app goes back to pairing. */
const unpairedListeners = new Set<() => void>();
export function onUnpaired(f: () => void) {
  unpairedListeners.add(f);
  return () => unpairedListeners.delete(f);
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.kind === "unpaired") unpairedListeners.forEach((f) => f());
    throw new EngineError(data.error || `요청이 실패했어요 (${res.status})`, data.kind || "error");
  }
  return data as T;
}

export const api = {
  authStatus: () => call<AuthStatus>("GET", "/auth/status"),
  debugLog: () => call<{ log: string }>("GET", "/debug/log"),
  login: (console = false) => call<{ state: string; console?: boolean }>("POST", "/auth/login", { console }),
  cancelLogin: () => call<{ state: string }>("POST", "/auth/login/cancel"),
  logout: () => call<{ loggedOut: boolean }>("POST", "/auth/logout"),
  recent: () => call<{ papers: RecentPaper[] }>("GET", "/papers/recent"),
  library: () => call<{ papers: LibraryPaper[] }>("GET", "/library"),
  addPapers: (paths: string[], folder: number | null = null) =>
    call<{ added: string[]; failed: { path: string; error: string }[]; folders: number }>("POST", "/library/add", { paths, folder }),
  movePapers: (shas: string[], folder: number | null) => call("POST", "/library/move", { shas, folder }),
  folders: () => call<{ folders: Folder[] }>("GET", "/folders"),
  citations: (sha: string) => call<{ refs: RefEntry[]; markers: CitationMarker[] }>("GET", `/papers/${sha}/citations`),
  refs: (sha: string, ns: number[]) => call<{ refs: ResolvedRef[] }>("POST", `/papers/${sha}/refs`, { ns }),
  addRef: (sha: string, n: number) => call<{ sha: string; path: string; already: boolean }>("POST", `/papers/${sha}/refs/${n}/add`, {}),
  citeExplain: (sha: string, ns: number[], sid: string | null) => call<{ ns: number[]; text: string }>("POST", `/papers/${sha}/cite-explain`, { ns, sid }),
  feed: () => call<FeedView>("GET", "/feed"),
  feedBuild: (force = false) => call<FeedView & { started: boolean }>("POST", "/feed/build", { force }),
  feedFigures: (pid: string) => call<{ figures: FigureInfo[] }>("POST", `/feed/${pid}/figures`, {}),
  async figureBase() {
    const { base, token } = await connect();
    return (pid: string, file: string) => `${base}/feed/${encodeURIComponent(pid)}/figures/${file}?token=${encodeURIComponent(token)}`;
  },
  feedKeywords: (keywords: string[]) => call<{ keywords: string[] }>("PUT", "/feed/keywords", { keywords }),
  feedAction: (pid: string, action: "later" | "dismiss" | "undo" | "add") =>
    call<{ ok?: boolean; sha?: string; path?: string; already?: boolean; folder?: number | null }>("POST", `/feed/${pid}`, { action }),
  s2Key: () => call<{ set: boolean }>("GET", "/settings/s2key"),
  setS2Key: (key: string | null) => call<{ set: boolean }>("PUT", "/settings/s2key", { key }),
  createFolder: (name: string, parent: number | null) => call<{ id: number }>("POST", "/folders", { name, parent }),
  updateFolder: (id: number, patch: { name?: string; parent?: number | null }) => call("PATCH", `/folders/${id}`, patch),
  deleteFolder: (id: number) => call("DELETE", `/folders/${id}`),
  removePaper: (sha: string) => call("DELETE", `/library/${sha}`),
  relocate: (sha: string, path: string) => call("PUT", `/library/${sha}/path`, { path }),
  open: (path: string) => call<OpenedPaper>("POST", "/papers/open", { path }),
  /** the phone opens a paper of the library by its hash */
  openSha: (sha: string) => call<OpenedPaper>("POST", `/papers/${sha}/open`, {}),
  health: () => call<{ ok: boolean; api?: number }>("GET", "/health"),
  analyze: (sha: string, force = false) => call<Analysis>("POST", `/papers/${sha}/analyze`, { force }),
  reading: (sha: string, sid: string, heartbeat = false) => call<ReadEvents>("PUT", `/papers/${sha}/reading`, { sid, heartbeat }),
  today: () => call<TodaySummary>("GET", "/today"),
  setGoal: (g: Goal) => call<Goal>("PUT", "/today/goal", g),
  rerollPick: () => call<{ pick: TodayPick | null }>("POST", "/today/pick", {}),
  recapSeen: () => call("POST", "/today/recap-seen", {}),
  reviews: () => call<{ items: ReviewItem[] }>("GET", "/reviews"),
  reviewAnswer: (sha: string, qi: number, grade: "good" | "hard" | "again") => call<{ due: string; done: boolean }>("POST", "/reviews/answer", { sha, qi, grade }),
  quiz: (sha: string, sec: string) => call<Quiz>("POST", `/papers/${sha}/quiz`, { sec }),
  guide: (sha: string) => call<GuideData>("POST", `/papers/${sha}/guide`, {}),
  recap: (sha: string, sid: string) => call<{ story: string; next: string }>("POST", `/papers/${sha}/recap`, { sid }),
  finishState: (sha: string) => call<FinishState>("GET", `/papers/${sha}/finish`),
  finishQuiz: (sha: string) => call<FinishQuiz>("POST", `/papers/${sha}/finish/quiz`, {}),
  finishAnswer: (sha: string, picks: Record<number, number>) => call<FinishQuiz>("POST", `/papers/${sha}/finish/answer`, { picks }),
  finishBookmark: (sha: string, memo: string) => call<Bookmark>("POST", `/papers/${sha}/finish/bookmark`, { memo }),
  bookmarks: () => call<{ items: Bookmark[] }>("GET", "/bookmarks"),
  quizAnswer: (sha: string, sec: string, correct: boolean) => call<{ goalJustMet: boolean }>("POST", `/papers/${sha}/quiz/answer`, { sec, correct }),
  skim: (sha: string, done: boolean) => call<{ goalJustMet: boolean }>("POST", `/papers/${sha}/skim`, { done }),
  clearChat: (sha: string) => call("DELETE", `/papers/${sha}/chat`),
  explain: (sha: string, ids: string[]) => call<{ ids: string[]; text: string }>("POST", `/papers/${sha}/explain`, { ids }),
  define: (sha: string, term: string, id: string) => call<{ text: string }>("POST", `/papers/${sha}/define`, { term, id }),
  translate: (sha: string, ids: string[]) => call<{ items: { id: string; ko: string }[] }>("POST", `/papers/${sha}/translate`, { ids }),
  remote: () => call<RemoteStatus>("GET", "/remote"),
  setRemote: (enabled: boolean) => call<RemoteStatus>("PUT", "/remote", { enabled }),
  remoteCode: () => call<RemoteStatus>("POST", "/remote/code", {}),
  revokeDevice: (id: string) => call<RemoteStatus>("DELETE", `/remote/devices/${encodeURIComponent(id)}`),
  explainSection: (sha: string, sid: string) => call<SectionExplain>("POST", `/papers/${sha}/sections/${encodeURIComponent(sid)}/explain`, {}),
  paperFigures: (sha: string) => call<PaperObjects>("GET", `/papers/${sha}/figures`),
  explainFigure: (sha: string, n: string) => call<FigureExplain>("POST", `/papers/${sha}/figures/${encodeURIComponent(n)}/explain`, {}),
  explainTable: (sha: string, n: string) => call<FigureExplain>("POST", `/papers/${sha}/tables/${encodeURIComponent(n)}/explain`, {}),
  explainEquation: (sha: string, n: string) => call<EquationExplain>("POST", `/papers/${sha}/equations/${encodeURIComponent(n)}/explain`, {}),
  notes: (sha: string) => call<Note[]>("GET", `/papers/${sha}/notes`),
  saveNotes: (sha: string, notes: Note[]) => call<{ saved: number }>("PUT", `/papers/${sha}/notes`, { notes }),
  noteAsk: (sha: string, ids: string[], base: string, thread: { q: string; a?: string }[], question: string) =>
    call<{ text: string; cites: string[] }>("POST", `/papers/${sha}/notes/ask`, { ids, base, thread, question }),
  objectAsk: (sha: string, kind: ObjectKind, n: string, thread: { q: string; a?: string }[], question: string) =>
    call<{ text: string; cites: string[] }>("POST", `/papers/${sha}/objects/${kind}/${encodeURIComponent(n)}/ask`, { thread, question }),
  related: (sha: string, refresh = false) => call<Related>("GET", `/papers/${sha}/related${refresh ? "?refresh=1" : ""}`),
  addRelated: (sha: string, paperId: string) => call<{ sha: string; path: string; already: boolean }>("POST", `/papers/${sha}/related/add`, { paperId }),
  translations: (sha: string) => call<WholeTranslation>("GET", `/papers/${sha}/translate-all`),
  translateAll: (sha: string) => call<WholeTranslation>("POST", `/papers/${sha}/translate-all`, {}),
  async fileUrl(sha: string) {
    const { base, token } = await connect();
    return `${base}/papers/${sha}/file?token=${encodeURIComponent(token)}`;
  },
};

export type ChatEvent =
  | { type: "delta"; text: string }
  | { type: "done"; id: number; text: string; cites: string[]; followups: string[] }
  | { type: "error"; kind: string; message: string };

export async function* chat(sha: string, question: string, scope: Scope | undefined, model: string): AsyncGenerator<ChatEvent> {
  let res: Response;
  try {
    res = await send("POST", `/papers/${sha}/chat`, { question, scope, model });
  } catch (e) {
    yield { type: "error", kind: "engine", message: (e as Error).message };
    return;
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    yield { type: "error", kind: data.kind || "error", message: data.error || "대화를 시작하지 못했어요." };
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (chunk.startsWith("data: ")) {
          const ev = JSON.parse(chunk.slice(6)) as ChatEvent;
          if (ev.type === "done" || ev.type === "error") finished = true;
          yield ev;
        }
      }
    }
  } catch {
    reconnect();
  }
  if (!finished) yield { type: "error", kind: "engine", message: LOST };
}

export { isTauri };
