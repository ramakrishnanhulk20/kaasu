/**
 * Walks every second of a 3-month plan with a 30 second month through
 * `stageOf` and `canRelease`. The expected borders are worked out by hand
 * from ARCHITECTURE.md: month k runs from start + (k - 1) * 30 up to
 * start + k * 30, end is start + 90, W is max(30 / 4, 30) = 30, the
 * collection window is 4 * W = 120 seconds, so it closes at start + 210.
 *
 * Not covered here: whether the contract itself keeps these borders (the
 * contract tests and the live script do), or a month longer than 2 minutes.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import type { Plan } from "@kaasu/client";
import { answerSecs, canRelease, stageOf } from "../app/_chain/stage.ts";
import type { Stage } from "../app/_chain/stage.ts";

const S = 1_800_000_000;
const SHOP = Keypair.random().publicKey();
const BONUS = 7_120_000n;
const GRAMS = 7_123_456n;
const LAST_SECOND = S + 330;

type Change = (plan: Plan, at: number) => void;
const pay: Change = (plan) => {
  plan.paid += 1;
  plan.grams += GRAMS;
};
/** A month paid after it is over still buys gold, and the bonus goes back to the shop in the same call. */
const payLate: Change = (plan) => {
  pay(plan, 0);
  plan.bonus = 0n;
};
const knock: Change = (plan, at) => {
  plan.knockedAt = BigInt(at);
};
const answer: Change = (plan, at) => {
  plan.knockedAt = null;
  plan.answeredAt = BigInt(at);
};
const release: Change = (plan) => {
  plan.bonus = 0n;
};
const close: Change = (plan) => {
  plan.open = false;
  plan.grams = 0n;
  plan.bonus = 0n;
  plan.knockedAt = null;
};

/** Offsets from the start, so each border below reads as the sum it comes from. */
type Story = { bonus: bigint; changes: [number, Change][]; stages: [number, Stage][]; release: [number, boolean][] };

function planAt(story: Story, t: number): Plan {
  const plan: Plan = {
    shop: SHOP,
    terms: { monthlyUsd: 250_000_000n, months: 3, periodSecs: 30n, bonusGrams: story.bonus },
    start: BigInt(S),
    paid: 0,
    grams: 0n,
    bonus: story.bonus,
    knockedAt: null,
    answeredAt: null,
    open: true,
  };
  for (const [offset, change] of story.changes) if (S + offset <= t) change(plan, S + offset);
  return plan;
}

function from<T>(list: [number, T][], t: number): T {
  let found: T | undefined;
  for (const [offset, value] of list) if (S + offset <= t) found = value;
  if (found === undefined) throw new Error(`no expectation at ${t - S}`);
  return found;
}

function walk(story: Story): void {
  for (let t = S; t <= LAST_SECOND; t += 1) {
    const plan = planAt(story, t);
    assert.deepEqual(stageOf(plan, t), from(story.stages, t), `stage at start + ${t - S}`);
    assert.equal(canRelease(plan, t), from(story.release, t), `canRelease at start + ${t - S}`);
  }
}

const ON_TIME: [number, Change][] = [
  [5, pay],
  [31, pay],
  [62, pay],
];
const UP_TO_FULL: [number, Stage][] = [
  [0, { kind: "due", month: 1, lateAt: S + 30 }],
  [5, { kind: "early", month: 2, opensAt: S + 30 }],
  [30, { kind: "due", month: 2, lateAt: S + 60 }],
  [31, { kind: "early", month: 3, opensAt: S + 60 }],
  [60, { kind: "due", month: 3, lateAt: S + 90 }],
  [62, { kind: "full", knockFrom: S + 90 }],
];

test("W is a quarter month with a floor of 30 seconds", () => {
  const plan = planAt({ bonus: BONUS, changes: [], stages: [], release: [] }, S);
  assert.equal(answerSecs(plan), 30);
  assert.equal(answerSecs({ ...plan, terms: { ...plan.terms, periodSecs: 600n } }), 150);
});

test("every month on time: knock from the end, release only once collection closes", () => {
  walk({
    bonus: BONUS,
    changes: ON_TIME,
    stages: [
      ...UP_TO_FULL,
      [90, { kind: "collection", knockUntil: S + 210, canKnock: true }],
      [210, { kind: "over", canRelease: true }],
    ],
    release: [
      [0, false],
      [210, true],
    ],
  });
});

test("one month late: the bonus can be taken back from the second that month is over, and is gone once it is paid", () => {
  walk({
    bonus: BONUS,
    changes: [
      [5, pay],
      [65, payLate],
      [70, pay],
    ],
    stages: [
      [0, { kind: "due", month: 1, lateAt: S + 30 }],
      [5, { kind: "early", month: 2, opensAt: S + 30 }],
      [30, { kind: "due", month: 2, lateAt: S + 60 }],
      [60, { kind: "late", month: 2, endsAt: S + 90 }],
      [65, { kind: "due", month: 3, lateAt: S + 90 }],
      [70, { kind: "full", knockFrom: S + 90 }],
      [90, { kind: "collection", knockUntil: S + 210, canKnock: false }],
      [210, { kind: "over", canRelease: false }],
    ],
    release: [
      [0, false],
      [60, true],
      [65, false],
    ],
  });
});

test("one month never paid: late until the end, then over, and the shop may release until it does", () => {
  walk({
    bonus: BONUS,
    changes: [
      [5, pay],
      [100, release],
    ],
    stages: [
      [0, { kind: "due", month: 1, lateAt: S + 30 }],
      [5, { kind: "early", month: 2, opensAt: S + 30 }],
      [30, { kind: "due", month: 2, lateAt: S + 60 }],
      [60, { kind: "late", month: 2, endsAt: S + 90 }],
      [90, { kind: "over", canRelease: true }],
      [100, { kind: "over", canRelease: false }],
    ],
    release: [
      [0, false],
      [60, true],
      [100, false],
    ],
  });
});

test("a knock answered: release waits a full W after the answer, then the counter closes the plan", () => {
  walk({
    bonus: BONUS,
    changes: [...ON_TIME, [200, knock], [225, answer], [300, close]],
    stages: [
      ...UP_TO_FULL,
      [90, { kind: "collection", knockUntil: S + 210, canKnock: true }],
      [200, { kind: "knocked", answerBy: S + 230 }],
      [225, { kind: "over", canRelease: false }],
      [255, { kind: "over", canRelease: true }],
      [300, { kind: "closed" }],
    ],
    release: [
      [0, false],
      [255, true],
      [300, false],
    ],
  });
});

test("a knock not answered: unanswered from knock + W, past the collection window, until the family claims", () => {
  walk({
    bonus: BONUS,
    changes: [...ON_TIME, [100, knock], [300, close]],
    stages: [
      ...UP_TO_FULL,
      [90, { kind: "collection", knockUntil: S + 210, canKnock: true }],
      [100, { kind: "knocked", answerBy: S + 130 }],
      [130, { kind: "unanswered" }],
      [300, { kind: "closed" }],
    ],
    release: [[0, false]],
  });
});

test("no bonus: nothing to knock for and nothing to release", () => {
  walk({
    bonus: 0n,
    changes: ON_TIME,
    stages: [
      ...UP_TO_FULL,
      [90, { kind: "collection", knockUntil: S + 210, canKnock: false }],
      [210, { kind: "over", canRelease: false }],
    ],
    release: [[0, false]],
  });
});
