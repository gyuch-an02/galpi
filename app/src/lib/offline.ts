// What the phone keeps so it can read while the PC is off: the library as last seen, each paper it
// opened (map, analysis, reading place) and that paper's PDF. Reading places made offline wait in a
// queue and go to the PC when it answers again.
import { api, isPhone } from "../engine";
import type { CitationMarker, RefEntry, LibraryPaper, Folder, OpenedPaper, PaperObjects, TodaySummary } from "../types";

const DB = "galpi-phone";
const STORE = "kv";
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((ok, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  }));
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((ok, fail) => {
    const req = run(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
}

export const kv = {
  get: <T>(key: string) => tx<T | undefined>("readonly", (s) => s.get(key) as IDBRequest<T | undefined>).catch(() => undefined),
  set: (key: string, value: unknown) => tx("readwrite", (s) => s.put(value, key)).catch(() => undefined),
  del: (key: string) => tx("readwrite", (s) => s.delete(key)).catch(() => undefined),
  keys: () => tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys()).catch(() => [] as IDBValidKey[]),
};

// ---- the library and today, as last seen -------------------------------------------------
export type LibrarySnapshot = { papers: LibraryPaper[]; folders: Folder[]; at: number };
export const saveLibrary = (papers: LibraryPaper[], folders: Folder[]) => kv.set("lib", { papers, folders, at: Date.now() });
export const loadLibrary = () => kv.get<LibrarySnapshot>("lib");
export const saveToday = (t: TodaySummary) => kv.set("today", t);
export const loadToday = () => kv.get<TodaySummary>("today");

// ---- papers kept for reading offline -------------------------------------------------------
export const savePaper = (p: OpenedPaper) => kv.set(`paper:${p.sha}`, p);
export const loadPaper = (sha: string) => kv.get<OpenedPaper>(`paper:${sha}`);

/** Which papers the phone can open without the PC. */
export async function keptShas(): Promise<Set<string>> {
  const keys = await kv.keys();
  const pdf = new Set(keys.map(String).filter((k) => k.startsWith("pdf:")).map((k) => k.slice(4)));
  return new Set(
    keys
      .map(String)
      .filter((k) => k.startsWith("paper:") && pdf.has(k.slice(6)))
      .map((k) => k.slice(6)),
  );
}

/** The PDF's bytes: from the phone if kept, else from the PC (and kept from then on). */
export async function pdfBytes(sha: string): Promise<Uint8Array> {
  const kept = await kv.get<ArrayBuffer>(`pdf:${sha}`);
  if (kept) return new Uint8Array(kept);
  const res = await fetch(await api.fileUrl(sha));
  if (!res.ok) throw new Error(`PDF를 받지 못했어요 (${res.status})`);
  const buf = await res.arrayBuffer();
  await kv.set(`pdf:${sha}`, buf);
  return new Uint8Array(buf);
}

/** Where the figures, tables and equations are; the phone keeps this too, for reading without the PC. */
export async function paperObjects(sha: string): Promise<PaperObjects> {
  try {
    const r = await api.paperFigures(sha);
    const objs = { figures: r.figures ?? [], tables: r.tables ?? [], equations: r.equations ?? [], math: r.math ?? {} };
    if (isPhone()) kv.set(`objs:${sha}`, objs);
    return objs;
  } catch (e) {
    const kept = isPhone() ? await kv.get<PaperObjects>(`objs:${sha}`) : undefined;
    if (kept) return kept;
    throw e;
  }
}

/** The reference list and where the text cites it, kept on the phone with the paper. */
export async function paperCitations(sha: string): Promise<{ refs: RefEntry[]; markers: CitationMarker[] }> {
  try {
    const r = await api.citations(sha);
    if (isPhone()) kv.set(`cites:${sha}`, r);
    return r;
  } catch (e) {
    const kept = isPhone() ? await kv.get<{ refs: RefEntry[]; markers: CitationMarker[] }>(`cites:${sha}`) : undefined;
    if (kept) return kept;
    throw e;
  }
}

/** How much the kept papers take on the phone, in bytes. */
export async function keptSize(): Promise<number> {
  let n = 0;
  for (const k of (await kv.keys()).map(String)) {
    if (!k.startsWith("pdf:")) continue;
    const b = await kv.get<ArrayBuffer>(k);
    n += b?.byteLength ?? 0;
  }
  return n;
}

export async function forgetKept(): Promise<void> {
  for (const k of (await kv.keys()).map(String)) if (/^(pdf|paper|objs|tr|cites):/.test(k)) await kv.del(k);
}

// ---- reading places made while the PC was away -----------------------------------------------
type Pending = Record<string, { sid: string; at: number }>;

/** Keep the reading place on the phone; it goes to the PC on the next flush. */
export async function queueReading(sha: string, sid: string) {
  const q = (await kv.get<Pending>("queue")) ?? {};
  q[sha] = { sid, at: Date.now() };
  await kv.set("queue", q);
  const p = await loadPaper(sha);
  if (p) await savePaper({ ...p, reading: sid });
}

let flushing = false;
/** Send what waited. Returns how many places went to the PC. */
export async function flushQueue(): Promise<number> {
  if (!isPhone() || flushing) return 0;
  flushing = true;
  try {
    const q = (await kv.get<Pending>("queue")) ?? {};
    let sent = 0;
    for (const [sha, { sid }] of Object.entries(q)) {
      try {
        await api.reading(sha, sid);
        delete q[sha];
        sent++;
      } catch (e) {
        // the PC is still away: keep the rest for later; a paper the PC no longer has: drop it
        if ((e as { kind?: string }).kind === "offline") break;
        delete q[sha];
      }
    }
    await kv.set("queue", q);
    return sent;
  } finally {
    flushing = false;
  }
}
