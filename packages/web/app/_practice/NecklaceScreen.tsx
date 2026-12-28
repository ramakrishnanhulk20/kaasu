"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { Network, Quote } from "@kaasu/client";
import { grams4, pricePerOunce } from "../_chain/figures.ts";
import type { Payment } from "../_chain/practice.ts";
import { AMOUNTS } from "../_chain/stage.ts";
import { useReading } from "../_chain/useReading";
import { priceAgeMinutes } from "../_hero/state.ts";
import type { Live } from "../_chain/useReading";
import { Necklace } from "../_necklace/Necklace";
import { CoinGlyph } from "../_site/Mark";
import { Clock } from "./Clock";
import { ControlButton } from "./Controls";
import { FailureCard } from "./FailureCard";
import { GarlandTotal } from "./GarlandTotal";
import { PlanCards } from "./PlanCards";
import { PracticeKolam } from "./PracticeKolam";
import { PracticeShutter } from "./PracticeShutter";
import { usePractice } from "./PracticeProvider";
import { PricePanel } from "./PricePanel";
import { StartForm, StartSteps, stepWords } from "./StartForm";
import { monthlyAmount } from "./format";
import { whenAskedToReadAgain } from "./reread";
import { ACTION_OF, sceneOf } from "./scene";
import type { Choice, Control, Doing } from "./scene";
import "./practice.css";

const PAID_LINE_MS = 2_500;

type Prices = { quotes: Quote[]; stillPrice: boolean };

/** One reading for the three amounts, so changing the choice never waits for the network. */
function readPrices(net: Network, live: Live, late: (first: Prices, update: Prices) => void): Promise<Prices> {
  const { contracts } = live.deployment;
  // The desk is asked first, since it may already hold a recent price. A newer price from the copy arrives as `late`.
  return live.quotesFirst(
    () => Promise.all(AMOUNTS.map((amount) => live.quote(net, contracts, BigInt(amount) * live.UNIT))),
    late,
  );
}

/** The family's screen: start a practice necklace, pay it month by month, and reach collection day. */
export function NecklaceScreen() {
  const { practice, broken, reload, state, now, stage } = usePractice();
  const [choice, setChoice] = useState<Choice>({ amount: 50, months: 3 });
  const [confirming, setConfirming] = useState(false);
  const [bringBack, setBringBack] = useState(false);
  const [pressedMonth, setPressedMonth] = useState<number | null>(null);
  const [fresh, setFresh] = useState<Payment | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  const quietRef = useRef<HTMLDivElement | null>(null);
  const seenPayments = useRef<number | null>(null);
  const confirmText = useId();

  const [late, setLate] = useState<{ from: Prices; value: Prices } | null>(null);
  const prices = useReading<Prices>("practice-prices", (net, live) =>
    readPrices(net, live, (first, update) => setLate({ from: first, value: update })),
  );
  // A late update replaces the reading it belongs to and no other, and never passes through the loading words.
  const shownPrices = late !== null && late.from === prices.value ? late.value : prices.value;
  const { again: readPricesAgain } = prices;
  useEffect(() => whenAskedToReadAgain(readPricesAgain), [readPricesAgain]);

  const { plan, busy, failure, payments } = state;
  const ready = practice !== null && state.opened;
  const amount = plan === null ? choice.amount : monthlyAmount(plan.terms.monthlyUsd);
  const quote = shownPrices?.quotes[(AMOUNTS as readonly number[]).indexOf(amount)] ?? null;
  const scene = sceneOf({ ready, state, stage, now, choice, quote, quoteFailed: prices.failed });

  // A price that moved is read again as soon as the card says so, so the weight on screen is already new when the card is closed.
  useEffect(() => {
    if (failure?.reason === "priceMoved") readPricesAgain();
  }, [failure, readPricesAgain]);

  useEffect(() => {
    if (busy === null) setPressedMonth(null);
  }, [busy]);

  const askingToLeave = scene.quiet?.kind === "do" && scene.quiet.what === "askToLeave";
  const asking = confirming && askingToLeave;
  useEffect(() => {
    if (confirming && (!askingToLeave || failure !== null)) setConfirming(false);
  }, [confirming, askingToLeave, failure]);
  useEffect(() => {
    if (asking) confirmRef.current?.querySelector("button")?.focus();
  }, [asking]);
  useEffect(() => {
    if (!bringBack || asking) return;
    quietRef.current?.querySelector<HTMLElement>(".btn-quiet")?.focus();
    setBringBack(false);
  }, [bringBack, asking]);

  // The line under the necklace names a payment made while this screen was open, not one found in storage.
  const count = payments.length;
  const rows = useRef(payments);
  rows.current = payments;
  useEffect(() => {
    if (!ready) return;
    const before = seenPayments.current;
    seenPayments.current = count;
    const last = rows.current[count - 1];
    if (before !== null && count > before && last !== undefined) setFresh(last);
  }, [ready, count]);
  useEffect(() => {
    if (fresh === null) return;
    const timer = setTimeout(() => setFresh(null), PAID_LINE_MS);
    return () => clearTimeout(timer);
  }, [fresh]);

  const month = stage !== null && "month" in stage ? stage.month : plan === null ? 1 : plan.paid + 1;
  const press = (what: Doing) => {
    if (practice === null || busy !== null) return;
    if (what === "start") void practice.start(choice);
    else if (what === "pay") {
      if (quote === null) return;
      setPressedMonth(month);
      void practice.pay(quote);
    } else if (what === "askToLeave") setConfirming(true);
    else if (what === "leave") void practice.leave();
    else if (what === "knock") void practice.knock();
    else if (what === "claimMissed") void practice.claimMissed();
    else practice.forget();
  };

  const working = (control: Control | null): string | null => {
    if (busy === null || control === null || control.kind !== "do") return null;
    const action = ACTION_OF[control.what];
    if (action === null || action !== busy.action) return null;
    return busyWords(action, pressedMonth ?? month);
  };

  const phase =
    busy?.action === "pay" || busy?.action === "start"
      ? "paying"
      : busy?.action === "leave" || busy?.action === "claimMissed"
        ? "leaving"
        : scene.phase;
  // A step nobody can vouch for yet may already have changed the plan, so nothing else is sent until it is looked at or closed.
  const locked = busy !== null || failure?.unclear === true;
  const doing = busy === null ? null : busyWords(busy.action, pressedMonth ?? month);
  const announce = scene.kind === "starting" ? stepWords(busy?.step) : (doing ?? scene.announce);
  const showForm = scene.kind === "form" || scene.kind === "wait";

  return (
    <>
      <section
        ref={stageRef}
        className="pr-stage"
        data-phase={phase}
        data-scene={scene.kind}
        data-stage={scene.stageKind}
        aria-labelledby="pr-headline"
      >
        <div className="pr-grain" aria-hidden="true" />
        <PracticeShutter down={scene.shutter} />
        <div className="pr-canvas-layer" aria-hidden="true">
          <Necklace
            stage={stageRef}
            box={boxRef}
            phase={phase}
            paid={scene.paid}
            places={scene.places}
            face={scene.face}
            touch="none"
          />
        </div>

        <div className="pr-grid">
        <div className="pr-left">
          {broken && (
            <div className="pr-failure" role="alert">
              <h2 className="pr-failure-title">The page did not load fully.</h2>
              <div className="pr-failure-buttons">
                <button type="button" className="btn btn-main" onClick={reload}>
                  Load it again
                </button>
              </div>
            </div>
          )}
          <FailureCard />
          <p className="pr-label">
            <CoinGlyph size={20} />
            <span>{scene.label}</span>
          </p>
          <h1 id="pr-headline" key={scene.title.join("|")} className="pr-headline pr-in">
            {scene.title.map((line) => (
              <span key={line} className="pr-line">
                {line}
              </span>
            ))}
          </h1>

          {scene.clock !== null && (
            <div className="pr-clock-slot">
              <Clock key={`${scene.stageKind}:${scene.clock.label}`} {...scene.clock} />
            </div>
          )}

          {showForm && <StartForm choice={choice} onChoose={setChoice} main={scene.main ?? FALLBACK} onStart={() => press("start")} />}
          {scene.kind === "starting" && <StartSteps step={busy?.step} />}
          {!showForm && scene.kind !== "starting" && (
            <div className="pr-actions" ref={quietRef}>
              {scene.main !== null && <ControlButton control={scene.main} look="main" working={working(scene.main)} locked={locked} onPress={press} />}
              {scene.quiet !== null && !asking && (
                <ControlButton control={scene.quiet} look="quiet" working={working(scene.quiet)} locked={locked} onPress={press} />
              )}
              {asking && (
                <div
                  className="pr-confirm"
                  ref={confirmRef}
                  role="group"
                  aria-labelledby={confirmText}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    setConfirming(false);
                    setBringBack(true);
                  }}
                >
                  <p className="pr-confirm-text" id={confirmText}>{`You take home ${grams4(plan?.grams ?? 0n)} grams. The bonus goes back to the shop.`}</p>
                  <div className="pr-confirm-buttons">
                    <ControlButton
                      control={{ kind: "do", what: "leave", label: "Yes, take it home" }}
                      look="main"
                      working={working({ kind: "do", what: "leave", label: "" })}
                      locked={locked}
                      onPress={press}
                    />
                    <button
                      type="button"
                      className="btn btn-quiet"
                      aria-disabled={locked}
                      onClick={
                        locked
                          ? undefined
                          : () => {
                              setConfirming(false);
                              setBringBack(true);
                            }
                      }
                    >
                      Stay
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {scene.text !== null && (
            <p key={scene.text} className="pr-text pr-in">
              {scene.text}
              {scene.proof !== null && (
                <>
                  {" "}
                  <a href={scene.proof} target="_blank" rel="noopener noreferrer" className="pr-text-link">
                    See it on the network
                  </a>
                </>
              )}
            </p>
          )}
          {scene.extra !== null && <p className="pr-text pr-extra">{scene.extra}</p>}

          {(scene.kind === "saving" || showForm) && (
            <PricePanel
              price={quote?.price ?? null}
              failed={prices.failed}
              minutesOld={quote === null ? 0 : priceAgeMinutes(quote.timestamp, Date.now())}
              standsStill={shownPrices?.stillPrice ?? false}
              onReadAgain={readPricesAgain}
            />
          )}
          <p className="pr-note">Test network. The dollars and the gold are stand-ins, worth nothing.</p>
        </div>

        <div className="pr-right">
          <div ref={boxRef} className="pr-box">
            <PracticeKolam glow={scene.paid} />
            <div className="pr-light" aria-hidden="true" />
            {scene.total !== null && <GarlandTotal grams={scene.total.grams} home={scene.total.home} />}
          </div>
          <div className="pr-caption">
            {fresh !== null && (
              <p key={fresh.month} className="pr-caption-line pr-in">
                {fresh.grams === null ? "Paid." : `Paid. ${grams4(fresh.grams)} grams${fresh.price === null ? "" : ` at ${pricePerOunce(fresh.price)}`}.`}
                {fresh.link !== null && (
                  <>
                    {" "}
                    <a href={fresh.link} target="_blank" rel="noopener noreferrer">
                      See it on the network
                    </a>
                  </>
                )}
              </p>
            )}
          </div>
        </div>
        </div>
      </section>

      <PlanCards state={state} stage={stage} />

      <p className="sr-only-live" role="status" aria-live="polite">
        {announce}
      </p>
    </>
  );
}

const FALLBACK: Control = { kind: "do", what: "start", label: "One moment", hold: "spin" };

/** What a button says while its step is on the way. */
function busyWords(action: string, month: number): string | null {
  if (action === "pay") return `Paying month ${month}`;
  if (action === "knock") return "Knocking";
  if (action === "leave" || action === "claimMissed") return "Taking it home";
  return null;
}
