// The phone's tools step aside while the reader scrolls down the paper, and come back on the way
// up, at either end, or with a tap on an empty spot.
import { useEffect, useMemo, useRef, useState } from "react";

export function useHideBar() {
  const [hidden, setHidden] = useState(false);
  const from = useRef(0);
  const last = useRef(0);
  const down = useRef(true);
  // only a scroll made by hand hides them: opening a paper or jumping to a sentence scrolls too
  const hand = useRef(0);
  useEffect(() => {
    const mark = () => (hand.current = Date.now());
    window.addEventListener("touchmove", mark, { passive: true });
    window.addEventListener("wheel", mark, { passive: true });
    return () => {
      window.removeEventListener("touchmove", mark);
      window.removeEventListener("wheel", mark);
    };
  }, []);
  const actions = useMemo(
    () => ({
      track(el: HTMLElement) {
        const top = el.scrollTop;
        const goingDown = top > last.current;
        if (goingDown !== down.current) {
          down.current = goingDown;
          from.current = last.current;
        }
        last.current = top;
        if (Date.now() - hand.current > 1500) {
          from.current = top;
          return;
        }
        if (top < 40 || top + el.clientHeight > el.scrollHeight - 40) return setHidden(false);
        if (Math.abs(top - from.current) > 36) setHidden(goingDown);
      },
      toggle: () => setHidden((v) => !v),
      show: () => setHidden(false),
    }),
    [],
  );
  return { hidden, ...actions };
}
