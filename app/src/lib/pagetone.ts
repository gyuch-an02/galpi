// How PDF pages look in the dark theme: as printed, dimmed (the default), or inverted to dark paper.
export type PageTone = "plain" | "soft" | "invert";

export function loadPageTone(): PageTone {
  const v = localStorage.getItem("galpi:pagetone");
  return v === "plain" || v === "invert" ? v : "soft";
}

export function applyPageTone(v: PageTone) {
  localStorage.setItem("galpi:pagetone", v);
  document.documentElement.dataset.page = v;
}
