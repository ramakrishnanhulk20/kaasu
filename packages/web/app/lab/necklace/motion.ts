import { BOX, LAST_COIN, chainAt } from "./geometry";
import { BEAD, FLOAT, SWAY } from "./look";

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};
export const easeInOutCubic = (t: number) => {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
};
export const easeOutCubic = (t: number) => 1 - (1 - clamp(t, 0, 1)) ** 3;
export const easeInCubic = (t: number) => clamp(t, 0, 1) ** 3;
/** Rises past 1 by a little before it settles. */
export function easeOutBack(t: number, overshoot: number) {
  const x = clamp(t, 0, 1) - 1;
  return 1 + (overshoot + 1) * x * x * x + overshoot * x * x;
}

/** One smoothing step that gives the same result at any frame rate. */
export const approach = (value: number, target: number, seconds: number, lag: number) =>
  lag <= 0 ? target : value + (target - value) * (1 - Math.exp(-seconds / lag));

export const floatAt = (time: number) => FLOAT.height * Math.sin((2 * Math.PI * time) / FLOAT.seconds);
export const swayAt = (time: number) =>
  ((SWAY.degrees * Math.PI) / 180) * Math.sin((2 * Math.PI * time) / SWAY.seconds);

/**
 * A turn that starts at `from` with speed `speed` and stops at `to` after
 * `seconds`, never running backward. `progress` is 0 to 1.
 */
export function turnAt(from: number, speed: number, to: number, seconds: number, progress: number) {
  const s = clamp(progress, 0, 1);
  const s2 = s * s;
  const s3 = s2 * s;
  return (
    from + speed * seconds * (s3 - 2 * s2 + s) + (to - from) * (-2 * s3 + 3 * s2)
  );
}

/** The first whole turn ahead that is far enough away for `turnAt` never to run backward. */
export function frontAhead(from: number, speed: number, seconds: number) {
  const turn = 2 * Math.PI;
  const farEnough = from + (speed * seconds) / 2;
  return Math.ceil(farEnough / turn) * turn;
}

/** A point of the flight from `a` to `b`, arching upward by `lift` at the middle. Y points up. */
export function arcAt(a: { x: number; y: number }, b: { x: number; y: number }, progress: number, lift: number) {
  const s = clamp(progress, 0, 1);
  return { x: lerp(a.x, b.x, s), y: lerp(a.y, b.y, s) + lift * Math.sin(Math.PI * s) };
}

export type Bounds = { left: number; right: number; top: number };

/**
 * The stretch of chain that gets beads, as arc lengths on either side of the
 * lowest point. On a wide stage the chain runs on until it leaves the canvas.
 * On a narrow one it stops a short way past the last coin.
 */
export function chainRange(bounds: Bounds | null, compact: boolean) {
  if (compact || bounds === null) return { left: LAST_COIN + BEAD.tail, right: LAST_COIN + BEAD.tail };
  const leaves = (s: number) => {
    const { x, y } = chainAt(s);
    return x < bounds.left - 12 || x > bounds.right + 12 || y < bounds.top - 12;
  };
  let left = LAST_COIN;
  let right = LAST_COIN;
  while (left < 5000 && !leaves(-left)) left += BEAD.every;
  while (right < 5000 && !leaves(right)) right += BEAD.every;
  return { left, right };
}

/** Where the canvas edges fall in the units of the 640 by 560 box. */
export function boundsInBox(canvas: DOMRect, box: DOMRect): Bounds {
  const k = box.width / BOX.width;
  const originX = box.left + box.width / 2 - (BOX.width / 2) * k;
  const originY = box.top + box.height / 2 - (BOX.height / 2) * k;
  return { left: (canvas.left - originX) / k, right: (canvas.right - originX) / k, top: (canvas.top - originY) / k };
}
