import { kolam } from "../_site/kolam";

const DRAWING = kolam(9);
const VIEW = DRAWING.reach * 2;
/** Each dot has four turns in the path, and the dots come sorted from the centre outward. */
const TURNS_PER_DOT = 4;
const DRAW_SECONDS = 0.5;
const SPREAD_SECONDS = 2.4 - DRAW_SECONDS;

const FARTHEST = Math.hypot(...(DRAWING.dots[DRAWING.dots.length - 1] ?? [0, 0]));
/** Eased so the first rings come quickly and the last ones slow down, which is an ease-out over the whole drawing. */
const reachOf = (distance: number) => 1 - Math.sqrt(1 - Math.min(distance / (FARTHEST + 0.5), 0.999));
const LAST = reachOf(FARTHEST);

function delayOf(distance: number): string {
  return `${((reachOf(distance) / LAST) * SPREAD_SECONDS).toFixed(3)}s`;
}

const TURNS = DRAWING.path
  .split("M")
  .filter((part) => part !== "")
  .map((part, index) => {
    const dot = DRAWING.dots[Math.floor(index / TURNS_PER_DOT)] ?? [0, 0];
    return { d: `M${part}`, delay: delayOf(Math.hypot(...dot)) };
  });

// The dots of the middle column below the large coin would sit behind the total, so they are left out.
const DOTS = DRAWING.dots
  .filter(([x, y]) => !(x === 0 && y >= 2))
  .map(([x, y]) => ({ x, y, delay: delayOf(Math.hypot(x, y)) }));

/**
 * The looped line round a diamond of dots, drawn from the centre outward on
 * opening. `glow` counts confirmed payments: each one brightens the lines for a
 * moment, and two names for the animation let the same one start over.
 */
export function KolamLines({ glow }: { glow: number }) {
  const which = glow === 0 ? undefined : glow % 2 === 1 ? "a" : "b";
  return (
    <svg
      className="kolam"
      viewBox={`${-DRAWING.reach} ${-DRAWING.reach} ${VIEW} ${VIEW}`}
      aria-hidden="true"
      focusable="false"
    >
      <g className="kolam-lines" data-glow={which}>
        {TURNS.map((turn, index) => (
          <path key={index} d={turn.d} style={{ animationDelay: turn.delay }} />
        ))}
      </g>
      {DOTS.map((dot) => (
        <circle
          key={`${dot.x},${dot.y}`}
          className="kolam-dot"
          cx={dot.x}
          cy={dot.y}
          r={0.045}
          style={{ animationDelay: dot.delay }}
        />
      ))}
    </svg>
  );
}
