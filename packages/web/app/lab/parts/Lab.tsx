"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties } from "react";
import { Demo, EMPTY_STATE, grams4 } from "../flow";
import type { Coin } from "../flow";
import { Necklace } from "../necklace/Necklace";
import type { NecklaceProps } from "../necklace/types";
import { Actions } from "./Actions";
import { BigWords } from "./BigWords";
import { Caption } from "./Caption";
import { BigCoinButton, GoldCoinButtons } from "./CoinButtons";
import { KolamLines } from "./KolamLines";
import { LookSwitch, readStageColour, readTypeface } from "./LookSwitch";
import type { StageColour, Typeface } from "./LookSwitch";
import { CoinGlyph } from "./Mark";
import { Nav } from "./Nav";
import { PriceLine } from "./PriceLine";
import { Shutter } from "./Shutter";
import { tell } from "./Story";
import { Total } from "./Total";

const REFRESH_MS = 60_000;
const PAID_LINE_MS = 2_500;

const rise = (order: number) => ({ "--i": order }) as CSSProperties;

export function Lab({ typeface: typefaceParam, stage: stageParam }: { typeface?: string; stage?: string }) {
  const [typeface, setTypeface] = useState<Typeface>(() => readTypeface(typefaceParam));
  const [stageColour, setStageColour] = useState<StageColour>(() => readStageColour(stageParam));
  const [demo, setDemo] = useState<Demo | null>(null);
  const [touch, setTouch] = useState<NecklaceProps["touch"]>("none");
  const [paid, setPaid] = useState<Coin | null>(null);
  const started = useRef(false);
  const prepared = useRef<Demo | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const begin = useCallback((askForAccounts: boolean) => {
    const next = new Demo();
    setDemo(next);
    void next.look();
    if (askForAccounts) {
      prepared.current = next;
      void next.prepare();
    }
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin(false);
  }, [begin]);

  const subscribe = useCallback((listener: () => void) => demo?.subscribe(listener) ?? (() => {}), [demo]);
  const state = useSyncExternalStore(
    subscribe,
    () => demo?.state ?? EMPTY_STATE,
    () => EMPTY_STATE,
  );

  // The accounts are made only once someone shows interest, so a page that is just opened costs nothing.
  const interest = useCallback(() => {
    if (demo === null || prepared.current === demo) return;
    prepared.current = demo;
    void demo.prepare();
  }, [demo]);

  useEffect(() => {
    if (demo === null) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && demo.state.busy === null) void demo.look();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [demo]);

  const coinCount = state.coins.length;
  useEffect(() => {
    if (demo !== null && coinCount > 0) void demo.look();
  }, [demo, coinCount]);

  const lastCoin = state.coins[coinCount - 1];
  useEffect(() => {
    setPaid(lastCoin ?? null);
    if (lastCoin === undefined) return;
    const timer = setTimeout(() => setPaid(null), PAID_LINE_MS);
    return () => clearTimeout(timer);
  }, [lastCoin]);

  const countdown = state.busy?.what === "countdown" ? state.busy.dueAtMs : null;
  const { seconds, first } = useCountdown(countdown);
  const justPaid = state.busy === null && state.failure === null ? paid : null;
  const story = tell({ state, seconds, firstSeconds: first, paid: justPaid });

  const press = () => {
    if (demo === null || story.button.disabled) return;
    if (story.button.press === "act") void demo.act();
    else if (story.button.press === "agree") void demo.agreeToFee();
    else if (story.button.press === "retry") void demo.retry();
    else begin(true);
  };

  const choose = (name: "face" | "stage", value: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set(name, value);
    window.history.replaceState(window.history.state, "", url);
  };

  const shutterDown = ["shut", "pulling", "refused", "leaving", "home"].includes(story.phase);
  const stockPhase = story.phase !== "leaving" && story.phase !== "home";
  const total = state.home?.family ?? state.saved;
  const engraved = state.busy?.what === "paying" || state.busy?.what === "countdown" ? state.busy.month : coinCount + 1;

  return (
    <div className="page" data-face={typeface} data-stage={stageColour}>
      <div className="wrap">
        <Nav />
      </div>
      <main>
        <div className="wrap">
          <section
            ref={stageRef}
            className="stage"
            data-phase={story.phase}
            aria-labelledby="headline"
            onTouchStart={interest}
          >
            <div className="grain" aria-hidden="true" />
            <Shutter down={shutterDown} />
            <div className="canvas-layer" aria-hidden="true">
              <Necklace
                stage={stageRef}
                box={boxRef}
                phase={story.phase}
                paid={coinCount}
                face={{ month: engraved, grams: state.offer === null ? null : grams4(state.offer.grams) }}
                touch={story.coinButton ? touch : "none"}
                lookKey={`${typeface}-${stageColour}`}
              />
            </div>

            <div className="left">
              <p className="label rise" style={rise(0)}>
                <CoinGlyph size={20} />
                <span>Gold savings with your own jeweller</span>
              </p>
              <h1 id="headline" className="headline rise" style={rise(1)}>
                <span className="line">Save for gold.</span>{" "}
                <span className="line">
                  <span className="gold">Keep it</span> if the
                </span>{" "}
                <span className="line">shop shuts.</span>
              </h1>
              <p className="intro rise" style={rise(2)}>
                Pay a little every month. Each payment becomes grams of gold at that day's price, held on Stellar in
                your name. Your jeweller can see it and cannot take it.
              </p>
              <Actions button={story.button} onPress={press} onInterest={interest} />
              <PriceLine state={state} onReadAgain={() => void demo?.look()} />
              <p className="note">Test network. The dollars and the gold are stand-ins, worth nothing.</p>
            </div>

            <div ref={boxRef} className="box" onPointerEnter={interest} onFocus={interest}>
              <KolamLines glow={coinCount} />
              <div className="light" aria-hidden="true" />
              {story.big !== null && <BigWords key={story.phase} phase={story.phase} lines={story.big} />}
              {story.coinButton && (
                <BigCoinButton label={story.button.label} disabled={story.button.disabled} onPress={press} onTouch={setTouch} />
              )}
              {stockPhase && <GoldCoinButtons coins={state.coins} />}
              {coinCount > 0 && <Total grams={total} home={state.home !== null} />}
            </div>

            <Caption story={story} />
          </section>
        </div>

        <section id="next" className="next wrap">
          <h2>The rest of the page comes after this screen is approved.</h2>
          <p>Cards that each hold a working piece, the six real cases, questions and the docs.</p>
        </section>
      </main>

      <LookSwitch
        typeface={typeface}
        stageColour={stageColour}
        onTypeface={(value) => {
          setTypeface(value);
          choose("face", value);
        }}
        onStageColour={(value) => {
          setStageColour(value);
          choose("stage", value);
        }}
      />
      <p className="sr-only-live" role="status" aria-live="polite">
        {story.announce}
      </p>
    </div>
  );
}

/** Whole seconds to a moment, ticking every quarter second. `first` stays at the figure the count started from. */
function useCountdown(dueAtMs: number | null): { seconds: number | null; first: number | null } {
  const [now, setNow] = useState(0);
  const [first, setFirst] = useState<number | null>(null);

  useEffect(() => {
    if (dueAtMs === null) {
      setFirst(null);
      return;
    }
    const left = () => Math.max(1, Math.ceil((dueAtMs - Date.now()) / 1000));
    setNow(Date.now());
    setFirst(left());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [dueAtMs]);

  if (dueAtMs === null) return { seconds: null, first: null };
  return { seconds: Math.max(1, Math.ceil((dueAtMs - (now === 0 ? Date.now() : now)) / 1000)), first };
}
