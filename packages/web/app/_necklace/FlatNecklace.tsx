import { useId } from "react";
import { BIG_COIN, BOX, COIN_R, COINS, LAST_COIN, chainAt, coinAt, slotOfMonth } from "./geometry";
import { BEAD, HOME, SETTING } from "./look";
import { chainRange } from "./motion";
import type { Bounds } from "./motion";
import type { NecklaceProps } from "./types";

/** Where the box sits on the canvas, and how far the chain may run. */
export type Frame = { left: number; top: number; width: number; compact: boolean; bounds: Bounds };

const CHAIN = "#cf9c43";
const EDGE = "#8a5a16";
const WORD = "காசு";
const SAMPLE = BEAD.every / 2;

type Story = Pick<NecklaceProps, "phase" | "paid" | "face"> & { places: number };

/**
 * The necklace drawn flat, in the same positions as the 3D scene. It is what a
 * visitor sees until the 3D is ready, and for good when WebGL is not there.
 */
export function FlatNecklace({ frame, story }: { frame: Frame; story: Story }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const gradient = `kaasu-gold-${id}`;
  const { phase, paid, face, places } = story;
  const height = (frame.width * BOX.height) / BOX.width;
  const golds = phase === "home" ? 0 : Math.min(paid, places);
  const row = phase === "home" ? Math.min(paid, places) : 0;
  const showBig = phase === "idle" || phase === "paying";

  // Odd places sit behind their neighbours, so they are drawn first.
  const slots = Array.from({ length: COINS }, (_, slot) => slot).filter((slot) => monthOf(slot) <= places);
  const behind = slots.filter((slot) => slot % 2 === 1);
  const front = slots.filter((slot) => slot % 2 === 0);

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${BOX.width} ${BOX.height}`}
      style={{
        position: "absolute",
        left: frame.left,
        top: frame.top,
        width: frame.width,
        height,
        overflow: "visible",
        pointerEvents: "none",
        fontFamily: "var(--font-display)",
        fontWeight: "var(--display-weight)",
      }}
    >
      <defs>
        <radialGradient id={gradient} cx="38%" cy="32%" r="75%">
          <stop offset="0" stopColor="#ffd982" />
          <stop offset="1" stopColor="#c98a2b" />
        </radialGradient>
      </defs>
      <Chain frame={frame} />
      {[...behind, ...front].map((slot) => {
        const month = monthOf(slot);
        return <SmallCoin key={slot} slot={slot} month={month} gold={month <= golds} fill={`url(#${gradient})`} />;
      })}
      {Array.from({ length: row }, (_, index) => {
        const centre = (row - 1) / 2;
        return { index, away: Math.abs(index - centre), x: BOX.width / 2 + (index - centre) * HOME.spacing };
      })
        .sort((a, b) => b.away - a.away)
        .map(({ index, x }) => (
          <g key={index} transform={`translate(${x} ${HOME.y})`}>
            <circle r={HOME.radius} fill={`url(#${gradient})`} stroke={EDGE} strokeWidth={2} />
            <text
              y={0}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={0.95 * HOME.radius}
              fill={EDGE}
            >
              {index + 1}
            </text>
          </g>
        ))}
      {showBig && <BigCoin face={face} fill={`url(#${gradient})`} />}
    </svg>
  );
}

function monthOf(slot: number) {
  for (let month = 1; month <= COINS; month += 1) if (slotOfMonth(month) === slot) return month;
  return 0;
}

function Chain({ frame }: { frame: Frame }) {
  const range = chainRange(frame.bounds, frame.compact);
  const first = -Math.floor(range.left / BEAD.every) * BEAD.every;
  const last = Math.floor(range.right / BEAD.every) * BEAD.every;
  const parts: { from: number; to: number; width: number }[] = [];
  if (frame.compact) {
    const chunks = 6;
    const size = BEAD.tail / chunks;
    parts.push({ from: -LAST_COIN, to: LAST_COIN, width: 5 });
    for (let i = 0; i < chunks; i += 1) {
      const width = 5 * (1 - (i + 0.5) / chunks);
      parts.push({ from: LAST_COIN + i * size, to: LAST_COIN + (i + 1) * size, width });
      parts.push({ from: -LAST_COIN - (i + 1) * size, to: -LAST_COIN - i * size, width });
    }
  } else {
    parts.push({ from: first, to: last, width: 5 });
  }
  return (
    <g fill="none" stroke={CHAIN} strokeLinecap="round" strokeDasharray={`0 ${BEAD.every}`}>
      {parts.map((part, index) => {
        // Start the dots on the same grid as the 3D beads, which sit at whole multiples of the spacing.
        const bead = Math.ceil(part.from / BEAD.every - 1e-9) * BEAD.every;
        return <path key={index} d={chainPath(part.from, part.to)} strokeWidth={part.width} strokeDashoffset={part.from - bead} />;
      })}
    </g>
  );
}

function chainPath(from: number, to: number) {
  let d = "";
  for (let s = from; s < to; s += SAMPLE) d += `${d === "" ? "M" : "L"}${point(s)}`;
  return `${d}L${point(to)}`;
}

function point(s: number) {
  const { x, y } = chainAt(s);
  return `${x.toFixed(2)} ${y.toFixed(2)}`;
}

function SmallCoin({ slot, month, gold, fill }: { slot: number; month: number; gold: boolean; fill: string }) {
  const { x, y, angle } = coinAt(slot);
  const loop = 1.1 * COIN_R;
  return (
    <g transform={`translate(${x} ${y}) rotate(${(-angle * 180) / Math.PI})`}>
      <circle cy={-loop} r={4.8} fill="none" stroke={CHAIN} strokeWidth={3} />
      <circle r={COIN_R} fill={gold ? fill : "var(--stage-metal, #1d4a39)"} stroke={gold ? EDGE : SETTING.color} strokeWidth={2} />
      <text
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={0.95 * COIN_R}
        fill={gold ? EDGE : "#ffd982"}
        fillOpacity={gold ? 1 : 0.2}
      >
        {month}
      </text>
    </g>
  );
}

function BigCoin({ face, fill }: { face: NecklaceProps["face"]; fill: string }) {
  const r = BIG_COIN.r;
  const at = (share: number) => BIG_COIN.y + share * r;
  const common = { x: BIG_COIN.x, textAnchor: "middle" as const, dominantBaseline: "central" as const, fill: EDGE };
  return (
    <g>
      <circle cx={BIG_COIN.x} cy={BIG_COIN.y} r={r} fill={fill} stroke={EDGE} strokeWidth={2} />
      <circle cx={BIG_COIN.x} cy={BIG_COIN.y} r={0.845 * r} fill="none" stroke={EDGE} strokeWidth={0.014 * r} />
      {face.grams === null ? (
        <text {...common} y={at(0.05)} fontSize={0.56 * r}>
          {WORD}
        </text>
      ) : (
        <>
          <text {...common} y={at(-0.47)} fontSize={0.27 * r}>
            {WORD}
          </text>
          <text {...common} y={at(0.04)} fontSize={0.5 * r} textLength={1.45 * r} lengthAdjust="spacingAndGlyphs">
            {face.grams}
          </text>
          <text {...common} y={at(0.41)} fontSize={0.125 * r} letterSpacing={0.05 * 0.125 * r}>
            GRAMS
          </text>
        </>
      )}
      <text {...common} y={at(0.62)} fontSize={0.105 * r} letterSpacing={0.04 * 0.105 * r}>
        {`MONTH ${face.month}`}
      </text>
    </g>
  );
}
