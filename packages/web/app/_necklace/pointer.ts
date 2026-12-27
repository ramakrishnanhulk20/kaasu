import { BOX_CENTRE } from "./view";
import type { View } from "./view";

/** A stroke of the pointer in box units, and how fast it went in box units a second. */
export type Sweep = { x: number; y: number; vx: number; vy: number };

/** Where the visitor's pointer is. It listens on the whole window, because the canvas lets every click through. */
export class Pointer {
  private clientX = -1;
  private clientY = -1;
  private heard = false;
  private moved = false;
  private lastInBox: { x: number; y: number } | null = null;
  private readonly view: View;

  constructor(view: View) {
    this.view = view;
  }

  /** True once the pointer has moved at least once. Until then nothing may lean toward it. */
  get seen() {
    return this.heard;
  }

  listen() {
    window.addEventListener("pointermove", this.onMove, { passive: true });
  }

  stop() {
    window.removeEventListener("pointermove", this.onMove);
  }

  /** The pointer in canvas pixels, y down. Scrolling moves the page under a still pointer, so the scroll is read when needed. */
  inCanvas() {
    return { x: this.clientX + window.scrollX - this.view.originX, y: this.clientY + window.scrollY - this.view.originY };
  }

  /** How the pointer moved since the last call. Null when it did not move, and for the very first move, which has no start. */
  sweep(gap: number): Sweep | null {
    if (!this.moved || !this.heard) return null;
    this.moved = false;
    const centre = this.view.boxCentre();
    const point = this.inCanvas();
    const x = (point.x - centre.x) / this.view.scale + BOX_CENTRE.x;
    const y = (point.y - centre.y) / this.view.scale + BOX_CENTRE.y;
    const before = this.lastInBox;
    this.lastInBox = { x, y };
    if (before === null || gap <= 0) return null;
    return { x, y, vx: (x - before.x) / gap, vy: (y - before.y) / gap };
  }

  private onMove = (event: PointerEvent) => {
    this.clientX = event.clientX;
    this.clientY = event.clientY;
    this.heard = true;
    this.moved = true;
  };
}
