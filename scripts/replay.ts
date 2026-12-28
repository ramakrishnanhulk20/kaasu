import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import {
  UNIT,
  balanceOf,
  claimDollars,
  formatAmount,
  join as joinPlan,
  leave,
  openGoldLine,
  pay,
  tryToTakeGold,
} from "../packages/client/src/kaasu.ts";
import type { Terms } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { TxError, sleep } from "../packages/client/src/send.ts";
import { isEntry, runScript } from "./cli.ts";
import { freshPrice } from "./fresh-price.ts";
import { ROOT, readRecord, writeJson } from "./record.ts";

type Month = { month: string; goldUsdPerOunce: number; localPerUsd: number };
type Case = {
  id: string;
  name: string;
  place: string;
  shut: string;
  whatHappened: string;
  saversGot: string;
  kaasuDoesNotHelp: string | null;
  note: string | null;
  exampleSaver: { amount: number; currency: string; payments: number; amountIsFromASource: boolean };
  months: Month[];
  monthItShut: Month;
  links: string[];
};

const GRAMS_PER_OUNCE = 31.1034768;
/** Long enough for one payment to be settled before the next falls due. */
const PERIOD_SECS = 10n;
const NOT_DUE_YET = 306;
const PROOF_PATH = join(ROOT, "proof", "replay.json");

/** What the network did, just now, at today's gold price. */
type Live = { monthlyUsd: string; payments: number; gramsPaidFor: string; gramsHome: string; gramsWithShop: string; refusal: string; home: string };

/** What the saver would have held at the prices of the time. Worked out here, not on the network. */
type Then = { paid: number; grams: number; worthWhenItShut: number };

/**
 * Replays each collapse with one example saver on the live contracts: every
 * payment, then the shop taking its chance, then the saver going home. The
 * network can only sell at today's price, so what the saver would have held
 * back then is worked out separately from published prices and never mixed in.
 */
async function replay(): Promise<boolean> {
  const net = await connectTestnet();
  const record = readRecord();
  await freshPrice(net, record);
  const { cases } = JSON.parse(readFileSync(join(ROOT, "replay", "cases.json"), "utf8")) as { cases: Case[] };
  console.log(`Kaasu: ${cases.length} real collapses, one example saver each. About two minutes, all at the same time.\n`);

  const outcomes = await Promise.allSettled(cases.map((item) => liveRun(net, record.contracts, item)));
  const results = cases.map((item, index) => {
    const outcome = outcomes[index];
    const live = outcome?.status === "fulfilled" ? outcome.value : null;
    const failed = outcome?.status === "rejected" ? String(outcome.reason) : null;
    return { id: item.id, live, failed, atThePricesOfTheTime: backThen(item) };
  });

  cases.forEach((item, index) => {
    const result = results[index];
    if (result === undefined) return;
    const { live, failed, atThePricesOfTheTime: then } = result;
    const { amount, currency, payments } = item.exampleSaver;
    console.log(`${item.name}, ${item.place}. Shut in ${item.shut}.`);
    console.log(`  What happened       ${item.whatHappened}`);
    console.log(`  Savers got back     ${item.saversGot}`);
    if (live === null) console.log(`  FAIL                ${failed}`);
    else {
      console.log(`  Test network, now   ${live.payments} payments, ${live.gramsPaidFor} grams paid for, ${live.gramsHome} grams home, ${live.gramsWithShop} with the shop`);
      console.log(`                      the shop's attempt, refused: ${live.refusal}`);
      console.log(`                      the gold going home: ${live.home}`);
    }
    console.log(`  Prices of the time  ${payments} payments of ${amount} ${currency} would have bought about ${then.grams.toFixed(2)} grams, worth about ${Math.round(then.worthWhenItShut)} ${currency} when it shut, for ${then.paid} ${currency} paid`);
    if (item.note !== null) console.log(`  Note                ${item.note}`);
    if (item.kaasuDoesNotHelp !== null) console.log(`  No help with        ${item.kaasuDoesNotHelp}`);
    console.log("");
  });

  const kept = results.filter(({ live }) => live !== null && live.gramsHome === live.gramsPaidFor && live.gramsWithShop === "0").length;
  const passed = kept === cases.length;
  console.log(`In ${kept} of ${cases.length}, the saver kept every gram paid for.`);
  console.log(`In ${cases.filter((item) => item.kaasuDoesNotHelp !== null).length} of them the shop also took money that Kaasu does nothing for.`);
  console.log("The savers are examples: equal payments until the shop shut. No source describes a real saver on an 11-month plan.");
  writeJson(PROOF_PATH, { network: record.network, deploymentLedger: record.ledger, ranAt: new Date().toISOString(), kept, of: cases.length, results, passed });
  console.log("Saved to proof/replay.json");
  return passed;
}

async function liveRun(net: Network, contracts: Parameters<typeof pay>[1], item: Case): Promise<Live> {
  const [first] = item.months;
  if (first === undefined) throw new Error(`${item.id} has no months`);
  const { amount, payments } = item.exampleSaver;
  const monthlyUsd = (BigInt(Math.round((amount / first.localPerUsd) * 100)) * UNIT) / 100n;
  const terms: Terms = { monthlyUsd, months: payments, periodSecs: PERIOD_SECS, bonusGrams: 0n };
  const family = Keypair.random();
  const shop = Keypair.random();
  await Promise.all([
    fund(net, family.publicKey()).then(() => claimDollars(net, contracts, family)),
    fund(net, shop.publicKey()).then(() => openGoldLine(net, contracts, shop)),
  ]);
  const { plan } = await joinPlan(net, contracts, family, shop, terms);

  let grams = 0n;
  for (let paid = 0; paid < payments; ) {
    try {
      grams += (await pay(net, contracts, family, plan, paid + 1, monthlyUsd, 1n)).grams;
      paid += 1;
    } catch (error) {
      if (!(error instanceof TxError && error.code === NOT_DUE_YET)) throw error;
      await sleep(1_000);
    }
  }
  const refusal = await tryToTakeGold(net, contracts, shop, grams);
  const home = await leave(net, contracts, family, plan);
  const [withFamily, withShop] = await Promise.all([
    balanceOf(net, contracts.gold, family.publicKey()),
    balanceOf(net, contracts.gold, shop.publicKey()),
  ]);
  return {
    monthlyUsd: formatAmount(monthlyUsd),
    payments,
    gramsPaidFor: formatAmount(grams),
    gramsHome: formatAmount(withFamily),
    gramsWithShop: formatAmount(withShop),
    refusal: txLink(refusal.hash),
    home: txLink(home.sent.hash),
  };
}

function backThen({ exampleSaver, months, monthItShut }: Case): Then {
  const { amount, payments } = exampleSaver;
  const grams = months.reduce((sum, month) => sum + ((amount / month.localPerUsd) * GRAMS_PER_OUNCE) / month.goldUsdPerOunce, 0);
  return {
    paid: amount * payments,
    grams,
    worthWhenItShut: (grams / GRAMS_PER_OUNCE) * monthItShut.goldUsdPerOunce * monthItShut.localPerUsd,
  };
}

if (isEntry(import.meta.url)) await runScript(replay);
