// Where paper details come from, as Semantic Scholar's API licence asks every screen that shows them to say.
import { openExternal } from "../lib/open";

export function S2Credit(props: { className?: string }) {
  return (
    <p className={`s2-credit ${props.className ?? ""}`}>
      논문 정보 출처:{" "}
      <button type="button" className="inline-link" onClick={() => openExternal("https://www.semanticscholar.org")}>
        Semantic Scholar
      </button>
    </p>
  );
}
