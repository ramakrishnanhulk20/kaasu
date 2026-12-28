import type { Quote } from "@kaasu/client";
import { grams4 } from "../_chain/figures.ts";
import type { Action, PracticeState } from "../_chain/practice.ts";
import { answerSecs } from "../_chain/stage.ts";
import type { Stage } from "../_chain/stage.ts";
import type { Phase } from "../_necklace/types";
import { monthlyAmount } from "./format";

/** What a button on the screen does when it is pressed. */
export type Doing = "start" | "pay" | "askToLeave" | "leave" | "knock" | "claimMissed" | "forget";

export type Control =
  | { kind: "link"; label: string; href: string }
  /** `hold` keeps the button from being pressed: "spin" while something is read, "wait" for a window that has not opened. */
  | { kind: "do"; what: Doing; label: string; hold?: "spin" | "wait" };

/** The practice step each button sends, for the buttons that send one. */
export const ACTION_OF: Record<Doing, Action | null> = {
  start: "start",
  pay: "pay",
  askToLeave: null,
  leave: "leave",
  knock: "knock",
  claimMissed: "claimMissed",
  forget: null,
};

export type Choice = { amount: 25 | 50 | 75; months: 3 | 6 | 11 };

export type Scene = {
  kind: "wait" | "form" | "starting" | "saving" | "after" | "closed";
  /** The stage the screen is in, for the clock's key and for styling. */
  stageKind: Stage["kind"] | "none";
  label: string;
  /** One string for each line of the headline. */
  title: string[];
  text: string | null;
  /** A second line under the text. */
  extra: string | null;
  /** Where the proof of a closing step can be seen. */
  proof: string | null;
  clock: { until: number; total: number; label: string } | null;
  phase: Phase;
  places: number;
  paid: number;
  face: { month: number; grams: string | null };
  total: { grams: bigint; home: boolean } | null;
  shutter: boolean;
  /** What a screen reader hears when the scene changes. It never holds ticking seconds. */
  announce: string;
  main: Control | null;
  quiet: Control | null;
};

export type SceneInput = {
  /** The engine has loaded and has read the network. */
  ready: boolean;
  state: PracticeState;
  stage: Stage | null;
  /** The network's time in seconds. */
  now: number;
  choice: Choice;
  /** What the amount in play buys right now, once read. */
  quote: Quote | null;
  quoteFailed: boolean;
};

const BONUS_GONE = "One month was not on time, so there is no bonus to wait for.";

export function sceneOf(input: SceneInput): Scene {
  const { ready, state, stage, choice, quote } = input;
  const { plan, busy, ending } = state;
  const face = (month: number, usd: Quote | null) => ({ month, grams: usd === null ? null : grams4(usd.grams) });

  const start: Scene = {
    kind: "form",
    stageKind: "none",
    label: "Practice with test money",
    title: ["Start your own", "necklace."],
    text: "You play the family. The shop is yours too, so you can see both sides. Nothing here is worth money.",
    extra: null,
    proof: null,
    clock: null,
    phase: "idle",
    places: choice.months,
    paid: 0,
    face: face(1, quote),
    total: null,
    shutter: false,
    announce: "Start your own necklace.",
    main: { kind: "do", what: "start", label: "Start my necklace" },
    quiet: null,
  };

  if (!ready) return { ...start, kind: "wait", main: { kind: "do", what: "start", label: "One moment", hold: "spin" } };
  if (plan === null) {
    if (busy?.action === "start") return { ...start, kind: "starting", phase: "paying", main: null };
    return start;
  }
  if (stage === null) return { ...start, kind: "wait", main: { kind: "do", what: "start", label: "One moment", hold: "spin" } };

  const months = plan.terms.months;
  const period = Number(plan.terms.periodSecs);
  const grams = grams4(plan.grams);
  const amount = monthlyAmount(plan.terms.monthlyUsd);
  const bonusAlive = plan.bonus > 0n;
  const settled = (month: number): Pick<Scene, "places" | "paid" | "face" | "total"> => ({
    places: months,
    paid: plan.paid,
    face: face(Math.min(month, months), quote),
    total: plan.paid > 0 ? { grams: plan.grams, home: false } : null,
  });
  const counter: Control = { kind: "link", label: "Go to the counter", href: "/counter" };
  const allPaid = `All ${months} months paid`;

  if (ending !== null || stage.kind === "closed") {
    if (ending === null) return { ...start, kind: "wait", main: { kind: "do", what: "start", label: "One moment", hold: "spin" } };
    const bonus = grams4(ending.bonus);
    const base: Scene = {
      ...start,
      kind: "closed",
      places: months,
      paid: plan.paid,
      proof: ending.link,
      shutter: ending.how === "claimed",
      main: { kind: "do", what: "forget", label: "Start another necklace" },
      quiet: { kind: "link", label: "Back to the start", href: "/" },
      total: { grams: ending.grams + ending.bonus, home: true },
    };
    if (ending.how === "collected") {
      const text = `${grams4(ending.grams + ending.bonus)} grams went to the shop, because you both agreed.`;
      return { ...base, title: ["You have your", "jewellery."], text, phase: "full", paid: 0, total: null, announce: "You have your jewellery." };
    }
    const text =
      ending.how === "left"
        ? `${grams4(ending.grams)} grams in your own account.`
        : `${grams4(ending.grams)} grams of savings and ${bonus} of bonus, in your own account.`;
    return { ...base, title: ["Your gold", "is home."], text, phase: "home", announce: "Your gold is home." };
  }

  if (stage.kind === "early" || stage.kind === "due" || stage.kind === "late") {
    const { month } = stage;
    const late = stage.kind === "late";
    const text = late
      ? "It still buys its gold. The shop's bonus is gone."
      : quote === null
        ? null
        : `${amount} dollars buys ${grams4(quote.grams)} grams right now.`;
    const extra = !late && bonusAlive ? `Bonus if every month is on time: ${grams4(plan.bonus)} grams.` : null;
    const title = stage.kind === "due" ? [`Pay month ${month}.`] : late ? [`Month ${month}`, "is late."] : [`Month ${month} is`, "next."];
    const clock =
      stage.kind === "due"
        ? { until: stage.lateAt, total: period, label: "to pay on time" }
        : stage.kind === "early"
          ? { until: stage.opensAt, total: period, label: `until month ${month} opens` }
          : { until: stage.endsAt, total: Math.max(stage.endsAt - (Number(plan.start) + month * period), 1), label: "until the plan ends" };
    const pay: Control =
      stage.kind === "early"
        ? { kind: "do", what: "pay", label: `Opens in ${Math.max(stage.opensAt - input.now, 1)} s`, hold: "wait" }
        : quote === null
          ? { kind: "do", what: "pay", label: `Pay $${amount}`, hold: input.quoteFailed ? "wait" : "spin" }
          : { kind: "do", what: "pay", label: `Pay $${amount}` };
    return {
      ...start,
      kind: "saving",
      stageKind: stage.kind,
      label: `Month ${month} of ${months}`,
      title,
      text,
      extra,
      clock,
      phase: "idle",
      ...settled(month),
      announce: title.join(" "),
      main: pay,
      quiet: plan.paid > 0 ? { kind: "do", what: "askToLeave", label: "Leave with my gold" } : null,
    };
  }

  const after: Scene = {
    ...start,
    kind: "after",
    stageKind: stage.kind,
    label: allPaid,
    ...settled(months),
    phase: "full",
    main: counter,
  };

  if (stage.kind === "full") {
    const text = bonusAlive ? `You have ${grams} grams. The shop's bonus of ${grams4(plan.bonus)} grams is waiting.` : `You have ${grams} grams. ${BONUS_GONE}`;
    const title = ["Every month", "is paid."];
    const extra = bonusAlive
      ? "You can collect now if the shop agrees. From collection day you can also knock on a shut shop."
      : "You can collect now if the shop agrees.";
    const clock = { until: stage.knockFrom, total: period, label: "until collection day" };
    return { ...after, title, text, extra, clock, announce: title.join(" ") };
  }

  if (stage.kind === "collection") {
    const title = ["It is", "collection day."];
    const text = stage.canKnock ? `You have ${grams} grams. The shop's bonus of ${grams4(plan.bonus)} grams is waiting.` : BONUS_GONE;
    const clock = stage.canKnock ? { until: stage.knockUntil, total: 4 * answerSecs(plan), label: "to knock if the shop is shut" } : null;
    const quiet: Control | null = stage.canKnock ? { kind: "do", what: "knock", label: "The shop is shut: knock" } : null;
    return { ...after, title, text, clock, quiet, announce: title.join(" ") };
  }

  if (stage.kind === "knocked") {
    const title = ["You knocked."];
    const clock = { until: stage.answerBy, total: answerSecs(plan), label: "for the shop to answer" };
    return {
      ...after,
      title,
      text: "If nobody answers, your gold and the bonus both come home.",
      clock,
      main: null,
      quiet: { kind: "link", label: "Be the shop and answer", href: "/shop" },
      announce: "You knocked.",
    };
  }

  if (stage.kind === "unanswered") {
    const title = ["Nobody", "answered."];
    return {
      ...after,
      title,
      text: `The shop had its chance. ${grams} grams and the bonus of ${grams4(plan.bonus)} grams are yours.`,
      phase: "shut",
      shutter: true,
      main: { kind: "do", what: "claimMissed", label: "Take it all home" },
      announce: title.join(" "),
    };
  }

  // The months are over. Whatever is saved can still be taken home or collected.
  const title = ["The months", "are over."];
  const none = plan.grams === 0n;
  return {
    ...start,
    kind: "after",
    stageKind: "over",
    label: `${plan.paid} of ${months} months paid`,
    title,
    text: none ? "Nothing was paid, so there is no gold to take home." : `You have ${grams} grams. Collect at the counter, or take them home.`,
    ...settled(plan.paid),
    phase: "full",
    main: none ? { kind: "do", what: "forget", label: "Start another necklace" } : { kind: "do", what: "leave", label: "Take my gold home" },
    quiet: none ? { kind: "link", label: "Back to the start", href: "/" } : counter,
    announce: title.join(" "),
  };
}
