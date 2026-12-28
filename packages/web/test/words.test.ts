/**
 * Every failure a screen can meet has plain words: each contract error in
 * the plan, desk, faucet and token ranges, for every step, plus a fee
 * question, a fee that cannot be raised, "not known yet", a record asleep on
 * the network, a start that failed part way, and the general case.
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

test("a start that failed says no plan was opened, and nothing about money, which may have moved by then", () => {
  const failures: Failure[] = [{ ...base, action: "start" }, { ...base, action: "start", feeTooHigh: true }];
  for (const [low, high] of RANGES) {
    for (let code = low; code <= high; code += 1) failures.push({ ...base, action: "start", code });
  }
  for (const failure of failures) {
    const { line } = wordsFor(failure);
    assert.match(line, /^No plan was opened\./, `code ${String(failure.code)}`);
    assert.doesNotMatch(line, /money|paid|nothing was sent|dollars stayed/i, `code ${String(failure.code)}`);
    assertPlain(failure);
  }
  assert.equal(wordsFor({ ...base, action: "start", code: 305 }).line, "No plan was opened. The shop has to set more gold aside for bonuses first.");
  assert.equal(wordsFor({ ...base, action: "pay", code: 305 }).line, "No plan was opened and no money moved. The shop has to set more gold aside for bonuses first.");
});

test("a record asleep on the network has its own words, for every step", () => {
  for (const action of ACTIONS) {
    const words = wordsFor({ ...base, action, reason: "asleep" });
    assert.equal(words.title, "This record is asleep on the network");
    assert.match(words.line, /Nothing is lost\. It has to be woken first\. Try again in a minute\.$/);
  }
});
