import { join } from "node:path";
import { Address, Keypair, Operation, nativeToScVal } from "@stellar/stellar-sdk";
import {
  UNIT,
  answer,
  balanceOf,
  buyGold,
  claimDollars,
  claimMissed,
  collect,
  formatAmount,
  fundPool,
  getPlan,
  getShop,
  join as joinPlan,
  knock,
  leave,
  openGoldLine,
  pay,
  releaseBonus,
  withdrawPool,
} from "../packages/client/src/kaasu.ts";
import type { Contracts, Terms } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { TxError, sendWithoutPermission, sleep } from "../packages/client/src/send.ts";
import { isEntry, runScript } from "./cli.ts";
import { freshPrice } from "./fresh-price.ts";
import { ROOT, readRecord, writeJson } from "./record.ts";

const BONUS = UNIT / 2n;
/** Long enough for a payment to land well inside its own month. */
const PERIOD_SECS = 20n;
const MONTHS = 2;
const ANSWER_SECS = 30n;
const TERMS: Terms = { monthlyUsd: 100n * UNIT, months: MONTHS, periodSecs: PERIOD_SECS, bonusGrams: BONUS };
const NOT_DUE_YET = 306;
const WRONG_AMOUNT = 313;
const TOO_EARLY = 320;
const PROOF_PATH = join(ROOT, "proof", "collection-day.json");

type Pair = { family: Keypair; shop: Keypair; plan: number; saved: bigint };
type Fact = { fact: string; ok: boolean; found: string; link?: string };

/**
 * Five endings on the live network at the same time: both sides turn up, the
 * shop stays silent, the shop answers in time, a month was missed, and a month
 * was paid late. Every figure is read back from the network.
 */
async function collectionDay(): Promise<boolean> {
  const net = await connectTestnet();
  const record = readRecord();
  const c = record.contracts;
  await freshPrice(net, record);
  console.log("Kaasu: five endings at the same time. A month lasts 20 seconds, a shop has 30 seconds to answer.\n");
  const days = await Promise.all([bothTurnUp(net, c), shopStaysSilent(net, c), shopAnswers(net, c), monthMissed(net, c), monthPaidLate(net, c)]);
  for (const { title, facts } of days) {
    console.log(title);
    for (const { fact, ok, found, link } of facts) console.log(`  ${ok ? "ok  " : "FAIL"}  ${fact} (${found})${link === undefined ? "" : `\n        ${link}`}`);
    console.log("");
  }
  const passed = days.every(({ facts }) => facts.length > 0 && facts.every(({ ok }) => ok));
  writeJson(PROOF_PATH, { network: record.network, deploymentLedger: record.ledger, ranAt: new Date().toISOString(), days, passed });
  console.log(passed ? "Collection day holds." : "Collection day FAILED.");
  console.log("Saved to proof/collection-day.json");
  return passed;
}

async function bothTurnUp(net: Network, c: Contracts): Promise<{ title: string; facts: Fact[] }> {
  const pair = await savedUp(net, c, MONTHS);
  const { family, shop, plan, saved } = pair;
  const owner = family.publicKey();
  const op = Operation.invokeContractFunction({
    contract: c.plan,
    function: "collect",
    args: [Address.fromString(owner).toScVal(), nativeToScVal(plan, { type: "u32" }), nativeToScVal(saved + BONUS, { type: "i128" })],
  });
  const alone = await sendWithoutPermission(net, op, shop);
  const wrong = await refusedWith(WRONG_AMOUNT, () => collect(net, c, family, shop, plan, saved));
  const before = await balanceOf(net, c.gold, shop.publicKey());
  const done = await collect(net, c, family, shop, plan, saved + BONUS);
  const [after, record] = await Promise.all([balanceOf(net, c.gold, shop.publicKey()), getPlan(net, c, owner, plan)]);
  return {
    title: "Both turn up",
    facts: [
      { fact: "The shop cannot collect alone", ok: alone.missing.includes(owner), found: "not signed by the family", link: txLink(alone.hash) },
      wrong("A weight that leaves out the bonus is refused"),
      same("With both signatures the shop gets the savings and its bonus", after - before, saved + BONUS, done.sent.hash),
      { fact: "The plan is closed and empty", ok: !record.open && record.grams === 0n && record.bonus === 0n, found: record.open ? "open" : "closed" },
    ],
  };
}

async function shopStaysSilent(net: Network, c: Contracts): Promise<{ title: string; facts: Fact[] }> {
  const pair = await savedUp(net, c, MONTHS);
  const { family, shop, plan, saved } = pair;
  const owner = family.publicKey();
  const knocked = await whenDue(() => knock(net, c, family, plan));
  const early = await refusedWith(TOO_EARLY, () => claimMissed(net, c, family, plan));
  const claimed = await whenDue(() => claimMissed(net, c, family, plan));
  const late = await refusedWith(302, () => answer(net, c, shop, owner, plan));
  const [home, pool] = await Promise.all([balanceOf(net, c.gold, owner), getShop(net, c, shop.publicKey())]);
  return {
    title: "The shop stays silent",
    facts: [
      { fact: "The family knocks, and the shop gets 30 seconds", ok: knocked.answerBy === BigInt(knocked.sent.closedAt) + ANSWER_SECS, found: `${knocked.answerBy - BigInt(knocked.sent.closedAt)} seconds to answer`, link: txLink(knocked.sent.hash) },
      early("It cannot claim before the time is up"),
      same("Then every gram and the shop's bonus go home", home, saved + BONUS, claimed.sent.hash),
      late("An answer after that changes nothing"),
      { fact: "The shop's pool no longer holds that bonus", ok: pool.reserved === 0n, found: `${formatAmount(pool.reserved)} reserved` },
    ],
  };
}

async function shopAnswers(net: Network, c: Contracts): Promise<{ title: string; facts: Fact[] }> {
  const pair = await savedUp(net, c, MONTHS);
  const { family, shop, plan, saved } = pair;
  const owner = family.publicKey();
  const knocked = await whenDue(() => knock(net, c, family, plan));
  const answered = await answer(net, c, shop, owner, plan);
  await sleep(Math.max(0, Number(knocked.answerBy) * 1_000 - Date.now()) + 2_000);
  const claim = await refusedWith(318, () => claimMissed(net, c, family, plan));
  const tooSoon = await refusedWith(TOO_EARLY, () => releaseBonus(net, c, shop, owner, plan));
  const home = await leave(net, c, family, plan);
  const [gold, pool] = await Promise.all([balanceOf(net, c.gold, owner), getShop(net, c, shop.publicKey())]);
  return {
    title: "The shop answers in time",
    facts: [
      { fact: "The shop answers the knock", ok: true, found: "in time", link: txLink(answered.hash) },
      claim("The family cannot take the bonus after an answer"),
      tooSoon("The shop cannot pull the bonus back while the family may still come"),
      same("A family that changes its mind still takes home every gram it paid for", gold, saved, home.sent.hash),
      same("The bonus is back in the shop's free pool", pool.free, BONUS),
    ],
  };
}

async function monthMissed(net: Network, c: Contracts): Promise<{ title: string; facts: Fact[] }> {
  const pair = await savedUp(net, c, MONTHS - 1);
  const { family, shop, plan, saved } = pair;
  const owner = family.publicKey();
  const released = await whenDue(() => releaseBonus(net, c, shop, owner, plan));
  const noKnock = await refusedWith(315, () => knock(net, c, family, plan));
  const poolBefore = await balanceOf(net, c.gold, shop.publicKey());
  const taken = await withdrawPool(net, c, shop, BONUS);
  const poolAfter = await balanceOf(net, c.gold, shop.publicKey());
  const home = await leave(net, c, family, plan);
  return {
    title: "A month was missed",
    facts: [
      same("After the end the shop gets its bonus back", released.bonus, BONUS, released.sent.hash),
      noKnock("The family cannot knock for a bonus it did not earn"),
      same("The shop can take that gold out of the pool", poolAfter - poolBefore, BONUS, taken.sent.hash),
      same("The family still takes home every gram it paid for", await balanceOf(net, c.gold, owner), saved, home.sent.hash),
    ],
  };
}

async function monthPaidLate(net: Network, c: Contracts): Promise<{ title: string; facts: Fact[] }> {
  const { family, shop, plan } = await savedUp(net, c, 0);
  const owner = family.publicKey();
  const { start } = await getPlan(net, c, owner, plan);
  await sleep(Math.max(0, Number(start + PERIOD_SECS) * 1_000 - Date.now()) + 1_000);
  const late = await whenDue(() => pay(net, c, family, plan, 1, TERMS.monthlyUsd, 1n), NOT_DUE_YET);
  const [record, pool] = await Promise.all([getPlan(net, c, owner, plan), getShop(net, c, shop.publicKey())]);
  const onTime = await whenDue(() => pay(net, c, family, plan, 2, TERMS.monthlyUsd, 1n), NOT_DUE_YET);
  await sleep(Math.max(0, Number(start + BigInt(MONTHS) * PERIOD_SECS) * 1_000 - Date.now()) + 6_000);
  const noKnock = await refusedWith(316, () => knock(net, c, family, plan));
  const home = await leave(net, c, family, plan);
  return {
    title: "A month was paid late",
    facts: [
      same("The late month still buys all its gold", record.grams, late.grams, late.sent.hash),
      same("The shop has its bonus back in the same moment", pool.free, BONUS),
      noKnock("Paying the next month on time does not bring the bonus back"),
      same("The family takes home every gram it paid for", await balanceOf(net, c.gold, owner), late.grams + onTime.grams, home.sent.hash),
    ],
  };
}

/** A shop with a funded pool and a family that has paid \`payments\` months of a plan with a bonus. */
async function savedUp(net: Network, c: Contracts, payments: number): Promise<Pair> {
  const family = Keypair.random();
  const shop = Keypair.random();
  const readyShop = async (): Promise<void> => {
    await fund(net, shop.publicKey());
    await claimDollars(net, c, shop);
    await openGoldLine(net, c, shop);
    await buyGold(net, c, shop, 100n * UNIT, BONUS);
    await fundPool(net, c, shop, BONUS);
  };
  await Promise.all([readyShop(), fund(net, family.publicKey()).then(() => claimDollars(net, c, family))]);
  const { plan } = await joinPlan(net, c, family, shop, TERMS);
  let saved = 0n;
  for (let month = 0; month < payments; month += 1) {
    saved += (await whenDue(() => pay(net, c, family, plan, month + 1, TERMS.monthlyUsd, 1n), NOT_DUE_YET)).grams;
  }
  return { family, shop, plan, saved };
}

/** Tries once a second until the contract no longer says it is too early. */
async function whenDue<T>(run: () => Promise<T>, early: number = TOO_EARLY): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof TxError && error.code === early) || tries >= 60) throw error;
      await sleep(1_000);
    }
  }
}

async function refusedWith(code: number, run: () => Promise<unknown>): Promise<(fact: string) => Fact> {
  let found = "it went through";
  let ok = false;
  try {
    await run();
  } catch (error) {
    ok = error instanceof TxError && error.code === code;
    found = ok ? `contract error ${code}` : `expected contract error ${code}, found ${String(error)}`;
  }
  return (fact) => ({ fact, ok, found });
}

function same(fact: string, found: bigint, expected: bigint, hash?: string): Fact {
  const ok = found === expected;
  const text = ok ? `${formatAmount(found)} grams` : `expected ${formatAmount(expected)}, found ${formatAmount(found)}`;
  return hash === undefined ? { fact, ok, found: text } : { fact, ok, found: text, link: txLink(hash) };
}

if (isEntry(import.meta.url)) await runScript(collectionDay);
