// Reminders: Windows notifications for the day's reading and the day's feed, and the settings
// that keep Galpi running in the tray (closed window) and start it quietly at sign-in.
import { useEffect, useRef } from "react";
import { api, isTauri } from "../engine";
import type { TodaySummary } from "../types";

export interface NotifyPrefs {
  reminder: boolean; // remind to read when the day's goal is not met yet
  time: string; // "HH:MM", local time
  feed: boolean; // tell when the day's feed is ready
  background: boolean; // closing the window keeps Galpi in the tray
}

const KEY = "galpi:notify";
const DEFAULTS: NotifyPrefs = { reminder: true, time: "21:00", feed: true, background: true };

export function loadNotify(): NotifyPrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return DEFAULTS;
  }
}

export function saveNotify(p: NotifyPrefs) {
  localStorage.setItem(KEY, JSON.stringify(p));
  applyBackground(p.background);
}

export async function applyBackground(on: boolean) {
  if (!isTauri()) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("set_background", { on }).catch(() => {});
}

export async function autostartEnabled(): Promise<boolean> {
  if (!isTauri()) return false;
  const { isEnabled } = await import("@tauri-apps/plugin-autostart");
  return isEnabled().catch(() => false);
}

export async function setAutostart(on: boolean): Promise<boolean> {
  if (!isTauri()) return false;
  const m = await import("@tauri-apps/plugin-autostart");
  await (on ? m.enable() : m.disable());
  return m.isEnabled();
}

/** Whether the person is looking at Galpi right now (then a notification would only interrupt). */
export async function windowInUse(): Promise<boolean> {
  if (!isTauri()) return document.hasFocus();
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const w = getCurrentWindow();
  const [visible, focused] = await Promise.all([w.isVisible().catch(() => true), w.isFocused().catch(() => true)]);
  return visible && focused;
}

export async function notify(title: string, body: string): Promise<boolean> {
  if (!isTauri()) {
    console.info("[notify]", title, body);
    return true;
  }
  const n = await import("@tauri-apps/plugin-notification");
  let ok = await n.isPermissionGranted();
  if (!ok) ok = (await n.requestPermission()) === "granted";
  if (!ok) return false;
  n.sendNotification({ title, body });
  return true;
}

/** Once a day: mark a kind of notification as sent today; false if it already was. */
export function onceToday(kind: string): boolean {
  const k = `galpi:notified:${kind}`;
  if (localStorage.getItem(k) === dayKey()) return false;
  localStorage.setItem(k, dayKey());
  return true;
}

export function pastTime(hhmm: string): boolean {
  const [h, m] = hhmm.split(":").map(Number);
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes() >= (h || 0) * 60 + (m || 0);
}

// ---- the scheduler ------------------------------------------------------------------------------
const WEEKEND = new Set([0, 6]);

/** What the evening reminder says, from the day's state. */
export function reminderText(t: TodaySummary): { title: string; body: string } {
  const lines: string[] = [];
  const left = Math.max(0, t.goal.amount - t.value);
  if (t.goal.kind === "minutes") lines.push(`오늘 ${t.goal.amount}분 목표에서 ${Math.ceil(left)}분 남았어요.`);
  if (t.goal.kind === "skim") lines.push("논문 한 편을 훑어보면 오늘 목표를 채워요.");
  else if (t.pick && !t.pick.done) lines.push(`오늘의 한 절: ${t.pick.secTitle} (약 ${t.pick.minutes}분)`);
  if (t.reviewsDue > 0) lines.push(`다시 떠올릴 질문이 ${t.reviewsDue}개 있어요.`);
  const title = t.streak.count > 0 ? `오늘 읽으면 ${t.streak.count + 1}일 연속이에요` : "오늘 읽을 차례예요";
  return { title, body: lines.join("\n") || "오늘 목표를 아직 채우지 않았어요." };
}

/**
 * Runs while Galpi is open, its window shown or not: checks once a minute whether the evening
 * reminder or the feed notice is due. Each is sent at most once a day.
 */
export function useReminders(opts: { connected: boolean; onToday: (t: TodaySummary) => void; onFeedCount: (n: number) => void }) {
  const cb = useRef(opts);
  cb.current = opts;
  const lastFeedCheck = useRef(0);

  useEffect(() => {
    if (!opts.connected) return;
    applyBackground(loadNotify().background);
    let stop = false;
    const tick = async () => {
      const p = loadNotify();
      try {
        // the feed: asking for it starts the day's build; tell once it is ready
        if (Date.now() - lastFeedCheck.current > 9 * 60_000 || !onceTodayPeek("feed")) {
          lastFeedCheck.current = Date.now();
          const v = await api.feed();
          const fresh = v.items.filter((i) => i.state === "new");
          cb.current.onFeedCount(fresh.length);
          if (v.builtToday && v.status.state === "idle" && fresh.length > 0 && !onceTodayPeek("feed")) {
            onceToday("feed");
            // someone looking at Galpi sees the badge; a notice would only interrupt
            if (p.feed && !(await windowInUse())) {
              const top = fresh[0];
              await notify(`오늘의 논문 ${fresh.length}편이 도착했어요`, top.hook || top.title);
            }
          }
        }
        // the evening reminder
        if (p.reminder && pastTime(p.time) && !onceTodayPeek("reminder")) {
          const t = await api.today();
          cb.current.onToday(t);
          const rest = t.goal.weekends && WEEKEND.has(new Date().getDay());
          if (t.streak.todayMet || rest) onceToday("reminder");
          else if (!(await windowInUse())) {
            const { title, body } = reminderText(t);
            if (await notify(title, body)) onceToday("reminder");
          }
        }
      } catch {
        /* the engine is restarting or offline; try again next minute */
      }
    };
    // the first time the window is closed to the tray, say where Galpi went
    let unlisten: (() => void) | undefined;
    if (isTauri())
      import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen("galpi://to-tray", () => {
            if (localStorage.getItem("galpi:tray-told")) return;
            localStorage.setItem("galpi:tray-told", "1");
            notify("갈피는 트레이에서 켜져 있어요", "알림을 보내려고 켜 두었어요. 완전히 끄려면 트레이 아이콘을 오른쪽 클릭해 '갈피 종료'를 누르세요.");
          }),
        )
        .then((u) => (stop ? u() : (unlisten = u)))
        .catch(() => {});
    const first = window.setTimeout(tick, 5000);
    const iv = window.setInterval(() => !stop && tick(), 60_000);
    return () => {
      stop = true;
      unlisten?.();
      clearTimeout(first);
      clearInterval(iv);
    };
  }, [opts.connected]);
}

function dayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** True if this kind of notice was already sent (or settled) today. */
export function onceTodayPeek(kind: string): boolean {
  return localStorage.getItem(`galpi:notified:${kind}`) === dayKey();
}
