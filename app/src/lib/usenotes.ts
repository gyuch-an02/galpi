// The notes of a paper (explanations, translations and the questions asked in them), kept with the
// paper a moment after each change. The page view and the large-text view share them.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../engine";
import type { Note, ObjectKind } from "../types";

export const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function useNotes(sha: string) {
  const [notes, setNotes] = useState<Note[]>([]);
  const loaded = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => {
    let dead = false;
    loaded.current = null;
    setNotes([]);
    api.notes(sha).then(
      (ns) => {
        if (dead) return;
        setNotes(ns.map((n) => ({ ...n, thread: n.thread ?? [] })));
        loaded.current = sha;
      },
      () => {
        if (!dead) loaded.current = sha;
      },
    );
    return () => {
      dead = true;
      // a change still waiting to be kept goes out now, before another paper takes over
      window.clearTimeout(timer.current);
      pending.current?.();
      pending.current = null;
    };
  }, [sha]);

  /** change the notes and keep them, a moment later, with the paper */
  const changeNotes = useCallback(
    (f: (ns: Note[]) => Note[]) => {
      setNotes((ns) => {
        const next = f(ns);
        if (loaded.current === sha) {
          const keep = () => {
            pending.current = null;
            api.saveNotes(sha, next.map(({ error: _e, ...n }) => ({ ...n, thread: n.thread.filter((t) => t.a) }))).catch(() => {});
          };
          pending.current = keep;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(keep, 500);
        }
        return next;
      });
    },
    [sha],
  );

  /** ask about a figure, table or equation in its pop-up: the thread is kept as a note on that object */
  const askInObject = async (kind: ObjectKind, n: string, question: string) => {
    const q = question.trim();
    if (!q) return;
    const have = notes.find((x) => x.kind === kind && x.n === n);
    const id = have?.id ?? `o${kind[0]}${n}-${Date.now().toString(36)}`;
    const before = have?.thread.filter((t) => t.a) ?? [];
    const at = have ? have.thread.length : 0;
    changeNotes((ns) =>
      have ? ns.map((x) => (x.id === id ? { ...x, thread: [...x.thread, { q }] } : x)) : [...ns, { id, kind, n, ids: [], thread: [{ q }], at: Date.now() }],
    );
    try {
      const r = await api.objectAsk(sha, kind, n, before, q);
      changeNotes((ns) => ns.map((x) => (x.id === id ? { ...x, thread: x.thread.map((t, i) => (i === at ? { q, a: r.text } : t)) } : x)));
    } catch (e) {
      changeNotes((ns) => ns.map((x) => (x.id === id ? { ...x, thread: x.thread.map((t, i) => (i === at ? { q, error: (e as Error).message } : t)) } : x)));
    }
  };

  /** ask a question inside a note: the answer comes back into the note, not the side chat */
  const askInNote = async (n: Note, question: string) => {
    const q = question.trim();
    if (!q) return;
    const at = n.thread.length;
    changeNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, thread: [...x.thread, { q }] } : x)));
    const base = n.kind !== "translate" ? n.text ?? "" : (n.items ?? []).map((x) => x.ko).join(" ");
    try {
      const r = await api.noteAsk(sha, n.ids, base, n.thread.filter((t) => t.a), q);
      changeNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, thread: x.thread.map((t, i) => (i === at ? { q, a: r.text } : t)) } : x)));
    } catch (e) {
      changeNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, thread: x.thread.map((t, i) => (i === at ? { q, error: (e as Error).message } : t)) } : x)));
    }
  };

  /** explain or translate sentences into a note; the same sentences asked the same way reuse theirs */
  const makeNote = (kind: "explain" | "translate", ids: string[], onId: (id: string) => void) => {
    const have = notes.find((n) => n.kind === kind && sameIds(n.ids, ids));
    if (have && !have.error) return onId(have.id);
    const id = have?.id ?? `n${Date.now().toString(36)}`;
    if (!have) changeNotes((ns) => [...ns, { id, kind, ids, thread: [], at: Date.now() }]);
    else changeNotes((ns) => ns.map((n) => (n.id === id ? { ...n, error: undefined } : n)));
    onId(id);
    const put = (patch: Partial<Note>) => changeNotes((ns) => ns.map((n) => (n.id === id ? { ...n, ...patch } : n)));
    (kind === "explain" ? api.explain(sha, ids).then((r) => put({ text: r.text })) : api.translate(sha, ids).then((r) => put({ items: r.items }))).catch((e) =>
      put({ error: (e as Error).message }),
    );
  };

  return { notes, changeNotes, askInObject, askInNote, makeNote };
}
