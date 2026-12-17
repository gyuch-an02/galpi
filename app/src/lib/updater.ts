// Checks GitHub releases for a newer Galpi and installs it when the user agrees.
import { isTauri } from "../engine";

export interface UpdateInfo {
  version: string;
  notes: string;
  install: (onProgress?: (done: number, total: number) => void) => Promise<void>;
}

export async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (!isTauri()) return null;
  const { check } = await import("@tauri-apps/plugin-updater");
  const { relaunch } = await import("@tauri-apps/plugin-process");
  const update = await check().catch(() => null);
  if (!update) return null;
  return {
    version: update.version,
    notes: update.body ?? "",
    async install(onProgress) {
      let done = 0;
      let total = 0;
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        if (ev.event === "Progress") done += ev.data.chunkLength;
        onProgress?.(done, total);
      });
      await relaunch();
    },
  };
}
