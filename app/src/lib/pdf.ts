// Draws the real PDF pages with PDF.js and maps the engine's sentence boxes onto them.
// The engine (PyMuPDF) gives boxes in PDF points from the page's top-left corner,
// which is the same frame PDF.js uses for an unrotated viewport, times the scale.
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { Rect } from "../types";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type { PDFDocumentProxy };

/** Open a PDF by its address, or (on the phone) from bytes that the phone keeps. */
export async function loadPdf(src: string | Uint8Array): Promise<PDFDocumentProxy> {
  const base = new URL("pdfjs/", document.baseURI).href;
  return pdfjs.getDocument({
    // PDF.js takes the bytes over to its worker: hand it a copy, so the kept copy stays whole
    ...(typeof src === "string" ? { url: src } : { data: src.slice() }),
    cMapUrl: base + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: base + "standard_fonts/",
    wasmUrl: base + "wasm/",
    iccUrl: base + "iccs/",
  }).promise;
}

/** Render one page into a canvas sized for the screen's pixel density. */
export async function renderPage(
  doc: PDFDocumentProxy,
  pageIndex: number,
  canvas: HTMLCanvasElement,
  scale: number,
): Promise<{ width: number; height: number; task: RenderTask }> {
  const page = await doc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale });
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  const task = page.render({
    canvas,
    viewport,
    transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
  });
  return { width: viewport.width, height: viewport.height, task };
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Convert engine boxes on one page to CSS pixels at the given scale, padded a little. */
export function boxesOnPage(rects: Rect[], pageIndex: number, scale: number, pad = 1): Box[] {
  return rects
    .filter((r) => r[0] === pageIndex)
    .map(([, x0, y0, x1, y1]) => ({
      left: x0 * scale - pad,
      top: y0 * scale - pad,
      width: (x1 - x0) * scale + pad * 2,
      height: (y1 - y0) * scale + pad * 2,
    }));
}

/** The scale that fits a page of this width (in points) into the available CSS width. */
export const fitWidth = (pageWidthPt: number, availablePx: number, max = 2.5) =>
  Math.min(max, Math.max(0.5, availablePx / pageWidthPt));

/** Draw one part of a page, `width` CSS pixels wide, with some boxes of it painted out. */
export async function renderCrop(
  doc: PDFDocumentProxy,
  pageIndex: number,
  box: [number, number, number, number],
  hide: [number, number, number, number][],
  canvas: HTMLCanvasElement,
  width: number,
): Promise<RenderTask> {
  const page = await doc.getPage(pageIndex + 1);
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const scale = (width * dpr) / (box[2] - box[0]);
  const viewport = page.getViewport({ scale, offsetX: -box[0] * scale, offsetY: -box[1] * scale });
  canvas.width = Math.round((box[2] - box[0]) * scale);
  canvas.height = Math.round((box[3] - box[1]) * scale);
  const task = page.render({ canvas, viewport });
  task.promise.then(
    () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#fff";
      for (const h of hide) ctx.fillRect((h[0] - box[0]) * scale, (h[1] - box[1]) * scale, (h[2] - h[0]) * scale, (h[3] - h[1]) * scale);
    },
    () => {},
  );
  return task;
}
