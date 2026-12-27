import type { RefObject } from "react";

/**
 * Where the story stands. "paying", "pulling" and "leaving" last exactly as
 * long as the network takes, so nothing in the scene may finish them early.
 */
export type Phase = "idle" | "paying" | "shut" | "pulling" | "refused" | "leaving" | "home";

export type NecklaceProps = {
  /** The dark stage. The canvas covers all of it, so the chain can leave through the top. */
  stage: RefObject<HTMLElement | null>;
  /** The element that holds the 640 by 560 drawing area of `geometry.ts`, at any size. */
  box: RefObject<HTMLElement | null>;
  phase: Phase;
  /** Months the network has confirmed. Only these coins are gold. */
  paid: number;
  /** What is engraved on the large coin. No quote yet means no figure, never a guess. */
  face: { month: number; grams: string | null };
  touch: "none" | "hover" | "press";
  /** Changes with the typeface or the stage colour, so both are read again. */
  lookKey: string;
};
