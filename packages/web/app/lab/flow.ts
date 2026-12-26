import { Keypair } from "@stellar/stellar-sdk";
import {
  TxError,
  UNIT,
  balanceOf,
  claimDollars,
  connectTestnet,
  fund,
  getPlan,
  goldPriceStandsStill,
  join,
  leave,
  openGoldLine,
  parseDeployment,
  pay,
  quote,
  sleep,
  tryToTakeGold,
  txLink,
} from "@kaasu/client";
import type { Network, Sent, Terms } from "@kaasu/client";
import record from "../../../../deployments/testnet.json" with { type: "json" };

const deployment = parseDeployment(record);

const MONTHLY_USD = 100n * UNIT;
const TERMS: Terms = { monthlyUsd: MONTHLY_USD, months: 11, periodSecs: 10n, bonusGrams: 0n };
const MONTHS_SHOWN = 3;
const MAX_NOT_DUE_RETRIES = 10;
// The first number is the plan's error list from the next deploy, the second is the one on the contracts live today.
const NOT_DUE_YET = [306, 6];
const NO_SUCH_PLAN = [301, 1];
const ALREADY_CLAIMED = 201;
const PLAN_MONTHS_OVER = 307;
const GOLD_PRICE_DOWN = [102, 103, 104, 105, 106];

export type Coin = {
  grams: bigint;
  /** Dollars per troy ounce with 14 decimals, from the desk's own sale record. Null when that record was not seen. */
  price: bigint | null;
};

export type Busy =
  | { what: "account" }
  | { what: "paying"; month: number }
  | { what: "countdown"; month: number; dueAtMs: number }
  | { what: "shop" }
  | { what: "home" };

export type Failure = {
  /** Plain words for the errors we know. Null means the page shows the generic line and the raw message. */
  reason: string | null;
  message: string;
  code: number | undefined;
  startAgain: boolean;
};

export type LogEntry = { step: string; link: string };

export type DemoState = {
  ready: boolean;
  priceStandsStill: boolean;
  /** Months paid so far, in order. Every figure in it came back from the network. */
  coins: Coin[];
  saved: bigint;
  busy: Busy | null;
  refusal: { link: string; grams: bigint } | null;
  home: { link: string | null; family: bigint; shop: bigint } | null;
  log: LogEntry[];
  failure: Failure | null;
};

export const EMPTY_STATE: DemoState = {
  ready: false,
  priceStandsStill: false,
  coins: [],
  saved: 0n,
  busy: null,
  refusal: null,
  home: null,
  log: [],
  failure: null,
};

/** Grams with all 7 decimals, no floating point: 8710840n becomes "0.8710840". */
export function grams7(value: bigint): string {
  return `${value / UNIT}.${(value % UNIT).toString().padStart(7, "0")}`;
}

/** A gold price with 14 decimals as "$3,570.66 an ounce", rounded to the cent. */
export function pricePerOunce(price: bigint): string {
  const cents = (price + 5n * 10n ** 11n) / 10n ** 12n;
  return `$${(cents / 100n).toLocaleString("en-US")}.${(cents % 100n).toString().padStart(2, "0")} an ounce`;
}

/**
 * One run of the demo for one pair of throwaway keys. It holds no React and no
 * page state, so a script can drive it the same way the page does. The keys
 * live in private fields only: they are never stored, logged or put in `state`.
 */
export class Demo {
  state: DemoState = EMPTY_STATE;

  #family = Keypair.random();
  #shop = Keypair.random();
  #listeners = new Set<() => void>();
  #net: Network | null = null;
  #ready: Promise<Network> | null = null;
  #plan: number | null = null;
  #joinTried = false;
  #leaveTried = false;
  #left = false;
  #leaveHash: string | undefined;
  #again: (() => Promise<void>) | null = null;
  /** Hash of the last send that failed with no clear answer. If that send did land, its row in the list uses it. */
  #unseenHash: string | undefined;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * Gets both accounts ready: connects, funds the family and the shop at the
   * same time, has the family claim its dollars and the shop open its gold
   * line, and reads whether the gold price stands still. Call it when the page
   * opens. Safe to call again.
   */
  async prepare(): Promise<void> {
    this.#again ??= () => this.#getBusyReady();
    try {
      await this.#ensureReady();
    } catch (error) {
      if (this.state.busy === null) this.#set({ failure: describe(error) });
    }
  }

  /** What the one button on the page does at this point. */
  act(): Promise<void> {
    const { coins, refusal, home, failure } = this.state;
    if (home !== null || failure !== null) return Promise.resolve();
    if (refusal !== null) return this.#run(() => this.#goHome());
    if (coins.length >= MONTHS_SHOWN) return this.#run(() => this.#shopTries());
    const month = coins.length + 1;
    return this.#run(() => this.#payMonth(month));
  }

  /** Runs again the step that failed, from the point where it failed. */
  retry(): Promise<void> {
    const again = this.#again;
    return again === null ? Promise.resolve() : this.#run(again);
  }

  async #run(action: () => Promise<void>): Promise<void> {
    if (this.state.busy !== null) return;
    this.#again = action;
    this.#set({ failure: null });
    try {
      await action();
      this.#unseenHash = undefined;
      this.#set({ busy: null });
    } catch (error) {
      this.#unseenHash = error instanceof TxError ? error.hash : undefined;
      this.#set({ busy: null, failure: describe(error) });
    }
  }

  async #getBusyReady(): Promise<void> {
    this.#set({ busy: { what: "account" } });
    await this.#ensureReady();
  }

  #ensureReady(): Promise<Network> {
    this.#ready ??= this.#getReady().catch((error: unknown) => {
      this.#ready = null;
      throw error;
    });
    return this.#ready;
  }

  async #getReady(): Promise<Network> {
    const net = (this.#net ??= await connectTestnet());
    const { contracts } = deployment;
    const [, , priceStandsStill] = await Promise.all([
      fund(net, this.#family.publicKey()).then(() => this.#claim(net)),
      fund(net, this.#shop.publicKey()).then(() => openGoldLine(net, contracts, this.#shop)),
      goldPriceStandsStill(net, contracts),
    ]);
    this.#set({ ready: true, priceStandsStill });
    return net;
  }

  /** A claim that landed before a failure shows as "already claimed" on the next try, which is a success. */
  async #claim(net: Network): Promise<void> {
    try {
      await claimDollars(net, deployment.contracts, this.#family);
    } catch (error) {
      if (!(error instanceof TxError && error.code === ALREADY_CLAIMED)) throw error;
    }
  }

  async #payMonth(month: number): Promise<void> {
    this.#set({ busy: this.state.ready ? { what: "paying", month } : { what: "account" } });
    const net = await this.#ensureReady();
    this.#set({ busy: { what: "paying", month } });
    const { contracts } = deployment;
    const planNumber = this.#plan ?? (await this.#openPlan(net));

    const plan = await getPlan(net, contracts, this.#family.publicKey(), planNumber);
    if (plan.paid >= month) {
      // An earlier try of this payment reached the network but its answer never reached us.
      // The grams come from the plan the network holds, and the price stays unknown.
      this.#addCoin({ grams: plan.grams - this.state.saved, price: null }, `Month ${month} paid`, this.#unseenHash);
      return;
    }

    const dueAtMs = Number(plan.start + BigInt(month - 1) * TERMS.periodSecs) * 1000;
    // Month 1 falls due the moment the plan exists, so a clock a second behind the network must not
    // make it count down. A "not due yet" answer from the network is handled by the retries below.
    if (month > 1 && Date.now() < dueAtMs) {
      this.#set({ busy: { what: "countdown", month, dueAtMs } });
      await sleep(dueAtMs - Date.now());
      this.#set({ busy: { what: "paying", month } });
    }

    for (let retries = 0; ; retries += 1) {
      const offer = await quote(net, contracts, MONTHLY_USD);
      try {
        const paid = await pay(net, contracts, this.#family, planNumber, (offer.grams * 99n) / 100n);
        const price = salePrice(paid.sent.events, contracts.goldDesk);
        this.#addCoin({ grams: paid.grams, price }, `Month ${month} paid`, paid.sent.hash);
        return;
      } catch (error) {
        const notDue = error instanceof TxError && error.code !== undefined && NOT_DUE_YET.includes(error.code);
        if (!notDue || retries >= MAX_NOT_DUE_RETRIES) throw error;
        await sleep(1000);
      }
    }
  }

  /** Looks for a plan that an earlier, unclear join may have opened before it opens another. */
  async #openPlan(net: Network): Promise<number> {
    const { contracts } = deployment;
    if (this.#joinTried) {
      try {
        await getPlan(net, contracts, this.#family.publicKey(), 1);
        this.#plan = 1;
        this.#addLog("Plan opened", this.#unseenHash);
        return 1;
      } catch (error) {
        if (!(error instanceof TxError && error.code !== undefined && NO_SUCH_PLAN.includes(error.code))) throw error;
      }
    }
    this.#joinTried = true;
    const { sent, plan } = await join(net, contracts, this.#family, this.#shop, TERMS);
    this.#plan = plan;
    this.#addLog("Plan opened", sent.hash);
    return plan;
  }

  async #shopTries(): Promise<void> {
    this.#set({ busy: { what: "shop" } });
    const grams = this.state.saved;
    const refusal = await tryToTakeGold(this.#network(), deployment.contracts, this.#shop, grams);
    this.#set({ refusal: { link: txLink(refusal.hash), grams } });
    this.#addLog("Shop refused", refusal.hash);
  }

  async #goHome(): Promise<void> {
    this.#set({ busy: { what: "home" } });
    const net = this.#network();
    const { contracts } = deployment;
    const family = this.#family.publicKey();
    const planNumber = this.#plan;
    if (planNumber === null) throw new Error("There is no plan to leave yet.");

    if (!this.#left) {
      const alreadyClosed = this.#leaveTried && !(await getPlan(net, contracts, family, planNumber)).open;
      if (alreadyClosed) {
        // An earlier try of this step reached the network but its answer never reached us.
        this.#leaveHash = this.#unseenHash;
        this.#addLog("Gold home", this.#unseenHash);
      } else {
        this.#leaveTried = true;
        const { sent } = await leave(net, contracts, this.#family, planNumber);
        this.#leaveHash = sent.hash;
        this.#addLog("Gold home", sent.hash);
      }
      this.#left = true;
    }

    const [familyGold, shopGold] = await Promise.all([
      balanceOf(net, contracts.gold, family),
      balanceOf(net, contracts.gold, this.#shop.publicKey()),
    ]);
    const link = this.#leaveHash === undefined ? null : txLink(this.#leaveHash);
    this.#set({ home: { link, family: familyGold, shop: shopGold } });
  }

  #network(): Network {
    if (this.#net === null) throw new Error("The test accounts are not ready yet.");
    return this.#net;
  }

  #addCoin(coin: Coin, step: string, hash: string | undefined): void {
    this.#set({ coins: [...this.state.coins, coin], saved: this.state.saved + coin.grams });
    this.#addLog(step, hash);
  }

  #addLog(step: string, hash: string | undefined): void {
    if (hash === undefined) return;
    this.#set({ log: [...this.state.log, { step, link: txLink(hash) }] });
  }

  #set(patch: Partial<DemoState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}

function describe(error: unknown): Failure {
  const code = error instanceof TxError ? error.code : undefined;
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  if (code !== undefined && GOLD_PRICE_DOWN.includes(code)) {
    return { reason: "The gold price is not available right now.", message, code, startAgain: false };
  }
  if (code === PLAN_MONTHS_OVER) {
    return { reason: "This plan's months are over. Start again.", message, code, startAgain: true };
  }
  return { reason: null, message, code, startAgain: false };
}

/**
 * The price the gold desk really used, from its own record of the sale inside
 * the payment. Matched by the desk's address and the fields of the sale, so a
 * lookalike event from another contract is ignored.
 */
function salePrice(events: Sent["events"], desk: string): bigint | null {
  const prices: bigint[] = [];
  for (const event of events) {
    const data: unknown = event.data;
    if (
      event.contractId === desk &&
      typeof data === "object" &&
      data !== null &&
      "price" in data &&
      typeof data.price === "bigint" &&
      "timestamp" in data &&
      typeof data.timestamp === "bigint"
    ) {
      prices.push(data.price);
    }
  }
  const [price] = prices;
  return prices.length === 1 && price !== undefined ? price : null;
}
