import { isTauri } from "../engine";
import { Icon, IconButton, Wordmark } from "../ui";

export interface TabInfo {
  sha: string;
  title: string;
}

async function win(action: "minimize" | "toggleMaximize" | "close") {
  if (!isTauri()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow()[action]();
}

export function TitleBar(props: {
  tabs: TabInfo[];
  active: string | null;
  onSelect: (sha: string) => void;
  onClose: (sha: string) => void;
  onOpen: () => void;
  onLibrary: () => void;
  home: "library" | "feed";
  onFeed: () => void;
  feedCount: number;
  streak: { count: number; met: boolean } | null;
  onStreak: () => void;
  onHelp: () => void;
}) {
  const { tabs, active, onSelect, onClose, onOpen } = props;
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="brand" data-tauri-drag-region>
        <Wordmark height={32} />
      </div>
      <div className="tabs" role="tablist" aria-label="열린 논문" data-tauri-drag-region>
        <div
          role="tab"
          tabIndex={0}
          aria-selected={active === null && props.home === "library"}
          className="tab lib"
          onClick={props.onLibrary}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && props.onLibrary()}
        >
          <Icon name="library" size={16} />
          <span className="label">라이브러리</span>
        </div>
        <div
          role="tab"
          tabIndex={0}
          aria-selected={active === null && props.home === "feed"}
          className="tab lib"
          data-tour="feed-tab"
          onClick={props.onFeed}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && props.onFeed()}
        >
          <Icon name="news" size={16} />
          <span className="label">피드</span>
          {props.feedCount > 0 && <span className="tab-count" aria-label={`새 논문 ${props.feedCount}편`}>{props.feedCount}</span>}
        </div>
        {tabs.map((t) => (
          <div
            key={t.sha}
            role="tab"
            tabIndex={0}
            aria-selected={t.sha === active}
            className="tab"
            title={t.title}
            onClick={() => onSelect(t.sha)}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onSelect(t.sha)}
            onAuxClick={(e) => e.button === 1 && onClose(t.sha)}
          >
            <span className="label">{t.title}</span>
            <button
              type="button"
              className="x"
              aria-label={`${t.title} 닫기`}
              onClick={(e) => {
                e.stopPropagation();
                onClose(t.sha);
              }}
              style={{ border: 0, background: "transparent", padding: 0 }}
            >
              <Icon name="dismiss" size={12} />
            </button>
          </div>
        ))}
        <IconButton icon="add" label="PDF 추가" iconSize={16} style={{ width: 30, height: 30 }} onClick={onOpen} />
      </div>
      <IconButton icon="question_circle" label="도움말 (F1)" data-tour="help" iconSize={18} style={{ width: 30, height: 30, marginRight: 2 }} onClick={props.onHelp} />
      {props.streak && (
        <button type="button" className={`streak-chip ${props.streak.met ? "met" : ""}`} onClick={props.onStreak} title={props.streak.met ? "오늘 목표를 채웠어요" : "오늘 목표를 채우면 이어져요"}>
          <Icon name={props.streak.met ? "fire_filled" : "fire"} size={16} />
          {props.streak.count}일
        </button>
      )}
      <div className="winctl">
        <button type="button" aria-label="최소화" onClick={() => win("minimize")}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 5.5H10" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
        <button type="button" aria-label="최대화" onClick={() => win("toggleMaximize")}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect x="0.5" y="0.5" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
        <button type="button" className="close" aria-label="닫기" onClick={() => win("close")}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
      </div>
    </header>
  );
}
