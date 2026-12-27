import { BOX } from "./geometry";

/** The middle of the 640 by 560 box, in box units. Every part places its meshes relative to it. */
export const BOX_CENTRE = { x: BOX.width / 2, y: BOX.height / 2 } as const;

/** The simulation clock and whether motion is switched off. The scene writes it, every other part only reads it. */
export type Clock = { readonly time: number; readonly reduced: boolean };

/**
 * Where the canvas and the box sit on the page. The scene reads them again
 * whenever either is resized. Every other part only reads this.
 */
export class View {
  width = 1;
  height = 1;
  /** Page pixels for one box unit. */
  scale = 1;
  /** On a narrow page the chain ends soon after the last coin. */
  compact = false;
  /** Where the canvas's top left corner lies on the page. */
  originX = 0;
  originY = 0;
  /** How far the middle of the box lies from the middle of the canvas, in pixels, y up. */
  shiftX = 0;
  shiftY = 0;

  /** The middle of the box in canvas pixels, y down. */
  boxCentre() {
    return { x: this.shiftX + this.width / 2, y: this.height / 2 - this.shiftY };
  }
}
