// Papers to read next, at the foot of the reading screen's contents panel: ones like this paper,
// the work it rests on and the work that built on it, from Semantic Scholar.
import { useEffect, useState } from "react";
import { api } from "../engine";
import { openExternal } from "../lib/open";
import type { Related, RelatedKind, RelatedPaper } from "../types";
import { Icon, IconButton } from "../ui";
import { S2Credit } from "./S2Credit";

const TABS: { kind: RelatedKind; label: string; lead: string }[] = [
  { kind: "similar", label: "비슷한", lead: "주제가 가까운 최근 논문이에요." },
  { kind: "background", label: "바탕", lead: "이 논문이 기대고 있는 연구예요. 깊이 인용한 것부터 보여요." },
  { kind: "followup", label: "후속", lead: "이 논문을 인용한 연구 중 많이 읽힌 것부터 보여요." },
];
const FIRST = 4;
const MOST = 8;

function authors(p: RelatedPaper): string {
  const names = p.authors.map((a) => a.split(" ").pop() || a);
  const total = names.length + p.moreAuthors;
  const who = total === 0 ? "" : total === 1 ? names[0] : total === 2 ? `${names[0]}, ${names[1]}` : `${names[0]} 외 ${total - 1}명`;
  return [who, p.year, p.venue].filter(Boolean).join(" · ");
}

type Adding = { id: string; state: "adding" | "added" | "error"; text?: string; sha?: string; path?: string };

export function RelatedPapers(props: { sha: string; onOpenPaper: (p: { sha: string; path?: string }) => void }) {
  const { sha } = props;
  const [data, setData] = useState<Related | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTabState] = useState<RelatedKind>(() => (localStorage.getItem("galpi:related-tab") as RelatedKind) || "similar");
  const [more, setMore] = useState(false);
  const [adding, setAdding] = useState<Adding | null>(null);

  const load = async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.related(sha, refresh));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    setData(null);
    setAdding(null);
    setMore(false);
    // after the paper itself has had its turn with the engine
    const t = window.setTimeout(() => load(false), 1500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sha]);

  const setTab = (k: RelatedKind) => {
    setTabState(k);
    setMore(false);
    localStorage.setItem("galpi:related-tab", k);
  };

  const add = async (p: RelatedPaper) => {
    setAdding({ id: p.paperId, state: "adding" });
    try {
      const r = await api.addRelated(sha, p.paperId);
      setAdding({ id: p.paperId, state: "added", sha: r.sha, path: r.path, text: r.already ? "이미 라이브러리에 있어요." : "이 논문과 같은 폴더에 넣었어요." });
      setData((d) =>
        d ? { ...d, groups: d.groups.map((g) => ({ ...g, papers: g.papers.map((x) => (x.paperId === p.paperId ? { ...x, inLibrary: r.sha } : x)) })) } : d,
      );
    } catch (e) {
      setAdding({ id: p.paperId, state: "error", text: (e as Error).message });
    }
  };

  const group = data?.groups.find((g) => g.kind === tab);
  const papers = group?.papers ?? [];
  const shown = papers.slice(0, more ? MOST : FIRST);
  const lead = TABS.find((t) => t.kind === tab)!.lead;

  return (
    <section className="related" aria-label="관련 논문" data-tour="related">
      <div className="related-head">
        <h2 className="side-head">관련 논문</h2>
        {data?.found && (
          <IconButton icon="arrow_clockwise" label="관련 논문 새로 찾기" size="sm" style={{ color: "var(--ink3)" }} disabled={loading} onClick={() => load(true)} />
        )}
      </div>
      {error ? (
        <div className="related-note" role="alert">
          <p>{error}</p>
          <button type="button" className="linkish" onClick={() => load(false)}>
            다시 시도
          </button>
        </div>
      ) : !data ? (
        <p className="related-note" role="status">
          {loading ? "Semantic Scholar에서 찾는 중이에요" : "곧 찾아볼게요"}
        </p>
      ) : !data.found ? (
        <p className="related-note">Semantic Scholar에서 이 논문을 찾지 못해서 관련 논문을 보여 줄 수 없어요.</p>
      ) : (
        <>
          <div className="seg related-tabs" role="tablist" aria-label="관련 논문 묶음">
            {TABS.map((t) => {
              const count = data.groups.find((g) => g.kind === t.kind)?.papers.length ?? 0;
              return (
                <button key={t.kind} type="button" role="tab" aria-selected={tab === t.kind} onClick={() => setTab(t.kind)}>
                  {t.label}
                  {count > 0 && <span className="related-count">{count}</span>}
                </button>
              );
            })}
          </div>
          <p className="related-lead">{lead}</p>
          {!papers.length && <p className="related-note">이 묶음에 보여 줄 논문이 없어요.</p>}
          <ul className="related-list" role="tabpanel">
            {shown.map((p) => {
              const mine = adding?.id === p.paperId ? adding : null;
              const summary = p.tldr || p.abstract;
              return (
                <li key={p.paperId} className="related-card">
                  <h3 title={p.title}>{p.title}</h3>
                  <div className="related-meta">
                    <span title={authors(p)}>{authors(p)}</span>
                    {p.strong && tab !== "similar" && <span className="related-strong">깊이 인용</span>}
                  </div>
                  {summary && <p className="related-sum">{summary}</p>}
                  <div className="related-acts">
                    {p.inLibrary ? (
                      <button type="button" className="related-act primary" onClick={() => props.onOpenPaper({ sha: p.inLibrary!, path: mine?.path })}>
                        <Icon name="open" size={16} />
                        갈피에서 열기
                      </button>
                    ) : p.pdf ? (
                      <button type="button" className="related-act" disabled={mine?.state === "adding"} onClick={() => add(p)}>
                        <Icon name="document_add" size={16} />
                        {mine?.state === "adding" ? "받는 중이에요" : "라이브러리에 추가"}
                      </button>
                    ) : null}
                    {p.web && (
                      <button type="button" className="related-act" onClick={() => openExternal(p.web!)}>
                        논문 보기
                      </button>
                    )}
                  </div>
                  {mine && mine.state !== "adding" && (
                    <p className={`related-done ${mine.state === "error" ? "err" : ""}`} role="status">
                      {mine.text}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {papers.length > FIRST && (
            <button type="button" className="related-more linkish" onClick={() => setMore((v) => !v)}>
              {more ? "접기" : `${Math.min(papers.length, MOST) - FIRST}편 더 보기`}
            </button>
          )}
          <S2Credit />
        </>
      )}
    </section>
  );
}
