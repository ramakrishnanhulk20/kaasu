/**
 * Every number that sets how the necklace looks and moves. They live here so
 * the look can be tuned in one place without reading the scene code.
 */

// Renderer and clock
export const EXPOSURE = 1.0;
export const SIM_STEP = 1 / 240;
/** Longest stretch of simulated time one frame may catch up on. */
export const MAX_CATCH_UP = 0.05;
/** A gap longer than this means the tab was away: everything jumps to its end state. */
export const SETTLE_GAP = 1;
/** The step in hand runs this much faster while another step waits behind it. */
export const QUEUE_SPEEDUP = 3;
/** The one-column page draws the box at 480 px or less. There the chain must end before the headline above it. */
export const COMPACT_BELOW = 481;
/** Engraving works for this long, in milliseconds, before it lets the page breathe. */
export const ENGRAVE_SLICE_MS = 8;

// Metal
export const GOLD_RIM = { color: "#f3cc74", roughness: 0.2 };
export const GOLD_FACE = { roughness: 1, metalness: 1 };
export const UNPAID_FALLBACK = "#1d4a39";
export const UNPAID = { metalness: 0.35, roughness: 0.42 };
/** The setting an unpaid coin will fill: old gold, far duller than a paid one. */
export const SETTING = { color: "#857750", metalness: 1, roughness: 0.42 };
/** Added light on gold coins in the "leaving" phase. */
export const GLOW = { color: "#ff9d2e", strength: 0.2 };

// Environment: a dark room with a few bright panels. Gold looks like gold
// because it reflects dark right beside bright.
export const ROOM = {
  size: 20,
  wall: "#06130e",
  blur: 0.03,
  overhead: { color: "#fff1d6", strength: 9, width: 18, depth: 4, y: 9.4, z: 1 },
  left: { color: "#dff3ff", strength: 4, width: 3, height: 16, x: -9.4, z: 5 },
  right: { color: "#ffe6bd", strength: 5, width: 3, height: 16, x: 9.4, z: 5 },
  // Seen in the faces themselves, as bands of light with dark between them.
  front: [
    { color: "#fff4dc", strength: 4.6, width: 2.6, height: 11, x: -3.1, y: 1.6, z: 9.4, tilt: 24 },
    { color: "#fff0d2", strength: 2.6, width: 0.9, height: 11, x: 0.4, y: 0.4, z: 9.4, tilt: 24 },
    { color: "#ffe9c4", strength: 1.1, width: 3.2, height: 9, x: 4.2, y: -1.5, z: 9.4, tilt: 24 },
  ],
};

/** How far the face normals lean outward at the edge. It only bends the light; the faces stay flat. A flat face would reflect one patch of the room and look painted. */
export const DOME_DEGREES = 14;

// Lights
export const KEY = { color: "#fff0d0", strength: 2.2, position: [-0.55, 0.7, 1] as const };
export const POINTER_LIGHT = { color: "#ffe2a8", strength: 70000, z: 260, lag: 0.18 };
export const FLARE = { peak: 40000, seconds: 0.5, z: 70 };

// The large coin at rest
export const FLOAT = { height: 5, seconds: 5 };
export const SWAY = { degrees: 13, seconds: 7 };
export const LEAN = { sideways: 16, upDown: 10, lag: 0.16 };
export const TOUCH = { none: 1, hover: 1.035, press: 0.95, lag: 0.047 };
/** How quickly the sway and the lean come back after a flight or a slow-down. */
export const BLEND_LAG = 0.25;

// The garland
export const SPRING = { pull: 38, damping: 2.6, neighbour: 240 };
export const SWING = { pull: 90, damping: 3.2, carry: 0.012 };
export const BRUSH = { reach: 90, gain: 0.25, top: 420 };
export const PULLING = { rest: [46, -8] as const, gold: [60, -12] as const, shiver: 3, hertz: 9 };
export const LEAVING = { shiver: 1.5, hertz: 11 };
export const SHIVER_LAG = 0.12;
export const GLOW_LAG = 0.18;

// Story beats
export const SPIN = { speed: 5.2, rampSeconds: 0.6 };
export const FLIGHT = { seconds: 0.95, lift: 90, depth: 70 };
export const SLOW = { seconds: 0.7 };
export const KNOCK = 260;
export const GROW = { delay: 0.35, seconds: 0.6, overshoot: 1.25 };
export const SHRINK = { seconds: 0.4 };
export const LEVELS = { shut: 0.42, home: 1.1, seconds: 0.9 };
export const HOME = {
  y: 225,
  spacing: 92,
  radius: 74,
  every: 0.12,
  seconds: 0.8,
  lift: 60,
  nearest: 80,
  floatHeight: 4,
  floatSeconds: 4,
};
/** A setting that comes or goes with the plan's length: how long it grows or shrinks, and the wait between neighbours, counted from the middle outward. */
export const PLACES = { seconds: 0.35, every: 0.03 };
/** A coin that lands without a flight (a second payment arriving at once) waits this long before the next. */
export const EXTRA_COIN_PAUSE = 0.15;

// The chain
export const BEAD = { radius: 2.5, every: 6.4, tail: 90, widthSegments: 12, heightSegments: 8 };
/** Even places sit at z 0 and odd places behind them, so neighbours overlap. */
export const ODD_DEPTH = -7;
