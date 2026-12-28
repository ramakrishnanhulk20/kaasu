import { Address, Operation, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { Keypair } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "./network.ts";
import type { Network } from "./network.ts";
import { LIVE_ORACLE } from "./price.ts";
import { read, send, sendWithoutPermission } from "./send.ts";
import type { Call, Refusal, SendOptions, Sent } from "./send.ts";

/** Every amount on chain has 7 decimals: one gram of gold or one test dollar is 10_000_000. */
export const DECIMALS = 7;
export const UNIT = 10n ** BigInt(DECIMALS);
/** Reflector quotes dollars per troy ounce with 14 decimals. */
export const PRICE_DECIMALS = 14;
export const USD_CODE = "TESTUSD";
export const GOLD_CODE = "TESTGOLD";

export type Terms = {
  monthlyUsd: bigint;
  months: number;
  periodSecs: bigint;
  bonusGrams: bigint;
};

export type Plan = {
  shop: string;
  terms: Terms;
  start: bigint;
  paid: number;
  grams: bigint;
  bonus: bigint;
  knockedAt: bigint | null;
  answeredAt: bigint | null;
  open: boolean;
};

export type Shop = { free: bigint; reserved: bigint; owed: bigint; openPlans: number };

/** `held` is the plan contract's real gold balance, read by the contract itself. */
export type Totals = { owed: bigint; pooled: bigint; held: bigint };

/** Raise the limit only after a person has seen the fee in a `FeeTooHigh` and agreed to it. */
export type FeeLimit = Pick<SendOptions, "feeCap">;

export type Quote = { grams: bigint; price: bigint; timestamp: bigint };

export type Contracts = {
  plan: string;
  goldDesk: string;
  faucet: string;
  usd: string;
  gold: string;
  /** Our copy of the live network's gold price, the only price the desk reads. */
  goldPrice: string;
};

export type AssetRecord = { code: string; issuer: string };

/** Where the copied gold price comes from, and the one account allowed to post it. */
export type PriceSource = { network: "live"; contract: string; keeper: string };

/** The shape of `deployments/testnet.json`. */
export type Deployment = {
  network: "testnet";
  passphrase: string;
  ledger: number;
  contracts: Contracts;
  assets: { usd: AssetRecord; gold: AssetRecord };
  wasm: { plan: string; goldDesk: string; faucet: string; goldPrice: string };
  priceSource: PriceSource;
  transactions: Record<string, string>;
};

/**
 * Claims the one-time 1,000 test dollars for `to`. This also opens its dollar
 * line, so `to` signs and pays.
 *
 * @throws TxError #201 when this address has claimed before.
 */
export async function claimDollars(
  net: Network,
  contracts: Contracts,
  to: Keypair,
): Promise<{ sent: Sent; amount: bigint }> {
  const who = to.publicKey();
  const sent = await send(net, call(contracts.faucet, "claim", [addressArg(who)]), to, { inner: { [who]: [opensLine(contracts.usd, who)] } });
  return { sent, amount: bigintOf(sent.value, "claim result") };
}

/** Grams the desk would sell for `usd` right now, with the price and its timestamp. Read only. */
export async function quote(net: Network, contracts: Contracts, usd: bigint): Promise<Quote> {
  const value = await read(net, contracts.goldDesk, "quote", [i128Arg(usd)]);
  const fields = struct(value, "quote", ["grams", "price", "timestamp"]);
  return {
    grams: bigintOf(fields.grams, "quote.grams"),
    price: bigintOf(fields.price, "quote.price"),
    timestamp: bigintOf(fields.timestamp, "quote.timestamp"),
  };
}

/**
 * Opens a plan. Family and shop both sign the same full terms. One of them
 * sends the transaction and pays its fee: the shop unless told otherwise, so
 * the family's own transactions can run at the same time.
 *
 * @returns the family's own plan number, counted from 1.
 */
export async function join(
  net: Network,
  contracts: Contracts,
  family: Keypair,
  shop: Keypair,
  terms: Terms,
  sender: "family" | "shop" = "shop",
): Promise<{ sent: Sent; plan: number }> {
  const op = call(contracts.plan, "join", [
    addressArg(family.publicKey()),
    addressArg(shop.publicKey()),
    termsArg(terms),
  ]);
  const sent = sender === "shop" ? await send(net, op, shop, { signers: [family] }) : await send(net, op, family, { signers: [shop] });
  return { sent, plan: u32Of(sent.value, "join result") };
}

/**
 * Pays one month of a plan, by its number from 1. The family signs and pays.
 * A month already paid is refused (#322, or #308 for the last one), so sending
 * a payment again after an unclear answer can never pay the month after.
 *
 * `usd` is the plan's monthly amount as the family was shown it, and
 * `minGrams` the least gold it accepts for that. The signature covers this
 * payment, the desk's sale and one transfer of exactly `usd`, and nothing else.
 *
 * @returns the grams credited to the plan.
 */
export async function pay(
  net: Network,
  contracts: Contracts,
  family: Keypair,
  plan: number,
  month: number,
  usd: bigint,
  minGrams: bigint,
  options: FeeLimit = {},
): Promise<{ sent: Sent; grams: bigint }> {
  const who = family.publicKey();
  const sale: Call = {
    contract: contracts.goldDesk,
    method: "buy",
    args: [addressArg(who), i128Arg(usd), i128Arg(minGrams), addressArg(contracts.plan)],
    inner: [transferCall(contracts.usd, who, contracts.goldDesk, usd)],
  };
  const op = call(contracts.plan, "pay", [addressArg(family.publicKey()), u32Arg(plan), u32Arg(month), i128Arg(minGrams)]);
  const sent = await send(net, op, family, { inner: { [who]: [sale] }, ...options });
  return { sent, grams: bigintOf(sent.value, "pay result") };
}

/**
 * Closes a plan and brings every saved gram home to the family. Works on any
 * day while the plan is open, and asks nobody but the family. Opens the
 * family's gold line when it has none.
 *
 * @returns the grams that arrived.
 */
export async function leave(
  net: Network,
  contracts: Contracts,
  family: Keypair,
  plan: number,
  options: FeeLimit = {},
): Promise<{ sent: Sent; grams: bigint }> {
  const who = family.publicKey();
  const op = call(contracts.plan, "leave", [addressArg(who), u32Arg(plan)]);
  const sent = await send(net, op, family, { inner: { [who]: [opensLine(contracts.gold, who)] }, ...options });
  return { sent, grams: bigintOf(sent.value, "leave result") };
}

/** Buys gold from the desk into the buyer's own account, which must be able to hold it. */
export async function buyGold(net: Network, contracts: Contracts, buyer: Keypair, usd: bigint, minGrams: bigint): Promise<{ sent: Sent; grams: bigint }> {
  const who = addressArg(buyer.publicKey());
  const inner = { [buyer.publicKey()]: [transferCall(contracts.usd, buyer.publicKey(), contracts.goldDesk, usd)] };
  const sent = await send(net, call(contracts.goldDesk, "buy", [who, i128Arg(usd), i128Arg(minGrams), who]), buyer, { inner });
  return { sent, grams: bigintOf(sent.value, "buy result") };
}

/** Moves a shop's own gold into its bonus pool. Returns the pool's free grams. */
export function fundPool(net: Network, contracts: Contracts, shop: Keypair, grams: bigint): Promise<{ sent: Sent; free: bigint }> {
  return movePool(net, contracts, "fund_pool", shop, grams);
}

/** Takes back pool gold that no plan has been promised. Returns the pool's free grams. */
export function withdrawPool(net: Network, contracts: Contracts, shop: Keypair, grams: bigint): Promise<{ sent: Sent; free: bigint }> {
  return movePool(net, contracts, "withdraw_pool", shop, grams);
}

async function movePool(net: Network, contracts: Contracts, method: "fund_pool" | "withdraw_pool", shop: Keypair, grams: bigint): Promise<{ sent: Sent; free: bigint }> {
  const who = shop.publicKey();
  // Only funding takes something from the shop. What comes back is the contract's own transfer.
  const inner = method === "fund_pool" ? { [who]: [transferCall(contracts.gold, who, contracts.plan, grams)] } : {};
  const sent = await send(net, call(contracts.plan, method, [addressArg(who), i128Arg(grams)]), shop, { inner });
  return { sent, free: bigintOf(sent.value, `${method} result`) };
}

/**
 * The counter: family and shop both sign the same weight, the gold goes to
 * the shop and the plan closes. `grams` is everything saved, plus the bonus
 * when every month was paid. The family sends it, so no shop can sit on a
 * signed collection.
 */
export async function collect(net: Network, contracts: Contracts, family: Keypair, shop: Keypair, plan: number, grams: bigint): Promise<{ sent: Sent; grams: bigint }> {
  const op = call(contracts.plan, "collect", [addressArg(family.publicKey()), u32Arg(plan), i128Arg(grams)]);
  const inner = { [shop.publicKey()]: [opensLine(contracts.gold, shop.publicKey())] };
  const sent = await send(net, op, family, { signers: [shop], inner });
  return { sent, grams: bigintOf(sent.value, "collect result") };
}

/** The family says it came to collect. Returns the first second at which the shop is too late to answer. */
export async function knock(net: Network, contracts: Contracts, family: Keypair, plan: number): Promise<{ sent: Sent; answerBy: bigint }> {
  const sent = await send(net, call(contracts.plan, "knock", [addressArg(family.publicKey()), u32Arg(plan)]), family);
  return { sent, answerBy: bigintOf(sent.value, "knock result") };
}

/** The shop says it is there. */
export function answer(net: Network, contracts: Contracts, shop: Keypair, family: string, plan: number): Promise<Sent> {
  return send(net, call(contracts.plan, "answer", [addressArg(family), u32Arg(plan)]), shop);
}

/** After a knock nobody answered in time: every gram saved and the shop's bonus go to the family. */
export async function claimMissed(net: Network, contracts: Contracts, family: Keypair, plan: number, options: FeeLimit = {}): Promise<{ sent: Sent; grams: bigint }> {
  const who = family.publicKey();
  const op = call(contracts.plan, "claim_missed", [addressArg(who), u32Arg(plan)]);
  const sent = await send(net, op, family, { inner: { [who]: [opensLine(contracts.gold, who)] }, ...options });
  return { sent, grams: bigintOf(sent.value, "claim_missed result") };
}

/** Puts a bonus that was not earned, or not collected in time, back in the shop's pool. */
export async function releaseBonus(net: Network, contracts: Contracts, shop: Keypair, family: string, plan: number): Promise<{ sent: Sent; bonus: bigint }> {
  const sent = await send(net, call(contracts.plan, "release_bonus", [addressArg(family), u32Arg(plan)]), shop);
  return { sent, bonus: bigintOf(sent.value, "release_bonus result") };
}

/** Lets an account hold gold. Does nothing when it already can. */
export function openGoldLine(net: Network, contracts: Contracts, holder: Keypair): Promise<Sent> {
  return send(net, call(contracts.gold, "trust", [addressArg(holder.publicKey())]), holder);
}

/**
 * Has `thief` sign a transfer of the plan contract's gold to itself, and
 * returns the network's refusal. The thief must be able to hold gold, or the
 * missing gold line would stop the transfer before the missing signature does.
 */
export function tryToTakeGold(net: Network, contracts: Contracts, thief: Keypair, grams: bigint): Promise<Refusal> {
  const args = [addressArg(contracts.plan), addressArg(thief.publicKey()), i128Arg(grams)];
  return sendWithoutPermission(net, call(contracts.gold, "transfer", args), thief);
}

/** @throws TxError #301 when the family has no plan with this number. */
export async function getPlan(net: Network, contracts: Contracts, family: string, plan: number): Promise<Plan> {
  const value = await read(net, contracts.plan, "get_plan", [addressArg(family), u32Arg(plan)]);
  const fields = struct(value, "plan", [
    "shop",
    "terms",
    "start",
    "paid",
    "grams",
    "bonus",
    "knocked_at",
    "answered_at",
    "open",
  ]);
  return {
    shop: addressOf(fields.shop, "plan.shop"),
    terms: termsOf(fields.terms),
    start: bigintOf(fields.start, "plan.start"),
    paid: u32Of(fields.paid, "plan.paid"),
    grams: bigintOf(fields.grams, "plan.grams"),
    bonus: bigintOf(fields.bonus, "plan.bonus"),
    knockedAt: timeOf(fields.knocked_at, "plan.knocked_at"),
    answeredAt: timeOf(fields.answered_at, "plan.answered_at"),
    open: boolOf(fields.open, "plan.open"),
  };
}

/** All zero for a shop the contract has never seen. */
export async function getShop(net: Network, contracts: Contracts, shop: string): Promise<Shop> {
  const value = await read(net, contracts.plan, "get_shop", [addressArg(shop)]);
  const fields = struct(value, "shop", ["free", "reserved", "owed", "open_plans"]);
  return {
    free: bigintOf(fields.free, "shop.free"),
    reserved: bigintOf(fields.reserved, "shop.reserved"),
    owed: bigintOf(fields.owed, "shop.owed"),
    openPlans: u32Of(fields.open_plans, "shop.open_plans"),
  };
}

export async function totals(net: Network, contracts: Contracts): Promise<Totals> {
  const value = await read(net, contracts.plan, "totals");
  const fields = struct(value, "totals", ["owed", "pooled", "held"]);
  return {
    owed: bigintOf(fields.owed, "totals.owed"),
    pooled: bigintOf(fields.pooled, "totals.pooled"),
    held: bigintOf(fields.held, "totals.held"),
  };
}

export async function deskConfig(
  net: Network,
  desk: string,
): Promise<{ usd: string; gold: string; oracle: string }> {
  const fields = struct(await read(net, desk, "config"), "desk config", ["usd", "gold", "oracle"]);
  return {
    usd: addressOf(fields.usd, "desk config usd"),
    gold: addressOf(fields.gold, "desk config gold"),
    oracle: addressOf(fields.oracle, "desk config oracle"),
  };
}

export async function planConfig(net: Network, plan: string): Promise<{ gold: string; desk: string }> {
  const fields = struct(await read(net, plan, "config"), "plan config", ["gold", "desk"]);
  return { gold: addressOf(fields.gold, "plan config gold"), desk: addressOf(fields.desk, "plan config desk") };
}

/** The dollar contract the faucet mints from. */
export async function faucetConfig(net: Network, faucet: string): Promise<string> {
  return addressOf(await read(net, faucet, "config"), "faucet config");
}

/** Balance of `holder` in a token contract, read by simulation. */
export async function balanceOf(net: Network, token: string, holder: string): Promise<bigint> {
  return bigintOf(await read(net, token, "balance", [addressArg(holder)]), "balance");
}

/** Formats a fixed-decimal amount exactly, with no floating point: 8711234n becomes "0.8711234". */
export function formatAmount(value: bigint, decimals: number = DECIMALS): string {
  const scale = 10n ** BigInt(decimals);
  const size = value < 0n ? -value : value;
  const fraction = (size % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${value < 0n ? "-" : ""}${size / scale}${fraction === "" ? "" : `.${fraction}`}`;
}

/** Compares two addresses after both have gone through the same strict parser. */
export function sameAddress(a: string, b: string): boolean {
  return Address.fromString(a).toString() === Address.fromString(b).toString();
}

/**
 * Checks a deployment record field by field and returns it typed. Anything
 * missing, extra or malformed is refused, so no script acts on a damaged file.
 */
export function parseDeployment(value: unknown): Deployment {
  const top = struct(value, "deployment", [
    "network",
    "passphrase",
    "ledger",
    "contracts",
    "assets",
    "wasm",
    "priceSource",
    "transactions",
  ]);
  if (top.network !== "testnet") throw new Error('deployment.network: expected "testnet"');
  if (top.passphrase !== TESTNET_PASSPHRASE) throw new Error("deployment.passphrase: not the test network");
  const ledger = top.ledger;
  if (typeof ledger !== "number" || !Number.isSafeInteger(ledger) || ledger <= 0) {
    throw new Error("deployment.ledger: expected a ledger number");
  }

  const c = struct(top.contracts, "deployment.contracts", ["plan", "goldDesk", "faucet", "usd", "gold", "goldPrice"]);
  const contracts: Contracts = {
    plan: contractOf(c.plan, "contracts.plan"),
    goldDesk: contractOf(c.goldDesk, "contracts.goldDesk"),
    faucet: contractOf(c.faucet, "contracts.faucet"),
    usd: contractOf(c.usd, "contracts.usd"),
    gold: contractOf(c.gold, "contracts.gold"),
    goldPrice: contractOf(c.goldPrice, "contracts.goldPrice"),
  };

  const s = struct(top.priceSource, "deployment.priceSource", ["network", "contract", "keeper"]);
  if (s.network !== "live") throw new Error('deployment.priceSource.network: expected "live"');
  if (s.contract !== LIVE_ORACLE) throw new Error("deployment.priceSource.contract: not Reflector on the live network");
  const keeper = s.keeper;
  if (typeof keeper !== "string" || !StrKey.isValidEd25519PublicKey(keeper)) {
    throw new Error("deployment.priceSource.keeper: expected an account address");
  }

  const a = struct(top.assets, "deployment.assets", ["usd", "gold"]);
  const w = struct(top.wasm, "deployment.wasm", ["plan", "goldDesk", "faucet", "goldPrice"]);
  const t = top.transactions;
  if (typeof t !== "object" || t === null || Array.isArray(t)) throw new Error("deployment.transactions: expected a record");
  const transactions: Record<string, string> = {};
  for (const [step, hash] of Object.entries(t)) transactions[step] = hashOf(hash, `transactions.${step}`);

  return {
    network: "testnet",
    passphrase: TESTNET_PASSPHRASE,
    ledger,
    contracts,
    assets: { usd: assetOf(a.usd, "assets.usd"), gold: assetOf(a.gold, "assets.gold") },
    wasm: {
      plan: hashOf(w.plan, "wasm.plan"),
      goldDesk: hashOf(w.goldDesk, "wasm.goldDesk"),
      faucet: hashOf(w.faucet, "wasm.faucet"),
      goldPrice: hashOf(w.goldPrice, "wasm.goldPrice"),
    },
    priceSource: { network: "live", contract: LIVE_ORACLE, keeper },
    transactions,
  };
}

function call(contract: string, method: string, args: xdr.ScVal[]): xdr.Operation {
  return Operation.invokeContractFunction({ contract, function: method, args });
}

/** Moving tokens out of `from`, as `from` has to agree to it. */
function transferCall(token: string, from: string, to: string, amount: bigint): Call {
  return { contract: token, method: "transfer", args: [addressArg(from), addressArg(to), i128Arg(amount)] };
}

/** The network asks for this only when the account has no line for the token yet. */
function opensLine(token: string, who: string): Call {
  return { contract: token, method: "trust", args: [addressArg(who)], optional: true };
}

function addressArg(address: string): xdr.ScVal {
  return Address.fromString(address).toScVal();
}

function i128Arg(value: bigint): xdr.ScVal {
  return nativeToScVal(value, { type: "i128" });
}

function u32Arg(value: number): xdr.ScVal {
  return nativeToScVal(value, { type: "u32" });
}

function termsArg(terms: Terms): xdr.ScVal {
  return nativeToScVal(
    {
      monthly_usd: terms.monthlyUsd,
      months: terms.months,
      period_secs: terms.periodSecs,
      bonus_grams: terms.bonusGrams,
    },
    {
      type: {
        monthly_usd: ["symbol", "i128"],
        months: ["symbol", "u32"],
        period_secs: ["symbol", "u64"],
        bonus_grams: ["symbol", "i128"],
      },
    },
  );
}

function termsOf(value: unknown): Terms {
  const fields = struct(value, "plan.terms", ["monthly_usd", "months", "period_secs", "bonus_grams"]);
  return {
    monthlyUsd: bigintOf(fields.monthly_usd, "terms.monthly_usd"),
    months: u32Of(fields.months, "terms.months"),
    periodSecs: bigintOf(fields.period_secs, "terms.period_secs"),
    bonusGrams: bigintOf(fields.bonus_grams, "terms.bonus_grams"),
  };
}

function struct(value: unknown, what: string, keys: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || value instanceof Uint8Array) {
    throw new Error(`${what}: expected a record, found ${typeof value}`);
  }
  const found = Object.keys(value).sort().join(", ");
  const wanted = [...keys].sort().join(", ");
  if (found !== wanted) throw new Error(`${what}: expected the fields ${wanted}, found ${found}`);
  return value as Record<string, unknown>;
}

function bigintOf(value: unknown, what: string): bigint {
  if (typeof value !== "bigint") throw new Error(`${what}: expected a whole number, found ${typeof value}`);
  return value;
}

/** The contract writes 0 where a time is kept and there is none. */
function timeOf(value: unknown, what: string): bigint | null {
  const time = bigintOf(value, what);
  return time === 0n ? null : time;
}

function u32Of(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new Error(`${what}: expected a count, found ${String(value)}`);
  }
  return value;
}

function boolOf(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${what}: expected true or false, found ${typeof value}`);
  return value;
}

function addressOf(value: unknown, what: string): string {
  if (typeof value !== "string" || !(StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))) {
    throw new Error(`${what}: expected an account or contract address`);
  }
  return value;
}

function contractOf(value: unknown, what: string): string {
  if (typeof value !== "string" || !StrKey.isValidContract(value)) throw new Error(`${what}: expected a contract address`);
  return value;
}

function assetOf(value: unknown, what: string): AssetRecord {
  const fields = struct(value, what, ["code", "issuer"]);
  const { code, issuer } = fields;
  if (typeof code !== "string" || !/^[A-Za-z0-9]{1,12}$/.test(code)) throw new Error(`${what}.code: expected an asset code`);
  if (typeof issuer !== "string" || !StrKey.isValidEd25519PublicKey(issuer)) {
    throw new Error(`${what}.issuer: expected an account address`);
  }
  return { code, issuer };
}

function hashOf(value: unknown, what: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw new Error(`${what}: expected a 64 character hex hash`);
  return value;
}
