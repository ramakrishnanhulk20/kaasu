"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { grams4 } from "../_chain/figures";
import { FailureCard } from "../_practice/FailureCard";
import { usePractice } from "../_practice/PracticeProvider";
import { Scale } from "./Scale";
import "./counter.css";

type Side = "family" | "shop";
type Agreed = Record<Side, boolean>;
type Desk = "broken" | "reading" | "unread" | "none" | "unpaid" | "gone" | "open" | "done";

const NOBODY: Agreed = { family: false, shop: false };
const WAITING = "Waiting for the network. Do not hand anything over yet.";

/**
 * The two-person moment. Both sides press "I agree" on the same weight, and
 * only then does the one collect call go out. The closing words are drawn from
 * the plan itself, never from a button press, so they cannot appear before
 * the network reads the plan as closed.
 */
export function Counter() {
  const { practice, broken, reload, state, stage } = usePractice();
  const { plan, ending, busy, failure, opened } = state;
  const [agreed, setAgreed] = useState<Agreed>(NOBODY);
  const [touched, setTouched] = useState(false);
  const [saw, setSaw] = useState(false);
  const finalTitle = useRef<HTMLHeadingElement>(null);
  const launched = useRef(false);
  const wasCollecting = useRef(false);

  const collecting = busy?.action === "collect";
  if (collecting && !saw) setSaw(true);

  const allPaid = plan !== null && plan.paid >= plan.terms.months;
  const done = plan !== null && !plan.open && ending?.how === "collected";
  const gone = plan !== null && !plan.open && ending !== null && ending.how !== "collected";
  const desk: Desk = broken
    ? "broken"
    : !opened
      ? failure === null
        ? "reading"
        : "unread"
      : plan === null
        ? "none"
        : done
          ? "done"
          : gone
            ? "gone"
            : !plan.open
              ? "reading"
              : plan.paid === 0
                ? "unpaid"
                : "open";

  // A closed plan weighs what the ending says, because the plan itself no longer holds the gold.
  const saved = plan === null ? 0n : plan.open ? plan.grams : (ending?.grams ?? 0n);
  const bonus = plan === null ? 0n : plan.open ? (allPaid ? plan.bonus : 0n) : (ending?.bonus ?? 0n);
  const weight = saved + bonus;
  const knocked = stage?.kind === "knocked";
  const early =
    desk !== "open" || stage === null
      ? null
      : stage.kind === "full"
        ? "Every month is paid, so you can collect now."
        : stage.kind === "early" || stage.kind === "due" || stage.kind === "late"
          ? "Collecting early: the bonus stays with the shop."
          : null;
  const canAgree = desk === "open" && busy === null && practice !== null;
  const tilt = agreed.family === agreed.shop ? 0 : agreed.family ? 1 : -1;

  // An agreement is for one weight on one plan. When either changes, both start again.
  const agreement = plan === null ? "none" : `${plan.shop}:${plan.start}:${plan.open}:${weight}`;
  useEffect(() => {
    setAgreed(NOBODY);
    launched.current = false;
  }, [agreement]);

  useEffect(() => {
    if (practice === null || launched.current) return;
    if (agreed.family && agreed.shop && desk === "open" && busy === null) {
      launched.current = true;
      void practice.collect();
    }
  }, [agreed, desk, busy, practice]);

  // When the collect call ends and the plan is still open, or it failed, both agreements are taken back.
  useEffect(() => {
    if (wasCollecting.current && !collecting) {
      if (failure !== null || plan?.open !== false) setAgreed(NOBODY);
      launched.current = false;
    }
    wasCollecting.current = collecting;
  }, [collecting, failure, plan]);

  // The button that was pressed is gone once the closing words appear, so a keyboard user would lose their place. Focus moves to the words.
  useEffect(() => {
    if (done && saw && document.activeElement === document.body) finalTitle.current?.focus({ preventScroll: true });
  }, [done, saw]);

  const press = (side: Side) => {
    if (!canAgree || (agreed.family && agreed.shop)) return;
    setTouched(true);
    setAgreed((now) => ({ ...now, [side]: !now[side] }));
  };

  // The focused heading says the first half of the closing words, so this says only the rest.
  const said = done
    ? "Final on the network."
    : collecting
      ? WAITING
      : !touched
        ? ""
        : agreed.family && agreed.shop
          ? WAITING
          : agreed.family
            ? "The family agreed."
            : agreed.shop
              ? "The shop agreed."
              : "Nobody has agreed.";

  return (
    <>
      <div className="ct-failure">
        <FailureCard />
      </div>

      <div className="ct-stage" data-desk={desk} data-bare={desk !== "open" && desk !== "done"}>
        <section className="ct-half" data-side="family" aria-labelledby="ct-family">
          <h2 id="ct-family" className="ct-title">
            The family
          </h2>
          {(desk === "open" || desk === "done") && <p className="ct-text">I hand over {grams4(weight)} grams and get my jewellery.</p>}
          {desk === "open" && (
            <Agree side="family" agreed={agreed.family} enabled={canAgree && !(agreed.family && agreed.shop)} onPress={() => press("family")} />
          )}
          {desk === "done" && (
            <Link href="/necklace" className="ct-btn" data-side="family" onClick={() => practice?.forget()}>
              Start another necklace
            </Link>
          )}
        </section>

        <div className="ct-mid">
          <div className="ct-slot">
            {desk === "open" && (
              <div className="ct-plaque">
                <p className="ct-weight">{grams4(weight)} g</p>
                <p className="ct-weight-sub">
                  {bonus > 0n ? `${grams4(saved)} g saved + ${grams4(bonus)} g bonus` : `${grams4(saved)} g saved. The bonus stays with the shop.`}
                </p>
                {early !== null && <p className="ct-weight-early">{early}</p>}
              </div>
            )}
            {desk === "done" && (
              <div className="ct-plaque" data-final="true" data-play={saw}>
                <h2 ref={finalTitle} tabIndex={-1} className="ct-final-title">
                  <span>Hand over</span> <span>the jewellery.</span>
                </h2>
                <p className="ct-final-line">
                  Final on the network.
                  {ending?.link != null && (
                    <a href={ending.link} target="_blank" rel="noopener noreferrer">
                      See it
                    </a>
                  )}
                </p>
              </div>
            )}
          </div>

          <Scale paid={plan?.paid ?? 0} tilt={tilt} swapped={done} empty={plan === null} />

          {collecting && (
            <div className="ct-strip" data-place="above">
              <span className="ct-spin" aria-hidden="true" />
              <p>{WAITING}</p>
            </div>
          )}
          {desk === "reading" && !collecting && (
            <div className="ct-strip" data-place="foot">
              <span className="ct-spin" aria-hidden="true" />
              <p>Reading your necklace from the network.</p>
            </div>
          )}
          {desk === "unread" && (
            <div className="ct-strip" data-place="foot">
              <p>Your necklace could not be read yet.</p>
            </div>
          )}
          {desk === "broken" && (
            <div className="ct-strip" data-place="foot">
              <p className="ct-strip-line">The page did not load fully.</p>
              <div className="ct-strip-actions">
                <button type="button" className="btn btn-main" onClick={reload}>
                  Load it again
                </button>
              </div>
            </div>
          )}
          {desk === "none" && (
            <div className="ct-strip" data-place="foot">
              <p className="ct-strip-line">There is no necklace yet.</p>
              <div className="ct-strip-actions">
                <Link href="/necklace" className="btn btn-main">
                  Start my necklace
                </Link>
              </div>
            </div>
          )}
          {desk === "unpaid" && (
            <div className="ct-strip" data-place="foot">
              <p className="ct-strip-line">Pay at least one month first.</p>
              <div className="ct-strip-actions">
                <Link href="/necklace" className="btn btn-main">
                  My necklace
                </Link>
              </div>
            </div>
          )}
          {desk === "gone" && (
            <div className="ct-strip" data-place="foot">
              <p className="ct-strip-line">This gold has already gone home.</p>
              <div className="ct-strip-actions">
                <Link href="/necklace" className="btn btn-main" onClick={() => practice?.forget()}>
                  Start another necklace
                </Link>
                <Link href="/shop" className="btn btn-quiet">
                  See the shop&apos;s book
                </Link>
              </div>
            </div>
          )}
        </div>

        <section className="ct-half" data-side="shop" aria-labelledby="ct-shop">
          <h2 id="ct-shop" className="ct-title">
            The shop
          </h2>
          {(desk === "open" || desk === "done") && <p className="ct-text">I take {grams4(weight)} grams and hand over the jewellery.</p>}
          {desk === "open" && knocked && <p className="ct-knock">The family has knocked. Agreeing here also ends the wait.</p>}
          {desk === "open" && (
            <Agree side="shop" agreed={agreed.shop} enabled={canAgree && !(agreed.family && agreed.shop)} onPress={() => press("shop")} />
          )}
          {desk === "done" && (
            <Link href="/shop" className="ct-btn" data-quiet="true">
              See the shop&apos;s book
            </Link>
          )}
        </section>
      </div>

      <p className="ct-note">You hold both keys here, so you press for both. In a shop these are two phones.</p>
      <p role="status" className="sr-only-live">
        {said}
      </p>
    </>
  );
}

function Agree({ side, agreed, enabled, onPress }: { side: Side; agreed: boolean; enabled: boolean; onPress: () => void }) {
  return (
    <button type="button" className="ct-btn" data-side={side} data-agreed={agreed} aria-disabled={!enabled} onClick={onPress}>
      {agreed ? (
        <>
          <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
            <path d="M4.5 11.5 9 16l8.5-9.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Agreed
        </>
      ) : (
        "I agree"
      )}
    </button>
  );
}
