import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import {
  UNIT,
  balanceOf,
  claimDollars,
  formatAmount,
  getPlan,
  join as joinPlan,
  leave,
  pay,
  totals,
} from "../packages/client/src/kaasu.ts";
import type { Terms } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import { sleep } from "../packages/client/src/send.ts";
import { isEntry, runScript } from "./cli.ts";
import { freshPrice } from "./fresh-price.ts";
import { ROOT, readRecord, writeJson } from "./record.ts";

const FAMILIES = 8;
const SHOPS = 2;
const PAYMENTS = 3;
const PERIOD_SECS = 5n;
const TERMS: Terms = { monthlyUsd: 100n * UNIT, months: 11, periodSecs: PERIOD_SECS, bonusGrams: 0n };
const PROOF_PATH = join(ROOT, "proof", "crowd.json");

type Step = { family: number; step: string; hash?: string; failed?: string };

/**
 * Lets several families at a few shared shops claim, join, pay and leave in the
 * same few seconds. A unit
 * test runs one call at a time, so it cannot see one family's transaction
 * making another's fail. This can, because the network decides the order.
 */
async function crowd(): Promise<boolean> {
  const net = await connectTestnet();
  const record = readRecord();
  const { contracts } = record;
  await freshPrice(net, record);
  console.log(`Kaasu: ${FAMILIES} families at ${SHOPS} shops at the same time, ${PAYMENTS} payments each, then all go home\n`);

  const shops = Array.from({ length: SHOPS }, () => Keypair.random());
  const pairs = Array.from({ length: FAMILIES }, (_, index) => ({ family: Keypair.random(), shop: shops[index % SHOPS] as Keypair }));
  await Promise.all([...shops, ...pairs.map(({ family }) => family)].map((key) => fund(net, key.publicKey())));
  console.log("Accounts funded. Everyone starts now.");

  const steps: Step[] = [];
  const attempt = async <T extends { sent: { hash: string } }>(family: number, step: string, run: Promise<T>): Promise<T> => {
    try {
      const result = await run;
      steps.push({ family, step, hash: result.sent.hash });
      return result;
    } catch (error) {
      steps.push({ family, step, failed: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };

  const outcomes = await Promise.allSettled(
    pairs.map(async ({ family, shop }, index) => {
      await attempt(index, "claim", claimDollars(net, contracts, family));
      // The family sends, because one shop account can send only one transaction per ledger.
      const { plan } = await attempt(index, "join", joinPlan(net, contracts, family, shop, TERMS, "family"));
      let paid = 0n;
      for (let month = 1; month <= PAYMENTS; month += 1) {
        if (month > 1) await sleep(Number(PERIOD_SECS) * 1_000);
        paid += (await attempt(index, `payment ${month}`, pay(net, contracts, family, plan, month, TERMS.monthlyUsd, 1n))).grams;
      }
      const stored = await getPlan(net, contracts, family.publicKey(), plan);
      if (stored.paid !== PAYMENTS || stored.grams !== paid) {
        throw new Error(`family ${index} paid for ${formatAmount(paid)} grams, its plan says ${formatAmount(stored.grams)}`);
      }
      await attempt(index, "leave", leave(net, contracts, family, plan));
      const home = await balanceOf(net, contracts.gold, family.publicKey());
      if (home !== paid) throw new Error(`family ${index} paid for ${formatAmount(paid)} grams and got ${formatAmount(home)} home`);
    }),
  );

  const sums = await totals(net, contracts);
  const failures = steps.filter((step) => step.failed !== undefined);
  const wanted = FAMILIES * (3 + PAYMENTS);
  const booksHold = sums.held >= sums.owed + sums.pooled;
  const passed = failures.length === 0 && steps.length === wanted && booksHold && outcomes.every((o) => o.status === "fulfilled");

  for (const { family, step, failed } of failures) console.log(`  FAIL  family ${family}, ${step}: ${failed}`);
  for (const outcome of outcomes) if (outcome.status === "rejected") console.log(`  FAIL  ${String(outcome.reason)}`);
  console.log(`\nTransactions     ${steps.length - failures.length} of ${wanted} went through`);
  console.log(`Gold held        ${formatAmount(sums.held)} grams, against ${formatAmount(sums.owed + sums.pooled)} owed and pooled`);
  const last = steps.findLast((step) => step.hash !== undefined);
  if (last?.hash !== undefined) console.log(`One of them      ${txLink(last.hash)}`);

  writeJson(PROOF_PATH, {
    network: record.network,
    deploymentLedger: record.ledger,
    ranAt: new Date().toISOString(),
    families: FAMILIES,
    shops: SHOPS,
    paymentsEach: PAYMENTS,
    transactionsWanted: wanted,
    transactionsPassed: steps.length - failures.length,
    totals: { held: formatAmount(sums.held), owed: formatAmount(sums.owed), pooled: formatAmount(sums.pooled) },
    steps,
    passed,
  });
  console.log(passed ? "\nNobody was turned away, and every family got home exactly the gold it paid for." : "\nThe crowd run FAILED.");
  console.log("Saved to proof/crowd.json");
  return passed;
}

if (isEntry(import.meta.url)) await runScript(crowd);
