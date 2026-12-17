// Figures of a paper: a strip to swipe through (up to ten), and a full-window view on click.
import { useCallback, useEffect, useRef, useState } from "react";
import type { FigureInfo } from "../types";
import { Icon, IconButton, useFocusTrap } from "../ui";
import { reducedMotion } from "../lib/motion";

export function FigureStrip(props: { figs: FigureInfo[]; src: (f: FigureInfo) => string; onOpen: (i: number, from: HTMLElement | null) => void }) {
  const { figs } = props;
  const strip = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const go = (i: number) => {
    const el = strip.current;
    if (!el) return;
    const n = Math.max(0, Math.min(figs.length - 1, i));
    el.scrollTo({ left: n * el.clientWidth, behavior: reducedMotion() ? "auto" : "smooth" });
  };
  return (
    <div className="figs">
      <div className="fig-frame">
        <div
          ref={strip}
          className="fig-strip"
          onScroll={(e) => {
            const el = e.currentTarget;
            setAt(Math.round(el.scrollLeft / Math.max(el.clientWidth, 1)));
          }}
        >
          {figs.map((f, i) => (
            <button key={f.file} type="button" className="fig-slide" aria-label={`그림 ${i + 1} 크게 보기`} onClick={(e) => props.onOpen(i, e.currentTarget.querySelector("img"))}>
              <img src={props.src(f)} alt={f.caption || `그림 ${i + 1}`} loading="lazy" draggable={false} />
            </button>
          ))}
        </div>
        {figs.length > 1 && (
          <>
            <span className="fig-count">
              {at + 1}/{figs.length}
            </span>
            {at > 0 && (
              <button type="button" className="fig-nav prev" aria-label="이전 그림" onClick={() => go(at - 1)}>
                <Icon name="chevron_down" size={18} />
              </button>
            )}
            {at < figs.length - 1 && (
              <button type="button" className="fig-nav next" aria-label="다음 그림" onClick={() => go(at + 1)}>
                <Icon name="chevron_down" size={18} />
              </button>
            )}
          </>
        )}
      </div>
      {figs.length > 1 && (
        <div className="fig-dots" aria-hidden="true">
          {figs.map((f, i) => (
            <span key={f.file} className={i === at ? "on" : ""} />
          ))}
        </div>
      )}
      {figs[at]?.caption && <p className="fig-cap">{figs[at].caption}</p>}
    </div>
  );
}

export function FigureViewer(props: { figs: FigureInfo[]; start: number; src: (f: FigureInfo) => string; title: string; onClose: (at: number) => void }) {
  const { figs } = props;
  const [at, setAt] = useState(props.start);
  const onClose = useCallback(() => props.onClose(at), [props, at]);
  const go = useCallback((d: number) => setAt((x) => Math.max(0, Math.min(figs.length - 1, x + d))), [figs.length]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [go, onClose]);
  const f = figs[at];
  const box = useRef<HTMLDivElement>(null);
  useFocusTrap(box);
  return (
    <div ref={box} className="viewer" role="dialog" aria-modal="true" aria-label={`${props.title} 그림`} onClick={onClose}>
      <div className="viewer-top" onClick={(e) => e.stopPropagation()}>
        <span className="viewer-title">{props.title}</span>
        <span className="viewer-count">
          {at + 1} / {figs.length}
        </span>
        <IconButton icon="dismiss" label="닫기" onClick={onClose} />
      </div>
      <div className="viewer-stage">
        {at > 0 && (
          <button type="button" className="viewer-nav prev" aria-label="이전 그림" onClick={(e) => (e.stopPropagation(), go(-1))}>
            <Icon name="chevron_down" size={22} />
          </button>
        )}
        <img src={props.src(f)} alt={f.caption || `그림 ${at + 1}`} onClick={(e) => e.stopPropagation()} draggable={false} style={{ viewTransitionName: "fig" }} />
        {at < figs.length - 1 && (
          <button type="button" className="viewer-nav next" aria-label="다음 그림" onClick={(e) => (e.stopPropagation(), go(1))}>
            <Icon name="chevron_down" size={22} />
          </button>
        )}
      </div>
      {f.caption && (
        <p className="viewer-cap" onClick={(e) => e.stopPropagation()}>
          {f.caption}
        </p>
      )}
    </div>
  );
}
