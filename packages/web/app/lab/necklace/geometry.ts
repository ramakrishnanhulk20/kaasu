/**
 * The necklace at rest, in the units of a 640 by 560 box with y pointing down.
 * The 3D scene, the flat drawing and the buttons laid over both all read it
 * from here, so a coin and its button can never drift apart.
 */
export const BOX = { width: 640, height: 560 } as const;
export const BIG_COIN = { x: 320, y: 225, r: 118 } as const;
export const COIN_R = 37;
/** One coin for each month of the longest plan the contract allows. */
export const COINS = 11;

const LOWEST = 478;
const CURVE = 172;
const GAP = 62;
const LOOP = 6;
/** Arc length from the lowest point to the outermost coin. */
export const LAST_COIN = (GAP * (COINS - 1)) / 2;

/** Month 1 hangs in the middle and the others join it left and right, so a short plan still looks whole. */
const FILL_ORDER = [5, 4, 6, 3, 7, 2, 8, 1, 9, 0, 10] as const;

export type Pose = { x: number; y: number; angle: number };

/** A point of the chain, by its arc length from the lowest point. Past the last coin the chain runs straight. */
export function chainAt(s: number): Pose {
  const side = Math.sign(s);
  const hung = Math.min(Math.abs(s), LAST_COIN);
  const straight = Math.abs(s) - hung;
  const tilt = Math.atan(hung / CURVE);
  return {
    x: BOX.width / 2 + side * (CURVE * Math.asinh(hung / CURVE) + straight * Math.cos(tilt)),
    y: LOWEST - (Math.hypot(CURVE, hung) - CURVE) - straight * Math.sin(tilt),
    angle: side * tilt,
  };
}

/** Arc length of the coin at position `slot`, counted from the left. */
export function slotArc(slot: number): number {
  return (slot - (COINS - 1) / 2) * GAP;
}

/** Centre of a coin. It hangs outward from the chain, with its top turned toward it. */
export function coinAt(slot: number): Pose {
  const { x, y, angle } = chainAt(slotArc(slot));
  const reach = COIN_R + LOOP;
  return { x: x + Math.sin(angle) * reach, y: y + Math.cos(angle) * reach, angle };
}

/** Position of a month's coin, counted from the left. Months count from 1. */
export function slotOfMonth(month: number): number {
  const slot = FILL_ORDER[month - 1];
  if (slot === undefined) throw new Error(`there is no month ${month}`);
  return slot;
}
