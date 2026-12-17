// Talks to the local Galpi engine (a Python program the app starts on 127.0.0.1).
import type { Analysis, AuthStatus, CitationMarker, FeedView, FigureInfo, Folder, Goal, Quiz, ReadEvents, ReviewItem, TodayPick, TodaySummary, LibraryPaper, OpenedPaper, RecentPaper, RefEntry, ResolvedRef, Scope, WholeTranslation, FigureBox, FigureExplain, SectionExplain } from "./types";

export interface EngineInfo {
  port: number;
  token: string;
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
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    for (let i = 0; i < 200; i++) {
      const info = await invoke<EngineInfo | null>("engine_info");
      if (info) return info;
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
  return { port, token };
}

let infoPromise: Promise<EngineInfo> | null = null;
export const connect = () => (infoPromise ??= engineInfo());

/** The engine went away (the app starts it again): forget its address so the next call asks anew. */
function reconnect() {
  infoPromise = null;
}

const LOST = "갈피 엔진과 연결이 끊겼어요. 엔진을 다시 시작했으니 한 번 더 시도해 주세요.";

async function send(method: string, path: string, body?: unknown, retry = true): Promise<Response> {
  const { port, token } = await connect();
  try {
    return await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Galpi-Token": token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    // connection refused or dropped: the engine stopped
    reconnect();
    if (retry && method === "GET") return send(method, path, body, false);
    throw new EngineError(LOST, "engine");
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new EngineError(data.error || `요청이 실패했어요 (${res.status})`, data.kind || "error");
  return data as T;
}

export const api = {
  authStatus: () => call<AuthStatus>("GET", "/auth/status"),
  debugLog: () => call<{ log: string }>("GET", "/debug/log"),
  login: (console = false) => call<{ state: string; url?: string | null }>("POST", "/auth/login", { console }),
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
    const { port, token } = await connect();
    return (pid: string, file: string) => `http://127.0.0.1:${port}/feed/${encodeURIComponent(pid)}/figures/${file}?token=${encodeURIComponent(token)}`;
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
  analyze: (sha: string, force = false) => call<Analysis>("POST", `/papers/${sha}/analyze`, { force }),
  reading: (sha: string, sid: string, heartbeat = false) => call<ReadEvents>("PUT", `/papers/${sha}/reading`, { sid, heartbeat }),
  today: () => call<TodaySummary>("GET", "/today"),
  setGoal: (g: Goal) => call<Goal>("PUT", "/today/goal", g),
  rerollPick: () => call<{ pick: TodayPick | null }>("POST", "/today/pick", {}),
  recapSeen: () => call("POST", "/today/recap-seen", {}),
  reviews: () => call<{ items: ReviewItem[] }>("GET", "/reviews"),
  reviewAnswer: (sha: string, qi: number, grade: "good" | "hard" | "again") => call<{ due: string; done: boolean }>("POST", "/reviews/answer", { sha, qi, grade }),
  quiz: (sha: string, sec: string) => call<Quiz>("POST", `/papers/${sha}/quiz`, { sec }),
  quizAnswer: (sha: string, sec: string, correct: boolean) => call<{ goalJustMet: boolean }>("POST", `/papers/${sha}/quiz/answer`, { sec, correct }),
  skim: (sha: string, done: boolean) => call<{ goalJustMet: boolean }>("POST", `/papers/${sha}/skim`, { done }),
  clearChat: (sha: string) => call("DELETE", `/papers/${sha}/chat`),
  explain: (sha: string, ids: string[]) => call<{ ids: string[]; text: string }>("POST", `/papers/${sha}/explain`, { ids }),
  define: (sha: string, term: string, id: string) => call<{ text: string }>("POST", `/papers/${sha}/define`, { term, id }),
  translate: (sha: string, ids: string[]) => call<{ items: { id: string; ko: string }[] }>("POST", `/papers/${sha}/translate`, { ids }),
  explainSection: (sha: string, sid: string) => call<SectionExplain>("POST", `/papers/${sha}/sections/${encodeURIComponent(sid)}/explain`, {}),
  paperFigures: (sha: string) => call<{ figures: FigureBox[] }>("GET", `/papers/${sha}/figures`),
  explainFigure: (sha: string, n: string) => call<FigureExplain>("POST", `/papers/${sha}/figures/${encodeURIComponent(n)}/explain`, {}),
  translations: (sha: string) => call<WholeTranslation>("GET", `/papers/${sha}/translate-all`),
  translateAll: (sha: string) => call<WholeTranslation>("POST", `/papers/${sha}/translate-all`, {}),
  async fileUrl(sha: string) {
    const { port, token } = await connect();
    return `http://127.0.0.1:${port}/papers/${sha}/file?token=${encodeURIComponent(token)}`;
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
