import { join } from "node:path";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import type { SorobanEvent } from "@stellar/stellar-sdk";
import {
  PRICE_DECIMALS,
  UNIT,
  balanceOf,
  claimDollars,
  formatAmount,
  getPlan,
  join as joinPlan,
  leave,
  pay,
  quote,
  totals,
} from "../packages/client/src/kaasu.ts";
import type { Terms } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { readLiveRecords } from "../packages/client/src/price.ts";
import { isEntry, runScript } from "./cli.ts";
import { freshPrice } from "./fresh-price.ts";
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
  await freshPrice(net, record);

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
  // The family takes its gold home, so the run leaves no plan open behind it, and the leave's fee is measured too.
  const home = await leave(net, contracts, family, joined.plan);
  note("family leaves with its gold", home.sent.hash);
  const [joinFee, payFee, leaveFee] = await Promise.all([joined.sent.hash, paid.sent.hash, home.sent.hash].map((hash) => feeOf(net, hash)));
  const fees = { join: joinFee, pay: payFee, leave: leaveFee };

  const sale = saleIn(paid.sent.events, contracts.goldDesk);
  const priceAge = BigInt(paid.sent.closedAt) - sale.timestamp;
  const published = await livePriceAt(sale.timestamp);
  // Worked out here from the published price, so the contract's own sum is not what vouches for it.
  const exactGrams = (MONTHLY_USD * 311_034_768n * 10n ** 7n) / published;

  const checks: Check[] = [
    {
      name: "the desk used the gold price Reflector published on the live network for that time",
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
      name: "the family took every gram home when it left",
      ok: home.grams === paid.grams,
      expected: formatAmount(paid.grams),
      found: formatAmount(home.grams),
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
  console.log(`Fees charged     join ${fees.join} XLM, pay ${fees.pay} XLM, leave ${fees.leave} XLM`);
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
    gramsHome: formatAmount(home.grams),
    fees,
    checks,
    passed,
    transactions,
  });

  console.log(passed ? "\nFirst payment proven." : "\nFirst payment check FAILED.");
  console.log("Saved to proof/first-payment.json");
  return passed;
}

/** What the network really charged for a transaction, in XLM, read from its own result. */
async function feeOf(net: Network, hash: string): Promise<string> {
  const seen = await net.server.getTransaction(hash);
  const charged = seen.status === rpc.Api.GetTransactionStatus.SUCCESS ? (seen.resultXdr as unknown as { feeCharged?: unknown }).feeCharged : undefined;
  if (typeof charged !== "bigint" || charged <= 0n) throw new Error(`The network did not report the fee charged for ${hash}`);
  return formatAmount(charged);
}

/** Asks Reflector on the live network itself, not the desk or our copy, for the gold price it published at `timestamp`. */
async function livePriceAt(timestamp: bigint): Promise<bigint> {
  const found = (await readLiveRecords()).find((record) => record.timestamp === timestamp);
  if (found === undefined) throw new Error(`Reflector on the live network has no gold price for ${timestamp} among its last 20`);
  return found.price;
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
