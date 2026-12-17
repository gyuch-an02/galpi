// Shared motion values for animations started from script (the same values live in styles.css).
export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

/** The reader asked the system for less motion. */
export function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
