import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  FeeTooHigh,
  NotKnown,
  TxError,
  UNIT,
  answer as sendAnswer,
  balanceOf,
  buyGold,
  claimDollars,
  claimMissed as sendClaimMissed,
  collect as sendCollect,
  connectTestnet,
  fund,
  fundPool as sendFundPool,
  getPlan,
  getShop,
  join,
  knock as sendKnock,
  leave as sendLeave,
  openGoldLine,
  pay as sendPay,
  quote,
  releaseBonus as sendReleaseBonus,
  sameAddress,
  sleep,
  txLink,
  withdrawPool as sendWithdrawPool,
} from "@kaasu/client";
import type { Network, Plan, Quote, Sent, Shop, Terms } from "@kaasu/client";
import { deployment } from "./deployment.ts";
import { AMOUNTS, LENGTHS, MONTH_SECS, answerSecs } from "./stage.ts";

let connecting: Promise<Network> | null = null;

/**
 * One connection for every practice on the page. Kept here rather than in
 * connect.ts, which loads the library through a file Node cannot run. A
 * failed try is forgotten, so the next caller tries again.
 */
function connect(): Promise<Network> {
  connecting ??= connectTestnet().catch((error: unknown) => {
    connecting = null;
    throw error;
  });
  return connecting;
}

export { AMOUNTS, LENGTHS, MONTH_SECS };

export type Action =
  | "start"
  | "pay"
  | "leave"
  | "knock"
  | "answer"
  | "collect"
  | "claimMissed"
  | "releaseBonus"
  | "fundPool"
  | "withdrawPool";
export type StartStep = "accounts" | "dollars" | "pool" | "plan";
/** `grams` is null for a month the network says is paid and this page has no figures for. */
export type Payment = { month: number; grams: bigint | null; price: bigint | null; link: string | null };
export type Ending = { how: "left" | "collected" | "claimed"; grams: bigint; bonus: bigint; link: string | null };

export type Failure = {
  /** The step that failed. Null when only reading the network failed. */
  action: Action | null;
  /** The cause when the hero has plain words for it, as in `_hero/flow.ts`. */
  reason: "goldPrice" | "monthsOver" | "priceMoved" | "asleep" | null;
  message: string;
  code: number | undefined;
  /** In stroops: the fee asked plus 5 percent, rounded up to 0.01 XLM. Set only when nothing was sent and agreeing can send it. */
  fee: bigint | null;
  /** The fee was above the limit for a step that cannot be sent with a higher one. Nothing was sent. */
  feeTooHigh: boolean;
  /** True when nobody can tell yet whether the step went through. */
  unclear: boolean;
  link: string | null;
};

export type PracticeState = {
  opened: boolean;
  who: { family: string; shop: string } | null;
  plan: Plan | null;
  pool: Shop | null;
  purses: { familyGold: bigint; familyUsd: bigint; shopGold: bigint } | null;
  payments: Payment[];
  ending: Ending | null;
  busy: { action: Action; step?: StartStep; untilMs?: number } | null;
  failure: Failure | null;
  last: { action: Action; link: string } | null;
};

/**
 * What storage keeps, bigints as text. The only place the two secret keys are
 * ever written. Everything but the keys is for show and is read again from the
 * network, so the rows hold only a run of months from 1.
 */
export type Stored = {
  ledger: number;
  family: string;
  shop: string;
  plan: number | null;
  payments: Payment[];
  ending: Ending | null;
  /** When a tab began opening this practice's plan, in milliseconds, or null. Other tabs do not start it meanwhile. */
  starting: number | null;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** What the entry holds when read again: nothing, nothing usable (other contracts, or keys that cannot be read), or a practice. */
type Found = { kind: "empty" } | { kind: "unusable" } | { kind: "ours" | "other"; stored: Stored };
type Keys = { family: Keypair; shop: Keypair };
type Work = { action: Action; run: () => Promise<void> };

export const STORAGE_KEY = "kaasu:practice:1";
const EMPTY_STATE: PracticeState = {
  opened: false,
  who: null,
  plan: null,
  pool: null,
  purses: null,
  payments: [],
  ending: null,
  busy: null,
  failure: null,
  last: null,
};

/** Near a border the page's clock may be this many seconds off the network's. */
const BORDER_SECS = 4;
const MAX_BORDER_WAITS = 10;
/** A close time only ever trails the network's clock, so the largest recent one is the best. Older than this, it is replaced. */
const CLOCK_KEEP_MS = 60_000;
/** A start that has not written for this long is taken to have stopped, and another tab may carry it on. Each step writes. */
const START_LEASE_MS = 120_000;
/** The shop buys gold for 2.2 monthly amounts: twice the bonus for its pool, with room for the price to move. */
const SHOP_GOLD_TENTHS = 22n;
const BONUS_STEP = UNIT / 100n;
const HUNDRED_USD = 100n * UNIT;
const FEE_STEP = 100_000n;
const MAX_MONTHS = 11;
const LINK = /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/;
const DIGITS = /^(0|[1-9][0-9]{0,38})$/;

const NO_ACCOUNT = 6;
const NO_LINE = 13;
const BELOW_MINIMUM = [109, 310];
const GOLD_PRICE_DOWN = [102, 103, 104, 105, 106];
const ALREADY_CLAIMED = 201;
const NO_SUCH_PLAN = 301;
const PLAN_CLOSED = 302;
const BAD_TERMS = 304;
const NOT_DUE_YET = 306;
const MONTHS_OVER = 307;
const ALL_PAID = 308;
const BAD_AMOUNT = 311;
const NO_BONUS = 316;
const ALREADY_KNOCKED = 317;
const NO_KNOCK = 318;
const TOO_EARLY = 320;
const TOO_LATE = 321;
const WRONG_MONTH = 322;
/** Only these client calls take a fee limit, so only they can turn a high fee into a question. */
const FEE_LIMITED: Action[] = ["pay", "leave", "claimMissed"];
const CLOSING: Action[] = ["leave", "collect", "claimMissed"];

/**
 * One visitor's practice necklace, from the first payment to the counter.
 * It holds no React, so a script drives it the way the screens do. The two
 * keys live in private fields and in one storage entry, never in `state`,
 * a message or a log. Every action reads the plan before it sends, so an
 * earlier try whose answer was lost is found and never repeated, and every
 * action ends with a fresh read of the network.
 */
export class Practice {
  state: PracticeState = EMPTY_STATE;

  #storage: Store | null;
  #loaded = false;
  #keys: Keys | null = null;
  #plan: number | null = null;
  #payments: Payment[] = [];
  /** Said only once the plan reads closed on the network. */
  #ending: Ending | null = null;
  /** What a closing step reported. Becomes the ending when the plan reads closed. */
  #closing: Ending | null = null;
  #lastOpen: Plan | null = null;
  /** The last step that ended with no clear answer, and the month a payment named. */
  #unseen: { action: Action; hash: string | undefined; month: number | undefined } | null = null;
  #month: number | undefined;
  #listeners = new Set<() => void>();
  #again: Work | null = null;
  /** Set only while a step runs again after the person agreed to its fee. */
  #feeCap: bigint | undefined;
  #offsetMs = 0;
  #clockAt: number | null = null;
  #reading: Promise<void> | null = null;
  /** Moves on at every forget, so a step still on its way cannot write into the next practice. */
  #epoch = 0;
  #freshPrice: () => Promise<unknown>;
  /** Another tab changed the entry while a step ran here. Followed when the step ends. */
  #stale = false;
  /** Set only while this tab runs the steps of a start: when it last wrote that it is starting. */
  #lease: number | null = null;
  /** The last lease this tab wrote, so it never carries its own lease on after the start is over. */
  #leaseWritten: number | null = null;

  /**
   * `freshPrice` brings the test network a fresh gold price before every step
   * that buys gold. In a browser the practice follows what other tabs store,
   * until `close`.
   */
  constructor(storage: Store | null, freshPrice: () => Promise<unknown> = async () => undefined) {
    this.#storage = storage;
    this.#freshPrice = freshPrice;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("storage", this.#onStorage);
  }

  /** Stops following other tabs. */
  close(): void {
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("storage", this.#onStorage);
  }

  #onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    if (this.state.busy !== null) {
      this.#stale = true;
      return;
    }
    this.#follow();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** The network's time in seconds: the computer's clock moved by the gap last seen to a ledger's close time. */
  now(): number {
    return Math.floor((Date.now() + this.#offsetMs) / 1000);
  }

  /** Reads storage, and the network when storage holds a practice. Safe to call again. */
  async open(): Promise<void> {
    this.#load();
    if (this.#keys === null) {
      this.#set({ opened: true });
      return;
    }
    try {
      await this.#readShared();
      this.#set({ opened: true, failure: null });
    } catch (error) {
      this.#set({ failure: this.#describe(null, error) });
    }
  }

  /** Reads the plan, the pool, the three purses and the clock again. A read while one runs joins it. */
  async refresh(): Promise<void> {
    this.#load();
    try {
      await this.#readShared();
    } catch (error) {
      if (this.state.busy === null) this.#set({ failure: this.#describe(null, error) });
    }
  }

  /**
   * Makes both accounts, gives each its test dollars, has the shop buy gold
   * and set twice the bonus aside, then has both sign a plan with a 30 second
   * month. Pays nothing. `busy.step` follows the steps as they happen.
   * When storage already holds another practice, as another tab may have
   * started one, that practice is taken over and shown instead, and no new
   * keys are made.
   */
  start(choice: { amount: (typeof AMOUNTS)[number]; months: (typeof LENGTHS)[number] }): Promise<void> {
    let bonus: bigint | null = null;
    return this.#run("start", async () => {
      const { amount, months } = choice;
      if (!AMOUNTS.includes(amount) || !LENGTHS.includes(months)) throw new TxError("that plan is not one of the choices", BAD_TERMS);
      if (this.#plan !== null) throw new TxError("a practice necklace is already open; nothing was sent");
      const found = this.#peek();
      if (found.kind === "other") {
        this.#adopt(found.stored);
        return;
      }
      // Another tab is opening this very plan: two starts could sign two plans, so this one only shows it.
      if (found.kind === "ours" && found.stored.starting !== null && Date.now() - found.stored.starting < START_LEASE_MS) return;
      this.#lease = Date.now();
      try {
        const fresh = this.#keys === null;
        const keys = this.#keys ?? this.#makeKeys();
        const monthlyUsd = BigInt(amount) * UNIT;
        this.#save();
        const net = await connect();
        // A plan opened by an earlier try whose answer was lost ends the step here.
        if (!fresh && (await this.#probePlan(net, keys)) !== null) return;

        this.#step("accounts");
        await Promise.all([fundOnce(net, keys.family), fundOnce(net, keys.shop)]);
        this.#step("dollars");
        await Promise.all([this.#claim(net, keys.family), this.#claim(net, keys.shop)]);
        await this.#priced();
        this.#step("pool");
        bonus ??= await bonusFor(net, monthlyUsd);
        await this.#poolUpTo(net, keys.shop, 2n * bonus, (monthlyUsd * SHOP_GOLD_TENTHS) / 10n, "start");
        this.#step("plan");
        const terms: Terms = { monthlyUsd, months, periodSecs: MONTH_SECS, bonusGrams: bonus };
        const opened = await join(net, deployment.contracts, keys.family, keys.shop, terms);
        this.#sent("start", opened.sent);
        this.#plan = opened.plan;
      } finally {
        this.#lease = null;
        this.#save();
      }
    });
  }

  /**
   * Pays the next month. The least gold accepted is 99 percent of the grams
   * the person was shown. A retry pays the same month again only when the
   * network says it is still unpaid.
   */
  pay(shown: Quote): Promise<void> {
    let month: number | null = null;
    return this.#run("pay", async () => {
      const minGrams = (shown.grams * 99n) / 100n;
      if (minGrams <= 0n) throw new TxError("the gold shown is not above zero; nothing was sent", BAD_AMOUNT);
      await this.#priced();
      const { net, keys, number } = await this.#context();
      for (let waits = 0; ; waits += 1) {
        const plan = await this.#fresh(net, number);
        if (!plan.open) throw new TxError("the plan is closed; nothing was sent", PLAN_CLOSED);
        month ??= plan.paid + 1;
        const paying = month;
        // An earlier try of this very payment landed. Its row comes from the plan's own figures.
        if (plan.paid >= paying) return;
        if (paying > plan.terms.months) throw new TxError("every month is paid; nothing was sent", ALL_PAID);
        this.#month = paying;
        try {
          const feeCap = this.#feeCap;
          const paid = await sendPay(net, deployment.contracts, keys.family, number, paying, plan.terms.monthlyUsd, minGrams, { feeCap });
          this.#sent("pay", paid.sent);
          const price = salePrice(paid.sent.events, deployment.contracts.goldDesk);
          this.#addPayment({ month: paying, grams: paid.grams, price, link: txLink(paid.sent.hash) });
          return;
        } catch (error) {
          const code = codeOf(error);
          if (code === NOT_DUE_YET) {
            await this.#notYet("pay", monthEnd(plan, paying - 1), waits, error, net);
            continue;
          }
          // Paid meanwhile from another window: the next read finds the month paid.
          if ((code === WRONG_MONTH || code === ALL_PAID) && waits < MAX_BORDER_WAITS) continue;
          throw error;
        }
      }
    });
  }

  /** Brings every saved gram home to the family. Needs nobody else. */
  leave(): Promise<void> {
    return this.#run("leave", async () => {
      const { net, keys, number } = await this.#context();
      const plan = await this.#fresh(net, number);
      if (!plan.open) return;
      const feeCap = this.#feeCap;
      const { sent, grams } = await sendLeave(net, deployment.contracts, keys.family, number, { feeCap });
      this.#sent("leave", sent);
      this.#closing = { how: "left", grams, bonus: 0n, link: txLink(sent.hash) };
    });
  }

  /** The family says it has come to collect. Already knocking counts as done. */
  knock(): Promise<void> {
    return this.#run("knock", async () => {
      const { net, keys, number } = await this.#context();
      for (let waits = 0; ; waits += 1) {
        const plan = await this.#fresh(net, number);
        if (!plan.open || plan.knockedAt !== null) return;
        try {
          const { sent } = await sendKnock(net, deployment.contracts, keys.family, number);
          this.#sent("knock", sent);
          return;
        } catch (error) {
          const code = codeOf(error);
          if (code === ALREADY_KNOCKED) return;
          if (code === TOO_EARLY) {
            await this.#notYet("knock", monthEnd(plan, plan.terms.months), waits, error, net);
            continue;
          }
          if (code === TOO_LATE) return this.#tooLate(collectionClose(plan), error, net);
          throw error;
        }
      }
    });
  }

  /** The shop says it is there. A knock already answered counts as done. */
  answer(): Promise<void> {
    return this.#run("answer", async () => {
      const { net, keys, number } = await this.#context();
      const plan = await this.#fresh(net, number);
      if (!plan.open || plan.knockedAt === null) return;
      try {
        const sent = await sendAnswer(net, deployment.contracts, keys.shop, keys.family.publicKey(), number);
        this.#sent("answer", sent);
      } catch (error) {
        const code = codeOf(error);
        if (code === NO_KNOCK) return;
        if (code === TOO_LATE) return this.#tooLate(Number(plan.knockedAt) + answerSecs(plan), error, net);
        throw error;
      }
    });
  }

  /** Both sign the exact weight on the plan: the saved gold, with the bonus when every month was paid on time, goes to the shop. */
  collect(): Promise<void> {
    return this.#run("collect", async () => {
      const { net, keys, number } = await this.#context();
      const plan = await this.#fresh(net, number);
      if (!plan.open) return;
      const bonus = plan.paid >= plan.terms.months ? plan.bonus : 0n;
      const { sent } = await sendCollect(net, deployment.contracts, keys.family, keys.shop, number, plan.grams + bonus);
      this.#sent("collect", sent);
      this.#closing = { how: "collected", grams: plan.grams, bonus, link: txLink(sent.hash) };
    });
  }

  /** After a knock nobody answered: the saved gold and the bonus go home with the family. */
  claimMissed(): Promise<void> {
    return this.#run("claimMissed", async () => {
      const { net, keys, number } = await this.#context();
      for (let waits = 0; ; waits += 1) {
        const plan = await this.#fresh(net, number);
        if (!plan.open) return;
        try {
          const feeCap = this.#feeCap;
          const { sent } = await sendClaimMissed(net, deployment.contracts, keys.family, number, { feeCap });
          this.#sent("claimMissed", sent);
          this.#closing = { how: "claimed", grams: plan.grams, bonus: plan.bonus, link: txLink(sent.hash) };
          return;
        } catch (error) {
          if (codeOf(error) !== TOO_EARLY || plan.knockedAt === null) throw error;
          await this.#notYet("claimMissed", Number(plan.knockedAt) + answerSecs(plan), waits, error, net);
        }
      }
    });
  }

  /** The shop takes a bonus that can no longer be earned back into its pool. A bonus already gone counts as done. */
  releaseBonus(): Promise<void> {
    return this.#run("releaseBonus", async () => {
      const { net, keys, number } = await this.#context();
      for (let waits = 0; ; waits += 1) {
        const plan = await this.#fresh(net, number);
        if (!plan.open || plan.bonus <= 0n) return;
        try {
          const { sent } = await sendReleaseBonus(net, deployment.contracts, keys.shop, keys.family.publicKey(), number);
          this.#sent("releaseBonus", sent);
          return;
        } catch (error) {
          const code = codeOf(error);
          if (code === NO_BONUS) return;
          const from = releaseFrom(plan);
          if (code !== TOO_EARLY || from === null) throw error;
          await this.#notYet("releaseBonus", from, waits, error, net);
        }
      }
    });
  }

  /** Adds gold to the shop's bonus pool. The shop first buys, with its test dollars, whatever it lacks. */
  fundPool(grams: bigint): Promise<void> {
    let target: bigint | null = null;
    return this.#run("fundPool", async () => {
      if (grams <= 0n) throw new TxError("the amount is not above zero; nothing was sent", BAD_AMOUNT);
      const keys = this.#need();
      await this.#priced();
      const net = await connect();
      // Fixed at the first try, so a retry after a lost answer tops up to the same figure instead of adding again.
      target ??= (await getShop(net, deployment.contracts, keys.shop.publicKey())).free + grams;
      await this.#poolUpTo(net, keys.shop, target, null, "fundPool");
    });
  }

  /** Takes free pool gold back to the shop. */
  withdrawPool(grams: bigint): Promise<void> {
    let target: bigint | null = null;
    return this.#run("withdrawPool", async () => {
      if (grams <= 0n) throw new TxError("the amount is not above zero; nothing was sent", BAD_AMOUNT);
      const keys = this.#need();
      const net = await connect();
      const { free } = await getShop(net, deployment.contracts, keys.shop.publicKey());
      target ??= free - grams;
      if (free <= target) return;
      const { sent } = await sendWithdrawPool(net, deployment.contracts, keys.shop, grams);
      this.#sent("withdrawPool", sent);
    });
  }

  /** Runs the step that failed again. After a failed read, reads again. */
  retry(): Promise<void> {
    const failure = this.state.failure;
    if (failure !== null && failure.action === null) return this.open();
    const again = this.#again;
    return again === null ? Promise.resolve() : this.#run(again.action, again.run);
  }

  /** Runs the failed step again with the fee the person was shown and agreed to, for that one run. */
  async agreeToFee(): Promise<void> {
    const fee = this.state.failure?.fee;
    const again = this.#again;
    if (fee === null || fee === undefined || again === null) return;
    this.#feeCap = fee + 1n;
    try {
      await this.#run(again.action, again.run);
    } finally {
      this.#feeCap = undefined;
    }
  }

  dismiss(): void {
    this.#again = null;
    this.#set({ failure: null });
  }

  /**
   * Throws this practice necklace away, in memory and in storage. A step
   * still on its way finishes on the network but no longer shows. When
   * storage holds another practice, it stays: only this tab's view is
   * cleared, and the stored practice is shown instead.
   */
  forget(): void {
    this.#loaded = true;
    this.#epoch += 1;
    const found = this.#peek();
    if (found.kind === "ours" || found.kind === "unusable") this.#removeEntry();
    this.#keys = null;
    this.#plan = null;
    this.#payments = [];
    this.#ending = null;
    this.#closing = null;
    this.#lastOpen = null;
    this.#unseen = null;
    this.#again = null;
    this.#set({ ...EMPTY_STATE, opened: true, busy: this.state.busy });
    if (found.kind !== "other") return;
    if (this.state.busy !== null) this.#stale = true;
    else this.#follow();
  }

  async #run(action: Action, run: () => Promise<void>): Promise<void> {
    if (this.state.busy !== null) return;
    this.#load();
    const epoch = this.#epoch;
    this.#again = { action, run };
    this.#month = undefined;
    this.#set({ busy: { action }, failure: null });
    let failure: Failure | null = null;
    try {
      await run();
      this.#again = null;
      if (this.#unseen?.action === action) this.#unseen = null;
    } catch (error) {
      if (error instanceof NotKnown) this.#unseen = { action, hash: error.hash, month: this.#month };
      failure = this.#describe(action, error);
    }
    if (epoch === this.#epoch && !this.#stale) {
      try {
        await this.#readShared();
      } catch (error) {
        failure ??= this.#describe(null, error);
      }
    }
    if (epoch !== this.#epoch) this.#set({ ...EMPTY_STATE, opened: true });
    else this.#set({ busy: null, failure });
    if (this.#stale) this.#follow();
  }

  /** Brings this tab in line with the stored entry, then reads the network for it. */
  #follow(): void {
    this.#stale = false;
    const found = this.#peek();
    if (found.kind === "other") this.#adopt(found.stored);
    else if (found.kind === "ours") this.#merge(found.stored);
    // The practice was thrown away in another tab: this one lets it go too.
    else if (found.kind === "empty" && this.#keys !== null && this.#storage !== null) this.#clear();
    void this.refresh();
  }

  #clear(): void {
    this.#lease = null;
    this.#keys = null;
    this.#plan = null;
    this.#payments = [];
    this.#ending = null;
    this.#closing = null;
    this.#lastOpen = null;
    this.#unseen = null;
    this.#again = null;
    this.#set({ ...EMPTY_STATE, opened: this.state.opened, busy: this.state.busy });
  }

  #readShared(): Promise<void> {
    this.#reading ??= this.#read().finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  async #read(): Promise<void> {
    const keys = this.#keys;
    if (keys === null) return;
    const net = await connect();
    const { contracts } = deployment;
    const family = keys.family.publicKey();
    const shop = keys.shop.publicKey();
    const number = this.#plan;
    const [, plan, pool, familyGold, familyUsd, shopGold] = await Promise.all([
      this.#readClock(net),
      number === null ? this.#probePlan(net, keys) : getPlan(net, contracts, family, number),
      getShop(net, contracts, shop),
      purse(net, contracts.gold, family),
      purse(net, contracts.usd, family),
      purse(net, contracts.gold, shop),
    ]);
    if (keys !== this.#keys) return;
    const purses = { familyGold, familyUsd, shopGold };
    this.#set({ pool, purses });
    if (plan === null) return;
    this.#take(plan, keys);
    if (plan.open) {
      this.#ending = null;
    } else {
      this.#ending ??= this.#closing ?? (await this.#endingFromPurses(net, purses));
      this.#save();
    }
    this.#set({ plan, ending: this.#ending });
  }

  async #readClock(net: Network): Promise<void> {
    const latest = await net.server.getLatestLedger().catch(() => {
      throw new TxError("the test network's server did not answer");
    });
    this.#observe(Number(latest.closeTime));
  }

  #observe(closeSecs: number): void {
    if (!Number.isFinite(closeSecs) || closeSecs <= 0) return;
    const at = Date.now();
    const offset = closeSecs * 1000 - at;
    if (this.#clockAt === null || at - this.#clockAt > CLOCK_KEEP_MS || offset >= this.#offsetMs) {
      this.#offsetMs = offset;
      this.#clockAt = at;
    }
  }

  /** Reads the plan, shows it, and brings the payment rows in line with it. */
  async #fresh(net: Network, number: number): Promise<Plan> {
    const keys = this.#need();
    const plan = await getPlan(net, deployment.contracts, keys.family.publicKey(), number);
    this.#take(plan, keys);
    this.#set({ plan });
    return plan;
  }

  #take(plan: Plan, keys: Keys): void {
    // Keys from storage that do not belong together must not be shown or used as one plan.
    if (!sameAddress(plan.shop, keys.shop.publicKey())) throw new TxError("this plan belongs to another shop; nothing was sent");
    if (plan.open) this.#lastOpen = plan;
    this.#reconcile(plan);
  }

  /**
   * Payment rows are display only. When just the last paid month is missing,
   * an earlier try landed while its answer was lost, and the plan's own total
   * gives its grams exactly. Rows the network does not know are dropped.
   */
  #reconcile(plan: Plan): void {
    const kept = this.#payments.filter((payment) => payment.month <= plan.paid);
    const sum = total(kept);
    const inOrder = kept.every((payment, index) => payment.month === index + 1);
    if (plan.open && inOrder && kept.length === plan.paid - 1 && plan.grams > sum) {
      const unseen = this.#unseen;
      const hash = unseen?.action === "pay" && unseen.month === plan.paid ? unseen.hash : undefined;
      kept.push({ month: plan.paid, grams: plan.grams - sum, price: null, link: hash === undefined ? null : txLink(hash) });
    }
    if (kept.length !== this.#payments.length) {
      this.#payments = kept;
      this.#save();
    }
    this.#set({ payments: shownPayments(kept, plan) });
  }

  /**
   * The plan was found closed without a clear answer from the step that
   * closed it. Where the gold went tells the endings apart: the family's own
   * purse holds only what came home from the plan.
   */
  async #endingFromPurses(net: Network, purses: { familyGold: bigint }): Promise<Ending> {
    const last = this.#lastOpen;
    const saved = last?.grams ?? total(this.#payments);
    const unseen = this.#unseen;
    let link: string | null = null;
    if (unseen !== null && unseen.hash !== undefined && CLOSING.includes(unseen.action)) {
      const seen = await net.server.getTransaction(unseen.hash).catch(() => undefined);
      if (seen?.status === "SUCCESS") link = txLink(unseen.hash);
    }
    if (purses.familyGold > 0n) {
      const bonus = last !== null && last.bonus > 0n && purses.familyGold >= last.grams + last.bonus ? last.bonus : 0n;
      if (bonus > 0n) return { how: "claimed", grams: saved, bonus, link };
      return { how: "left", grams: purses.familyGold, bonus: 0n, link };
    }
    const bonus = last !== null && last.paid >= last.terms.months ? last.bonus : 0n;
    return { how: "collected", grams: saved, bonus, link };
  }

  async #context(): Promise<{ net: Network; keys: Keys; number: number }> {
    const keys = this.#need();
    const net = await connect();
    // A plan opened by a start whose answer was lost is found here.
    if (this.#plan === null) await this.#probePlan(net, keys);
    const number = this.#plan;
    if (number === null) throw new TxError("there is no practice necklace yet; nothing was sent", NO_SUCH_PLAN);
    return { net, keys, number };
  }

  /** Each practice has fresh keys, so its plan is the family's first. */
  async #probePlan(net: Network, keys: Keys): Promise<Plan | null> {
    try {
      const plan = await getPlan(net, deployment.contracts, keys.family.publicKey(), 1);
      this.#plan = 1;
      this.#save();
      return plan;
    } catch (error) {
      if (codeOf(error) === NO_SUCH_PLAN) return null;
      throw error;
    }
  }

  /** A claim that landed before its answer was lost shows as "already claimed" on the next try, which is a success. */
  async #claim(net: Network, who: Keypair): Promise<void> {
    try {
      await claimDollars(net, deployment.contracts, who);
    } catch (error) {
      if (codeOf(error) !== ALREADY_CLAIMED) throw error;
    }
  }

  /** Every figure is read first, so a buy or a transfer whose answer was lost is never made twice. */
  async #poolUpTo(net: Network, shop: Keypair, target: bigint, usdForGold: bigint | null, action: Action): Promise<void> {
    const { contracts } = deployment;
    const { free } = await getShop(net, contracts, shop.publicKey());
    const lack = target - free;
    if (lack <= 0n) return;
    const held = await line(net, contracts.gold, shop.publicKey());
    if (held === null || held < lack) {
      if (held === null) await openGoldLine(net, contracts, shop);
      const need = lack - (held ?? 0n);
      const bought = await buyGold(net, contracts, shop, usdForGold ?? (await dollarsFor(net, need)), need);
      this.#sent(action, bought.sent);
    }
    const funded = await sendFundPool(net, contracts, shop, lack);
    this.#sent(action, funded.sent);
  }

  /**
   * The contract refused because a window has not opened. Within a few
   * seconds of its border that is the page's clock being off, so the step
   * waits and goes again, ten times at most. Further off, it is a refusal.
   */
  async #notYet(action: Action, opensAt: number, waits: number, error: unknown, net: Network): Promise<void> {
    await this.#readClock(net).catch(() => undefined);
    if (waits >= MAX_BORDER_WAITS || opensAt - this.now() > BORDER_SECS) throw error;
    const waitMs = Math.max(1000, opensAt * 1000 - (Date.now() + this.#offsetMs));
    this.#set({ busy: { action, untilMs: Date.now() + waitMs } });
    await sleep(waitMs);
    this.#set({ busy: { action } });
  }

  /** The window has closed. Near its border that is news, not a failure: the read after the step shows the new stage. */
  async #tooLate(closesAt: number, error: unknown, net: Network): Promise<void> {
    await this.#readClock(net).catch(() => undefined);
    if (this.now() < closesAt - BORDER_SECS) throw error;
  }

  /** A failure here is not the step's: the contract decides whether the price on the network is fresh enough. */
  async #priced(): Promise<void> {
    try {
      await this.#freshPrice();
    } catch {
      // Paying with the price already there is still worth a try.
    }
  }

  #sent(action: Action, sent: Sent): void {
    this.#observe(sent.closedAt);
    this.#set({ last: { action, link: txLink(sent.hash) } });
  }

  #addPayment(payment: Payment): void {
    this.#payments = [...this.#payments.filter((row) => row.month !== payment.month), payment].sort((a, b) => a.month - b.month);
    this.#save();
    this.#set({ payments: this.#payments });
  }

  #step(step: StartStep): void {
    this.#set({ busy: { action: "start", step } });
    if (this.#lease === null) return;
    this.#lease = Date.now();
    this.#save();
  }

  #need(): Keys {
    if (this.#keys === null) throw new TxError("there is no practice necklace yet; nothing was sent", NO_SUCH_PLAN);
    return this.#keys;
  }

  /** Reads the entry again. Storage that throws is left alone from then on. */
  #peek(): Found {
    let text: string | null = null;
    try {
      text = this.#storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      this.#storage = null;
    }
    if (text === null) return { kind: "empty" };
    const stored = parseStored(text);
    if (stored === null) return { kind: "unusable" };
    const keys = this.#keys;
    const ours = keys !== null && stored.family === keys.family.secret() && stored.shop === keys.shop.secret();
    return { kind: ours ? "ours" : "other", stored };
  }

  /** Takes over a stored practice in place of whatever this tab showed. */
  #adopt(stored: Stored): void {
    const keys = { family: Keypair.fromSecret(stored.family), shop: Keypair.fromSecret(stored.shop) };
    this.#clear();
    this.#keys = keys;
    this.#plan = stored.plan;
    this.#payments = stored.payments;
    this.#ending = stored.ending;
    this.#set({ who: { family: keys.family.publicKey(), shop: keys.shop.publicKey() }, payments: stored.payments });
  }

  /** Another tab of this same practice may know more: its plan number, rows and ending join this tab's. */
  #merge(stored: Stored): void {
    this.#plan ??= stored.plan;
    this.#ending ??= stored.ending;
    const months = new Map(stored.payments.map((row) => [row.month, row]));
    for (const row of this.#payments) months.set(row.month, row);
    this.#payments = [...months.values()].sort((a, b) => a.month - b.month);
  }

  #makeKeys(): Keys {
    const keys = { family: Keypair.random(), shop: Keypair.random() };
    this.#keys = keys;
    // Written before any call uses a key, so a reload mid-way can never lose an account that holds money.
    this.#save();
    this.#set({ who: { family: keys.family.publicKey(), shop: keys.shop.publicKey() } });
    return keys;
  }

  #load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    const found = this.#peek();
    // Only an entry for other contracts, or whose keys cannot be read, is ever thrown away.
    if (found.kind === "unusable") this.#removeEntry();
    if (found.kind === "other" || found.kind === "ours") this.#adopt(found.stored);
  }

  /**
   * Writes this practice, after reading the entry again. Another practice
   * stored meanwhile is never written over: this tab follows it instead.
   */
  #save(): void {
    const keys = this.#keys;
    if (this.#storage === null || keys === null) return;
    const found = this.#peek();
    if (found.kind === "other") {
      if (this.state.busy !== null) this.#stale = true;
      else this.#follow();
      return;
    }
    if (found.kind === "ours") this.#merge(found.stored);
    if (this.#storage === null) return;
    const theirs = found.kind === "ours" && this.#plan === null && found.stored.starting !== this.#leaseWritten ? found.stored.starting : null;
    const starting = this.#lease ?? theirs;
    if (this.#lease !== null) this.#leaseWritten = this.#lease;
    const text = storedText({
      ledger: deployment.ledger,
      family: keys.family.secret(),
      shop: keys.shop.secret(),
      plan: this.#plan,
      payments: this.#payments,
      ending: this.#ending,
      starting,
    });
    try {
      this.#storage.setItem(STORAGE_KEY, text);
    } catch {
      // Private browsing and full storage throw. The entry already there, if any, stays, and the practice lives on in memory.
    }
  }

  #removeEntry(): void {
    const storage = this.#storage;
    try {
      storage?.removeItem(STORAGE_KEY);
    } catch {
      this.#storage = null;
    }
  }

  #describe(action: Action | null, error: unknown): Failure {
    const code = error instanceof TxError ? error.code : undefined;
    let message = (error instanceof Error ? error.message : "the test network did not answer as expected").slice(0, 300);
    const keys = this.#keys;
    if (keys !== null) {
      for (const secret of [keys.family.secret(), keys.shop.secret()]) message = message.replaceAll(secret, "(hidden)");
    }
    const highFee = error instanceof FeeTooHigh;
    // The client's own words for the network's answer that a record has been archived.
    const asleep = error instanceof TxError && error.code === undefined && error.message.includes("archived record");
    const askable = highFee && action !== null && FEE_LIMITED.includes(action);
    const reason = asleep
      ? "asleep"
      : code !== undefined && GOLD_PRICE_DOWN.includes(code)
        ? "goldPrice"
        : code === MONTHS_OVER
          ? "monthsOver"
          : code !== undefined && BELOW_MINIMUM.includes(code)
            ? "priceMoved"
            : null;
    return {
      action,
      reason,
      message,
      code,
      fee: askable ? feeAsk(error.fee) : null,
      feeTooHigh: highFee && !askable,
      unclear: error instanceof NotKnown,
      link: error instanceof NotKnown && error.hash !== undefined ? txLink(error.hash) : null,
    };
  }

  #set(patch: Partial<PracticeState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}

/**
 * Reads a storage entry. Null, the one answer that lets the page throw the
 * entry away, means it was made for other contracts or its keys cannot be
 * read. Below the keys everything is for show: a plan number that is not one,
 * damaged rows, a gap in them or a damaged ending is dropped, and the network
 * says it again. Never an error: an error message could carry part of the
 * text, and the text holds the keys.
 */
export function parseStored(text: string): Stored | null {
  let top: unknown;
  try {
    top = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof top !== "object" || top === null || Array.isArray(top)) return null;
  const { ledger, family, shop, plan, payments, ending, starting } = top as Record<string, unknown>;
  if (ledger !== deployment.ledger || !isSecret(family) || !isSecret(shop) || family === shop) return null;
  const number = typeof plan === "number" && Number.isInteger(plan) && plan >= 1 && plan <= 0xffff_ffff ? plan : null;
  return {
    ledger: deployment.ledger,
    family,
    shop,
    plan: number,
    payments: number === null ? [] : rowsOf(payments),
    ending: number === null ? null : endingOf(ending),
    starting: number === null && typeof starting === "number" && Number.isSafeInteger(starting) && starting > 0 ? starting : null,
  };
}

/** A run of rows from month 1 with every figure in order, or none at all. */
function rowsOf(value: unknown): Payment[] {
  if (!Array.isArray(value) || value.length > MAX_MONTHS) return [];
  const rows: Payment[] = [];
  for (const [index, entry] of value.entries()) {
    const row = record(entry, ["month", "grams", "price", "link"]);
    const grams = row === null ? null : amountOf(row.grams);
    const price = row?.price === null ? null : amountOf(row?.price);
    if (row === null || row.month !== index + 1 || grams === null || grams <= 0n) return [];
    if ((row.price !== null && (price === null || price <= 0n)) || !isLink(row.link)) return [];
    rows.push({ month: index + 1, grams, price, link: row.link });
  }
  return rows;
}

function endingOf(value: unknown): Ending | null {
  const fields = record(value, ["how", "grams", "bonus", "link"]);
  const grams = fields === null ? null : amountOf(fields.grams);
  const bonus = fields === null ? null : amountOf(fields.bonus);
  const how = fields?.how;
  if (fields === null || grams === null || bonus === null || !isLink(fields.link)) return null;
  if (how !== "left" && how !== "collected" && how !== "claimed") return null;
  return { how, grams, bonus, link: fields.link };
}

export function storedText(stored: Stored): string {
  return JSON.stringify({
    ledger: stored.ledger,
    family: stored.family,
    shop: stored.shop,
    plan: stored.plan,
    payments: leadingRun(stored.payments).map(({ month, grams, price, link }) => ({
      month,
      grams: grams.toString(),
      price: price === null ? null : price.toString(),
      link,
    })),
    ending:
      stored.ending === null
        ? null
        : { how: stored.ending.how, grams: stored.ending.grams.toString(), bonus: stored.ending.bonus.toString(), link: stored.ending.link },
    starting: stored.starting,
  });
}

function record(value: unknown, keys: string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const found = Object.keys(value).sort().join(",");
  return found === [...keys].sort().join(",") ? (value as Record<string, unknown>) : null;
}

function isSecret(value: unknown): value is string {
  return typeof value === "string" && StrKey.isValidEd25519SecretSeed(value);
}

function isLink(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && LINK.test(value));
}

function amountOf(value: unknown): bigint | null {
  return typeof value === "string" && DIGITS.test(value) ? BigInt(value) : null;
}

/** The rows from month 1 up to the first gap or unknown figure: all that is ever written. */
function leadingRun(rows: Payment[]): (Payment & { grams: bigint })[] {
  const run: (Payment & { grams: bigint })[] = [];
  for (const row of [...rows].sort((a, b) => a.month - b.month)) {
    const { grams } = row;
    if (row.month !== run.length + 1 || grams === null || grams <= 0n) break;
    run.push({ ...row, grams });
  }
  return run;
}

function total(payments: Payment[]): bigint {
  return payments.reduce((sum, payment) => sum + (payment.grams ?? 0n), 0n);
}

/**
 * The rows as kept when they match the plan. Otherwise one row per paid
 * month with what is known, and no price, because the kept figures no longer
 * add up. A month with no kept row is paid with unknown figures.
 */
function shownPayments(kept: Payment[], plan: Plan): Payment[] {
  const whole = kept.length === plan.paid && (!plan.open || total(kept) === plan.grams);
  if (whole) return kept;
  return Array.from({ length: plan.paid }, (_, index) => {
    const row = kept.find((payment) => payment.month === index + 1);
    return { month: index + 1, grams: row?.grams ?? null, price: null, link: row?.link ?? null };
  });
}

function monthEnd(plan: Plan, month: number): number {
  return Number(plan.start) + month * Number(plan.terms.periodSecs);
}

function collectionClose(plan: Plan): number {
  return monthEnd(plan, plan.terms.months) + 4 * answerSecs(plan);
}

/** The first second the shop may take the bonus back, or null while a knock is open. */
function releaseFrom(plan: Plan): number | null {
  if (plan.paid < plan.terms.months) return monthEnd(plan, plan.paid + 1);
  if (plan.knockedAt !== null) return null;
  return Math.max(collectionClose(plan), Number(plan.answeredAt ?? 0n) + answerSecs(plan));
}

function codeOf(error: unknown): number | undefined {
  return error instanceof TxError ? error.code : undefined;
}

/** The fee plus 5 percent, rounded up to 0.01 XLM, so a fee that creeps up a little between two looks does not ask again. */
function feeAsk(fee: bigint): bigint {
  const raised = (fee * 105n + 99n) / 100n;
  return ((raised + FEE_STEP - 1n) / FEE_STEP) * FEE_STEP;
}

async function fundOnce(net: Network, who: Keypair): Promise<void> {
  const exists = await net.server.getAccount(who.publicKey()).then(
    () => true,
    () => false,
  );
  if (!exists) await fund(net, who.publicKey());
}

/** One month's gold, cut to 2 decimals and never 0, from a fresh quote. */
async function bonusFor(net: Network, monthlyUsd: bigint): Promise<bigint> {
  const { grams } = await quote(net, deployment.contracts, monthlyUsd);
  const cut = grams - (grams % BONUS_STEP);
  return cut > 0n ? cut : BONUS_STEP;
}

/** Dollars that buy at least `grams` at the price now, with 1 percent for the price to move before the sale. */
async function dollarsFor(net: Network, grams: bigint): Promise<bigint> {
  const offer = await quote(net, deployment.contracts, HUNDRED_USD);
  if (offer.grams <= 0n) throw new TxError("the gold desk sells no gold for that; nothing was sent", 108);
  const exact = (grams * HUNDRED_USD + offer.grams - 1n) / offer.grams;
  return (exact * 101n + 99n) / 100n;
}

/** A balance, or 0 for an account that cannot hold the token yet. */
async function purse(net: Network, token: string, holder: string): Promise<bigint> {
  return (await line(net, token, holder)) ?? 0n;
}

/** A balance, or null when the account has no line for the token or does not exist yet. */
async function line(net: Network, token: string, holder: string): Promise<bigint | null> {
  try {
    return await balanceOf(net, token, holder);
  } catch (error) {
    const code = codeOf(error);
    if (code === NO_LINE || code === NO_ACCOUNT) return null;
    throw error;
  }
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
