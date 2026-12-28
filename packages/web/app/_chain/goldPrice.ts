import { TxError, askForPrice } from "@kaasu/client";
import type { PriceStatus } from "@kaasu/client";

/** Our own server copies the gold price from Stellar's live network onto the test network, and says what it copied. */
const PRICE_URL = "/api/gold-price";
/** Callers this close to the last good answer share it, so one page asks the server once however many places want the price. */
const SHARE_MS = 45_000;
/** Before a payment the copy is waited for this long at most. After that the payment goes on and the contract decides. */
const BEFORE_PAYING_MS = 4_000;
/** The desk's errors that a newly copied price can cure: no price at all (102) and a price that is too old (106). */
const COPY_WOULD_HELP = [102, 106];

type Ask = () => Promise<PriceStatus>;
type Asked = { answer: Promise<PriceStatus>; arrivedAt: number | null };
export type Sharing = { ask: Ask; last: () => PriceStatus | null };

/**
 * Makes `ask` shareable. A call while an answer is on its way joins it, and a call
 * within 45 seconds of the answer's arrival gets that answer again. A failed
 * answer is forgotten at once, so the next caller asks again. A clock that moved
 * backwards never keeps an answer alive. `last` is the latest answer that came, if any.
 */
export function shareAnswers(ask: Ask, now: () => number = () => Date.now()): Sharing {
  let current: Asked | null = null;
  let latest: PriceStatus | null = null;
  return {
    ask: () => {
      if (current !== null) {
        const age = current.arrivedAt === null ? 0 : now() - current.arrivedAt;
        if (age >= 0 && age < SHARE_MS) return current.answer;
      }
      const asked: Asked = { answer: Promise.resolve().then(ask), arrivedAt: null };
      current = asked;
      asked.answer.then(
        (status) => {
          asked.arrivedAt = now();
          latest = status;
        },
        () => {
          if (current === asked) current = null;
        },
      );
      return asked.answer;
    },
    last: () => latest,
  };
}

const sharing = shareAnswers(() => askForPrice(PRICE_URL));

/**
 * Asks our server for the gold price and has it copied onto the test network
 * if it has not been already. The contract decides whether the price is recent
 * enough, so callers that can go on without an answer may ignore a failure.
 */
export const freshPrice: Ask = sharing.ask;

/** Waits for `work` at most `ms`, then goes on whether it has finished, failed or is still running. Never rejects. */
export function waitAtMost(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    const finish = () => {
      clearTimeout(timer);
      done();
    };
    work.then(finish, finish);
  });
}

/** The copy before a payment: waited for at most 4 seconds, and a failure is ignored because the contract decides. */
export function freshPriceBeforePaying(): Promise<void> {
  return waitAtMost(freshPrice(), BEFORE_PAYING_MS);
}

export type Reading<Q> = { quotes: Q[]; stillPrice: boolean };

/**
 * One reading of the desk's quotes with the price copy running beside it.
 *
 * The desk may already hold a price that is recent enough, so the quotes do not
 * wait for the server: when they succeed they are returned at once, with `still`
 * from the server's last answer if there was one. When the server's answer then
 * brings a newer price, or a different `still`, `late` gets the first reading and
 * its update, once. When the desk refuses (no price, or an old one) the reading
 * waits for the server and asks the desk again. That second try is made even when
 * the server failed, because the contract decides.
 */
export async function quotesFirst<Q extends { timestamp: bigint }>(
  readQuotes: () => Promise<Q[]>,
  late: (first: Reading<Q>, update: Reading<Q>) => void,
): Promise<Reading<Q>> {
  const copying = freshPrice().then(
    (status): PriceStatus | null => status,
    () => null,
  );
  let quotes: Q[];
  try {
    quotes = await readQuotes();
  } catch (error) {
    if (!(error instanceof TxError && error.code !== undefined && COPY_WOULD_HELP.includes(error.code))) throw error;
    const status = await copying;
    return { quotes: await readQuotes(), stillPrice: status?.still ?? false };
  }

  const first: Reading<Q> = { quotes, stillPrice: sharing.last()?.still ?? false };
  void copying.then(async (status) => {
    if (status === null) return;
    const shown = quotes[0];
    const newer = status.copied !== null || (shown !== undefined && status.timestamp > shown.timestamp);
    if (!newer && status.still === first.stillPrice) return;
    try {
      late(first, { quotes: newer ? await readQuotes() : quotes, stillPrice: status.still });
    } catch {
      // The first reading is good and stays on show.
    }
  });
  return first;
}
