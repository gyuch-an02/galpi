// Small shared pieces: icons, the silk ribbon, the wordmark, icon buttons, menus that close on outside click.
import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from "react";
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
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const target = e.target as Element;
      if (!ref.current || ref.current.contains(target)) return;
      // the button that opened this popup toggles it itself; closing here would let its click open it again
      if (target.closest?.('[aria-expanded="true"]')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const t = setTimeout(() => window.addEventListener("pointerdown", down), 0);
    window.addEventListener("keydown", key);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open, onClose]);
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
