// The library: every paper added to Galpi, sorted into Galpi's own folders, to find, open and tidy.
// Folders live only in Galpi: moving a paper between folders never moves its PDF on disk.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Bookmark, Folder, LibraryPaper } from "../types";
import { GMark, Icon, IconButton, Menu } from "../ui";
import { api, isPhone } from "../engine";
import { BookmarkBox } from "./Finish";

export type LibView = "all" | "none" | "bookmarks" | number;
export type LibMessage = { text: string; error?: boolean } | null;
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
const LEVELS = ["", "훑어봄", "핵심 파악", "정독"];
const titleOf = (p: LibraryPaper) => p.title || fileName(p.path);

// ---- the folder tree ----------------------------------------------------------

interface Tree {
  byId: Map<number, Folder>;
  kids: Map<number | null, Folder[]>;
  direct: Map<number | null, number>;
  total: Map<number, number>;
}

function buildTree(folders: Folder[], papers: LibraryPaper[]): Tree {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const kids = new Map<number | null, Folder[]>();
  for (const f of folders) {
    const p = f.parent !== null && byId.has(f.parent) ? f.parent : null;
    kids.set(p, [...(kids.get(p) ?? []), f]);
  }
  for (const list of kids.values()) list.sort((a, b) => a.name.localeCompare(b.name, "ko"));
  const direct = new Map<number | null, number>();
  for (const p of papers) {
    const f = p.folder !== null && byId.has(p.folder) ? p.folder : null;
    direct.set(f, (direct.get(f) ?? 0) + 1);
  }
  const total = new Map<number, number>();
  const count = (id: number): number => {
    const n = (direct.get(id) ?? 0) + (kids.get(id) ?? []).reduce((s, k) => s + count(k.id), 0);
    total.set(id, n);
    return n;
  };
  for (const f of kids.get(null) ?? []) count(f.id);
  return { byId, kids, direct, total };
}

function pathTo(tree: Tree, id: number): Folder[] {
  const out: Folder[] = [];
  let at: number | null = id;
  while (at !== null && tree.byId.has(at) && out.length < 64) {
    const f: Folder = tree.byId.get(at)!;
    out.unshift(f);
    at = f.parent;
  }
  return out;
}

function isInside(tree: Tree, id: number, ancestor: number): boolean {
  return pathTo(tree, id).some((f) => f.id === ancestor);
}

/** A text box for naming a folder. Enter saves, Esc cancels; an error keeps it open. */
function NameInput(props: { initial?: string; depth: number; label: string; onSubmit: (name: string) => Promise<string | null>; onDone: () => void }) {
  const initial = props.initial ?? "";
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const submit = async () => {
    if (busy.current) return;
    const name = value.trim();
    if (!name || name === initial) return props.onDone();
    busy.current = true;
    const err = await props.onSubmit(name);
    busy.current = false;
    if (err) setError(err);
    else props.onDone();
  };
  return (
    <div className="lib-folder editing" style={{ paddingLeft: 8 + props.depth * 16 + 20 }}>
      <Icon name="folder" size={18} />
      <input
        autoFocus
        aria-label={props.label}
        placeholder="폴더 이름"
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") props.onDone();
        }}
        onBlur={() => (error ? props.onDone() : submit())}
      />
      {error && (
        <p className="name-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Menu items for choosing a folder to move papers into. */
function FolderPicker(props: { tree: Tree; current: number | null; onPick: (folder: number | null) => void }) {
  const { tree } = props;
  const rows: { f: Folder; depth: number }[] = [];
  const walk = (parent: number | null, depth: number) => {
    for (const f of tree.kids.get(parent) ?? []) {
      rows.push({ f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return (
    <>
      <button type="button" role="menuitem" disabled={props.current === null} onClick={() => props.onPick(null)}>
        <Icon name="document" size={16} />
        폴더에서 꺼내기
      </button>
      {rows.length > 0 && <div className="menu-sep" role="separator" />}
      <div className="picker-list">
        {rows.map(({ f, depth }) => (
          <button key={f.id} type="button" role="menuitem" disabled={props.current === f.id} style={{ paddingLeft: 10 + depth * 16 }} onClick={() => props.onPick(f.id)}>
            <Icon name="folder" size={16} />
            <span className="name">{f.name}</span>
          </button>
        ))}
      </div>
      {rows.length === 0 && <p className="menu-note">아직 폴더가 없어요. 왼쪽 목록에서 새 폴더를 만들어 주세요.</p>}
    </>
  );
}

// ---- dragging papers and folders onto folders ---------------------------------

type DragLoad = { kind: "papers"; shas: string[] } | { kind: "folder"; id: number };

function useDrag(tree: Tree, onDrop: (load: DragLoad, target: string) => void) {
  const state = useRef<{ x: number; y: number; load: DragLoad; label: string; started: boolean } | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState<{ label: string; load: DragLoad; x: number; y: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const overRef = useRef<string | null>(null);

  const accepts = (load: DragLoad, target: string | null) => {
    if (!target) return false;
    if (load.kind === "papers") return target === "none" || target.startsWith("f:");
    if (target === "all") return tree.byId.get(load.id)?.parent !== null;
    if (!target.startsWith("f:")) return false;
    const to = Number(target.slice(2));
    return to !== load.id && tree.byId.get(load.id)?.parent !== to && !isInside(tree, to, load.id);
  };

  const start = (e: React.PointerEvent, load: DragLoad, label: string) => {
    // a finger on a touch screen scrolls; it does not drag
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.pointerType === "touch") return;
    state.current = { x: e.clientX, y: e.clientY, load, label, started: false };
    const move = (ev: PointerEvent) => {
      const s = state.current;
      if (!s) return;
      if (!s.started) {
        if (Math.hypot(ev.clientX - s.x, ev.clientY - s.y) < 6) return;
        s.started = true;
        document.documentElement.classList.add("moving-items");
        setDragging({ label: s.label, load: s.load, x: ev.clientX, y: ev.clientY });
      }
      if (ghost.current) ghost.current.style.transform = `translate(${ev.clientX + 14}px, ${ev.clientY + 10}px)`;
      const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-drop]");
      const target = el?.getAttribute("data-drop") ?? null;
      const ok = accepts(s.load, target) ? target : null;
      if (ok !== overRef.current) {
        overRef.current = ok;
        setOver(ok);
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const s = state.current;
      state.current = null;
      if (s?.started) {
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false), 0);
        document.documentElement.classList.remove("moving-items");
        if (overRef.current) onDrop(s.load, overRef.current);
      }
      overRef.current = null;
      setOver(null);
      setDragging(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const ghostEl = dragging ? (
    <div ref={ghost} className="drag-ghost" aria-hidden="true" style={{ transform: `translate(${dragging.x + 14}px, ${dragging.y + 10}px)` }}>
      <Icon name={dragging.load.kind === "folder" ? "folder" : "document"} size={16} />
      {dragging.label}
    </div>
  ) : null;

  return { start, over, dragging, ghostEl, suppressClick };
}

// ---- the library ------------------------------------------------------------------

export function Library(props: {
  papers: LibraryPaper[] | null;
  folders: Folder[];
  view: LibView;
  onView: (v: LibView) => void;
  openShas: string[];
  busy: string | null;
  message: LibMessage;
  notices: ReactNode;
  footer: ReactNode;
  canAdd: boolean;
  dragging: boolean;
  onAdd: () => void;
  onImportFolder: () => void;
  onOpen: (p: LibraryPaper) => void;
  onRemove: (ps: LibraryPaper[]) => void;
  onRelocate: (p: LibraryPaper) => void;
  onReveal: (p: LibraryPaper) => void;
  onMovePapers: (shas: string[], folder: number | null) => void;
  onCreateFolder: (name: string, parent: number | null) => Promise<string | null>;
  onUpdateFolder: (id: number, patch: { name?: string; parent?: number | null }) => Promise<string | null>;
  onDeleteFolder: (f: Folder) => void;
  onSkim: (p: LibraryPaper, done: boolean) => void;
  top?: ReactNode;
  /** on the phone: papers kept for reading while the PC is away */
  kept?: Set<string>;
}) {
  const { papers, view } = props;
  // the phone uses the PC's library: no adding files, no paths, no dragging; folders as a row of chips
  const phone = isPhone();
  const all = useMemo(() => papers ?? [], [papers]);
  const tree = useMemo(() => buildTree(props.folders, all), [props.folders, all]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem("galpi:libsort") as Sort) || "opened");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [confirmFor, setConfirmFor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkMove, setBulkMove] = useState(false);
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const anchor = useRef<string | null>(null);
  // folder pane state
  const [collapsed, setCollapsed] = useState<Set<number>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem("galpi:libcollapsed") || "[]"));
    } catch {
      return new Set();
    }
  });
  const [creating, setCreating] = useState<number | null | undefined>(undefined); // parent of a folder being made
  const [renaming, setRenaming] = useState<number | null>(null);
  const [folderMenu, setFolderMenu] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);

  const folderId = typeof view === "number" ? view : null;
  const current = folderId !== null ? tree.byId.get(folderId) ?? null : null;

  // the bookmark box: bookmarks earned by finishing papers
  const [bookmarks, setBookmarks] = useState<Bookmark[] | null>(null);
  useEffect(() => {
    api
      .bookmarks()
      .then((r) => setBookmarks(r.items))
      .catch(() => setBookmarks((b) => b ?? []));
  }, [view, papers]);

  useEffect(() => {
    setSelected(new Set());
    setBulkMove(false);
    setBulkConfirm(false);
  }, [view]);

  const setCollapsedSaved = (next: Set<number>) => {
    setCollapsed(next);
    localStorage.setItem("galpi:libcollapsed", JSON.stringify([...next]));
  };

  const inView = useMemo(() => {
    if (view === "all") return all;
    if (view === "none") return all.filter((p) => p.folder === null || !tree.byId.has(p.folder));
    return all.filter((p) => p.folder === view);
  }, [all, view, tree]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = inView.filter((p) => !q || titleOf(p).toLowerCase().includes(q) || p.core_claim.toLowerCase().includes(q));
    const by: Record<Sort, (a: LibraryPaper, b: LibraryPaper) => number> = {
      opened: (a, b) => (b.opened ?? 0) - (a.opened ?? 0),
      added: (a, b) => (b.added ?? 0) - (a.added ?? 0),
      title: (a, b) => titleOf(a).localeCompare(titleOf(b)),
    };
    return [...list].sort(by[sort]);
  }, [inView, query, sort]);

  const setSortSaved = (s: Sort) => {
    setSort(s);
    localStorage.setItem("galpi:libsort", s);
  };

  const drag = useDrag(tree, (load, target) => {
    if (load.kind === "papers") {
      props.onMovePapers(load.shas, target === "none" ? null : Number(target.slice(2)));
      setSelected(new Set());
    } else {
      props.onUpdateFolder(load.id, { parent: target === "all" ? null : Number(target.slice(2)) });
    }
  });
  const dropClass = (target: string) => (drag.over === target ? "drop-on" : "");

  const toggle = (sha: string, range: boolean) => {
    const next = new Set(selected);
    if (range && anchor.current) {
      const ids = shown.map((p) => p.sha);
      const [a, b] = [ids.indexOf(anchor.current), ids.indexOf(sha)].sort((x, y) => x - y);
      if (a >= 0) ids.slice(a, b + 1).forEach((id) => next.add(id));
    } else if (next.has(sha)) next.delete(sha);
    else next.add(sha);
    anchor.current = sha;
    setSelected(next);
  };
  const selectedPapers = shown.filter((p) => selected.has(p.sha));
  const allSelected = shown.length > 0 && shown.every((p) => selected.has(p.sha));

  // ---- the folder pane --------------------------------------------------------
  const folderRows = (parent: number | null, depth: number): ReactNode[] => {
    const out: ReactNode[] = [];
    if (creating === parent && parent === null) {
      out.push(<NameInput key="new-root" depth={0} label="새 폴더 이름" onSubmit={(n) => props.onCreateFolder(n, null)} onDone={() => setCreating(undefined)} />);
    }
    for (const f of tree.kids.get(parent) ?? []) {
      const kids = tree.kids.get(f.id) ?? [];
      const open = !collapsed.has(f.id);
      const active = view === f.id;
      if (renaming === f.id) {
        out.push(
          <NameInput
            key={`rename-${f.id}`}
            initial={f.name}
            depth={depth}
            label={`${f.name} 폴더 이름 바꾸기`}
            onSubmit={(n) => props.onUpdateFolder(f.id, { name: n })}
            onDone={() => setRenaming(null)}
          />,
        );
      } else {
        out.push(
          <div key={f.id} className={`lib-folder ${active ? "active" : ""} ${dropClass(`f:${f.id}`)}`} data-drop={`f:${f.id}`} style={{ paddingLeft: 8 + depth * 16 }}>
            {kids.length > 0 || creating === f.id ? (
              <button
                type="button"
                className={`twist ${open ? "open" : ""}`}
                aria-label={open ? `${f.name} 접기` : `${f.name} 펴기`}
                aria-expanded={open}
                onClick={() => {
                  const next = new Set(collapsed);
                  if (open) next.add(f.id);
                  else next.delete(f.id);
                  setCollapsedSaved(next);
                }}
              >
                <Icon name="chevron_right" size={12} />
              </button>
            ) : (
              <span className="twist" aria-hidden="true" />
            )}
            <button
              type="button"
              className="name"
              aria-current={active ? "page" : undefined}
              onPointerDown={(e) => drag.start(e, { kind: "folder", id: f.id }, f.name)}
              onClick={() => !drag.suppressClick.current && props.onView(f.id)}
              onDoubleClick={() => setRenaming(f.id)}
            >
              <Icon name={active ? "folder_open" : "folder"} size={18} />
              <span className="label">{f.name}</span>
              <span className="count">{tree.total.get(f.id) || ""}</span>
            </button>
            <div className="more">
              <IconButton icon="more_horizontal" label={`${f.name} 폴더 관리`} size="sm" aria-expanded={folderMenu === f.id} onClick={() => setFolderMenu(folderMenu === f.id ? null : f.id)} />
              <Menu open={folderMenu === f.id} onClose={() => setFolderMenu(null)} label="폴더 관리" className="folder-menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setFolderMenu(null);
                    if (collapsed.has(f.id)) {
                      const next = new Set(collapsed);
                      next.delete(f.id);
                      setCollapsedSaved(next);
                    }
                    setCreating(f.id);
                  }}
                >
                  <Icon name="folder_add" size={16} />
                  안에 새 폴더
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setFolderMenu(null);
                    setRenaming(f.id);
                  }}
                >
                  <Icon name="rename" size={16} />
                  이름 바꾸기
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setFolderMenu(null);
                    setDeleting(f.id);
                  }}
                >
                  <Icon name="delete" size={16} />
                  폴더 지우기
                </button>
              </Menu>
            </div>
          </div>,
        );
      }
      if (deleting === f.id) {
        const up = f.parent !== null ? tree.byId.get(f.parent)?.name : null;
        out.push(
          <div key={`del-${f.id}`} className="lib-confirm folder-confirm" role="alertdialog" aria-label="폴더 지우기" style={{ marginLeft: 8 + depth * 16 }}>
            <p>
              ‘{f.name}’ 폴더만 지워요. 안에 있던 논문과 폴더는 {up ? `‘${up}’ 폴더로` : "폴더 밖으로"} 옮겨지고, 라이브러리에 그대로 남아요.
            </p>
            <div>
              <button type="button" className="retry" onClick={() => setDeleting(null)}>
                취소
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setDeleting(null);
                  props.onDeleteFolder(f);
                }}
              >
                지우기
              </button>
            </div>
          </div>,
        );
      }
      if (open) {
        out.push(...folderRows(f.id, depth + 1));
        if (creating === f.id) {
          out.push(<NameInput key={`new-${f.id}`} depth={depth + 1} label={`${f.name} 안에 만들 폴더 이름`} onSubmit={(n) => props.onCreateFolder(n, f.id)} onDone={() => setCreating(undefined)} />);
        }
      }
    }
    return out;
  };

  const unfiled = tree.direct.get(null) ?? 0;
  const subfolders = folderId !== null ? tree.kids.get(folderId) ?? [] : [];
  const heading = view === "all" ? "모든 논문" : view === "none" ? "폴더 밖 논문" : current?.name ?? "폴더";
  const crumbs = folderId !== null ? pathTo(tree, folderId).slice(0, -1) : [];

  return (
    <>
      {!phone && <aside className="sidebar lib-side" aria-label="라이브러리 폴더">
        <div className="scroll">
          <div className="paper">
            <h1>라이브러리</h1>
          </div>
          <nav className="lib-nav">
            <div className={`lib-folder top ${view === "all" ? "active" : ""} ${dropClass("all")}`} data-drop="all">
              <button type="button" className="name" aria-current={view === "all" ? "page" : undefined} onClick={() => props.onView("all")}>
                <Icon name="library" size={18} />
                <span className="label">모든 논문</span>
                <span className="count">{all.length || ""}</span>
              </button>
            </div>
            <div className={`lib-folder top ${view === "none" ? "active" : ""} ${dropClass("none")}`} data-drop="none">
              <button type="button" className="name" aria-current={view === "none" ? "page" : undefined} onClick={() => props.onView("none")}>
                <Icon name="document" size={18} />
                <span className="label">폴더 밖 논문</span>
                <span className="count">{unfiled || ""}</span>
              </button>
            </div>
            <div className={`lib-folder top ${view === "bookmarks" ? "active" : ""}`} data-tour="bookmarks">
              <button type="button" className="name" aria-current={view === "bookmarks" ? "page" : undefined} onClick={() => props.onView("bookmarks")}>
                <Icon name="bookmark" size={18} />
                <span className="label">책갈피함</span>
                <span className="count">{bookmarks?.length || ""}</span>
              </button>
            </div>
            <div className="lib-nav-head" data-tour="folders">
              <h2 className="side-head">폴더</h2>
              <IconButton icon="folder_add" label="새 폴더" size="sm" onClick={() => setCreating(null)} />
            </div>
            {folderRows(null, 0)}
            {props.folders.length === 0 && creating === undefined && (
              <button type="button" className="lib-nav-empty" onClick={() => setCreating(null)}>
                폴더를 만들어 논문을 주제별로 묶어 보세요. 논문을 끌어다 폴더에 놓으면 옮겨져요.
              </button>
            )}
          </nav>
        </div>
        <div className="side-foot">{props.footer}</div>
      </aside>}

      <main className={`library ${props.dragging ? "drop" : ""}`} aria-label="라이브러리">
        <div className="lib-inner">
          {phone && (
            <nav className="lib-chips" aria-label="폴더">
              {(
                [
                  ["all", "모든 논문", all.length],
                  ["none", "폴더 밖", unfiled],
                  ["bookmarks", "책갈피함", bookmarks?.length ?? 0],
                  ...props.folders.filter((f) => f.parent === null).map((f) => [f.id, f.name, null] as const),
                ] as const
              ).map(([v, label, n]) => (
                <button key={String(v)} type="button" aria-pressed={view === v} onClick={() => props.onView(v as LibView)}>
                  {label}
                  {n ? <span className="n">{n}</span> : null}
                </button>
              ))}
            </nav>
          )}
          {props.top}
          {view === "bookmarks" ? (
            <BookmarkBox
              items={bookmarks}
              onOpen={(b) => {
                const p = all.find((x) => x.sha === b.sha);
                if (p) props.onOpen(p);
              }}
            />
          ) : (
          <>
          <header className="lib-head">
            <div className="lib-title">
              {crumbs.length > 0 && (
                <nav className="crumbs" aria-label="폴더 위치">
                  {crumbs.map((f) => (
                    <span key={f.id}>
                      <button type="button" onClick={() => props.onView(f.id)}>
                        {f.name}
                      </button>
                      <Icon name="chevron_right" size={12} />
                    </span>
                  ))}
                </nav>
              )}
              <h1>{heading}</h1>
              <p className="lib-count">
                {papers === null
                  ? "불러오는 중이에요"
                  : view === "all" && all.length === 0
                    ? "아직 추가한 논문이 없어요"
                    : [inView.length ? `논문 ${inView.length}편` : "논문 없음", subfolders.length ? `폴더 ${subfolders.length}개` : ""].filter(Boolean).join(", ")}
              </p>
            </div>
            {!phone && <div className="lib-head-actions" data-tour="add">
              <button type="button" className="ghost" onClick={props.onImportFolder} disabled={!props.canAdd || !!props.busy}>
                <Icon name="folder_add" size={18} />
                폴더째 가져오기
              </button>
              <button type="button" className="primary" onClick={props.onAdd} disabled={!props.canAdd || !!props.busy}>
                <Icon name="document_add" size={18} />
                {props.busy ?? "PDF 추가"}
              </button>
            </div>}
          </header>

          {props.notices}
          {props.message && (
            <p className={`lib-message ${props.message.error ? "error" : ""}`} role="status">
              {props.message.text}
            </p>
          )}

          {subfolders.length > 0 && (
            <ul className="lib-subfolders" aria-label="이 폴더 안의 폴더">
              {subfolders.map((f) => (
                <li key={f.id}>
                  <button
                    type="button"
                    className={dropClass(`f:${f.id}`)}
                    data-drop={`f:${f.id}`}
                    onPointerDown={(e) => drag.start(e, { kind: "folder", id: f.id }, f.name)}
                    onClick={() => !drag.suppressClick.current && props.onView(f.id)}
                  >
                    <Icon name="folder" size={18} />
                    <span className="label">{f.name}</span>
                    <span className="count">{tree.total.get(f.id) ? `${tree.total.get(f.id)}편` : "비어 있음"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {inView.length > 0 &&
            (selected.size > 0 ? (
              <div className="lib-tools selecting" role="toolbar" aria-label="고른 논문">
                <div className="sel-left">
                  <button
                    type="button"
                    className="check"
                    role="checkbox"
                    aria-checked={allSelected}
                    aria-label="보이는 논문 모두 고르기"
                    onClick={() => setSelected(allSelected ? new Set() : new Set(shown.map((p) => p.sha)))}
                  >
                    <Icon name={allSelected ? "checkbox_checked" : "checkbox"} size={20} />
                  </button>
                  <span className="sel-count">{selected.size}편 골랐어요</span>
                </div>
                <div className="sel-actions">
                  <div style={{ position: "relative" }}>
                    <button type="button" className="tog" aria-expanded={bulkMove} onClick={() => setBulkMove((v) => !v)}>
                      <Icon name="folder_move" size={18} />
                      폴더로 옮기기
                    </button>
                    <Menu open={bulkMove} onClose={() => setBulkMove(false)} label="옮길 폴더" className="lib-menu picker">
                      <FolderPicker
                        tree={tree}
                        current={folderId}
                        onPick={(to) => {
                          setBulkMove(false);
                          props.onMovePapers([...selected], to);
                          setSelected(new Set());
                        }}
                      />
                    </Menu>
                  </div>
                  <button type="button" className="tog" onClick={() => setBulkConfirm(true)}>
                    <Icon name="delete" size={18} />
                    라이브러리에서 빼기
                  </button>
                  <button type="button" className="tog" onClick={() => setSelected(new Set())}>
                    고르기 그만
                  </button>
                </div>
              </div>
            ) : (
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
            ))}

          {bulkConfirm && selected.size > 0 && (
            <div className="lib-confirm" role="alertdialog" aria-label="고른 논문 빼기">
              <p>고른 {selected.size}편의 요약, 하이라이트, 대화 기록이 함께 지워져요. PDF 파일은 그대로 남아요.</p>
              <div>
                <button type="button" className="retry" onClick={() => setBulkConfirm(false)}>
                  취소
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    setBulkConfirm(false);
                    props.onRemove(selectedPapers);
                    setSelected(new Set());
                  }}
                >
                  {selected.size}편 빼기
                </button>
              </div>
            </div>
          )}

          {papers && all.length === 0 && view === "all" && (
            <div className="lib-empty">
              <p>
                PDF를 추가하면 갈피가 논문을 읽을 수 있게 준비해 둬요. 열면 중요한 문장에 색을 칠하고, 요약과 먼저 생각해볼 질문을 만들어 줘요.
              </p>
              <p>PDF 파일이나 PDF가 든 폴더를 이 창으로 끌어 놓아도 추가돼요. 폴더를 넣으면 같은 이름의 폴더로 묶여요.</p>
            </div>
          )}
          {papers && inView.length === 0 && !(all.length === 0 && view === "all") && (
            <p className="lib-empty">
              {view === "none"
                ? "폴더 밖에 있는 논문이 없어요. 모든 논문이 폴더에 들어가 있어요."
                : subfolders.length
                  ? "이 폴더에는 바로 들어 있는 논문이 없어요. 위의 폴더를 열어 보세요."
                  : "빈 폴더예요. 다른 논문을 끌어다 왼쪽의 이 폴더에 놓거나, PDF를 이 창으로 끌어 놓으면 여기에 들어와요."}
            </p>
          )}
          {inView.length > 0 && shown.length === 0 && <p className="lib-empty">‘{query}’와 맞는 논문이 없어요.</p>}

          <ul className={`lib-list ${selected.size ? "selecting" : ""}`}>
            {shown.map((p) => {
              const pct = Math.round((p.progress || 0) * 100);
              const isOpen = props.openShas.includes(p.sha);
              const isSel = selected.has(p.sha);
              const inFolder = view === "all" && p.folder !== null ? tree.byId.get(p.folder) : null;
              const dragShas = isSel ? [...selected] : [p.sha];
              return (
                <li key={p.sha} className={`lib-row ${isSel ? "selected" : ""} ${drag.dragging?.load.kind === "papers" && drag.dragging.load.shas.includes(p.sha) ? "lifted" : ""}`}>
                  <button
                    type="button"
                    className="check"
                    role="checkbox"
                    aria-checked={isSel}
                    aria-label={`${titleOf(p)} 고르기`}
                    onClick={(e) => toggle(p.sha, e.shiftKey)}
                  >
                    <Icon name={isSel ? "checkbox_checked" : "checkbox"} size={20} />
                  </button>
                  <button
                    type="button"
                    className="lib-open"
                    title={p.path}
                    onPointerDown={(e) => drag.start(e, { kind: "papers", shas: dragShas }, dragShas.length > 1 ? `논문 ${dragShas.length}편` : titleOf(p))}
                    onClick={(e) => {
                      if (drag.suppressClick.current) return;
                      if (e.ctrlKey || e.metaKey || e.shiftKey || selected.size > 0) return toggle(p.sha, e.shiftKey);
                      if (p.exists) props.onOpen(p);
                      else props.onRelocate(p);
                    }}
                  >
                    <span className="t">{titleOf(p)}</span>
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
                          {p.level > 0 && (
                            <span className={`item level l${p.level}`} title="훑어봄, 핵심 파악, 정독 순으로 올라가요">
                              {LEVELS[p.level]}
                              {p.skimDone && p.level === 1 ? ", 훑고 끝" : ""}
                            </span>
                          )}
                          <span className="item">
                            {p.analyzed ? <GMark size={14} /> : null}
                            {p.analyzed ? "요약 있음" : "요약 전"}
                          </span>
                          {p.pages ? <span className="item">{p.pages}쪽</span> : null}
                          <span className="item">{p.opened && p.opened - (p.added ?? 0) > 2 ? `${when(p.opened)} 열어 봄` : `${when(p.added)} 추가`}</span>
                          {inFolder && (
                            <span className="item">
                              <Icon name="folder" size={14} />
                              {inFolder.name}
                            </span>
                          )}
                          {isOpen && <span className="item open">열려 있음</span>}
                          {props.kept?.has(p.sha) && <span className="item">폰에 있음</span>}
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
                    <IconButton
                      icon="more_horizontal"
                      label={`${titleOf(p)} 더 보기`}
                      aria-expanded={menuFor === p.sha}
                      onClick={() => {
                        setMoveFor(null);
                        setMenuFor(menuFor === p.sha ? null : p.sha);
                      }}
                    />
                    <Menu
                      open={menuFor === p.sha}
                      onClose={() => {
                        setMenuFor(null);
                        setMoveFor(null);
                      }}
                      label={moveFor === p.sha ? "옮길 폴더" : "논문 관리"}
                      className={`lib-menu ${moveFor === p.sha ? "picker" : ""}`}
                    >
                      {moveFor === p.sha ? (
                        <FolderPicker
                          tree={tree}
                          current={p.folder !== null && tree.byId.has(p.folder) ? p.folder : null}
                          onPick={(to) => {
                            setMenuFor(null);
                            setMoveFor(null);
                            props.onMovePapers([p.sha], to);
                          }}
                        />
                      ) : (
                        <>
                          <button type="button" role="menuitem" onClick={() => setMoveFor(p.sha)}>
                            <Icon name="folder_move" size={16} />
                            폴더로 옮기기
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuFor(null);
                              props.onSkim(p, !p.skimDone);
                            }}
                          >
                            <Icon name="checkmark_circle" size={16} />
                            {p.skimDone ? "훑고 끝 표시 지우기" : "훑은 걸로 끝내기"}
                          </button>
                          {!phone && (
                            <>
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
                                파일 위치 열기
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
                            </>
                          )}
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
                        </>
                      )}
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
                            props.onRemove([p]);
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
          </>
          )}
        </div>
      </main>
      {drag.ghostEl}
    </>
  );
}
