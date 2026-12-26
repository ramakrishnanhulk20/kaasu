import { join } from "node:path";
import { Address, Asset, Keypair, Operation, nativeToScVal } from "@stellar/stellar-sdk";
import type { xdr } from "@stellar/stellar-sdk";
import { GOLD_CODE, UNIT, USD_CODE, balanceOf, claimDollars, getPlan, join as joinPlan, pay } from "../packages/client/src/kaasu.ts";
import type { Terms } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import { TxError, sendClassic, sendWithoutPermission, sleep } from "../packages/client/src/send.ts";
import { isEntry, runScript } from "./cli.ts";
import { ROOT, jsonText, readRecord, writeJson } from "./record.ts";

const PERIOD_SECS = 5n;
const TERMS: Terms = { monthlyUsd: 100n * UNIT, months: 11, periodSecs: PERIOD_SECS, bonusGrams: 0n };
const SLOW: Terms = { ...TERMS, periodSecs: 30n * 24n * 60n * 60n };
const PROOF_PATH = join(ROOT, "proof", "refusals.json");

type Result = { attempt: string; refused: boolean; why: string; link?: string };

/**
 * Plays a shop that wants the family's gold. Each theft is set up so that the
 * missing signature is the only thing in its way: the payment is due, and the
 * shop's account can receive both gold and dollars.
 */
async function refusals(): Promise<boolean> {
  const net = await connectTestnet();
  const record = readRecord();
  const c = record.contracts;
  const family = Keypair.random();
  const shop = Keypair.random();
  await Promise.all([fund(net, family.publicKey()), fund(net, shop.publicKey())]);
  const gold = new Asset(GOLD_CODE, record.assets.gold.issuer);
  const dollars = new Asset(USD_CODE, record.assets.usd.issuer);
  const openShop = async (): Promise<number> => {
    await sendClassic(net, Operation.changeTrust({ asset: gold }), shop);
    await sendClassic(net, Operation.changeTrust({ asset: dollars }), shop);
    return (await joinPlan(net, c, family, shop, TERMS)).plan;
  };
  const [, quick] = await Promise.all([claimDollars(net, c, family), openShop()]);
  // The next payment falls due while the second plan is being opened.
  const [first, slow] = await Promise.all([
    pay(net, c, family, quick, 1n),
    joinPlan(net, c, family, shop, SLOW).then((joined) => joined.plan),
  ]);
  await sleep(Number(PERIOD_SECS) * 1_000);

  const state = async (): Promise<string> =>
    jsonText([
      await getPlan(net, c, family.publicKey(), quick),
      await getPlan(net, c, family.publicKey(), slow),
      await balanceOf(net, c.gold, shop.publicKey()),
      await balanceOf(net, c.usd, family.publicKey()),
    ]);
  const before = await state();

  const results: Result[] = [];
  const theft = async (attempt: string, contract: string, method: string, args: xdr.ScVal[]): Promise<void> => {
    try {
      const op = Operation.invokeContractFunction({ contract, function: method, args });
      const { hash, missing } = await sendWithoutPermission(net, op, shop);
      results.push({ attempt, refused: true, why: `not signed by ${missing.join(", ")}`, link: txLink(hash) });
    } catch (error) {
      results.push({ attempt, refused: false, why: error instanceof Error ? error.message : String(error) });
    }
  };
  // One at a time, because all of them come from the shop's one account.
  await theft("The shop sends the plan's gold to itself", c.gold, "transfer", [address(c.plan), address(shop.publicKey()), i128(first.grams)]);
  await theft("The shop creates gold for itself", c.gold, "mint", [address(shop.publicKey()), i128(UNIT)]);
  await theft("The shop takes over the gold token", c.gold, "set_admin", [address(shop.publicKey())]);
  await theft("The shop spends the family's dollars through its plan", c.plan, "pay", [address(family.publicKey()), u32(quick), i128(1n)]);
  await theft("The shop sends the family's dollars to itself", c.usd, "transfer", [address(family.publicKey()), address(shop.publicKey()), i128(UNIT)]);

  const rule = async (attempt: string, code: number, run: () => Promise<unknown>): Promise<Result> => {
    try {
      await run();
      return { attempt, refused: false, why: "it went through" };
    } catch (error) {
      const found = error instanceof TxError ? error.code : undefined;
      return { attempt, refused: found === code, why: found === code ? `contract error ${code}` : `expected contract error ${code}, found ${String(error)}` };
    }
  };
  results.push(
    ...(await Promise.all([
      rule("The shop pays under its own name with the family's plan number", 301, () => pay(net, c, shop, quick, 1n)),
      rule("A family opens a plan with itself", 303, () => joinPlan(net, c, family, family, TERMS)),
      rule("A shop promises a bonus it has no gold for", 305, () => joinPlan(net, c, family, shop, { ...TERMS, bonusGrams: 1n })),
      rule("A family asks for more gold than its dollars buy", 109, () => pay(net, c, family, slow, UNIT)),
      rule("A family claims test dollars twice", 201, () => claimDollars(net, c, family)),
    ])),
  );
  await pay(net, c, family, slow, 1n);
  results.push(await rule("A family pays two months on the same day", 306, () => pay(net, c, family, slow, 1n)));

  const after = await state();
  const expected = JSON.parse(before) as [unknown, { paid: number }, string, string];
  const found = JSON.parse(after) as [unknown, { paid: number }, string, string];
  // The family's one honest payment above is the only change allowed.
  const untouched =
    JSON.stringify(expected[0]) === JSON.stringify(found[0]) &&
    found[1].paid === expected[1].paid + 1 &&
    expected[2] === found[2] &&
    BigInt(expected[3]) - BigInt(found[3]) === TERMS.monthlyUsd;
  const passed = untouched && results.every((result) => result.refused);

  console.log("Kaasu: what the network refuses\n");
  for (const { attempt, refused, why, link } of results) {
    console.log(`  ${refused ? "refused" : "FAIL   "}  ${attempt}\n           ${why}${link === undefined ? "" : `\n           ${link}`}`);
  }
  console.log(untouched ? "\nThe family's plan, its dollars and the shop's gold are as they were." : `\nFAIL: something changed.\n${before}${after}`);
  writeJson(PROOF_PATH, { network: record.network, deploymentLedger: record.ledger, ranAt: new Date().toISOString(), family: family.publicKey(), shop: shop.publicKey(), results, untouched, passed });
  console.log("Saved to proof/refusals.json");
  return passed;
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

if (isEntry(import.meta.url)) await runScript(refusals);
