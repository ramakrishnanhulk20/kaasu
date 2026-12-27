import type { Plan } from "@kaasu/client";

/** Dollars a month. The faucet gives 1,000 once, so 11 months of the largest must fit. */
export const AMOUNTS = [25, 50, 75] as const;
export const LENGTHS = [3, 6, 11] as const;
export const MONTH_SECS = 30n;

/**
 * Where a plan stands at one second of the network's clock. Every border
 * follows the plan contract: a window includes its first second and excludes
 * its last, so two opposing stages never share a second.
 */
export type Stage =
  | { kind: "early"; month: number; opensAt: number }
  | { kind: "due"; month: number; lateAt: number }
  | { kind: "late"; month: number; endsAt: number }
  | { kind: "full"; knockFrom: number }
  | { kind: "collection"; knockUntil: number; canKnock: boolean }
  | { kind: "knocked"; answerBy: number }
  | { kind: "unanswered" }
  | { kind: "over"; canRelease: boolean }
  | { kind: "closed" };

/** The contract's floor on the time a shop has to answer, so a short demo month still leaves time to reach the counter. */
const MIN_ANSWER_SECS = 30;

/** W, the time a shop has to answer a knock: a quarter of a month, and never less than 30 seconds. */
export function answerSecs(plan: Plan): number {
  return Math.max(Math.floor(Number(plan.terms.periodSecs) / 4), MIN_ANSWER_SECS);
}

/** `now` is the network's time in seconds, never the computer's. */
export function stageOf(plan: Plan, now: number): Stage {
  if (!plan.open) return { kind: "closed" };
  const { months } = plan.terms;
  const end = monthEnd(plan, months);

  if (plan.paid < months) {
    const month = plan.paid + 1;
    if (now >= end) return { kind: "over", canRelease: canRelease(plan, now) };
    const opensAt = monthEnd(plan, plan.paid);
    if (now < opensAt) return { kind: "early", month, opensAt };
    const lateAt = monthEnd(plan, month);
    if (now < lateAt) return { kind: "due", month, lateAt };
    return { kind: "late", month, endsAt: end };
  }

  if (plan.knockedAt !== null) {
    const answerBy = Number(plan.knockedAt) + answerSecs(plan);
    return now < answerBy ? { kind: "knocked", answerBy } : { kind: "unanswered" };
  }
  if (now < end) return { kind: "full", knockFrom: end };
  const close = collectionClose(plan);
  if (now < close) return { kind: "collection", knockUntil: close, canKnock: plan.bonus > 0n };
  return { kind: "over", canRelease: canRelease(plan, now) };
}

/**
 * True when the shop may take the bonus back into its pool at this second.
 * A month missed: from the second it is over. Every month paid: with no knock
 * open, once collection has closed and the family has had a full answer time
 * since the shop's latest answer.
 */
export function canRelease(plan: Plan, now: number): boolean {
  if (!plan.open || plan.bonus <= 0n) return false;
  if (plan.paid < plan.terms.months) return now >= monthEnd(plan, plan.paid + 1);
  if (plan.knockedAt !== null) return false;
  // A shop that never answered counts from 0, which is long past.
  const afterAnswer = Number(plan.answeredAt ?? 0n) + answerSecs(plan);
  return now >= Math.max(collectionClose(plan), afterAnswer);
}

/** The first second after month `month`, counted from 1. Month 0 ends at the start. */
function monthEnd(plan: Plan, month: number): number {
  return Number(plan.start) + month * Number(plan.terms.periodSecs);
}

/** The first second a family can no longer knock: the end plus four answer times. */
function collectionClose(plan: Plan): number {
  return monthEnd(plan, plan.terms.months) + 4 * answerSecs(plan);
}
