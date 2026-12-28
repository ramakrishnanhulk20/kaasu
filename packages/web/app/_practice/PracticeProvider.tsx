"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type { Practice, PracticeState } from "../_chain/practice.ts";
import { stageOf } from "../_chain/stage.ts";
import type { Stage } from "../_chain/stage.ts";

const REFRESH_MS = 20_000;
const TICK_MS = 250;

/** What the screens show before the engine, which carries the Stellar library, has arrived. */
const BLANK: PracticeState = {
  opened: false,
  who: null,
  plan: null,
  pool: null,
  purses: null,
  payments: [],
  ending: null,
  busy: null,
  failure: null,
  last: null,
};

export type PracticeView = {
  /** Null until the engine has loaded. */
  practice: Practice | null;
  /** The engine itself could not be loaded. `reload` tries again. */
  broken: boolean;
  reload: () => void;
  state: PracticeState;
  /** The network's time in seconds. */
  now: number;
  /** Null while there is no plan. */
  stage: Stage | null;
};

const Context = createContext<PracticeView | null>(null);

/**
 * One practice plan for all the app screens, so the necklace, the counter and
 * the shop can never tell different stories. It lives above the pages, and
 * walking from one to the other keeps a payment that is still on its way.
 */
export function PracticeProvider({ children }: { children: ReactNode }) {
  const [practice, setPractice] = useState<Practice | null>(null);
  const [broken, setBroken] = useState(false);
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    let alive = true;
    setBroken(false);
    Promise.all([import("../_chain/practice.ts"), import("../_chain/goldPrice.ts")])
      .then(([{ Practice: Engine }, { freshPriceBeforePaying }]) => {
        if (!alive) return;
        const next = new Engine(browserStorage(), freshPriceBeforePaying);
        setPractice(next);
        void next.open();
      })
      .catch((error: unknown) => {
        if (!alive) return;
        console.error("The practice plan could not be loaded.", error);
        setBroken(true);
      });
    return () => {
      alive = false;
    };
  }, [turn]);

  const subscribe = useCallback((listener: () => void) => practice?.subscribe(listener) ?? (() => {}), [practice]);
  const state = useSyncExternalStore(
    subscribe,
    () => practice?.state ?? BLANK,
    () => BLANK,
  );

  const [now, setNow] = useState(0);
  const ticking = state.plan?.open === true;
  useEffect(() => {
    if (practice === null) return;
    const tick = () => setNow(practice.now());
    tick();
    if (!ticking) return;
    const timer = setInterval(tick, TICK_MS);
    return () => clearInterval(timer);
  }, [practice, ticking]);

  const { plan } = state;
  const stage = useMemo(() => (plan === null ? null : stageOf(plan, now)), [plan, now]);

  // A border the clock has crossed may have changed the plan on the network, by the other side's hand.
  const border = stage === null ? "none" : `${stage.kind}:${"month" in stage ? stage.month : ""}`;
  useEffect(() => {
    if (practice === null || !ticking) return;
    void practice.refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && practice.state.busy === null) void practice.refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [practice, ticking, border]);

  const reload = useCallback(() => setTurn((value) => value + 1), []);
  const view = useMemo(() => ({ practice, broken, reload, state, now, stage }), [practice, broken, reload, state, now, stage]);
  return <Context value={view}>{children}</Context>;
}

export function usePractice(): PracticeView {
  const view = useContext(Context);
  if (view === null) throw new Error("usePractice needs PracticeProvider above it");
  return view;
}

/** Null where the browser refuses storage. The practice then lasts as long as the page. */
function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
