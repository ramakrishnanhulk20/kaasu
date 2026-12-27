import { Keypair } from "@stellar/stellar-sdk";
import {
  FeeTooHigh,
  NotKnown,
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
  sameAddress,
  sleep,
  tryToTakeGold,
  txLink,
} from "@kaasu/client";
import type { Network, Quote, Sent, Terms } from "@kaasu/client";
import record from "../../../../deployments/testnet.json" with { type: "json" };

const deployment = parseDeployment(record);

const MONTHLY_USD = 100n * UNIT;
const TERMS: Terms = { monthlyUsd: MONTHLY_USD, months: 11, periodSecs: 10n, bonusGrams: 0n };
export const MONTHS_SHOWN = 3;
const MAX_NOT_DUE_RETRIES = 10;
const NOT_DUE_YET = 306;
const NO_SUCH_PLAN = 301;
const ALREADY_CLAIMED = 201;
const PLAN_MONTHS_OVER = 307;
/** Fewer grams than the minimum the family signed: the gold desk says 109, and the plan says 310 as a second check. */
const BELOW_MINIMUM = [109, 310];
const GOLD_PRICE_DOWN = [102, 103, 104, 105, 106];
/** A refresh that fails keeps the last offer on show for this long after it was read, and no longer. */
const OFFER_KEEP_MS = 5 * 60 * 1000;
/** 0.01 XLM in stroops: the fee the page asks about is rounded up to this step. */
const FEE_STEP = 100_000n;

export type Coin = {
  month: number;
  grams: bigint;
  /** Dollars per troy ounce with 14 decimals, from the desk's own sale record. Null when that record was not seen. */
  price: bigint | null;
  /** The payment on the network. Null when the payment landed but its answer never reached us. */
  link: string | null;
};

/** What 100 test dollars buy right now, read from the network. */
export type Offer = Quote;

export type Busy =
  | { what: "account" }
  | { what: "paying"; month: number }
  | { what: "countdown"; month: number; dueAtMs: number }
  | { what: "shop" }
  | { what: "home" };

export type Failure = {
  /** The cause when the page has plain words for it. Null means the generic words and the raw message. */
  reason: "goldPrice" | "monthsOver" | "priceMoved" | null;
  message: string;
  code: number | undefined;
  /** In stroops: the fee the network asked for plus 5 percent, rounded up to 0.01 XLM. Set only when nothing was sent and a higher limit can be tried. */
  fee: bigint | null;
  /** True when nobody can tell yet whether the step went through. */
  unclear: boolean;
  /** Where to look an unclear step up. */
  link: string | null;
};

export type DemoState = {
  ready: boolean;
  priceStandsStill: boolean;
  /** What 100 test dollars buy now. Null before the first read, and after a read has failed for too long. */
  offer: Offer | null;
  /** True while the last read of the offer failed. */
  offerFailed: boolean;
  /** 0 after a good read. After a failed refresh, the whole minutes since the read the offer on show came from. */
  offerMinutesOld: number;
  /** Months paid so far, in order. Every figure in it came back from the network. */
  coins: Coin[];
  saved: bigint;
  /** The plan's months ran out while at least one coin was saved. The story goes on to the shut shop. */
  monthsOver: boolean;
  busy: Busy | null;
  refusal: { link: string; grams: bigint } | null;
  home: { link: string | null; family: bigint; shop: bigint } | null;
  failure: Failure | null;
};

export const EMPTY_STATE: DemoState = {
  ready: false,
  priceStandsStill: false,
  offer: null,
  offerFailed: false,
  offerMinutesOld: 0,
  coins: [],
  saved: 0n,
  monthsOver: false,
  busy: null,
  refusal: null,
  home: null,
  failure: null,
};

/** Grams with all 7 decimals, no floating point: 8710840n becomes "0.8710840". */
export function grams7(value: bigint): string {
  return `${value / UNIT}.${(value % UNIT).toString().padStart(7, "0")}`;
}

/** Grams cut to 4 decimals, never rounded up: 8710840n becomes "0.8710". */
export function grams4(value: bigint): string {
  return `${value / UNIT}.${((value % UNIT) / 1000n).toString().padStart(4, "0")}`;
}

/** A gold price with 14 decimals as "$3,570.66", rounded to the cent. */
export function dollars(price: bigint): string {
  const cents = (price + 5n * 10n ** 11n) / 10n ** 12n;
  return `$${(cents / 100n).toLocaleString("en-US")}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** A gold price with 14 decimals as "$3,570.66 an ounce". */
export function pricePerOunce(price: bigint): string {
  return `${dollars(price)} an ounce`;
}

/**
 * Raised before anything was sent: the fee is above the limit. It carries the
 * figure the page shows, which is the network's fee plus 5 percent rounded up
 * to 0.01 XLM, so a fee that creeps up a little between two looks does not ask again.
 */
class FeeAsked extends TxError {
  readonly ask: bigint;

  constructor(error: FeeTooHigh) {
    super(error.message);
    this.name = "FeeAsked";
    const raised = (error.fee * 105n + 99n) / 100n;
    this.ask = ((raised + FEE_STEP - 1n) / FEE_STEP) * FEE_STEP;
  }
}

/** Only pay and leave take a fee limit, so only they may turn a too high fee into a question. */
async function askingForFee<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw error instanceof FeeTooHigh ? new FeeAsked(error) : error;
  }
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
  #connecting: Promise<Network> | null = null;
  #ready: Promise<Network> | null = null;
  #looking: Promise<void> | null = null;
  #offerReadAt: number | null = null;
  #plan: number | null = null;
  #joinTried = false;
  #leaveTried = false;
  #left = false;
  #leaveHash: string | undefined;
  #again: (() => Promise<void>) | null = null;
  /** Set only while a step runs again after the person agreed to its fee. Cleared as soon as that run ends. */
  #feeCap: bigint | undefined;
  /** Hash of the last send that failed with no clear answer. If that send did land, its coin or its home link uses it. */
  #unseenHash: string | undefined;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * Reads what 100 test dollars buy and whether the gold price stands still.
   * It makes no account and sends nothing. A read that fails keeps the last
   * offer for 5 minutes after that offer was read, then clears it. Safe to call
   * at any time: a call while one is running joins it.
   */
  look(): Promise<void> {
    this.#looking ??= this.#readOffer().finally(() => {
      this.#looking = null;
    });
    return this.#looking;
  }

  async #readOffer(): Promise<void> {
    // With nothing to show, a new read shows "loading" again instead of the old failure.
    if (this.state.offer === null) this.#set({ offerFailed: false });
    try {
      const net = await this.#connect();
      const { contracts } = deployment;
      const [offer, stillness] = await Promise.allSettled([
        quote(net, contracts, MONTHLY_USD),
        goldPriceStandsStill(net, contracts),
      ]);
      if (offer.status === "rejected") throw offer.reason;
      this.#offerReadAt = Date.now();
      // The market-closed note is only said when that read worked. A failed read says nothing new.
      const priceStandsStill = stillness.status === "fulfilled" ? stillness.value : this.state.priceStandsStill;
      this.#set({ offer: offer.value, offerFailed: false, offerMinutesOld: 0, priceStandsStill });
    } catch {
      const age = this.#offerReadAt === null ? Infinity : Date.now() - this.#offerReadAt;
      if (age > OFFER_KEEP_MS) this.#set({ offer: null, offerFailed: true, offerMinutesOld: 0 });
      else this.#set({ offerFailed: true, offerMinutesOld: Math.floor(age / 60_000) });
    }
  }

  /**
   * Gets both accounts ready: connects, funds the family and the shop at the
   * same time, and has the family claim its dollars and the shop open its gold
   * line. The page calls it at the first sign of interest, not on opening.
   * Safe to call again.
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
    const { coins, refusal, home, failure, monthsOver } = this.state;
    if (home !== null || failure !== null) return Promise.resolve();
    if (refusal !== null) return this.#run(() => this.#goHome());
    if (coins.length >= MONTHS_SHOWN || monthsOver) return this.#run(() => this.#shopTries());
    const month = coins.length + 1;
    return this.#run(() => this.#payMonth(month));
  }

  /** Runs again the step that failed, from the point where it failed. */
  retry(): Promise<void> {
    const again = this.#again;
    return again === null ? Promise.resolve() : this.#run(again);
  }

  /**
   * Runs the failed step again after the person has seen the fee in the failure
   * and agreed to it. The limit is that fee plus one stroop, for this run only,
   * so a later step never inherits it.
   */
  async agreeToFee(): Promise<void> {
    const fee = this.state.failure?.fee;
    const again = this.#again;
    if (fee === null || fee === undefined || again === null) return;
    this.#feeCap = fee + 1n;
    try {
      await this.#run(again);
    } finally {
      this.#feeCap = undefined;
    }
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
      // Months running out after some coins were saved is the story's turn to the shut shop, not a failure.
      const monthsOver = error instanceof TxError && error.code === PLAN_MONTHS_OVER && this.state.coins.length > 0;
      if (monthsOver) {
        this.#set({ busy: null, monthsOver: true });
        return;
      }
      if (error instanceof TxError && error.code !== undefined && BELOW_MINIMUM.includes(error.code)) await this.#readMovedPrice();
      this.#set({ busy: null, failure: describe(error) });
    }
  }

  /**
   * The coin showed a price the desk no longer gives. The new one is read before
   * the failure shows, so the next press signs what the coin shows by then.
   */
  async #readMovedPrice(): Promise<void> {
    const before = this.state.offer;
    await this.look();
    // A read that failed leaves the old figure, which is known to be wrong, so it must not stay on the coin.
    if (this.state.offer === before) this.#set({ offer: null });
  }

  async #getBusyReady(): Promise<void> {
    this.#set({ busy: { what: "account" } });
    await this.#ensureReady();
  }

  #connect(): Promise<Network> {
    this.#connecting ??= connectTestnet()
      .then((net) => (this.#net = net))
      .catch((error: unknown) => {
        this.#connecting = null;
        throw error;
      });
    return this.#connecting;
  }

  #ensureReady(): Promise<Network> {
    this.#ready ??= this.#getReady().catch((error: unknown) => {
      this.#ready = null;
      throw error;
    });
    return this.#ready;
  }

  async #getReady(): Promise<Network> {
    const net = await this.#connect();
    const { contracts } = deployment;
    await Promise.all([
      fund(net, this.#family.publicKey()).then(() => this.#claim(net)),
      fund(net, this.#shop.publicKey()).then(() => openGoldLine(net, contracts, this.#shop)),
    ]);
    this.#set({ ready: true });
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
    // The signature covers what the family saw. The minimum comes from the grams on the coin at the press,
    // never from a new quote made after it. Only a missing offer asks the network again.
    const shown = this.state.offer;
    this.#set({ busy: this.state.ready ? { what: "paying", month } : { what: "account" } });
    const net = await this.#ensureReady();
    this.#set({ busy: { what: "paying", month } });
    const { contracts } = deployment;
    const planNumber = this.#plan ?? (await this.#openPlan(net));

    const plan = await getPlan(net, contracts, this.#family.publicKey(), planNumber);
    if (plan.paid >= month) {
      // An earlier try of this payment reached the network but its answer never reached us.
      // The grams come from the plan the network holds, and the price stays unknown.
      const grams = plan.grams - this.state.saved;
      const link = this.#unseenHash === undefined ? null : txLink(this.#unseenHash);
      this.#addCoin({ month, grams, price: null, link });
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

    const minGrams = ((shown ?? (await quote(net, contracts, MONTHLY_USD))).grams * 99n) / 100n;
    for (let retries = 0; ; retries += 1) {
      try {
        const feeCap = this.#feeCap;
        const paid = await askingForFee(() =>
          pay(net, contracts, this.#family, planNumber, month, MONTHLY_USD, minGrams, { feeCap }),
        );
        const price = salePrice(paid.sent.events, contracts.goldDesk);
        const link = txLink(paid.sent.hash);
        this.#addCoin({ month, grams: paid.grams, price, link });
        return;
      } catch (error) {
        const notDue = error instanceof TxError && error.code === NOT_DUE_YET;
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
        return 1;
      } catch (error) {
        if (!(error instanceof TxError && error.code === NO_SUCH_PLAN)) throw error;
      }
    }
    this.#joinTried = true;
    const { plan } = await join(net, contracts, this.#family, this.#shop, TERMS);
    this.#plan = plan;
    return plan;
  }

  /** The refusal changes nothing on the network, so running this step again after an unclear answer is always safe. */
  async #shopTries(): Promise<void> {
    this.#set({ busy: { what: "shop" } });
    const grams = this.state.saved;
    const refusal = await tryToTakeGold(this.#network(), deployment.contracts, this.#shop, grams);
    this.#set({ refusal: { link: txLink(refusal.hash), grams } });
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
      } else {
        this.#leaveTried = true;
        const feeCap = this.#feeCap;
        const { sent } = await askingForFee(() => leave(net, contracts, this.#family, planNumber, { feeCap }));
        this.#leaveHash = sent.hash;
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

  #addCoin(coin: Coin): void {
    this.#set({ coins: [...this.state.coins, coin], saved: this.state.saved + coin.grams });
  }

  #set(patch: Partial<DemoState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}

function describe(error: unknown): Failure {
  const code = error instanceof TxError ? error.code : undefined;
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  const link = error instanceof NotKnown && error.hash !== undefined ? txLink(error.hash) : null;
  const base = {
    message,
    code,
    fee: error instanceof FeeAsked ? error.ask : null,
    unclear: error instanceof NotKnown,
    link,
  };
  if (code !== undefined && GOLD_PRICE_DOWN.includes(code)) return { ...base, reason: "goldPrice" };
  if (code === PLAN_MONTHS_OVER) return { ...base, reason: "monthsOver" };
  if (code !== undefined && BELOW_MINIMUM.includes(code)) return { ...base, reason: "priceMoved" };
  return { ...base, reason: null };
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
      typeof event.contractId === "string" &&
      sameAddress(event.contractId, desk) &&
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
