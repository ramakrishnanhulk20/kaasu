import { dollars } from "../_chain/figures.ts";

type Props = {
  /** Dollars per ounce with 14 decimals, as the gold desk reports it. Null while it is being read. */
  price: bigint | null;
  failed: boolean;
  minutesOld: number;
  standsStill: boolean;
  onReadAgain: () => void;
};

/** The gold price under the buttons, in the same words as the first screen. */
export function PricePanel({ price, failed, minutesOld, standsStill, onReadAgain }: Props) {
  const when = minutesOld <= 1 ? "just now" : `${minutesOld} minutes ago`;

  if (price !== null) {
    return (
      <div className="pr-price">
        <span className="pr-price-number">{dollars(price)}</span>
        <span className="pr-price-words">
          <span>{`for an ounce of gold, read from Stellar's test network ${when}.`}</span>
          {standsStill && <span>The gold market is closed, so this is its last price.</span>}
        </span>
      </div>
    );
  }

  return (
    <div className="pr-price">
      {failed ? (
        <span className="pr-price-words">
          The gold price did not load.{" "}
          <button type="button" className="text-button" onClick={onReadAgain}>
            Read it again
          </button>
        </span>
      ) : (
        <span className="pr-price-words">Reading the gold price from the network.</span>
      )}
    </div>
  );
}
