import { LEVELS } from "./look";
import type { Face } from "./relief";
import type { NecklaceProps, Phase } from "./types";

/** What the scene knows about the story, with every default filled in. */
export type Story = {
  phase: Phase;
  paid: number;
  /** Months in the plan. Only their settings hang on the chain. */
  places: number;
  face: Face;
  touch: NecklaceProps["touch"];
};

/** One step of the story. Steps run one after another, each for as long as it takes. */
export type Task = {
  name: string;
  /** Which update of the story this step belongs to. A later update speeds the earlier ones up. */
  batch: number;
  started?: boolean;
  begin?: () => void;
  /** Moves the step along. Returns true once it is finished. */
  tick: (seconds: number) => boolean;
  end?: () => void;
};

/** The large coin shows while a payment can be made. */
export const hasBig = (phase: Phase) => phase === "idle" || phase === "paying";

/** How bright the room is. "shut" dims it, "home" lifts it, and "full" keeps it at full strength. */
export const levelFor = (phase: Phase) =>
  phase === "home" ? LEVELS.home : phase === "idle" || phase === "paying" || phase === "full" ? 1 : LEVELS.shut;

/** How many settings hold a gold coin, counted from month 1. Never more than was paid: after a collection the gold is the shop's, and "full" shows it gone. */
export const goldCount = (story: Story) => (story.phase === "home" ? 0 : Math.min(story.paid, story.places));
