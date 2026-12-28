"use client";

import Link from "next/link";
import type { Control, Doing } from "./scene";

type Props = {
  control: Control;
  look: "main" | "quiet";
  /** What this very button says while its step is on the way. Null when it is not the one that was pressed. */
  working: string | null;
  /** Another step is on its way, so nothing that sends a step can be pressed. Links stay open. */
  locked: boolean;
  onPress: (what: Doing) => void;
};

const ARROW = (
  <svg className="arrow" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M4 10h11M11 5l5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** One button or link of the screen, in the main (gold) or the quiet look. */
export function ControlButton({ control, look, working, locked, onPress }: Props) {
  const className = look === "main" ? "btn btn-main" : "btn btn-quiet";

  if (control.kind === "link") {
    return (
      <Link href={control.href} className={className}>
        <span>{control.label}</span>
        {look === "main" && ARROW}
      </Link>
    );
  }

  const spinning = working !== null || control.hold === "spin";
  const disabled = locked || working !== null || control.hold !== undefined;
  return (
    // aria-disabled and not disabled, so keyboard focus stays on the button while it works.
    <button
      type="button"
      className={className}
      aria-disabled={disabled}
      data-idle-wait={disabled && !spinning}
      onClick={disabled ? undefined : () => onPress(control.what)}
    >
      <span>{working ?? control.label}</span>
      {spinning ? <span className="spinner" aria-hidden="true" /> : look === "main" ? ARROW : null}
    </button>
  );
}
