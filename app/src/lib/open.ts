// Open a web page in the user's browser (the app window never navigates away).
import { isTauri } from "../engine";

export async function openExternal(url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  if (isTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}

export const scholarSearch = (q: string) => `https://scholar.google.com/scholar?q=${encodeURIComponent(q.slice(0, 240))}`;
