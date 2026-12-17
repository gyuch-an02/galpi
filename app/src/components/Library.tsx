// The library: every paper added to Galpi, to find, open and tidy.
import { useMemo, useState, type ReactNode } from "react";
import type { LibraryPaper } from "../types";
import { GMark, Icon, IconButton, Menu } from "../ui";

type Sort = "opened" | "added" | "title";

function when(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const today = new Date();
  const days = Math.floor((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400000);
  if (days <= 0) return "오늘";
  if (days === 1) return "어제";
  if (days < 7) return `${days}일 전`;
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

export function Library(props: {
  papers: LibraryPaper[] | null;
  openShas: string[];
  busy: string | null;
  message: string | null;
  notices: ReactNode;
  canAdd: boolean;
  dragging: boolean;
  onAdd: () => void;
  onOpen: (p: LibraryPaper) => void;
  onRemove: (p: LibraryPaper) => void;
  onRelocate: (p: LibraryPaper) => void;
  onReveal: (p: LibraryPaper) => void;
}) {
  const { papers } = props;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem("galpi:libsort") as Sort) || "opened");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [confirmFor, setConfirmFor] = useState<string | null>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (papers ?? []).filter(
      (p) => !q || p.title?.toLowerCase().includes(q) || p.core_claim.toLowerCase().includes(q) || fileName(p.path).toLowerCase().includes(q),
    );
    const by: Record<Sort, (a: LibraryPaper, b: LibraryPaper) => number> = {
      opened: (a, b) => (b.opened ?? 0) - (a.opened ?? 0),
      added: (a, b) => (b.added ?? 0) - (a.added ?? 0),
      title: (a, b) => (a.title || fileName(a.path)).localeCompare(b.title || fileName(b.path)),
    };
    return [...list].sort(by[sort]);
  }, [papers, query, sort]);

  const setSortSaved = (s: Sort) => {
    setSort(s);
    localStorage.setItem("galpi:libsort", s);
  };

  return (
    <main className={`library ${props.dragging ? "drop" : ""}`} aria-label="라이브러리">
      <div className="lib-inner">
        <header className="lib-head">
          <div>
            <h1>라이브러리</h1>
            <p className="lib-count">{papers ? (papers.length ? `논문 ${papers.length}편` : "아직 추가한 논문이 없어요") : "불러오는 중이에요"}</p>
          </div>
          <button type="button" className="primary" onClick={props.onAdd} disabled={!props.canAdd || !!props.busy}>
            <Icon name="document_add" size={18} />
            {props.busy ?? "PDF 추가"}
          </button>
        </header>

        {props.notices}
        {props.message && <p className="lib-message" role="status">{props.message}</p>}

        {papers && papers.length > 0 && (
          <div className="lib-tools">
            <label htmlFor="lib-q" className="sr-only">
              라이브러리에서 찾기
            </label>
            <div className="lib-search">
              <Icon name="search" size={16} />
              <input id="lib-q" placeholder="제목이나 핵심 주장으로 찾기" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <div className="seg" role="radiogroup" aria-label="정렬">
              {(
                [
                  ["opened", "최근 읽은 순"],
                  ["added", "추가한 순"],
                  ["title", "제목순"],
                ] as const
              ).map(([k, l]) => (
                <button key={k} type="button" role="radio" aria-checked={sort === k} onClick={() => setSortSaved(k)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
        )}

        {papers && papers.length === 0 && (
          <div className="lib-empty">
            <p>
              PDF를 추가하면 갈피가 논문을 읽을 수 있게 준비해 둬요. 열면 중요한 문장에 색을 칠하고, 요약과 먼저 생각해볼 질문을 만들어 줘요.
            </p>
            <p>PDF 파일을 이 창으로 끌어 놓아도 추가돼요. 여러 편을 한꺼번에 넣어도 돼요.</p>
          </div>
        )}

        {papers && papers.length > 0 && shown.length === 0 && <p className="lib-empty">‘{query}’와 맞는 논문이 없어요.</p>}

        <ul className="lib-list">
          {shown.map((p) => {
            const pct = Math.round((p.progress || 0) * 100);
            const isOpen = props.openShas.includes(p.sha);
            return (
              <li key={p.sha} className="lib-row">
                <button type="button" className="lib-open" onClick={() => (p.exists ? props.onOpen(p) : props.onRelocate(p))} title={p.path}>
                  <span className="t">{p.title || fileName(p.path)}</span>
                  {p.core_claim && <span className="claim">{p.core_claim}</span>}
                  <span className="meta">
                    {p.exists ? (
                      <>
                        <span className="progress" aria-label={`${pct}% 읽음`}>
                          <span className="bar">
                            <span style={{ width: `${pct}%` }} />
                          </span>
                          {pct > 0 ? `${pct}% 읽음` : "아직 안 읽음"}
                        </span>
                        <span className="item">
                          {p.analyzed ? <GMark size={14} /> : null}
                          {p.analyzed ? "요약 있음" : "요약 전"}
                        </span>
                        {p.pages ? <span className="item">{p.pages}쪽</span> : null}
                        <span className="item">{p.opened && p.opened - (p.added ?? 0) > 2 ? `${when(p.opened)} 열어 봄` : `${when(p.added)} 추가`}</span>
                        {isOpen && <span className="item open">열려 있음</span>}
                      </>
                    ) : (
                      <span className="item missing">
                        <Icon name="warning" size={16} />
                        파일을 찾을 수 없어요. 눌러서 옮긴 파일을 골라 주세요.
                      </span>
                    )}
                  </span>
                </button>
                <div className="lib-actions">
                  <IconButton icon="more_horizontal" label={`${p.title || fileName(p.path)} 더 보기`} aria-expanded={menuFor === p.sha} onClick={() => setMenuFor(menuFor === p.sha ? null : p.sha)} />
                  <Menu open={menuFor === p.sha} onClose={() => setMenuFor(null)} label="논문 관리" className="lib-menu">
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!p.exists}
                      onClick={() => {
                        setMenuFor(null);
                        props.onReveal(p);
                      }}
                    >
                      <Icon name="folder_open" size={16} />
                      폴더에서 보기
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuFor(null);
                        props.onRelocate(p);
                      }}
                    >
                      <Icon name="document_search" size={16} />
                      파일 다시 찾기
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuFor(null);
                        setConfirmFor(p.sha);
                      }}
                    >
                      <Icon name="delete" size={16} />
                      라이브러리에서 빼기
                    </button>
                  </Menu>
                </div>
                {confirmFor === p.sha && (
                  <div className="lib-confirm" role="alertdialog" aria-label="라이브러리에서 빼기">
                    <p>이 논문의 요약, 하이라이트, 대화 기록이 함께 지워져요. PDF 파일은 그대로 남아요.</p>
                    <div>
                      <button type="button" className="retry" onClick={() => setConfirmFor(null)}>
                        취소
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => {
                          setConfirmFor(null);
                          props.onRemove(p);
                        }}
                      >
                        빼기
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </main>
  );
}
