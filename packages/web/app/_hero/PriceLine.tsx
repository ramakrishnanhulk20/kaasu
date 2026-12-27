import type { CSSProperties } from "react";
import { dollars } from "../_chain/figures";
import type { DemoState } from "./state";

export function PriceLine({ state, onReadAgain }: { state: DemoState; onReadAgain: () => void }) {
  const { offer, offerFailed, offerMinutesOld, priceStandsStill } = state;
  const when = offerMinutesOld <= 1 ? "just now" : `${offerMinutesOld} minutes ago`;

  if (offer !== null) {
    return (
      <div className="price rise" style={{ "--i": 4 } as CSSProperties}>
        <span className="price-number">{dollars(offer.price)}</span>
        <span className="price-words">
          <span>{`for an ounce of gold, read from Stellar's test network ${when}.`}</span>
          {priceStandsStill && <span>The gold market is closed, so this is its last price.</span>}
        </span>
      </div>
    );
  }

  return (
    <div className="price rise" style={{ "--i": 4 } as CSSProperties}>
      {offerFailed ? (
        <span className="price-words">
          The gold price did not load.{" "}
          <button type="button" className="text-button" onClick={onReadAgain}>
            Read it again
          </button>
        </span>
      ) : (
        <span className="price-words">Reading the gold price from the network.</span>
      )}
    </div>
  );
}
