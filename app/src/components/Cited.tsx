// Claude points at sentences of the paper by their IDs ([s0042]). In explanations those IDs
// become small numbered links: hover shows the sentence in the paper, click goes there.
import type { ReactNode } from "react";
import type { CiteMark } from "./Desk";

/** one or more IDs, bracketed, parenthesised or bare: [s0005], [s0005, s0007], (s0005), s0005 */
const GROUP = /[[(]?\s*\bs\d{4}\b(?:\s*[,;]\s*\bs\d{4}\b)*\s*[\])]?/g;

export type CiteHandlers = {
  /** numbers shared by every text in one pop-up, so the same sentence keeps one number */
  numbers: Map<string, number>;
  exists: (id: string) => boolean;
  onHover?: (c: CiteMark | null) => void;
  onJump?: (id: string) => void;
};

export function Cited({ text, cite }: { text: string; cite: CiteHandlers }): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(GROUP)) {
    const ids = [...m[0].matchAll(/s\d{4}/g)].map((x) => x[0]).filter(cite.exists);
    let before = text.slice(last, m.index);
    last = m.index! + m[0].length;
    if (!ids.length) {
      out.push(before + m[0]);
      continue;
    }
    // the link sits right after the word before it, without a space
    before = before.replace(/\s+$/, "");
    out.push(before);
    if (!cite.onJump) continue;
    out.push(
      <span className="nb" key={m.index}>
        {ids.map((id) => {
          if (!cite.numbers.has(id)) cite.numbers.set(id, cite.numbers.size + 1);
          const n = cite.numbers.get(id)!;
          return (
            <button
              key={id}
              type="button"
              className="cite"
              aria-label={`근거 ${n}, 논문에서 보기`}
              onMouseEnter={() => cite.onHover?.({ id, n })}
              onMouseLeave={() => cite.onHover?.(null)}
              onFocus={() => cite.onHover?.({ id, n })}
              onBlur={() => cite.onHover?.(null)}
              onClick={(e) => {
                e.stopPropagation();
                cite.onHover?.(null);
                cite.onJump!(id);
              }}
            >
              {n}
            </button>
          );
        })}
      </span>,
    );
  }
  out.push(text.slice(last));
  return <>{out}</>;
}
