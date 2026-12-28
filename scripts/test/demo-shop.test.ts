/**
 * When the demo shop script calls an earlier shop still open, and which files
 * it refuses to trust. The book is made up here, in the shape the plan
 * contract returns.
 *
 * Not covered here: the run on the network itself, which `npm run
 * open:demo-shop` proves, or whether the network still keeps the records.
 * Which errors may replace an earlier shop is tested on the errors alone.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import type { Plan, Shop } from "../../packages/client/src/kaasu.ts";
import { NotKnown, TxError } from "../../packages/client/src/send.ts";
import { BONUS, POOL, bookChanged, bookProblems, parseDemoShop } from "../open-demo-shop.ts";
import type { DemoShop } from "../open-demo-shop.ts";

const shop = Keypair.random().publicKey();
const MONTHS = [3, 5, 6, 8, 11];
const demo: DemoShop = {
  network: "testnet",
  deploymentLedger: 6457132,
  openedAt: "2026-12-27T10:00:00.000Z",
  shop,
  bonusGrams: BONUS.toString(),
  families: MONTHS.map((months) => ({ address: Keypair.random().publicKey(), plan: 1, months })),
};
const plan = (months: number): Plan => ({
  shop,
  terms: { monthlyUsd: 50n * 10_000_000n, months, periodSecs: 20n, bonusGrams: BONUS },
  start: 1n,
  paid: months,
  grams: BigInt(months) * 4_000_000n,
  bonus: BONUS,
  knockedAt: null,
  answeredAt: null,
  open: true,
});
const plans = MONTHS.map(plan);
const whole: Shop = { free: POOL - 5n * BONUS, reserved: 5n * BONUS, owed: plans.reduce((sum, p) => sum + p.grams, 0n), openPlans: 5 };

test("a whole book has nothing wrong with it", () => {
  assert.deepEqual(bookProblems(demo, whole, plans), []);
  assert.equal(whole.free, 15_000_000n);
});

test("every way the book can drift from the file is named", () => {
  const released = plans.map((p, i) => (i === 2 ? { ...p, bonus: 0n } : p));
  const changes: [string, Shop, Plan[], RegExp][] = [
    ["a bonus given back", { ...whole, reserved: whole.reserved - BONUS, free: whole.free + BONUS }, released, /family 3's bonus is 0 grams/],
    ["a family gone home", { ...whole, openPlans: 4 }, plans.map((p, i) => (i === 0 ? { ...p, open: false } : p)), /family 1's plan is closed/],
    ["a month short", whole, plans.map((p, i) => (i === 4 ? { ...p, paid: 10 } : p)), /family 5 paid 10 of 11 months/],
    ["owed out of step", { ...whole, owed: whole.owed + 1n }, plans, /the shop owes/],
    ["a plan at another shop", whole, plans.map((p, i) => (i === 1 ? { ...p, shop: Keypair.random().publicKey() } : p)), /family 2 saves at another shop/],
    ["a plan missing", whole, plans.slice(0, 4), /4 plans read for 5 families/],
  ];
  for (const [what, book, read, found] of changes) assert.match(bookProblems(demo, book, read).join("; "), found, what);
});

test("a damaged or foreign file is refused, never trusted", () => {
  assert.deepEqual(parseDemoShop(JSON.parse(JSON.stringify(demo))), demo);
  const bad: [string, unknown][] = [
    ["an extra field", { ...demo, secret: "S" }],
    ["another network", { ...demo, network: "mainnet" }],
    ["a contract as the shop", { ...demo, shop: "CASAMX7RTXL4URDHG2IBBRKXKEUX3YN2AQK7I2EGEPEWQVE6BM4AQZQW" }],
    ["a bonus that is not a whole number", { ...demo, bonusGrams: "0.5" }],
    ["no families", { ...demo, families: [] }],
    ["a family with twelve months", { ...demo, families: [{ ...demo.families[0], months: 12 }] }],
    ["a time that is not ISO", { ...demo, openedAt: "yesterday" }],
  ];
  for (const [what, value] of bad) assert.throws(() => parseDemoShop(value), Error, what);
});

test("only the plan contract's own answer replaces an earlier shop; a network failure stops the run", () => {
  assert.equal(bookChanged(new TxError("the plan contract has no such plan", 301)), true);
  for (const failure of [
    new TxError("the test network's server did not answer: fetch failed"),
    new TxError("the call touches an archived record that must be restored first; nothing was sent"),
    new NotKnown(),
    new TypeError("fetch failed"),
    "a thrown string",
  ]) {
    assert.equal(bookChanged(failure), false, String(failure));
  }
});
