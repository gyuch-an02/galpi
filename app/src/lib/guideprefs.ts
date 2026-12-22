// Which parts of the reading companion are on. Kept on this device; every part can be turned off.
import { useSyncExternalStore } from "react";

export interface GuidePrefs {
  /** cards that talk the reader through the paper */
  cards: boolean;
  /** a guess at the result before reading it */
  predict: boolean;
  /** the story so far, on coming back to a paper */
  recap: boolean;
  /** where the cards are, down the side of the paper */
  map: boolean;
}

const KEY = "galpi:guide";
const ALL: GuidePrefs = { cards: true, predict: true, recap: true, map: true };

function load(): GuidePrefs {
  try {
    return { ...ALL, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return ALL;
  }
}

let now = load();
const heard = new Set<() => void>();

export function setGuidePrefs(patch: Partial<GuidePrefs>) {
  now = { ...now, ...patch };
  localStorage.setItem(KEY, JSON.stringify(now));
  heard.forEach((f) => f());
}

export function useGuidePrefs(): GuidePrefs {
  return useSyncExternalStore(
    (f) => {
      heard.add(f);
      return () => heard.delete(f);
    },
    () => now,
  );
}
