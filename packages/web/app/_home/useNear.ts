"use client";

import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

/**
 * True once the element is within a screen of the window, and stays true.
 * The cards below the first screen read the network only then.
 */
export function useNear<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const watcher = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setNear(true);
        watcher.disconnect();
      },
      { rootMargin: "600px 0px" },
    );
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);
  return [ref, near];
}
