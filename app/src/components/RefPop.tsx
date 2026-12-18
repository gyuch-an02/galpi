// The pop-up for an in-text citation: which papers it points to, what each is about,
// and a way to add the paper to the library or open it on the web.
import { useEffect, useState } from "react";
import { api } from "../engine";
import { openExternal, scholarSearch } from "../lib/open";
import type { CitationMarker, RefEntry, ResolvedRef } from "../types";
import { GMark, Icon, IconButton, PopTextButton, paperPopStyle, useDismiss, useFloating, usePopText } from "../ui";
import { Cited, type CiteHandlers } from "./Cited";
import { S2Credit } from "./S2Credit";

type AddState = { n: number; state: "adding" | "added" | "browser" | "error"; text?: string; sha?: string; path?: string };

function authorLine(r: ResolvedRef): string {
  const p = r.paper;
  if (!p) return "";
  const names = p.authors.map((a) => a.split(" ").pop() || a);
  const total = names.length + p.moreAuthors;
  const who = total === 0 ? "" : total === 1 ? names[0] : total === 2 ? `${names[0]}, ${names[1]}` : `${names[0]} 외 ${total - 1}명`;
  return [who, p.year, p.venue].filter(Boolean).join(", ");
}

export function RefPop(props: {
  sha: string;
  marker: CitationMarker;
  entries: Map<number, RefEntry>;
  left: number;
  top?: number;
  bottom?: number;
  /** how much the paper is zoomed relative to the size pop-ups are drawn at */
  k: number;
  maxHeight?: number;
  onClose: () => void;
  onOpenPaper: (p: { sha: string; path?: string }) => void;
  cite: Omit<CiteHandlers, "numbers">;
}) {
  const { sha, marker, entries } = props;
  const ref = useDismiss(true, props.onClose);
  const float = useFloating("reference", ref, { w: 320, h: 200 });
  const [textSize] = usePopText();
  // each cited paper is looked up on its own, so the first answers show while the rest arrive
  const [found, setFound] = useState<Map<number, ResolvedRef>>(new Map());
  const [failed, setFailed] = useState<string | null>(null);
  const [adding, setAdding] = useState<AddState | null>(null);
  const [why, setWhy] = useState<{ state: "loading" | "done" | "error"; text?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const labels = marker.refs.map((n) => entries.get(n)?.label ?? String(n));

  useEffect(() => {
    let dead = false;
    setFailed(null);
    for (const n of marker.refs) {
      api
        .refs(sha, [n])
        .then((r) => {
          if (dead || !r.refs[0]) return;
          setFound((m) => new Map(m).set(n, r.refs[0]));
        })
        .catch((e) => !dead && setFailed((e as Error).message));
    }
    return () => {
      dead = true;
    };
  }, [sha, marker, attempt]);

  const retryOne = (n: number) => {
    setFound((m) => {
      const next = new Map(m);
      next.delete(n);
      return next;
    });
    api
      .refs(sha, [n])
      .then((r) => r.refs[0] && setFound((m) => new Map(m).set(n, r.refs[0])))
      .catch((e) => setFailed((e as Error).message));
  };

  const add = async (r: ResolvedRef) => {
    setAdding({ n: r.n, state: "adding" });
    try {
      const res = await api.addRef(sha, r.n);
      setAdding({ n: r.n, state: "added", sha: res.sha, path: res.path, text: res.already ? "이미 라이브러리에 있어요." : "라이브러리에 추가했어요." });
    } catch (e) {
      const err = e as Error & { kind?: string };
      // publishers often turn programs away; the user's browser can still fetch the PDF
      if (err.kind === "pdf" && r.paper?.pdf) {
        await openExternal(r.paper.pdf);
        setAdding({ n: r.n, state: "browser", text: "PDF를 바로 받을 수 없어 브라우저에서 열었어요. 받은 파일을 갈피 창에 끌어 놓으면 라이브러리에 들어가요." });
      } else {
        setAdding({ n: r.n, state: "error", text: err.message });
      }
    }
  };

  const explain = async () => {
    setWhy({ state: "loading" });
    try {
      const r = await api.citeExplain(sha, marker.refs, marker.sid);
      setWhy({ state: "done", text: r.text });
    } catch (e) {
      setWhy({ state: "error", text: (e as Error).message });
    }
  };

  const shown = marker.refs.map(
    (n): ResolvedRef & { pending: boolean } => {
      const hit = found.get(n);
      return hit ? { ...hit, pending: false } : { n, label: entries.get(n)?.label ?? null, text: entries.get(n)?.text ?? "", paper: null, pending: true };
    },
  );

  return (
    <div
      ref={ref}
      className="ref-pop"
      role="dialog"
      aria-label={`참고문헌 ${labels.join(", ")}`}
      style={{ left: props.left, top: props.top, bottom: props.bottom, maxHeight: props.maxHeight, ...paperPopStyle(props.k, textSize, props.bottom !== undefined ? "0 100%" : "0 0"), ...float.style }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ref-head movable" onPointerDown={float.onHeadDown}>
        <h3>참고문헌 {labels.join(", ")}</h3>
        <span className="pop-tools">
          <PopTextButton />
          <IconButton icon="dismiss" label="닫기" size="sm" onClick={props.onClose} />
        </span>
      </div>
      <ol className="ref-list">
        {shown.map((r) => {
          const p = r.paper;
          const a = adding?.n === r.n ? adding : null;
          const about = p?.tldr || p?.abstract || "";
          return (
            <li key={r.n}>
              <span className="num" aria-hidden="true">
                {r.label ?? r.n}
              </span>
              <div className="ref-body">
                {p ? (
                  <>
                    <p className="title">{p.title}</p>
                    <p className="meta">
                      {authorLine(r)}
                      {p.citations > 0 && `, 인용 ${p.citations.toLocaleString()}회`}
                    </p>
                    {about && <p className="about">{about}</p>}
                  </>
                ) : (
                  <>
                    <p className="raw">{r.text}</p>
                    {r.pending && !failed && <p className="state">Semantic Scholar에서 찾는 중이에요</p>}
                    {!r.pending && !r.error && <p className="state">Semantic Scholar에서 이 논문을 찾지 못했어요.</p>}
                    {r.error && <p className="state error">{r.error}</p>}
                  </>
                )}
                {a?.text && <p className={`state ${a.state === "error" ? "error" : "ok"}`}>{a.text}</p>}
                <div className="actions">
                  {r.inLibrary ? (
                    <button type="button" className="act primary-sm" onClick={() => props.onOpenPaper({ sha: r.inLibrary! })}>
                      <Icon name="open" size={16} />
                      라이브러리에서 열기
                    </button>
                  ) : a?.state === "added" ? (
                    <button type="button" className="act primary-sm" onClick={() => props.onOpenPaper({ sha: a.sha!, path: a.path })}>
                      <Icon name="open" size={16} />
                      열기
                    </button>
                  ) : p?.pdf ? (
                    <button type="button" className="act primary-sm" disabled={a?.state === "adding"} onClick={() => add(r)}>
                      <Icon name="document_add" size={16} />
                      {a?.state === "adding" ? "받는 중이에요" : "라이브러리에 추가"}
                    </button>
                  ) : null}
                  {p && (p.web || p.s2) ? (
                    <button type="button" className="act" onClick={() => openExternal((p.web || p.s2)!)}>
                      <Icon name="open" size={16} />
                      논문 보기
                    </button>
                  ) : r.error ? (
                    <button type="button" className="act" onClick={() => retryOne(r.n)}>
                      <Icon name="arrow_counterclockwise" size={16} />
                      다시 찾기
                    </button>
                  ) : !r.pending ? (
                    <button type="button" className="act" onClick={() => openExternal(scholarSearch(r.text))}>
                      <Icon name="search" size={16} />
                      웹에서 찾기
                    </button>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {shown.some((r) => r.paper) && <S2Credit className="ref-credit" />}
      {failed && (
        <div className="ref-fail">
          <p>{failed}</p>
          <button
            type="button"
            className="retry"
            onClick={() => {
              setFound(new Map());
              setAttempt((x) => x + 1);
            }}
          >
            다시 찾기
          </button>
        </div>
      )}
      <div className="ref-why">
        {why === null ? (
          <button type="button" className="why-btn" onClick={explain}>
            <GMark size={16} />이 자리에서 왜 인용했는지 설명
          </button>
        ) : (
          <div className="why">
            <div className="why-head">
              <GMark size={16} />
              <span>왜 인용했나</span>
            </div>
            <p className={why.state === "error" ? "error" : ""}>
              {why.state === "loading" ? "설명을 만드는 중이에요" : why.state === "done" && why.text ? <Cited text={why.text} cite={{ ...props.cite, numbers: new Map() }} /> : why.text}
            </p>
            {why.state === "error" && (
              <button type="button" className="retry" onClick={explain}>
                다시 시도
              </button>
            )}
          </div>
        )}
      </div>
      {float.grip}
    </div>
  );
}
