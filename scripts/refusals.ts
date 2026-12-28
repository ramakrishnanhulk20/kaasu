import { join } from "node:path";
import { Address, Asset, Keypair, Operation, nativeToScVal } from "@stellar/stellar-sdk";
import type { xdr } from "@stellar/stellar-sdk";
import {
  UNIT,
  USD_CODE,
  balanceOf,
  claimDollars,
  getPlan,
  join as joinPlan,
  leave,
  openGoldLine,
  pay,
} from "../packages/client/src/kaasu.ts";
import type { Terms } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { copiedPrice } from "../packages/client/src/price.ts";
import { TxError, sendClassic, sendWithoutPermission, sleep } from "../packages/client/src/send.ts";
import { isEntry, runScript } from "./cli.ts";
import { freshPrice } from "./fresh-price.ts";
import { ROOT, jsonText, readRecord, writeJson } from "./record.ts";

const PERIOD_SECS = 5n;
const TERMS: Terms = { monthlyUsd: 100n * UNIT, months: 11, periodSecs: PERIOD_SECS, bonusGrams: 0n };
const SLOW: Terms = { ...TERMS, periodSecs: 30n * 24n * 60n * 60n };
const PROOF_PATH = join(ROOT, "proof", "refusals.json");
/** The price contract takes a price at least this much newer than the last. */
const PRICE_STEP_SECS = 240n;
/** The ledger's clock runs a few seconds behind this computer's. */
const LEDGER_LAG_MS = 6_000;
/** A post is taken only 240 seconds of ledger time after the last one. */
const POST_GAP_SECS = 240;
/** Ten minutes of ledgers, more than enough to find the last post that can still be in the way. */
const RECENT_LEDGERS = 120;
/** A post from outside this script, such as an open page, can still land meanwhile; then the try is made again. */
const PRICE_TRIES = 3;
const PRICE_RETRY_MS = 5_000;

type Result = { attempt: string; refused: boolean; why: string; link?: string };

type Pair = { family: Keypair; shop: Keypair; plan: number; grams: bigint };

/**
 * Plays two shops that want their families' gold. Each theft is set up so
 * that the missing signature is the only thing in its way: the payment is
 * due, and the shop's account can receive both gold and dollars.
 */
async function refusals(): Promise<boolean> {
  const net = await connectTestnet();
  const record = readRecord();
  const c = record.contracts;
  await freshPrice(net, record);
  const dollars = new Asset(USD_CODE, record.assets.usd.issuer);

  const open = async (terms: Terms, holdsDollars: boolean): Promise<Pair> => {
    const family = Keypair.random();
    const shop = Keypair.random();
    const readyShop = async (): Promise<number> => {
      await fund(net, shop.publicKey());
      await openGoldLine(net, c, shop);
      if (holdsDollars) await sendClassic(net, Operation.changeTrust({ asset: dollars }), shop);
      return (await joinPlan(net, c, family, shop, terms)).plan;
    };
    const funded = fund(net, family.publicKey());
    const [plan] = await Promise.all([funded.then(readyShop), funded.then(() => claimDollars(net, c, family))]);
    return { family, shop, plan, grams: (await pay(net, c, family, plan, 1, terms.monthlyUsd, 1n)).grams };
  };
  // Two pairs with accounts of their own, so nothing waits for anything else.
  const [quick, slow] = await Promise.all([open(TERMS, true), open(SLOW, false)]);
  await sleep(Number(PERIOD_SECS) * 1_000);

  const state = async (): Promise<string> =>
    jsonText(
      await Promise.all(
        [quick, slow].flatMap(({ family, shop, plan }) => [
          getPlan(net, c, family.publicKey(), plan),
          balanceOf(net, c.usd, family.publicKey()),
          balanceOf(net, c.gold, shop.publicKey()),
        ]),
      ),
    );
  const before = await state();

  const theft = async (thief: Keypair, attempt: string, contract: string, method: string, args: xdr.ScVal[]): Promise<Result> => {
    try {
      const op = Operation.invokeContractFunction({ contract, function: method, args });
      const { hash, missing } = await sendWithoutPermission(net, op, thief);
      return { attempt, refused: true, why: `not signed by ${missing.join(", ")}`, link: txLink(hash) };
    } catch (error) {
      return { attempt, refused: false, why: error instanceof Error ? error.message : String(error) };
    }
  };
  // One at a time within each shop, because an account sends one transaction per ledger.
  const byQuickShop = async (): Promise<Result[]> => {
    const { family, shop, plan, grams } = quick;
    const [mine, theirs] = [address(shop.publicKey()), address(family.publicKey())];
    return [
      await theft(shop, "The shop sends the plan's gold to itself", c.gold, "transfer", [address(c.plan), mine, i128(grams)]),
      await theft(shop, "The shop spends the family's dollars through its plan", c.plan, "pay", [theirs, u32(plan), u32(2), i128(1n)]),
      await theft(shop, "The shop sends the family's dollars to itself", c.usd, "transfer", [theirs, mine, i128(UNIT)]),
    ];
  };
  // A price the contract would take from the keeper, 5 percent up, newer by the full step and
  // 240 seconds of ledger time after the last real post, so the keeper's missing signature is the
  // only thing in its way. It waits for that time to come.
  const postsItsOwnPrice = async (shop: Keypair): Promise<Result> => {
    const attempt = "The shop posts its own gold price";
    for (let tries = 1; ; tries += 1) {
      const [last, postedAt] = await Promise.all([copiedPrice(net, c), lastPostAt(net, c.goldPrice)]);
      const at = last.timestamp + PRICE_STEP_SECS;
      const ready = Math.max(Number(at), postedAt + POST_GAP_SECS);
      await sleep(Math.max(0, ready * 1_000 + LEDGER_LAG_MS - Date.now()));
      const result = await theft(shop, attempt, c.goldPrice, "post", [i128(last.price + last.price / 20n), u64(at)]);
      // Too soon after the last post, or a copy landing meanwhile: wait, and try again from the price then.
      if (result.refused || tries >= PRICE_TRIES) return result;
      await sleep(PRICE_RETRY_MS);
    }
  };
  const bySlowShop = async (): Promise<Result[]> => {
    const { family, shop, plan } = slow;
    const mine = address(shop.publicKey());
    return [
      await theft(shop, "The shop closes the family's plan", c.plan, "leave", [address(family.publicKey()), u32(plan)]),
      await theft(shop, "The shop creates gold for itself", c.gold, "mint", [mine, i128(UNIT)]),
      await theft(shop, "The shop takes over the gold token", c.gold, "set_admin", [mine]),
      await postsItsOwnPrice(shop),
    ];
  };

  const rule = async (attempt: string, code: number, run: () => Promise<unknown>): Promise<Result> => {
    try {
      await run();
      return { attempt, refused: false, why: "it went through" };
    } catch (error) {
      const found = error instanceof TxError ? error.code : undefined;
      return { attempt, refused: found === code, why: found === code ? `contract error ${code}` : `expected contract error ${code}, found ${String(error)}` };
    }
  };
  const { family, shop } = quick;
  const results = (
    await Promise.all([
      byQuickShop(),
      bySlowShop(),
      rule("The shop pays under its own name with the family's plan number", 301, () => pay(net, c, shop, quick.plan, 2, TERMS.monthlyUsd, 1n)),
      rule("A family opens a plan with itself", 303, () => joinPlan(net, c, family, family, TERMS)),
      rule("A shop promises a bonus it has no gold for", 305, () => joinPlan(net, c, family, shop, { ...TERMS, bonusGrams: 1n })),
      rule("A family pays two months on the same day", 306, () => pay(net, c, slow.family, slow.plan, 2, SLOW.monthlyUsd, 1n)),
      rule("A family asks for more gold than its dollars buy", 109, () => pay(net, c, family, quick.plan, 2, TERMS.monthlyUsd, UNIT)),
      rule("A family's payment arrives twice", 322, () => pay(net, c, family, quick.plan, 1, TERMS.monthlyUsd, 1n)),
      rule("A family claims test dollars twice", 201, () => claimDollars(net, c, family)),
    ])
  ).flat();
  const after = await state();
  const untouched = before === after;

  const home = await leave(net, c, slow.family, slow.plan);
  if (home.grams !== slow.grams) throw new Error("the family did not get home what it paid for");
  results.push(await rule("A family takes its gold home twice", 302, () => leave(net, c, slow.family, slow.plan)));
  const passed = untouched && results.every((result) => result.refused);

  console.log("Kaasu: what the network refuses\n");
  for (const { attempt, refused, why, link } of results) {
    console.log(`  ${refused ? "refused" : "FAIL   "}  ${attempt}\n           ${why}${link === undefined ? "" : `\n           ${link}`}`);
  }
  console.log(untouched ? "\nBoth plans, both families' dollars and both shops' gold are as they were." : `\nFAIL: something changed.\n${before}${after}`);
  writeJson(PROOF_PATH, { network: record.network, deploymentLedger: record.ledger, ranAt: new Date().toISOString(), shops: [quick.shop.publicKey(), slow.shop.publicKey()], results, untouched, passed });
  console.log("Saved to proof/refusals.json");
  return passed;
}

/** The ledger time of the last post to the price contract, from its own events; 0 when none is recent. */
async function lastPostAt(net: Network, goldPrice: string): Promise<number> {
  const { sequence } = await net.server.getLatestLedger();
  const { events } = await net.server.getEvents({
    startLedger: sequence - RECENT_LEDGERS,
    filters: [{ type: "contract", contractIds: [goldPrice] }],
    limit: 100,
  });
  return Math.max(0, ...events.map((event) => Math.floor(Date.parse(event.ledgerClosedAt) / 1_000)));
}

function address(value: string): xdr.ScVal {
  return Address.fromString(value).toScVal();
}

function i128(value: bigint): xdr.ScVal {
  return nativeToScVal(value, { type: "i128" });
}

function u32(value: number): xdr.ScVal {
  return nativeToScVal(value, { type: "u32" });
}

function u64(value: bigint): xdr.ScVal {
  return nativeToScVal(value, { type: "u64" });
}

if (isEntry(import.meta.url)) await runScript(refusals);
