import { grams4 } from "../_chain/figures";

/**
 * The shop's pool as one bar: the dark part is promised to families, the rest is free.
 * The words under it say the same, so the bar itself is only a picture.
 */
export function PoolBar({ promised, free }: { promised: bigint; free: bigint }) {
  const pool = promised + free;
  const share = pool === 0n ? 0 : Number((promised * 10_000n) / pool) / 100;
  return (
    <>
      <div className="sp-bar" aria-hidden="true">
        <span className="sp-bar-promised" style={{ width: `${share}%` }} />
      </div>
      <div className="sp-bar-labels">
        <span>{grams4(promised)} g promised</span>
        <span>{grams4(free)} g still free</span>
      </div>
    </>
  );
}
