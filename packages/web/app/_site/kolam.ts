export type Kolam = {
  /** SVG path in units of one dot spacing, centred on 0, 0. It starts at the centre and grows outward. */
  path: string;
  dots: [number, number][];
  /** Distance from the centre to the outermost loop. */
  reach: number;
};

type Side = readonly [number, number];
const TURNS: readonly (readonly [Side, Side])[] = [
  [[1, 0], [0, -1]],
  [[0, -1], [-1, 0]],
  [[-1, 0], [0, 1]],
  [[0, 1], [1, 0]],
];
/** Handle length that makes a quarter turn round a lone dot a true circle. */
const HANDLE = 0.276;

/**
 * A sikku kolam, the looped line drawn round a diamond of dots at the door.
 * The line passes halfway between two dots and crosses itself there. Where a
 * dot has no neighbour it turns back round that dot.
 */
export function kolam(rows: number): Kolam {
  const n = (rows - 1) / 2;
  const has = (x: number, y: number) => Math.abs(x) + Math.abs(y) <= n;
  const dots: [number, number][] = [];
  for (let y = -n; y <= n; y += 1) for (let x = -n; x <= n; x += 1) if (has(x, y)) dots.push([x, y]);
  dots.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));

  const parts: string[] = [];
  for (const [x, y] of dots) {
    for (const [a, b] of TURNS) {
      const across: Side = [(b[0] - a[0]) * Math.SQRT1_2, (b[1] - a[1]) * Math.SQRT1_2];
      const leave = has(x + a[0], y + a[1]) ? across : b;
      const arrive: Side = has(x + b[0], y + b[1]) ? across : [-a[0], -a[1]];
      const from: Side = [x + a[0] / 2, y + a[1] / 2];
      const to: Side = [x + b[0] / 2, y + b[1] / 2];
      parts.push(
        `M${point(from)}C${point([from[0] + leave[0] * HANDLE, from[1] + leave[1] * HANDLE])} ` +
          `${point([to[0] - arrive[0] * HANDLE, to[1] - arrive[1] * HANDLE])} ${point(to)}`,
      );
    }
  }
  return { path: parts.join(""), dots, reach: n + 0.5 };
}

function point([x, y]: Side): string {
  return `${Number(x.toFixed(3))} ${Number(y.toFixed(3))}`;
}
