// Small shared pieces: icons, the silk ribbon, the wordmark, icon buttons, menus that close on outside click.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type ButtonHTMLAttributes } from "react";
import { ICONS, type IconName } from "./assets/icons";
import { WORDMARK_INNER, WORDMARK_STROKE, WORDMARK_VIEWBOX } from "./assets/wordmark";
import { GMARK_PATHS, GMARK_STROKE, GMARK_TILE, GMARK_VIEWBOX } from "./assets/gmark";

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const ic = ICONS[name];
  if (!ic) return null;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${ic.size} ${ic.size}`} fill="currentColor" aria-hidden="true" style={{ flex: "none" }}>
      {ic.d.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

/** The bookmark mark: a flat accent-coloured bookmark with a small notch. */
export function Ribbon({ w, h, style, color }: { w: number; h: number; style?: React.CSSProperties; color?: string }) {
  const notch = Math.min(w * 0.4, h * 0.22);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" style={{ flex: "none", display: "block", ...style }}>
      <path d={`M0 0H${w}V${h}L${(w / 2).toFixed(1)} ${(h - notch).toFixed(1)}L0 ${h}Z`} fill={color ?? "var(--ribbon)"} />
    </svg>
  );
}

export function Wordmark({ height = 32 }: { height?: number }) {
  const vb = WORDMARK_VIEWBOX.split(" ").map(Number);
  const width = Math.round((height * vb[2]) / vb[3]);
  const stroke = WORDMARK_STROKE ? { stroke: "currentColor", strokeWidth: WORDMARK_STROKE, strokeLinejoin: "round" as const, strokeLinecap: "round" as const } : {};
  return (
    <svg role="img" aria-label="Galpi" width={width} height={height} viewBox={WORDMARK_VIEWBOX} style={{ display: "block" }}>
      <g fill="currentColor" {...stroke} dangerouslySetInnerHTML={{ __html: WORDMARK_INNER }} />
    </svg>
  );
}

type IBtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; size?: "sm" | "md"; iconSize?: number };

export function IconButton({ icon, label, size = "md", iconSize, className, ...rest }: IBtnProps) {
  return (
    <button type="button" aria-label={label} title={label} className={`ibtn ${size === "sm" ? "sm" : ""} ${className ?? ""}`} {...rest}>
      <Icon name={icon} size={iconSize ?? (size === "sm" ? 16 : 20)} />
    </button>
  );
}

/** Close a popover when the user clicks outside it or presses Escape. */
export function useDismiss(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  // the listeners stay put while the popover is open: re-adding them on every render would drop an
  // Escape whose earlier listener (the desk's own) re-renders the page before this one's turn
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const target = e.target as Element;
      if (!ref.current || ref.current.contains(target)) return;
      // the button that opened this popup toggles it itself; closing here would let its click open it again
      if (target.closest?.('[aria-expanded="true"]')) return;
      close.current();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    const t = setTimeout(() => window.addEventListener("pointerdown", down), 0);
    window.addEventListener("keydown", key);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  return ref;
}

export function Menu({ open, onClose, children, className, label }: { open: boolean; onClose: () => void; children: ReactNode; className?: string; label: string }) {
  const ref = useDismiss(open, onClose);
  if (!open) return null;
  return (
    <div ref={ref} role="menu" aria-label={label} className={`menu ${className ?? ""}`}>
      {children}
    </div>
  );
}

/** The app icon in small: a white G on the green tile. Marks Galpi's AI answers and the windows it opens. */
export function GMark({ size = 16, title }: { size?: number; title?: string }) {
  const t = GMARK_TILE;
  return (
    <svg
      width={size}
      height={size}
      viewBox={GMARK_VIEWBOX}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      style={{ flex: "none", display: "block" }}
    >
      <rect x={t.x} y={t.y} width={t.size} height={t.size} rx={t.rx} fill="#1E5A46" />
      <g fill="#F4F7F5" stroke="#F4F7F5" strokeWidth={GMARK_STROKE} strokeLinejoin="round">
        {GMARK_PATHS.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
    </svg>
  );
}

/**
 * A drag handle on the edge of a side panel. It changes a CSS width variable on `host` while dragging
 * (so the paper does not re-render on every move) and reports the final width once, on release.
 * The panel grows toward the desk: `grow` is +1 for a panel on the left, -1 for one on the right.
 */
export function Resizer(props: {
  label: string;
  host: () => HTMLElement | null;
  cssVar: string;
  width: number;
  min: number;
  max: (host: HTMLElement) => number;
  grow: 1 | -1;
  fallback: number;
  onCommit: (w: number) => void;
}) {
  const { label, host, cssVar, width, min, max, grow, fallback, onCommit } = props;
  const drag = useRef<{ x: number; w: number; hi: number; last: number } | null>(null);
  const clamp = (w: number, hi: number) => Math.round(Math.max(min, Math.min(hi, w)));
  const limit = () => {
    const h = host();
    return h ? Math.max(min, max(h)) : width;
  };
  return (
    <div
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      tabIndex={0}
      title="끌어서 폭을 바꿔요. 두 번 누르면 처음 폭으로 돌아가요."
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, w: width, hi: limit(), last: width };
        e.currentTarget.classList.add("dragging");
        document.documentElement.classList.add("resizing");
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.last = clamp(d.w + grow * (e.clientX - d.x), d.hi);
        host()?.style.setProperty(cssVar, `${d.last}px`);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d) return;
        drag.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
        e.currentTarget.classList.remove("dragging");
        document.documentElement.classList.remove("resizing");
        onCommit(d.last);
      }}
      onPointerCancel={(e) => {
        drag.current = null;
        e.currentTarget.classList.remove("dragging");
        document.documentElement.classList.remove("resizing");
        host()?.style.setProperty(cssVar, `${width}px`);
      }}
      onDoubleClick={() => onCommit(clamp(fallback, limit()))}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const dir = e.key === "ArrowRight" ? 1 : -1;
          onCommit(clamp(width + grow * dir * step, limit()));
        }
      }}
    />
  );
}

/** An on/off switch with its label; the whole row toggles. */
export function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  return (
    <button
      type="button"
      role="switch"
      className="toggle"
      aria-checked={props.checked}
      disabled={props.disabled}
      title={props.hint}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="toggle-label">{props.label}</span>
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-knob" />
      </span>
    </button>
  );
}

/**
 * Keeps the keyboard inside an open dialog: focus moves in when it opens (to the first control, or
 * the dialog itself), Tab cycles within it, and focus goes back to what had it when the dialog closes.
 */
export function useFocusTrap(ref: React.RefObject<HTMLElement | null>, deps: unknown[] = []) {
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const before = document.activeElement as HTMLElement | null;
    const focusables = () =>
      [...box.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(
        (el) => el.offsetParent !== null,
      );
    if (!box.contains(document.activeElement)) {
      if (!box.hasAttribute("tabindex")) box.setAttribute("tabindex", "-1");
      // the close button comes first in the markup; start on the dialog itself so Enter does not close it
      box.focus({ preventScroll: true });
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const list = focusables();
      if (!list.length) return e.preventDefault();
      const first = list[0];
      const last = list[list.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === box)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (at === last || !box.contains(at))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/**
 * A pop-up the reader can move by its header and resize from its lower-right corner.
 * The size is remembered per kind of pop-up; the place is not, since each opens by what it explains.
 */
export function useFloating(kind: string, el: React.RefObject<HTMLElement | null>, min = { w: 300, h: 180 }) {
  const key = `galpi:pop-size:${kind}`;
  const [off, setOff] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState<{ w: number; h: number } | null>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) || "null");
      return v && v.w > 0 && v.h > 0 ? v : null;
    } catch {
      return null;
    }
  });
  // a pop-up that opened upward is held by its bottom; once resized it is held by its top, so it grows downward
  const [top, setTop] = useState<number | null>(null);

  const follow = (e: React.PointerEvent, move: (dx: number, dy: number) => void, done?: () => void) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    document.body.classList.add("dragging");
    const onMove = (ev: PointerEvent) => move(ev.clientX - x0, ev.clientY - y0);
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("dragging");
      done?.();
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };

  const onHeadDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest("button, input, textarea, a, select, .pop-text-menu")) return;
    const start = off;
    follow(e, (dx, dy) => setOff({ x: start.x + dx, y: start.y + dy }));
  };

  const onGripDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !el.current) return;
    // a pop-up scaled with the paper is sized in its own units, so the corner stays under the pointer
    const k = parseFloat(getComputedStyle(el.current).scale) || 1;
    const w0 = el.current.offsetWidth;
    const h0 = el.current.offsetHeight;
    if (top === null && getComputedStyle(el.current).bottom !== "auto") setTop(el.current.offsetTop);
    let last = { w: w0, h: h0 };
    follow(
      e,
      (dx, dy) => {
        last = {
          w: Math.round(Math.min(Math.max(w0 + dx / k, min.w), (window.innerWidth - 40) / k)),
          h: Math.round(Math.min(Math.max(h0 + dy / k, min.h), (window.innerHeight - 60) / k)),
        };
        setSize(last);
      },
      () => {
        try {
          localStorage.setItem(key, JSON.stringify(last));
        } catch {
          /* only a convenience */
        }
      },
    );
  };

  const style: React.CSSProperties = {
    translate: off.x || off.y ? `${off.x}px ${off.y}px` : undefined,
    ...(size ? { width: size.w, height: size.h, maxHeight: "none" } : {}),
    ...(top !== null ? { top, bottom: "auto" } : {}),
  };
  const grip = <span className="pop-grip" aria-hidden="true" onPointerDown={onGripDown} />;
  return { style, onHeadDown, grip };
}

// ---- text size of the pop-ups on the paper: one setting for all of them ----------------------
const POP_TEXT_KEY = "galpi:pop-text";
const POP_TEXT_MIN = 0.5;
const POP_TEXT_MAX = 1.6;
const popTextListeners = new Set<() => void>();
function readPopText(): number {
  try {
    const v = parseFloat(localStorage.getItem(POP_TEXT_KEY) || "");
    return v >= POP_TEXT_MIN && v <= POP_TEXT_MAX ? v : 1;
  } catch {
    return 1;
  }
}
export function usePopText(): [number, (v: number) => void] {
  const v = useSyncExternalStore(
    (cb) => {
      popTextListeners.add(cb);
      return () => popTextListeners.delete(cb);
    },
    readPopText,
  );
  const set = (n: number) => {
    const next = Math.round(Math.min(POP_TEXT_MAX, Math.max(POP_TEXT_MIN, n)) * 10) / 10;
    try {
      localStorage.setItem(POP_TEXT_KEY, String(next));
    } catch {
      /* only a convenience */
    }
    popTextListeners.forEach((f) => f());
  };
  return [v, set];
}

/** the T at a pop-up's top right: makes the text of every pop-up smaller or larger */
export function PopTextButton() {
  const [open, setOpen] = useState(false);
  const [v, set] = usePopText();
  const ref = useDismiss(open, () => setOpen(false));
  return (
    <span className="pop-text">
      <IconButton icon="text_t" label="글씨 크기" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)} />
      {open && (
        <div ref={ref} className="pop-text-menu" role="group" aria-label="팝업 글씨 크기">
          <button type="button" aria-label="글씨 작게" disabled={v <= POP_TEXT_MIN} onClick={() => set(v - 0.1)}>
            <span style={{ fontSize: 13 }}>가</span>
          </button>
          <span className="val" aria-live="polite">
            {Math.round(v * 100)}%
          </span>
          <button type="button" aria-label="글씨 크게" disabled={v >= POP_TEXT_MAX} onClick={() => set(v + 0.1)}>
            <span style={{ fontSize: 18 }}>가</span>
          </button>
        </div>
      )}
    </span>
  );
}

/** how pop-ups sit on the paper: scaled with it, at the shared text size */
export const PAPER_REF_SCALE = 1.2;
export function paperPopStyle(k: number, text: number, origin: string): React.CSSProperties {
  return { scale: k === 1 ? undefined : String(k), transformOrigin: origin, ["--pop-text" as string]: text, ["--pop-k" as string]: k } as React.CSSProperties;
}

/* ---- keyboard shortcuts: keys drawn as small key caps, each shortcut on a line of its own ---- */

const KEYCAP = /^[\x20-\x7e←→↑↓]+$/;

/** One key cap. */
export function Key(props: { children: string }) {
  return <kbd className="keycap">{props.children}</kbd>;
}

/** "Ctrl+=" as two key caps; a part that is not a key ("휠", "터치패드 핀치") stays words. */
export function Combo(props: { combo: string }) {
  const parts = props.combo === "+" ? ["+"] : props.combo.split(/\+(?!$)/);
  return (
    <span className="combo">
      {parts.map((k, i) => (
        <span key={i} className="combo-part">
          {i > 0 && <span className="combo-plus" aria-hidden="true">+</span>}
          {KEYCAP.test(k) && k.length <= 6 ? <Key>{k}</Key> : <span className="combo-word">{k}</span>}
        </span>
      ))}
    </span>
  );
}

export type KeyHint = { keys: string[]; label: string };

/** Shortcuts beside prose: each one a line of key caps and what they do ("row" packs them on one line). */
export function KeyHints(props: { items: KeyHint[]; row?: boolean; className?: string }) {
  return (
    <ul className={`key-hints ${props.row ? "row" : ""} ${props.className ?? ""}`} aria-label="단축키">
      {props.items.map((h) => (
        <li key={h.keys.join() + h.label}>
          <span className="key-set">
            {h.keys.map((k, i) => (
              <span key={k}>
                {i > 0 && <span className="key-or">{KEYCAP.test(h.keys[i - 1]) && KEYCAP.test(k) && h.keys[i - 1].length === 1 ? "" : "또는"}</span>}
                <Combo combo={k} />
              </span>
            ))}
          </span>
          <span className="key-label">{h.label}</span>
        </li>
      ))}
    </ul>
  );
}

