"use client";

import type { Quote } from "@kaasu/client";
import { useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { grams4, pricePerOunce } from "../_chain/figures";
import { useReading } from "../_chain/useReading";
import { GoldCoin } from "../_site/GoldCoin";
import { useNear } from "./useNear";

const AMOUNTS = [25, 50, 100, 250] as const;
const START = 2;
/** The coin for the largest amount has this radius. Every other coin's area is its share of that. */
const BIGGEST_RADIUS = 176;
/** Grams in a troy ounce, with 7 decimals. */
const OUNCE = 311_034_768n;

type Pricing = { quotes: Quote[]; stillPrice: boolean };

/** A gold price with 14 decimals as the dollars for one gram, cut to the cent and never rounded up. */
function perGram(price: bigint): string {
  const cents = (price * 10_000_000n) / (OUNCE * 10n ** 12n);
  return `$${(cents / 100n).toLocaleString("en-US")}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** What a monthly payment buys, read from the gold desk for all four amounts at once. */
export function PayCard() {
  const [card, near] = useNear<HTMLElement>();
  const [picked, setPicked] = useState(START);
  const choices = useRef<(HTMLButtonElement | null)[]>([]);

  const [late, setLate] = useState<{ from: Pricing; value: Pricing } | null>(null);
  const pricing = useReading<Pricing>(
    "pay",
    (net, live) => {
      const { contracts } = live.deployment;
      // The desk is asked first, since it may already hold a recent price. A newer price from the copy arrives as `late`.
      return live.quotesFirst(
        () => Promise.all(AMOUNTS.map((amount) => live.quote(net, contracts, BigInt(amount) * live.UNIT))),
        (first, update) => setLate({ from: first, value: update }),
      );
    },
    near,
  );
  // A late update replaces the reading it belongs to and no other, and never passes through the loading words.
  const prices = late !== null && late.from === pricing.value ? late.value : pricing.value;

  const amount = AMOUNTS[picked] ?? AMOUNTS[START];
  const radius = BIGGEST_RADIUS * Math.sqrt(amount / 250);
  const shown = prices?.quotes[picked] ?? null;
  const grams = shown === null ? undefined : grams4(shown.grams);

  const move = (to: number) => {
    const next = (to + AMOUNTS.length) % AMOUNTS.length;
    setPicked(next);
    choices.current[next]?.focus();
  };
  const onKey = (event: KeyboardEvent, index: number) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(AMOUNTS.length - 1);
    else return;
    event.preventDefault();
  };

  const announce =
    shown !== null
      ? `$${amount} a month would add ${grams} grams.`
      : pricing.failed
        ? "The gold price did not load."
        : "";

  return (
    <article ref={card} className="how-card how-pay reveal" aria-labelledby="how-pay-title">
      <div>
        <p id="how-pay-amount" className="how-small">
          Amount a month
        </p>
        <div className="how-choices" role="radiogroup" aria-labelledby="how-pay-amount">
          {AMOUNTS.map((value, index) => (
            <button
              key={value}
              ref={(element) => {
                choices.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={index === picked}
              tabIndex={index === picked ? 0 : -1}
              className="how-choice"
              onClick={() => setPicked(index)}
              onKeyDown={(event) => onKey(event, index)}
            >
              ${value}
            </button>
          ))}
        </div>
      </div>

      <div className="how-pay-middle">
        <div className="how-coin" style={{ "--r": radius.toFixed(2) } as CSSProperties}>
          <GoldCoin className="how-coin-face" r={radius} big={grams} small={grams === undefined ? undefined : "GRAMS"} />
        </div>

        <div className="how-pay-figures">
          {shown !== null ? (
            <>
              <dl className="how-figures">
                <div>
                  <dt>Gold right now</dt>
                  <dd>{pricePerOunce(shown.price)}</dd>
                </div>
                <div>
                  <dt>Which is</dt>
                  <dd>{perGram(shown.price)} a gram</dd>
                </div>
                <div>
                  <dt>You would add</dt>
                  <dd>{grams} grams</dd>
                </div>
              </dl>
              {prices?.stillPrice === true && (
                <p className="how-small">The gold market is closed, so this is its last price.</p>
              )}
              {pricing.failed && pricing.minutesOld >= 2 && (
                <p className="how-small">
                  Read {pricing.minutesOld} minutes ago.{" "}
                  <button type="button" className="how-again" onClick={pricing.again}>
                    Read it again
                  </button>
                </p>
              )}
            </>
          ) : pricing.failed ? (
            <p className="how-note">
              The gold price did not load.{" "}
              <button type="button" className="how-again" onClick={pricing.again}>
                Read it again
              </button>
            </p>
          ) : (
            <p className="how-note">{"Getting the gold price from Stellar's live network."}</p>
          )}
        </div>
      </div>

      <div>
        <h3 id="how-pay-title" className="how-card-title">
          Pay in dollars, save in grams
        </h3>
        <p className="how-card-text">
          The amount stays the same every month. The grams follow that day's price. It comes from the Reflector gold feed on
          Stellar's live network, and the contract refuses one older than 15 minutes.
        </p>
      </div>

      <p className="sr-only-live" role="status" aria-live="polite">
        {announce}
      </p>
    </article>
  );
}
