// The section being read, explained as the reader reaches it: what it does in the paper,
// what to take from it and what to look at closely. The next section is prepared ahead.
import { useEffect, useRef, useState } from "react";
import { api } from "../engine";
import { isReadable, type PaperIndex } from "../paper";
import type { Analysis, SectionExplain } from "../types";
import { GMark, IconButton } from "../ui";
import type { CiteMark } from "./Desk";
import { Cited } from "./Cited";

type Got = { state: "loading" } | { state: "done"; data: SectionExplain } | { state: "error"; error: string };

const FOLD_KEY = "galpi:now-section-folded";

/** end matter that needs no explaining (the engine skips the same) */
const BACK_MATTER =
  /acknowledg|author(s|'s)? contribution|competing interest|conflicts? of interest|declaration|data availability|code availability|availability of data|funding|references|bibliography|additional information|supplementary|ethics|reporting summary/i;

/** a section worth explaining: enough to read, and not end matter */
function explainable(idx: PaperIndex, sid: string): boolean {
  const sec = idx.sectionById.get(sid);
  if (!sec || BACK_MATTER.test(sec.title)) return false;
  const body = (idx.sectionSentences.get(sid) ?? []).filter((id) => {
    const x = idx.byId.get(id);
    return x && isReadable(x) && x.kind !== "heading";
  });
  return body.length >= 2;
}

/** the next section after this one that has something to read */
function nextSection(idx: PaperIndex, sid: string): string | null {
  const i = idx.sections.findIndex((x) => x.id === sid);
  for (const s of idx.sections.slice(i + 1)) if (explainable(idx, s.id)) return s.id;
  return null;
}

export function NowSection(props: {
  sha: string;
  idx: PaperIndex;
  analysis: Analysis | null;
  loggedIn: boolean;
  /** the section the reader picked with the G at its heading, if any; otherwise the card follows the reading */
  pinned: string | null;
  current: string | null;
  onUnpin: () => void;
  onCiteHover: (c: CiteMark | null) => void;
  onCiteClick: (id: string) => void;
}) {
  const { sha, idx, pinned, current } = props;
  const shown = pinned ?? current;
  const [got, setGot] = useState<Map<string, Got>>(new Map());
  const asked = useRef(new Set<string>());
  const [folded, setFolded] = useState(() => {
    try {
      return localStorage.getItem(FOLD_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    setGot(new Map());
    asked.current = new Set();
  }, [sha]);

  const fetchOne = (sid: string) => {
    if (asked.current.has(sid)) return Promise.resolve();
    asked.current.add(sid);
    setGot((m) => new Map(m).set(sid, { state: "loading" }));
    return api.explainSection(sha, sid).then(
      (data) => setGot((m) => new Map(m).set(sid, { state: "done", data })),
      (e) => {
        asked.current.delete(sid);
        setGot((m) => new Map(m).set(sid, { state: "error", error: (e as Error).message }));
      },
    );
  };

  // wait until the reader settles in a section (a quick scroll past costs nothing), then explain it and prepare the next
  useEffect(() => {
    if (!shown || !props.loggedIn || folded) return;
    const t = window.setTimeout(
      () => {
        (explainable(idx, shown) ? fetchOne(shown) : Promise.resolve()).then(() => {
          const next = nextSection(idx, shown);
          if (next) fetchOne(next);
        });
      },
      pinned ? 0 : 1500,
    );
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, props.loggedIn, folded, sha]);

  if (!shown) return null;
  const sec = idx.sectionById.get(shown);
  if (!sec) return null;
  const summary = props.analysis?.sections.find((x) => x.id === shown)?.summary;
  const g = got.get(shown);
  const cite = { numbers: new Map<string, number>(), exists: (id: string) => idx.byId.has(id), onHover: props.onCiteHover, onJump: props.onCiteClick };
  const fold = (v: boolean) => {
    setFolded(v);
    try {
      localStorage.setItem(FOLD_KEY, v ? "1" : "0");
    } catch {
      /* the fold is a convenience */
    }
  };

  return (
    <section className="blk section now-sec" aria-label={pinned ? "고른 절" : "지금 읽는 절"}>
      <h3>
        <span className="now-label">
          <GMark size={16} />
          {pinned ? "고른 절" : "지금 읽는 절"}
        </span>
        <span style={{ display: "flex", gap: 2 }}>
          <IconButton
            icon={folded ? "chevron_down" : "chevron_up"}
            label={folded ? "이 절 설명 펼치기" : "이 절 설명 접기"}
            size="sm"
            aria-expanded={!folded}
            onClick={() => fold(!folded)}
          />
          {pinned && <IconButton icon="dismiss" label="읽는 곳 따라가기" size="sm" onClick={props.onUnpin} />}
        </span>
      </h3>
      <p className="now-title">{sec.title}</p>
      {!folded && (
        <>
          {summary && (
            <p>
              <Cited text={summary} cite={cite} />
            </p>
          )}
          {!props.loggedIn || !explainable(idx, shown) ? null : !g || g.state === "loading" ? (
            <p className="muted">이 절을 풀어 보는 중이에요</p>
          ) : g.state === "error" ? (
            <p className="error-line">
              {g.error}{" "}
              <button type="button" className="linkish" onClick={() => fetchOne(shown)}>
                다시 시도
              </button>
            </p>
          ) : g.data.empty ? null : (
            <>
              {g.data.role && (
                <div className="now-part">
                  <h4>이 절이 하는 일</h4>
                  <p>
                    <Cited text={g.data.role} cite={cite} />
                  </p>
                </div>
              )}
              {g.data.points.length > 0 && (
                <div className="now-part">
                  <h4>가져갈 점</h4>
                  <ul className="now-points">
                    {g.data.points.map((pt, i) => (
                      <li key={i}>
                        {pt.ids.length ? (
                          <button
                            type="button"
                            onMouseEnter={() => props.onCiteHover({ id: pt.ids[0], n: i + 1 })}
                            onMouseLeave={() => props.onCiteHover(null)}
                            onFocus={() => props.onCiteHover({ id: pt.ids[0], n: i + 1 })}
                            onBlur={() => props.onCiteHover(null)}
                            onClick={() => props.onCiteClick(pt.ids[0])}
                          >
                            {pt.text.replace(/\s*[[(]?\s*\bs\d{4}\b(?:\s*[,;]\s*\bs\d{4}\b)*\s*[\])]?/g, "")}
                          </button>
                        ) : (
                          <span>
                            <Cited text={pt.text} cite={cite} />
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {g.data.watch && (
                <div className="now-part">
                  <h4>눈여겨볼 곳</h4>
                  <p>
                    <Cited text={g.data.watch} cite={cite} />
                  </p>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
