import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  UNIT,
  buyGold,
  claimDollars,
  formatAmount,
  fundPool,
  getPlan,
  getShop,
  join as joinPlan,
  openGoldLine,
  pay,
  quote,
  sameAddress,
} from "../packages/client/src/kaasu.ts";
import type { Contracts, Plan, Shop, Terms } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { TxError, sleep } from "../packages/client/src/send.ts";
import { errorMessage, isEntry, runScript } from "./cli.ts";
import { freshPrice } from "./fresh-price.ts";
import { ROOT, readRecord, writeJson } from "./record.ts";

export const BONUS = UNIT / 2n;
export const POOL = 4n * UNIT;
/** Long enough for a payment to land well inside its own month, short enough that eleven months fit in four minutes. */
const PERIOD_SECS = 20n;
const SHOP_BUYS_USD = 500n * UNIT;
const NOT_DUE_YET = 306;
/** Wake this long before a month opens, because the answer about the last ledger reaches us a few seconds after it closed. */
const WAKE_EARLY_SECS = 3;
const DEMO_SHOP_PATH = join(ROOT, "deployments", "demo-shop.json");

/** The five plans, in the order the page lists the families. */
const PLANS: ReadonlyArray<Terms> = [
  { monthlyUsd: 100n * UNIT, months: 3 },
  { monthlyUsd: 50n * UNIT, months: 5 },
  { monthlyUsd: 100n * UNIT, months: 6 },
  { monthlyUsd: 50n * UNIT, months: 8 },
  { monthlyUsd: 25n * UNIT, months: 11 },
].map((plan) => ({ ...plan, periodSecs: PERIOD_SECS, bonusGrams: BONUS }));

export type DemoFamily = { address: string; plan: number; months: number };

/** The shape of `deployments/demo-shop.json`. Public addresses only. */
export type DemoShop = {
  network: "testnet";
  deploymentLedger: number;
  openedAt: string;
  shop: string;
  bonusGrams: string;
  families: DemoFamily[];
};

/**
 * Opens one shop with a bonus pool and five families who have paid every
 * month on time, so the landing page has a real book to read. The keys are
 * made here and thrown away, so nobody can ever move this book again: it
 * stays as it is for as long as the network keeps the records.
 */
async function openDemoShop(): Promise<boolean> {
  const net = await connectTestnet();
  const record = readRecord();
  const c = record.contracts;

  if (!process.argv.includes("--again")) {
    const open = await alreadyOpen(net, c, record.ledger);
    if (open !== undefined) {
      console.log("The demo shop is already open and its book reads as it should. Nothing was changed.");
      console.log("Run it with -- --again to open a new one.\n");
      summary(open, await readBook(net, c, open));
      return true;
    }
  }

  await freshPrice(net, record);
  const openedAt = new Date().toISOString();
  const shop = Keypair.random();
  const families = PLANS.map((terms) => ({ key: Keypair.random(), terms }));
  console.log("Kaasu: opening the demo shop on the test network. A month lasts 20 seconds, so this takes about four minutes.\n");
  await fundTwoAtATime(net, [shop, ...families.map(({ key }) => key)]);
  console.log("Six accounts funded.");

  await claimDollars(net, c, shop);
  await openGoldLine(net, c, shop);
  const fresh = await quote(net, c, SHOP_BUYS_USD);
  const bought = await buyGold(net, c, shop, SHOP_BUYS_USD, (fresh.grams * 99n) / 100n);
  await fundPool(net, c, shop, POOL);
  console.log(`The shop bought ${formatAmount(bought.grams)} grams for 500 dollars and put ${formatAmount(POOL)} in its pool.`);

  await Promise.all(families.map(({ key }) => claimDollars(net, c, key)));
  console.log("Five families claimed their test dollars. They join now and pay every month.");

  const outcomes = await Promise.allSettled(families.map(({ key, terms }, index) => saveEveryMonth(net, c, key, shop, terms, index + 1)));
  const joined: DemoFamily[] = [];
  const failed: string[] = [];
  outcomes.forEach((outcome, index) => {
    const { key, terms } = families[index] as (typeof families)[number];
    if (outcome.status === "fulfilled") joined.push({ address: key.publicKey(), plan: outcome.value, months: terms.months });
    else failed.push(`family ${index + 1}: ${errorMessage(outcome.reason)}`);
  });
  if (failed.length > 0) throw new Error(`${failed.join("; ")}. Nothing was written, run it again.`);

  const demo: DemoShop = {
    network: "testnet",
    deploymentLedger: record.ledger,
    openedAt,
    shop: shop.publicKey(),
    bonusGrams: BONUS.toString(),
    families: joined,
  };
  const book = await readBook(net, c, demo);
  const problems = bookProblems(demo, book.shop, book.plans);
  if (problems.length > 0) throw new Error(`the shop's book does not read as it should: ${problems.join("; ")}. Nothing was written.`);
  writeJson(DEMO_SHOP_PATH, demo);
  console.log("");
  summary(demo, book);
  console.log("Saved to deployments/demo-shop.json");
  return true;
}

/**
 * One family joins, sending its own join so the shop's account number is
 * never shared, then pays each month as soon as it opens.
 *
 * @returns the family's plan number.
 * @throws when a month landed late and the bonus was lost.
 */
async function saveEveryMonth(net: Network, c: Contracts, family: Keypair, shop: Keypair, terms: Terms, number: number): Promise<number> {
  const joined = await joinPlan(net, c, family, shop, terms, "family");
  const { start } = await getPlan(net, c, family.publicKey(), joined.plan);
  let last = joined.sent;
  for (let month = 1; month <= terms.months; month += 1) {
    const opens = Number(start + BigInt(month - 1) * terms.periodSecs);
    await sleep(Math.max(0, opens - last.closedAt - WAKE_EARLY_SECS) * 1_000);
    last = (await whenDue(() => pay(net, c, family, joined.plan, month, terms.monthlyUsd, 1n))).sent;
  }
  const done = await getPlan(net, c, family.publicKey(), joined.plan);
  if (done.bonus === 0n) throw new Error(`a payment of family ${number} landed after its month ended, so its plan lost the bonus`);
  console.log(`  family ${number} paid all ${terms.months} months`);
  return joined.plan;
}

/** Tries once a second until the contract no longer says the month has not opened. */
async function whenDue<T>(run: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof TxError && error.code === NOT_DUE_YET) || tries >= 60) throw error;
      await sleep(1_000);
    }
  }
}

/** Friendbot is a shared public server, so it is asked for two accounts at a time. */
async function fundTwoAtATime(net: Network, keys: Keypair[]): Promise<void> {
  for (let next = 0; next < keys.length; next += 2) {
    await Promise.all(keys.slice(next, next + 2).map((key) => fund(net, key.publicKey())));
  }
}

/**
 * The earlier demo shop, when the file belongs to this deployment and its
 * book still reads in full. A damaged file or a changed book opens a new
 * shop. A network failure stops the run, so a bad connection never replaces
 * a shop that is fine.
 */
async function alreadyOpen(net: Network, c: Contracts, ledger: number): Promise<DemoShop | undefined> {
  if (!existsSync(DEMO_SHOP_PATH)) return undefined;
  let demo: DemoShop;
  try {
    demo = parseDemoShop(JSON.parse(readFileSync(DEMO_SHOP_PATH, "utf8")));
  } catch (error) {
    console.log(`deployments/demo-shop.json cannot be read (${errorMessage(error)}). Opening a new shop.`);
    return undefined;
  }
  if (demo.deploymentLedger !== ledger) {
    console.log(`deployments/demo-shop.json belongs to the deployment of ledger ${demo.deploymentLedger}. Opening a new shop.`);
    return undefined;
  }
  let problems: string[];
  try {
    const book = await readBook(net, c, demo);
    problems = bookProblems(demo, book.shop, book.plans);
  } catch (error) {
    if (!bookChanged(error)) throw error;
    problems = [errorMessage(error)];
  }
  if (problems.length === 0) return demo;
  console.log(`The earlier demo shop no longer reads as it should (${problems.join("; ")}). Opening a new shop.`);
  return undefined;
}

/**
 * True only for the plan contract's own answer, such as "no such plan": then
 * the book really changed. A server that did not answer, an archived record
 * or anything else says nothing about the book, so the run stops instead.
 */
export function bookChanged(error: unknown): boolean {
  return error instanceof TxError && error.code !== undefined;
}

async function readBook(net: Network, c: Contracts, demo: DemoShop): Promise<{ shop: Shop; plans: Plan[] }> {
  const [shop, plans] = await Promise.all([getShop(net, c, demo.shop), Promise.all(demo.families.map(({ address, plan }) => getPlan(net, c, address, plan)))]);
  return { shop, plans };
}

/**
 * Everything that differs from a full book: every plan open at this shop
 * with all its months paid and its bonus kept, the pool reserving one bonus
 * per plan with the rest of the four grams free, and the shop owing exactly
 * what its plans saved. Empty when the book is whole.
 */
export function bookProblems(demo: DemoShop, shop: Shop, plans: Plan[]): string[] {
  const problems: string[] = [];
  const bonus = BigInt(demo.bonusGrams);
  const reserved = bonus * BigInt(demo.families.length);
  if (plans.length !== demo.families.length) problems.push(`${plans.length} plans read for ${demo.families.length} families`);
  if (shop.reserved !== reserved) problems.push(`the pool reserves ${formatAmount(shop.reserved)} grams, not ${formatAmount(reserved)}`);
  if (shop.free !== POOL - reserved) problems.push(`the pool has ${formatAmount(shop.free)} grams free, not ${formatAmount(POOL - reserved)}`);
  if (shop.openPlans !== demo.families.length) problems.push(`the shop has ${shop.openPlans} open plans, not ${demo.families.length}`);
  const saved = plans.reduce((sum, plan) => sum + plan.grams, 0n);
  if (shop.owed !== saved) problems.push(`the shop owes ${formatAmount(shop.owed)} grams, its plans saved ${formatAmount(saved)}`);
  plans.forEach((plan, index) => {
    const family = demo.families[index];
    const who = `family ${index + 1}`;
    if (family === undefined) return;
    if (!sameAddress(plan.shop, demo.shop)) problems.push(`${who} saves at another shop`);
    if (!plan.open) problems.push(`${who}'s plan is closed`);
    if (plan.terms.months !== family.months || plan.paid !== family.months) problems.push(`${who} paid ${plan.paid} of ${plan.terms.months} months, expected all ${family.months}`);
    if (plan.bonus !== bonus) problems.push(`${who}'s bonus is ${formatAmount(plan.bonus)} grams, not ${formatAmount(bonus)}`);
  });
  return problems;
}

/** Checks `deployments/demo-shop.json` field by field. Anything missing, extra or malformed is refused. */
export function parseDemoShop(value: unknown): DemoShop {
  const top = fields(value, "demo shop", ["network", "deploymentLedger", "openedAt", "shop", "bonusGrams", "families"]);
  if (top.network !== "testnet") throw new Error('network: expected "testnet"');
  const ledger = top.deploymentLedger;
  if (typeof ledger !== "number" || !Number.isSafeInteger(ledger) || ledger <= 0) throw new Error("deploymentLedger: expected a ledger number");
  const openedAt = top.openedAt;
  if (typeof openedAt !== "string" || Number.isNaN(Date.parse(openedAt)) || new Date(openedAt).toISOString() !== openedAt) {
    throw new Error("openedAt: expected an ISO time");
  }
  const bonusGrams = top.bonusGrams;
  if (typeof bonusGrams !== "string" || !/^[1-9][0-9]{0,18}$/.test(bonusGrams)) throw new Error("bonusGrams: expected a whole number above zero");
  if (!Array.isArray(top.families) || top.families.length === 0 || top.families.length > PLANS.length) {
    throw new Error(`families: expected 1 to ${PLANS.length} families`);
  }
  const families = top.families.map((entry: unknown, index): DemoFamily => {
    const family = fields(entry, `families[${index}]`, ["address", "plan", "months"]);
    const { plan, months } = family;
    if (typeof plan !== "number" || !Number.isSafeInteger(plan) || plan <= 0) throw new Error(`families[${index}].plan: expected a plan number`);
    if (typeof months !== "number" || !Number.isInteger(months) || months < 1 || months > 11) throw new Error(`families[${index}].months: expected 1 to 11`);
    return { address: accountOf(family.address, `families[${index}].address`), plan, months };
  });
  return { network: "testnet", deploymentLedger: ledger, openedAt, shop: accountOf(top.shop, "shop"), bonusGrams, families };
}

function summary(demo: DemoShop, { shop, plans }: { shop: Shop; plans: Plan[] }): void {
  console.log(`Demo shop        ${demo.shop}`);
  console.log(`Explorer         https://stellar.expert/explorer/testnet/account/${demo.shop}`);
  console.log(`Bonus pool       ${formatAmount(shop.reserved)} grams promised, ${formatAmount(shop.free)} free`);
  console.log(`Owed to families ${formatAmount(shop.owed)} grams across ${shop.openPlans} open plans`);
  plans.forEach((plan, index) => {
    console.log(`  family ${index + 1}  ${plan.paid} of ${plan.terms.months} months of ${formatAmount(plan.terms.monthlyUsd)} dollars, ${formatAmount(plan.grams)} grams saved, bonus ${formatAmount(plan.bonus)}`);
  });
}

function fields(value: unknown, what: string, keys: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${what}: expected a record`);
  const found = Object.keys(value).sort().join(", ");
  const wanted = [...keys].sort().join(", ");
  if (found !== wanted) throw new Error(`${what}: expected the fields ${wanted}, found ${found}`);
  return value as Record<string, unknown>;
}

function accountOf(value: unknown, what: string): string {
  if (typeof value !== "string" || !StrKey.isValidEd25519PublicKey(value)) throw new Error(`${what}: expected an account address`);
  return value;
}

if (isEntry(import.meta.url)) await runScript(openDemoShop);
