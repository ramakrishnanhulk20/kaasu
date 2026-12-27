"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

type State = "ready" | "armed" | "seen";

/**
 * Wraps a block whose parts enter one after another when it comes into view, once.
 * It starts as "ready", which shows everything, so a visitor with no script or with reduced
 * motion never waits for anything. Only a browser that can watch the window hides the parts
 * (armed) and lets them in (seen).
 */
export function Seen({ children, className, threshold = 0 }: { children: ReactNode; className?: string; threshold?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<State>("ready");

  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    if (typeof IntersectionObserver === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setState("armed");
    const watcher = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setState("seen");
        watcher.disconnect();
      },
      // The bottom edge is pulled up a little so the entrance is not spent on a block that only just peeks in.
      { threshold, rootMargin: "0px 0px -12% 0px" },
    );
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [threshold]);

  return (
    <div ref={box} className={className} data-state={state}>
      {children}
    </div>
  );
}
