/**
 * Every failure a screen can meet has plain words: each contract error in
 * the plan, desk, faucet and token ranges, for every step, plus a fee
 * question, a fee that cannot be raised, "not known yet" and the general case.
 *
 * Not covered here: whether the words read well, which is a person's call.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Action, Failure } from "../app/_chain/practice.ts";
import { wordsFor } from "../app/_chain/words.ts";

const ACTIONS: (Action | null)[] = [null, "start", "pay", "leave", "knock", "answer", "collect", "claimMissed", "releaseBonus", "fundPool", "withdrawPool"];
const RANGES: [number, number][] = [
  [1, 15],
  [101, 199],
  [201, 299],
  [301, 399],
];
const base: Failure = { action: "pay", reason: null, message: "", code: undefined, fee: null, feeTooHigh: false, unclear: false, link: null };

function assertPlain(failure: Failure): void {
  const words = wordsFor(failure);
  for (const part of [words.title, words.line, words.button]) {
    assert.ok(part.length > 0, `empty words for ${JSON.stringify({ ...failure, fee: String(failure.fee) })}`);
    assert.doesNotMatch(part, /[\u2013\u2014]/);
  }
}

test("every contract error in every range has words, for every step", () => {
  for (const action of ACTIONS) {
    for (const [low, high] of RANGES) {
      for (let code = low; code <= high; code += 1) assertPlain({ ...base, action, code });
    }
  }
});

test("a fee question names the fee and says nothing was sent", () => {
  const words = wordsFor({ ...base, fee: 12_300_000n });
  assert.match(words.line, /1\.23 XLM/);
  assert.match(words.line, /Nothing was sent/);
  assert.match(wordsFor({ ...base, action: "collect", feeTooHigh: true }).line, /nothing was sent/);
});

test("not known yet, a failed read and the general case", () => {
  assert.equal(wordsFor({ ...base, unclear: true, code: 306 }).title, "Not known yet");
  assertPlain({ ...base, action: null });
  assertPlain(base);
  assert.notEqual(wordsFor({ ...base, action: "knock", code: 321 }).title, wordsFor({ ...base, action: "answer", code: 321 }).title);
});
