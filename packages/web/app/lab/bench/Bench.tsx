"use client";

import { Anek_Tamil } from "next/font/google";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import firstPayment from "../../../../../proof/first-payment.json";
import { Necklace } from "../../_necklace/Necklace";
import { BIG_COIN, BOX } from "../../_necklace/geometry";
import type { NecklaceProps } from "../../_necklace/types";

const anek = Anek_Tamil({ subsets: ["latin", "tamil"], axes: ["wdth"], display: "swap" });

/** The grams a first payment really bought, cut to four decimals. Cut, not rounded, so the screen never shows more gold than there is. */
const GRAMS = firstPayment.planGrams.slice(0, 6);

type Story = Pick<NecklaceProps, "phase" | "paid" | "face" | "touch" | "lookKey">;

/** The figures "New figure" steps through: no quote yet, the real one, and a price that moved a little. */
const FIGURES = [null, GRAMS, "0.8702"];

const START: Story = { phase: "idle", paid: 0, face: { month: 1, grams: GRAMS }, touch: "none", lookKey: "bench" };

export type BenchActions = {
  payOk: () => void;
  payFails: () => void;
  paySlow: () => void;
  shut: () => void;
  pull: () => void;
  refuse: () => void;
  leave: () => void;
  home: () => void;
  startAgain: () => void;
  startEmpty: () => void;
  newFigure: () => void;
  leftovers: () => Promise<{ geometries: number; textures: number }[]>;
  set: (props: Partial<Story>) => void;
  remount: () => void;
  state: () => Story;
};

declare global {
  interface Window {
    bench?: BenchActions;
  }
}

const BUTTONS: { label: string; action: keyof Omit<BenchActions, "set" | "remount" | "state" | "leftovers"> }[] = [
  { label: "Pay ok", action: "payOk" },
  { label: "Pay fails", action: "payFails" },
  { label: "Shut", action: "shut" },
  { label: "Pull", action: "pull" },
  { label: "Refuse", action: "refuse" },
  { label: "Leave", action: "leave" },
  { label: "Home", action: "home" },
  { label: "Start again", action: "startAgain" },
  { label: "Pay slow", action: "paySlow" },
  { label: "Start empty", action: "startEmpty" },
  { label: "New figure", action: "newFigure" },
];

export function Bench() {
  const stage = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [story, setStory] = useState<Story>(START);
  const [generation, setGeneration] = useState(0);
  const current = useRef(story);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const actions = useRef<BenchActions | null>(null);

  useEffect(() => {
    current.current = story;
  }, [story]);

  useEffect(() => {
    const stop = () => {
      for (const timer of timers.current) clearTimeout(timer);
      timers.current = [];
    };
    const to = (phase: Story["phase"]) => () => {
      stop();
      setStory((now) => ({ ...now, phase }));
    };
    const pay = (works: boolean, ms: number) => {
      if (current.current.phase !== "idle" || current.current.paid >= 11) return;
      setStory((now) => ({ ...now, phase: "paying" }));
      timers.current.push(
        setTimeout(() => {
          setStory((now) =>
            works
              ? { ...now, phase: "idle", paid: now.paid + 1, face: { month: now.paid + 2, grams: GRAMS } }
              : { ...now, phase: "idle" },
          );
        }, ms),
      );
    };
    const made: BenchActions = {
      payOk: () => pay(true, 1200),
      payFails: () => pay(false, 1200),
      paySlow: () => pay(true, 6000),
      shut: to("shut"),
      pull: to("pulling"),
      refuse: to("refused"),
      leave: to("leaving"),
      home: to("home"),
      startAgain: () => {
        stop();
        setStory((now) => ({ ...START, lookKey: now.lookKey }));
      },
      startEmpty: () => {
        stop();
        setStory((now) => ({ ...START, face: { month: 1, grams: null }, lookKey: now.lookKey }));
      },
      newFigure: () => {
        const at = FIGURES.indexOf(current.current.face.grams);
        const grams = FIGURES[(at + 1) % FIGURES.length] ?? null;
        setStory((now) => ({ ...now, face: { ...now.face, grams } }));
      },
      leftovers: async () => (await import("../../_necklace/scene")).leftovers,
      set: (props) => {
        stop();
        setStory((now) => ({ ...now, ...props }));
      },
      remount: () => setGeneration((n) => n + 1),
      state: () => current.current,
    };
    actions.current = made;
    window.bench = made;
    return () => {
      stop();
      delete window.bench;
    };
  }, []);

  const stageStyle = {
    "--stage-metal": "#1d4a39",
    "--font-display": anek.style.fontFamily,
    "--display-weight": "700",
  } as CSSProperties;

  const coin = {
    left: `${((BIG_COIN.x - BIG_COIN.r) / BOX.width) * 100}%`,
    top: `${((BIG_COIN.y - BIG_COIN.r) / BOX.height) * 100}%`,
    width: `${((BIG_COIN.r * 2) / BOX.width) * 100}%`,
    height: `${((BIG_COIN.r * 2) / BOX.height) * 100}%`,
  };
  const touch = (value: Story["touch"]) => () => setStory((now) => ({ ...now, touch: value }));

  return (
    <main className="mx-auto w-full max-w-[1344px] p-4">
      <div
        ref={stage}
        style={stageStyle}
        className={`${anek.className} relative w-full overflow-hidden rounded-3xl bg-[#0f3527] px-4 py-5 min-[900px]:h-[740px] min-[900px]:p-0`}
      >
        <div
          ref={box}
          className="relative mx-auto aspect-[640/560] w-full min-[900px]:absolute min-[900px]:top-5 min-[900px]:right-4 min-[900px]:mx-0 min-[900px]:aspect-auto min-[900px]:h-[560px] min-[900px]:w-[640px]"
        >
          <div
            aria-hidden="true"
            style={coin}
            className="absolute z-10 rounded-full"
            onPointerEnter={touch("hover")}
            onPointerLeave={touch("none")}
            onPointerDown={touch("press")}
            onPointerUp={touch("hover")}
          />
        </div>
        <Necklace
          key={generation}
          stage={stage}
          box={box}
          phase={story.phase}
          paid={story.paid}
          face={story.face}
          touch={story.touch}
          lookKey={story.lookKey}
        />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {BUTTONS.map(({ label, action }) => (
          <button
            key={action}
            type="button"
            onClick={() => actions.current?.[action]()}
            className="cursor-pointer rounded-lg bg-green px-4 py-2 text-white hover:bg-green-hover"
          >
            {label}
          </button>
        ))}
      </div>
    </main>
  );
}
