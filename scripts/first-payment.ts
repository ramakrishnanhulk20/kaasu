import { join } from "node:path";
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { SorobanEvent } from "@stellar/stellar-sdk";
import {
  PRICE_DECIMALS,
  UNIT,
  balanceOf,
  claimDollars,
  formatAmount,
  getPlan,
  join as joinPlan,
  pay,
  quote,
  totals,
} from "../packages/client/src/kaasu.ts";
import type { Terms } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { read } from "../packages/client/src/send.ts";
import { isEntry, runScript } from "./cli.ts";
import { ROOT, readRecord, writeJson } from "./record.ts";

const MONTHLY_USD = 100n * UNIT;
const TERMS: Terms = {
  monthlyUsd: MONTHLY_USD,
  months: 11,
  periodSecs: 30n * 24n * 60n * 60n,
  bonusGrams: 0n,
};
const PROOF_PATH = join(ROOT, "proof", "first-payment.json");

type Check = { name: string; ok: boolean; expected: string; found: string };

async function firstPayment(): Promise<boolean> {
  const net = await connectTestnet();
  const record = readRecord();
  const { contracts } = record;
  console.log("Kaasu: a first payment on the Stellar test network (network checked)\n");

  const transactions: { step: string; hash: string; link: string }[] = [];
  const note = (step: string, hash: string | undefined): void => {
    if (hash !== undefined) transactions.push({ step, hash, link: txLink(hash) });
  };

  const family = Keypair.random();
  const shop = Keypair.random();
  console.log(`Family  ${family.publicKey()}`);
  console.log(`Shop    ${shop.publicKey()}`);
  const [familyFunded, shopFunded] = await Promise.all([fund(net, family.publicKey()), fund(net, shop.publicKey())]);
  note("fund family", familyFunded);
  note("fund shop", shopFunded);

  const [claimed, joined] = await Promise.all([
    claimDollars(net, contracts, family),
    joinPlan(net, contracts, family, shop, TERMS),
  ]);
  note("family claims dollars", claimed.sent.hash);
  note("family and shop join", joined.sent.hash);

  const [dollarsBefore, offer] = await Promise.all([
    balanceOf(net, contracts.usd, family.publicKey()),
    quote(net, contracts, MONTHLY_USD),
  ]);
  const minGrams = (offer.grams * 99n) / 100n;
  const paid = await pay(net, contracts, family, joined.plan, 1, MONTHLY_USD, minGrams);
  note("family pays month 1", paid.sent.hash);

  const [plan, sums, dollarsAfter] = await Promise.all([
    getPlan(net, contracts, family.publicKey(), joined.plan),
    totals(net, contracts),
    balanceOf(net, contracts.usd, family.publicKey()),
  ]);
  const sale = saleIn(paid.sent.events, contracts.goldDesk);
  const priceAge = BigInt(paid.sent.closedAt) - sale.timestamp;
  const published = await reflectorPrice(net, contracts.oracle, sale.timestamp);
  // Worked out here from the published price, so the contract's own sum is not what vouches for it.
  const exactGrams = (MONTHLY_USD * 311_034_768n * 10n ** 7n) / published;

  const checks: Check[] = [
    {
      name: "the desk used the gold price Reflector published for that time",
      ok: sale.price === published,
      expected: formatAmount(published, PRICE_DECIMALS),
      found: formatAmount(sale.price, PRICE_DECIMALS),
    },
    {
      name: "the grams are what 100 dollars buys at that price",
      ok: paid.grams === exactGrams,
      expected: formatAmount(exactGrams),
      found: formatAmount(paid.grams),
    },
    {
      name: "the plan's grams equal the grams the payment returned",
      ok: plan.grams === paid.grams,
      expected: formatAmount(paid.grams),
      found: formatAmount(plan.grams),
    },
    {
      name: "the family's dollars fell by exactly 100",
      ok: dollarsBefore - dollarsAfter === MONTHLY_USD,
      expected: formatAmount(MONTHLY_USD),
      found: formatAmount(dollarsBefore - dollarsAfter),
    },
    {
      name: "gold held is at least gold owed plus gold pooled",
      ok: sums.held >= sums.owed + sums.pooled,
      expected: `at least ${formatAmount(sums.owed + sums.pooled)}`,
      found: formatAmount(sums.held),
    },
  ];
  const passed = checks.every((check) => check.ok);

  console.log(`\nPlan number      ${joined.plan} (100 dollars a month, 11 months of 30 days, no bonus)`);
  console.log(
    `Gold price used  ${formatAmount(sale.price, PRICE_DECIMALS)} dollars per troy ounce, ` +
      `${priceAge} seconds old when the payment ran`,
  );
  console.log(`Dollars paid     ${formatAmount(dollarsBefore - dollarsAfter)}`);
  console.log(`Grams credited   ${formatAmount(paid.grams)} (the family accepted no less than ${formatAmount(minGrams)})`);
  console.log(
    `Gold held        ${formatAmount(sums.held)} grams, against ${formatAmount(sums.owed)} owed to families ` +
      `and ${formatAmount(sums.pooled)} in shop pools`,
  );
  console.log("\nTransactions");
  for (const tx of transactions) console.log(`  ${tx.step.padEnd(22)} ${tx.link}`);
  console.log("\nChecks");
  for (const check of checks) {
    console.log(
      check.ok
        ? `  ok    ${check.name} (${check.found})`
        : `  FAIL  ${check.name}: expected ${check.expected}, found ${check.found}`,
    );
  }

  writeJson(PROOF_PATH, {
    network: record.network,
    deploymentLedger: record.ledger,
    paymentLedger: paid.sent.ledger,
    paidAt: new Date(paid.sent.closedAt * 1000).toISOString(),
    contracts,
    family: family.publicKey(),
    shop: shop.publicKey(),
    plan: joined.plan,
    terms: TERMS,
    goldPrice: {
      dollarsPerTroyOunce: formatAmount(sale.price, PRICE_DECIMALS),
      raw: sale.price,
      timestamp: sale.timestamp,
      ageSeconds: priceAge,
    },
    quoteBeforePayment: { grams: formatAmount(offer.grams), price: offer.price, timestamp: offer.timestamp },
    minGrams: formatAmount(minGrams),
    dollarsPaid: formatAmount(dollarsBefore - dollarsAfter),
    gramsCredited: formatAmount(paid.grams),
    planGrams: formatAmount(plan.grams),
    totals: { held: formatAmount(sums.held), owed: formatAmount(sums.owed), pooled: formatAmount(sums.pooled) },
    checks,
    passed,
    transactions,
  });

  console.log(passed ? "\nFirst payment proven." : "\nFirst payment check FAILED.");
  console.log("Saved to proof/first-payment.json");
  return passed;
}

/** Asks Reflector itself, not the desk, for the gold price it published at `timestamp`. */
async function reflectorPrice(net: Network, oracle: string, timestamp: bigint): Promise<bigint> {
  const gold = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("XAU")]);
  const found = await read(net, oracle, "price", [gold, nativeToScVal(timestamp, { type: "u64" })]);
  if (typeof found === "object" && found !== null && "price" in found && typeof found.price === "bigint" && found.price > 0n) {
    return found.price;
  }
  throw new Error(`Reflector has no gold price for ${timestamp}`);
}

/**
 * The desk's own record of the sale inside the payment transaction, which
 * holds the price it really used. Matched by the desk's address and the
 * fields of the sale, so a lookalike event from another contract is ignored.
 */
function saleIn(events: SorobanEvent[], desk: string): { price: bigint; timestamp: bigint } {
  const sales = events.filter((event) => {
    const data: unknown = event.data;
    return (
      event.contractId === desk &&
      typeof data === "object" &&
      data !== null &&
      "price" in data &&
      typeof data.price === "bigint" &&
      "timestamp" in data &&
      typeof data.timestamp === "bigint"
    );
  });
  const [sale] = sales;
  if (sales.length !== 1 || sale === undefined) {
    throw new Error(`Expected one sale event from the gold desk in the payment, found ${sales.length}`);
  }
  const data = sale.data as { price: bigint; timestamp: bigint };
  return { price: data.price, timestamp: data.timestamp };
}

if (isEntry(import.meta.url)) await runScript(firstPayment);
