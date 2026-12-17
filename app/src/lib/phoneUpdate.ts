// The phone app does not update itself: it asks GitHub for the newest release now and then and,
// when that release carries a newer Galpi.apk, offers to download it.
import { isTauri } from "../engine";

const LATEST = "https://api.github.com/repos/gyuch-an02/galpi/releases/latest";
const SEEN = "galpi:phone-update"; // {at, version}: the last answer, so GitHub is asked twice a day at most
const SKIP = "galpi:phone-update-skip"; // the version the reader said "나중에" to
const EVERY = 12 * 60 * 60 * 1000;

export async function appVersion(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    return await getVersion();
  } catch {
    return null;
  }
}

function newer(a: string, b: string) {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

let asking: Promise<string | null> | null = null;

function latestApk(force: boolean): Promise<string | null> {
  // one question at a time: the start check and a tap on "업데이트 확인" share it
  if (!asking) asking = askGitHub(force).finally(() => (asking = null));
  return asking;
}

async function askGitHub(force: boolean): Promise<string | null> {
  try {
    const seen = JSON.parse(localStorage.getItem(SEEN) || "null") as { at: number; version: string | null } | null;
    if (!force && seen && Date.now() - seen.at < EVERY) return seen.version;
  } catch {
    /* ask again */
  }
  const r = await fetch(LATEST, { headers: { Accept: "application/vnd.github+json" } });
  if (!r.ok) return null;
  const j = (await r.json()) as { tag_name?: string; assets?: { name: string }[] };
  const has = (j.assets ?? []).some((a) => a.name === "Galpi.apk");
  const version = has && j.tag_name ? j.tag_name.replace(/^v/, "") : null;
  localStorage.setItem(SEEN, JSON.stringify({ at: Date.now(), version }));
  return version;
}

// The newer version on offer, or null. With `force` it asks GitHub now and ignores "나중에".
export async function checkUpdate(force = false): Promise<string | null> {
  const current = await appVersion();
  if (!current) return null;
  try {
    const latest = await latestApk(force);
    if (!latest || !newer(latest, current)) return null;
    if (!force && localStorage.getItem(SKIP) === latest) return null;
    return latest;
  } catch {
    return null;
  }
}

export const skipUpdate = (version: string) => localStorage.setItem(SKIP, version);
