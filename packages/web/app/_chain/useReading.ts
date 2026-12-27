"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Network } from "@kaasu/client";
import { connect, loadLive } from "./connect";

/** The Stellar library, as the cards receive it once it has loaded. */
export type Live = typeof import("./live.ts");

const REFRESH_MS = 60_000;
/** A figure whose refresh keeps failing stays on show this long, with its age beside it, and no longer. */
const KEEP_MS = 5 * 60_000;

export type Reading<T> = {
  /** Null until the first answer, and again once the last answer is too old to show. */
  value: T | null;
  /** The last try failed. With a value beside it, that value is `minutesOld`. */
  failed: boolean;
  minutesOld: number;
  again: () => void;
};

/**
 * Reads something from the network once `active`, then again every minute while
 * the tab is in view. `key` names what is read: a new key starts over.
 */
export function useReading<T>(key: string, read: (net: Network, live: Live) => Promise<T>, active = true): Reading<T> {
  const [state, setState] = useState<{ value: T | null; failed: boolean; minutesOld: number }>(BLANK);
  const [turn, setTurn] = useState(0);
  const latest = useRef(read);
  latest.current = read;

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let readAt: number | null = null;
    setState(BLANK);

    const look = async () => {
      try {
        const live = await loadLive();
        const value = await latest.current(await connect(), live);
        if (!alive) return;
        readAt = Date.now();
        setState({ value, failed: false, minutesOld: 0 });
      } catch {
        if (!alive) return;
        const age = readAt === null ? Number.POSITIVE_INFINITY : Date.now() - readAt;
        setState((now) => ({
          value: age > KEEP_MS ? null : now.value,
          failed: true,
          minutesOld: Number.isFinite(age) ? Math.floor(age / 60_000) : 0,
        }));
      }
    };

    void look();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void look();
    }, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [key, active, turn]);

  const again = useCallback(() => setTurn((now) => now + 1), []);
  return { ...state, again };
}

const BLANK = { value: null, failed: false, minutesOld: 0 };
