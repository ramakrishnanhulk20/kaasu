"use client";

import { usePractice } from "./PracticeProvider";
import "./practice.css";

type Props = {
  /** The network's second at which this ends, as in the fields of a stage. */
  until: number;
  /** How long the whole wait is, in seconds. The bar is full at this and empty at the end. */
  total: number;
  /** What the seconds are for, in words that follow a number: "to pay on time". */
  label: string;
};

/**
 * The seconds left to a border of the plan, large, with a thin bar that runs down.
 * It counts the network's clock, not the computer's, and is not a live region:
 * a screen reader reads it when it reaches it, and the page announces the
 * states, never the ticking seconds.
 */
export function Clock({ until, total, label }: Props) {
  const { now } = usePractice();
  // Before the clock is read, `now` is 0 and the whole wait is still ahead.
  const left = now === 0 ? total : Math.min(Math.max(until - now, 0), Math.max(total, 1));
  const share = left / Math.max(total, 1);
  return (
    <div className="pr-clock">
      <div className="pr-clock-row" role="timer">
        <span className="pr-clock-figure">
          <span className="pr-clock-number">{left}</span>
          <span className="pr-clock-unit"> s</span>
        </span>
        <span className="pr-clock-label">{label}</span>
      </div>
      <div className="pr-clock-bar" aria-hidden="true">
        <span className="pr-clock-fill" style={{ transform: `scaleX(${share})` }} />
      </div>
    </div>
  );
}
