// Translations laid under the paragraphs of the large text. What was translated before (here, or as
// a whole on the PC) shows at once; the rest is asked for a few paragraphs at a time, where the
// reader is, and never twice.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../engine";
import { kv } from "./offline";

/** what asks for its words: a paragraph's key and its sentences */
export type Wanted = { key: string; ids: string[] };

const PER_CALL = 24; // sentences: small enough that the first lines come soon

export function useTranslate(sha: string, on: boolean) {
  const [ko, setKo] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Map<string, string>>(new Map());
  const have = useRef(ko);
  have.current = ko;
  const queue = useRef<Wanted[]>([]);
  const running = useRef(false);
  const live = useRef(true);
  const asked = useRef(false);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const add = useCallback(
    (items: Record<string, string>, save: boolean) => {
      if (!Object.keys(items).length) return;
      const next = new Map([...have.current, ...Object.entries(items)]);
      have.current = next;
      if (live.current) setKo(next);
      if (save) kv.set(`tr:${sha}`, Object.fromEntries(next));
    },
    [sha],
  );

  // the first time a translation is wanted, bring in everything that is already there
  const load = useCallback(async () => {
    if (asked.current) return;
    asked.current = true;
    add((await kv.get<Record<string, string>>(`tr:${sha}`)) ?? {}, false);
    await api.translations(sha).then(
      (w) => add(w.items, true),
      () => {}, // the PC is away: what the phone keeps will do
    );
  }, [sha, add]);
  useEffect(() => {
    if (on) load();
  }, [on, load]);

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    await load();
    while (live.current && queue.current.length) {
      const batch: Wanted[] = [];
      let n = 0;
      while (queue.current.length && (!batch.length || n + queue.current[0].ids.length <= PER_CALL)) {
        const w = queue.current.shift()!;
        const ids = w.ids.filter((id) => !have.current.has(id));
        if (!ids.length) continue;
        batch.push({ key: w.key, ids });
        n += ids.length;
      }
      if (!batch.length) break;
      setBusy(new Set(batch.map((b) => b.key)));
      try {
        const r = await api.translate(sha, batch.flatMap((b) => b.ids));
        add(Object.fromEntries(r.items.map((x) => [x.id, x.ko])), true);
        const short = batch.filter((b) => b.ids.some((id) => !have.current.has(id)));
        if (live.current && short.length) setFailed((f) => new Map([...f, ...short.map((b) => [b.key, "번역이 다 오지 않았어요."] as const)]));
      } catch (e) {
        // whatever stopped this one would stop the next: the rest waits until the reader asks again
        queue.current = [];
        if (live.current) setFailed((f) => new Map([...f, ...batch.map((b) => [b.key, (e as Error).message] as const)]));
      }
    }
    if (live.current) setBusy(new Set());
    running.current = false;
  }, [sha, add, load]);

  /** ask for paragraphs; "first" is for one that was tapped, "instead" drops those scrolled past */
  const want = useCallback(
    (list: Wanted[], how: "first" | "instead") => {
      const keys = new Set(list.map((w) => w.key));
      queue.current = how === "instead" ? list : [...list, ...queue.current.filter((w) => !keys.has(w.key))];
      if (how === "first") setFailed((f) => new Map([...f].filter(([k]) => !keys.has(k))));
      run();
    },
    [run],
  );

  return { ko, busy, failed, want };
}
