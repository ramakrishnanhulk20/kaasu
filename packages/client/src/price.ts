import { Account, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Keypair } from "@stellar/stellar-sdk";
import type { Contracts } from "./kaasu.ts";
import type { Network } from "./network.ts";
import { TxError, read, send } from "./send.ts";

/** Reflector on the live network. Only ever read, never signed for. */
export const LIVE_ORACLE = "CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC";
export const LIVE_RPC_URLS = ["https://rpc.lightsail.network", "https://rpc.ankr.com/stellar_soroban", "https://mainnet.sorobanrpc.com"] as const;

/** `still`: the feed's last 20 prices are all the same, as while the gold market is closed. */
export type LivePrice = { price: bigint; timestamp: bigint; still: boolean };
/** `copied`: the hash of the post this call made, null when it made none. */
export type PriceStatus = LivePrice & { copied: string | null };
/** One gold price and the second it is for, dollars per troy ounce with 14 decimals. */
export type PriceRecord = { price: bigint; timestamp: bigint };

/** The live feed's scale. Our contract reports the same 14, so a feed that changed scale must not be copied. */
const PRICE_DECIMALS = 14;
const RECORDS = 20;
const SERVER_WAIT_MS = 8_000;
/** After one answer, the most time given to a second. */
const SECOND_WAIT_MS = 3_000;
/** After two answers on different moments, the most time given to the third. */
const THIRD_WAIT_MS = 1_500;
/** Our contract refuses a price less than 240 seconds newer than the one it holds. */
const MIN_STEP_SECS = 240n;
/** The desk takes a price up to 900 seconds old, and a transaction can take two minutes to land. */
const STILL_USABLE_SECS = 780n;
/** Our server may take its whole 30 seconds; a little more is allowed for the trip. */
const ASK_WAIT_MS = 35_000;
const MAX_ANSWER_CHARS = 2_000;
/** The contract's refusal of a post less than 240 seconds of ledger time after the last one. */
const TOO_SOON = 406;
const I128_MAX = (1n << 127n) - 1n;
const U64_MAX = (1n << 64n) - 1n;
const GOLD = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("XAU")]);
// Simulation never checks the source of a read, so the all-zero key, which nobody holds, will do.
const READ_SOURCE = StrKey.encodeEd25519PublicKey(new Uint8Array(32));

/**
 * The newest gold price on Stellar's live network, read from Reflector
 * through three public servers at once. Read only: nothing is signed.
 *
 * @throws when no server gave a usable answer, or when two servers give
 * different prices for the same moment.
 */
export async function readLivePrice(): Promise<LivePrice> {
  const records = await readLiveRecords();
  const [newest] = records;
  if (newest === undefined) throw new Error("the live gold price feed has no records");
  return { price: newest.price, timestamp: newest.timestamp, still: standsStill(records) };
}

/**
 * The live feed's records, newest first, up to the newest moment that at
 * least two servers hold, so a server that stamps a record later than
 * everybody else is never believed. Each server gets 8 seconds and is used
 * only when it reports the live network, a feed in 14 decimals and prices
 * above zero. Any moment that two answers hold at two prices refuses
 * everything.
 *
 * Two answers with a moment in common end the wait at once. Two with none
 * wait at most 1.5 seconds more for the third. A single answer is used alone
 * only when no other comes within 3 seconds.
 *
 * @throws when no server is usable, when the answers share no moment, or when two give different prices for one moment.
 */
export function readLiveRecords(): Promise<PriceRecord[]> {
  return new Promise((resolve, reject) => {
    const heard: PriceRecord[][] = [];
    const failed: string[] = [];
    let pending = LIVE_RPC_URLS.length;
    let done = false;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let waitFor: "second" | "third" | null = null;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(waiting);
      try {
        resolve(agreed(heard, failed));
      } catch (error) {
        reject(error);
      }
    };
    const waitMore = (ms: number, what: "second" | "third"): void => {
      if (waitFor === what) return;
      waitFor = what;
      clearTimeout(waiting);
      waiting = setTimeout(finish, ms);
    };
    const settled = (): void => {
      pending -= 1;
      if (done) return;
      // A difference on one moment refuses everything at once, and so does a moment in common.
      if (pending === 0 || (heard.length >= 2 && (disagree(heard) !== null || sharedMoments(heard).length > 0))) return finish();
      if (heard.length >= 2) waitMore(THIRD_WAIT_MS, "third");
      else if (heard.length === 1) waitMore(SECOND_WAIT_MS, "second");
    };
    for (const url of LIVE_RPC_URLS) {
      within(SERVER_WAIT_MS, askLive(url)).then(
        (records) => {
          heard.push(records);
          settled();
        },
        (error: unknown) => {
          failed.push(`${new URL(url).host}: ${errorText(error)}`);
          settled();
        },
      );
    }
  });
}

/**
 * The records up to the newest moment that at least two answers hold, or the
 * one answer there is. Any moment held at two prices refuses everything.
 */
function agreed(heard: PriceRecord[][], failed: string[]): PriceRecord[] {
  const [first] = heard;
  if (first === undefined) throw new Error(`no live network server gave the gold price (${failed.join("; ")})`);
  const disputed = disagree(heard);
  if (disputed !== null) throw new Error(`two live network servers give different gold prices for ${disputed}; none is used`);
  if (heard.length === 1) return first;
  const moment = sharedMoments(heard).reduce<bigint | null>((newest, each) => (newest === null || each > newest ? each : newest), null);
  if (moment === null) throw new Error("the live network servers hold no gold price for the same moment; none is used");
  const holder = heard.find((records) => records.some((record) => record.timestamp === moment)) ?? first;
  return holder.filter((record) => record.timestamp <= moment);
}

/** The first moment found that two answers hold at two prices, or null. */
function disagree(heard: PriceRecord[][]): bigint | null {
  const seen = new Map<bigint, bigint>();
  for (const records of heard) {
    for (const { timestamp, price } of records) {
      const before = seen.get(timestamp);
      if (before !== undefined && before !== price) return timestamp;
      seen.set(timestamp, price);
    }
  }
  return null;
}

/** Every moment held by at least two answers. One answer never repeats a moment, as askLive checks. */
function sharedMoments(heard: PriceRecord[][]): bigint[] {
  const count = new Map<bigint, number>();
  for (const records of heard) for (const { timestamp } of records) count.set(timestamp, (count.get(timestamp) ?? 0) + 1);
  return [...count].filter(([, holders]) => holders >= 2).map(([moment]) => moment);
}

/**
 * Copies the live gold price to our price contract on the test network when
 * it is at least 240 seconds newer than the one there. `keeper` signs and
 * pays; it is the only key the contract takes a price from.
 *
 * When the post fails, the contract is read again: a price somebody else has
 * just posted is fine, so is any price after a refusal for coming too soon
 * after another post, and so is one at most 780 seconds old.
 *
 * @returns the price on the test network after the call, with `still` from the live feed.
 * @throws when the live price cannot be read, or the post failed and the price there is too old to use.
 */
export async function copyPrice(net: Network, contracts: Contracts, keeper: Keypair): Promise<PriceStatus> {
  const [live, ours] = await Promise.all([readLivePrice(), copiedPrice(net, contracts)]);
  if (live.timestamp < ours.timestamp + MIN_STEP_SECS) return { ...ours, still: live.still, copied: null };
  try {
    const sent = await send(net, postCall(contracts.goldPrice, live), keeper);
    return { price: live.price, timestamp: live.timestamp, still: live.still, copied: sent.hash };
  } catch (error) {
    const after = await copiedPrice(net, contracts);
    const postedJustNow = error instanceof TxError && error.code === TOO_SOON;
    const usable = postedJustNow || after.timestamp >= live.timestamp || nowSecs() - after.timestamp <= STILL_USABLE_SECS;
    if (usable) return { ...after, still: live.still, copied: null };
    throw error;
  }
}

/** The price our contract on the test network holds now. Read only. */
export async function copiedPrice(net: Network, contracts: Pick<Contracts, "goldPrice">): Promise<PriceRecord> {
  const value = await read(net, contracts.goldPrice, "lastprice", [GOLD]);
  if (value === null || value === undefined) throw new Error("the gold price contract holds no gold price");
  return recordOf(value, "lastprice");
}

/** The one account our price contract takes a price from. Read only. */
export async function priceKeeper(net: Network, goldPrice: string): Promise<string> {
  const value = await read(net, goldPrice, "keeper");
  if (typeof value !== "string" || !StrKey.isValidEd25519PublicKey(value)) throw new Error("keeper: expected an account address");
  return value;
}

/**
 * Asks our price server to copy the live price, and reads its answer
 * strictly. Its words on failure are passed on as text only. A redirect is a
 * failure, so a copy without its key can never be sent round to ask itself.
 *
 * @throws when the server is silent, fails, or answers in any other shape.
 */
export async function askForPrice(url: string): Promise<PriceStatus> {
  const response = await fetch(url, { method: "POST", redirect: "error", headers: { accept: "application/json" }, signal: AbortSignal.timeout(ASK_WAIT_MS) });
  const text = await response.text();
  if (text.length > MAX_ANSWER_CHARS) throw new Error("the price server's answer is too long to be a price");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`the price server did not answer in JSON (HTTP ${response.status})`);
  }
  if (!response.ok) {
    const said = typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error.slice(0, 200) : "";
    throw new Error(`the price server gave no price (HTTP ${response.status})${said === "" ? "" : `: ${said}`}`);
  }
  return parsePrice(body);
}

/** The answer of our price server. Checked as strictly as it is read, so nothing malformed leaves. */
export function priceJson(status: PriceStatus): string {
  const text = JSON.stringify({ price: status.price.toString(), timestamp: status.timestamp.toString(), still: status.still, copied: status.copied });
  parsePrice(JSON.parse(text));
  return text;
}

/**
 * Reads an answer of our price server field by field. Anything missing,
 * extra or out of range is refused.
 */
export function parsePrice(value: unknown): PriceStatus {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("price answer: expected a record");
  const found = Object.keys(value).sort().join(", ");
  if (found !== "copied, price, still, timestamp") throw new Error(`price answer: expected the fields copied, price, still, timestamp, found ${found}`);
  const { price, timestamp, still, copied } = value as Record<string, unknown>;
  const whole = (field: unknown, name: string, max: bigint): bigint => {
    if (typeof field !== "string" || !/^[1-9][0-9]{0,38}$/.test(field) || BigInt(field) > max) {
      throw new Error(`price answer: ${name} is not a whole number above zero in range`);
    }
    return BigInt(field);
  };
  if (typeof still !== "boolean") throw new Error("price answer: still is not true or false");
  if (copied !== null && (typeof copied !== "string" || !/^[0-9a-f]{64}$/.test(copied))) {
    throw new Error("price answer: copied is neither null nor a transaction hash");
  }
  return { price: whole(price, "price", I128_MAX), timestamp: whole(timestamp, "timestamp", U64_MAX), still, copied };
}

/** True when there are 20 records and they all carry one price. */
function standsStill(records: PriceRecord[]): boolean {
  const last = records.slice(0, RECORDS);
  return last.length === RECORDS && last.every((record) => record.price === last[0]?.price);
}

async function askLive(url: string): Promise<PriceRecord[]> {
  const server = new rpc.Server(url, { timeout: SERVER_WAIT_MS });
  const { passphrase } = await server.getNetwork();
  if (passphrase !== Networks.PUBLIC) throw new Error("it is not a live network server");
  const [records, decimals] = await Promise.all([
    readLive(server, "prices", [GOLD, nativeToScVal(RECORDS, { type: "u32" })]),
    readLive(server, "decimals", []),
  ]);
  if (decimals !== PRICE_DECIMALS) throw new Error(`the feed reports ${String(decimals)} decimals, not ${PRICE_DECIMALS}`);
  if (!Array.isArray(records) || records.length === 0) throw new Error("the feed has no gold prices");
  const parsed = records.map((record) => recordOf(record, "prices"));
  parsed.forEach((record, index) => {
    const before = parsed[index - 1];
    if (before !== undefined && record.timestamp >= before.timestamp) throw new Error("the feed's records are not newest first");
  });
  return parsed;
}

async function readLive(server: rpc.Server, method: string, args: xdr.ScVal[]): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(READ_SOURCE, "0"), { fee: "100", networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.invokeContractFunction({ contract: LIVE_ORACLE, function: method, args }))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`the feed refused ${method}`);
  if (!rpc.Api.isSimulationSuccess(sim) || sim.result === undefined) throw new Error(`${method} gave no result`);
  return scValToNative(sim.result.retval);
}

function recordOf(value: unknown, what: string): PriceRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${what}: expected a price record`);
  if (Object.keys(value).sort().join(", ") !== "price, timestamp") throw new Error(`${what}: expected the fields price, timestamp`);
  const { price, timestamp } = value as Record<string, unknown>;
  if (typeof price !== "bigint" || price <= 0n || price > I128_MAX) throw new Error(`${what}: a price is not above zero`);
  if (typeof timestamp !== "bigint" || timestamp <= 0n || timestamp > U64_MAX) throw new Error(`${what}: a time is not a whole second`);
  return { price, timestamp };
}

function postCall(goldPrice: string, price: PriceRecord): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: goldPrice,
    function: "post",
    args: [nativeToScVal(price.price, { type: "i128" }), nativeToScVal(price.timestamp, { type: "u64" })],
  });
}

/** Settles with `work`, or fails once `ms` have passed, whichever comes first. */
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(`no answer within ${ms / 1_000} seconds`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

function nowSecs(): bigint {
  return BigInt(Math.floor(Date.now() / 1_000));
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}
