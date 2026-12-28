import type { Quote } from "@kaasu/client";

/**
 * Everything the hero's words and pictures read about the demo. It lives apart
 * from flow.ts so the page can show these without loading the Stellar library.
 */

export const MONTHS_SHOWN = 3;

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

/** A price this old or younger is called "just now". The server copies a new one at most every four minutes. */
const JUST_NOW_MS = 6 * 60_000;

/**
 * How old a price is by its own time, not by when we read it. 0 while it counts
 * as "just now", otherwise whole minutes. A price stamped ahead of the clock
 * counts as just now.
 */
export function priceAgeMinutes(timestamp: bigint, nowMs: number): number {
  const ageMs = nowMs - Number(timestamp) * 1000;
  return ageMs > JUST_NOW_MS ? Math.floor(ageMs / 60_000) : 0;
}

/** The words after the price on the first screen and the practice screen. */
export function copiedWords(minutesOld: number): string {
  const when = minutesOld > 0 ? `${minutesOld} minutes ago` : "just now";
  return `for an ounce of gold, copied from Stellar's live network ${when}.`;
}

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
  /** The server's `still` for the price on show: the live feed has repeated one price. False when the server did not answer. */
  priceStandsStill: boolean;
  /** What 100 test dollars buy now. Null before the first read, and after a read has failed for too long. */
  offer: Offer | null;
  /** True while the last read of the offer failed. */
  offerFailed: boolean;
  /** 0 while the price on show was posted 6 minutes ago or less. Otherwise the whole minutes since it was posted. */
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
