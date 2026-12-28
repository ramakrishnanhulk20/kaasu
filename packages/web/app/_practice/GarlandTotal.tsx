"use client";

import { useEffect, useRef, useState } from "react";
import { grams4 } from "../_chain/figures.ts";

const COUNT_MS = 600;

/** Counts up to a larger figure over 0.6 s. A smaller or equal figure, or a wish for less motion, shows at once. */
function useCountUp(target: bigint): bigint {
  const [shown, setShown] = useState(0n);
  const current = useRef(0n);

  useEffect(() => {
    const from = current.current;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (calm || target <= from) {
      current.current = target;
      setShown(target);
      return;
    }
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const part = Math.min(1, (now - started) / COUNT_MS);
      const eased = 1 - (1 - part) ** 3;
      const value = from + ((target - from) * BigInt(Math.round(eased * 1000))) / 1000n;
      current.current = value;
      setShown(value);
      if (part < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  return shown;
}

/** The grams in the middle of the garland, below the necklace. */
export function GarlandTotal({ grams, home }: { grams: bigint; home: boolean }) {
  const shown = useCountUp(grams);
  return (
    <div className="pr-total">
      <p className="pr-total-number">{`${grams4(shown)} g`}</p>
      <p className="pr-total-line">{home ? "home" : "saved in your name"}</p>
    </div>
  );
}
