// Open a web page in the user's browser (the app window never navigates away).
import { isTauri } from "../engine";

export async function openExternal(url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  if (isTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    try {
      await openUrl(url);
    } catch (e) {
      // never fail silently: say why the page did not open
      console.error("could not open", url, e);
      window.alert(`브라우저에서 이 주소를 열지 못했어요.\n${url}`);
    }
  } else {
    window.open(url, "_blank", "noopener");
  }
}

export const scholarSearch = (q: string) => `https://scholar.google.com/scholar?q=${encodeURIComponent(q.slice(0, 240))}`;
