"use client";

import Link from "next/link";
import { useId, useState } from "react";
import type { Plan } from "@kaasu/client";
import { grams4 } from "../_chain/figures";
import type { Ending } from "../_chain/practice";
import { answerSecs, canRelease } from "../_chain/stage";
import type { Stage } from "../_chain/stage";
import { Clock } from "../_practice/Clock";
import { FailureCard } from "../_practice/FailureCard";
import { usePractice } from "../_practice/PracticeProvider";
import { Lookup } from "./Lookup";
import { PoolBar } from "./PoolBar";
import "./shop.css";

/** Half a gram in the network's 7 decimals. */
const HALF_GRAM = 5_000_000n;

/**
 * The practice shop's own screen: who is at the door, the bonus pool, and the
 * one family it serves. It reads the same practice plan as the other screens,
 * so it can never tell a different story from the necklace or the counter.
 */
export function Shop({ demo }: { demo: string }) {
  const id = useId();
  const { practice, broken, reload, state, now, stage } = usePractice();
  const { plan, ending, pool, busy, opened, failure } = state;
  const [said, setSaid] = useState("");
  const working = busy !== null;
  const doing = busy?.action;

  // What is said comes from the plan and the pool read back after the step, so a step the network did not take never reads as done.
  const act = async (run: () => Promise<void>, said: () => string | null) => {
    await run();
    if (practice === null || practice.state.failure !== null) return;
    const text = said();
    if (text !== null) setSaid(text);
  };
  const freeNow = () => practice?.state.pool?.free ?? 0n;
  const add = () => {
    if (practice === null || working || pool === null) return;
    const before = pool.free;
    void act(
      () => practice.fundPool(HALF_GRAM),
      () => (freeNow() > before ? `Added 0.5 grams. The pool has ${grams4(freeNow())} grams free.` : null),
    );
  };
  const takeBack = () => {
    if (practice === null || working || pool === null || pool.free === 0n) return;
    const before = pool.free;
    void act(
      () => practice.withdrawPool(before),
      () => (freeNow() < before ? `Took back ${grams4(before - freeNow())} grams. The pool has ${grams4(freeNow())} grams free.` : null),
    );
  };
  const answer = () => {
    if (practice === null || working) return;
    void act(
      () => practice.answer(),
      () => {
        const after = practice.state.plan;
        return after !== null && after.knockedAt === null && after.answeredAt !== null ? "You answered. Meet at the counter." : null;
      },
    );
  };
  const release = () => {
    if (practice === null || working) return;
    void act(
      () => practice.releaseBonus(),
      () => ((practice.state.plan?.bonus ?? 0n) === 0n ? `The bonus is back in your pool. The pool has ${grams4(freeNow())} grams free.` : null),
    );
  };

  const answered = plan !== null && plan.open && plan.knockedAt === null && plan.answeredAt !== null;
  const doorSaid =
    stage?.kind === "knocked"
      ? "Somebody is at your door."
      : stage?.kind === "unanswered"
        ? "Too late. The family can take the gold and the bonus home."
        : "";

  let inside;
  if (broken) {
    inside = (
      <div className="sp-empty">
        <p className="sp-empty-line">The page did not load fully.</p>
        <button type="button" className="sp-btn" data-kind="main" onClick={reload}>
          Load it again
        </button>
      </div>
    );
  } else if (!opened) {
    inside = (
      <p className="sp-note">{failure === null ? "Reading your shop from the network." : "Your shop could not be read yet."}</p>
    );
  } else if (plan === null) {
    inside = (
      <div className="sp-empty">
        <p className="sp-empty-line">Your shop opens when you start a necklace.</p>
        <Link href="/necklace" className="sp-btn" data-kind="main">
          Start my necklace
        </Link>
      </div>
    );
  } else {
    const poolFree = pool?.free ?? 0n;
    const mayRelease = canRelease(plan, now);
    inside = (
      <>
        <Door plan={plan} stage={stage} answered={answered} working={working} answering={doing === "answer"} onAnswer={answer} />

        <div className="sp-columns">
          <section className="sp-col" aria-labelledby={`${id}-pool`}>
            <h2 id={`${id}-pool`} className="sp-heading">
              The bonus pool
            </h2>
            {pool === null ? (
              <p className="sp-note">Reading the pool from the network.</p>
            ) : (
              <PoolBar promised={pool.reserved} free={pool.free} />
            )}
            <div className="sp-actions">
              <button type="button" className="sp-btn" data-kind="main" aria-disabled={pool === null || working} onClick={add}>
                {doing === "fundPool" ? (
                  <>
                    <span className="sp-spin" aria-hidden="true" />
                    Adding to the pool
                  </>
                ) : (
                  "Add 0.5 grams"
                )}
              </button>
              <button
                type="button"
                className="sp-btn"
                data-kind="quiet"
                aria-disabled={pool === null || poolFree === 0n || working}
                onClick={takeBack}
              >
                {doing === "withdrawPool" ? (
                  <>
                    <span className="sp-spin" aria-hidden="true" />
                    Taking it back
                  </>
                ) : pool === null ? (
                  "Take back"
                ) : (
                  `Take back ${grams4(poolFree)} grams`
                )}
              </button>
            </div>
            <p className="sp-small">Gold promised to a family cannot be taken back. The contract will not let you.</p>

            {mayRelease && (
              <div className="sp-release">
                <p className="sp-release-line">
                  {plan.paid < plan.terms.months
                    ? `A month was missed, so the bonus of ${grams4(plan.bonus)} grams is yours again.`
                    : "Nobody came to collect in time."}
                </p>
                <button type="button" className="sp-btn" data-kind="ink" aria-disabled={working} onClick={release}>
                  {doing === "releaseBonus" ? (
                    <>
                      <span className="sp-spin" aria-hidden="true" />
                      Taking the bonus back
                    </>
                  ) : (
                    "Take the bonus back"
                  )}
                </button>
              </div>
            )}
          </section>

          <section className="sp-col sp-col-families" aria-labelledby={`${id}-families`}>
            <h2 id={`${id}-families`} className="sp-heading">
              Your families
            </h2>
            <Family plan={plan} stage={stage} ending={ending} />
            <h3 className="sp-subheading">What you can never do</h3>
            <ul className="sp-never">
              {["Take a family's gold alone.", "Promise gold you have not put in.", "Change a plan after both signed."].map((line) => (
                <li key={line}>
                  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                    <circle cx="9" cy="9" r="8" stroke="currentColor" strokeWidth="1.5" />
                    <path d="M6 6l6 6M12 6l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                  {line}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="sp-failure">
        <FailureCard />
      </div>

      <div className="sp-front">
        <header className="sp-board">
          <h1 className="sp-board-title">Your practice shop</h1>
          {plan !== null && (
            <div className="sp-sign">
              <svg className="sp-sign-strings" width="44" height="18" viewBox="0 0 44 18" fill="none" aria-hidden="true">
                <path d="M8 18 22 3l14 15" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                <circle cx="22" cy="3" r="3" fill="currentColor" />
              </svg>
              <span className="sp-sign-plate">Open</span>
            </div>
          )}
        </header>
        <div className="sp-edge" aria-hidden="true">
          <span />
        </div>
        <div className="sp-inside">{inside}</div>
      </div>

      <Lookup demo={demo} />

      <p role="status" className="sr-only-live">
        {doorSaid}
      </p>
      <p role="status" className="sr-only-live">
        {said}
      </p>
    </>
  );
}

function Door({
  plan,
  stage,
  answered,
  working,
  answering,
  onAnswer,
}: {
  plan: Plan;
  stage: Stage | null;
  answered: boolean;
  working: boolean;
  answering: boolean;
  onAnswer: () => void;
}) {
  if (stage?.kind === "knocked") {
    return (
      <div className="sp-door" data-kind="knock">
        <h2 className="sp-door-title">Somebody is at your door.</h2>
        <Clock until={stage.answerBy} total={answerSecs(plan)} label="to answer" />
        <button type="button" className="sp-btn" data-kind="ink" aria-disabled={working} onClick={onAnswer}>
          {answering ? (
            <>
              <span className="sp-spin" aria-hidden="true" />
              Answering
            </>
          ) : (
            "I am here"
          )}
        </button>
      </div>
    );
  }
  if (answered) {
    return (
      <div className="sp-door" data-kind="calm">
        <h2 className="sp-door-title">You answered. Meet at the counter.</h2>
        <Link href="/counter" className="sp-btn" data-kind="ink">
          The counter
        </Link>
      </div>
    );
  }
  if (stage?.kind === "unanswered") {
    return (
      <div className="sp-door" data-kind="calm">
        <h2 className="sp-door-title">Too late. The family can take the gold and the bonus home.</h2>
      </div>
    );
  }
  return null;
}

function Family({ plan, stage, ending }: { plan: Plan; stage: Stage | null; ending: Ending | null }) {
  const months = plan.terms.months;
  const grams = plan.open ? plan.grams : (ending?.grams ?? 0n);
  return (
    <div className="sp-family">
      <div className="sp-family-top">
        <span className="sp-family-name">Your practice family</span>
        <span className="sp-family-grams">{grams4(grams)} g</span>
      </div>
      <span className="sp-dots" role="img" aria-label={`${plan.paid} of ${months} months paid`}>
        {Array.from({ length: months }, (_, month) => (
          <span key={month} className="sp-dot" data-paid={month < plan.paid} />
        ))}
      </span>
      <p className="sp-family-state">{standing(plan, stage, ending)}</p>
    </div>
  );
}

/** The family's state in the words a shopkeeper would use. */
function standing(plan: Plan, stage: Stage | null, ending: Ending | null): string {
  if (!plan.open) return ending === null ? "Reading" : ending.how === "collected" ? "Collected" : "Went home";
  switch (stage?.kind) {
    case "late":
      return `Late with month ${stage.month}`;
    case "full":
    case "collection":
      return "All paid";
    case "knocked":
    case "unanswered":
      return "Knocking";
    case "over":
      return plan.paid < plan.terms.months ? `Late with month ${plan.paid + 1}` : "All paid";
    default:
      return `Paying month ${Math.min(plan.paid + 1, plan.terms.months)}`;
  }
}
