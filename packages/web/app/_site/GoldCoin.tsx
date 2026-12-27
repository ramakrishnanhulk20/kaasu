import { useId } from "react";
import type { CSSProperties, ReactNode } from "react";

const BEADS = 60;
const ENGRAVING = "#5c3d0e";
const HIGHLIGHT = "#fff1c9";

/** Two decimals keep the server and the browser writing the same text for every bead. */
const beads = Array.from({ length: BEADS }, (_, index) => {
  const angle = (index / BEADS) * Math.PI * 2;
  return { x: (Math.cos(angle) * 82).toFixed(2), y: (Math.sin(angle) * 82).toFixed(2) };
});

const letters: CSSProperties = {
  fontFamily: "var(--font-display)",
  fontWeight: "var(--display-weight)",
  fontStretch: "var(--display-stretch)",
  letterSpacing: "var(--display-tracking)",
};

type Props = {
  /** Radius in pixels. The coin is drawn 2 r wide and high, and a style rule may set another width. */
  r: number;
  /** Large text in the middle. */
  big?: string;
  /** Small text under it. */
  small?: string;
  /** The word above the middle text. */
  word?: string;
  className?: string;
};

/** A gold coin with a beaded rim and engraved letters. Decoration only: the numbers on it are said in words beside it. */
export function GoldCoin({ r, big, small, word = "காசு", className }: Props) {
  const ids = useId().replace(/[^a-zA-Z0-9]/g, "");
  const rim = `rim${ids}`;
  const field = `field${ids}`;

  return (
    <svg
      className={className}
      width={r * 2}
      height={r * 2}
      viewBox="-100 -100 200 200"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={rim} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffe9ae" />
          <stop offset="1" stopColor="#b67a1e" />
        </linearGradient>
        <radialGradient id={field} cx="0.38" cy="0.3" fx="0.38" fy="0.3" r="0.75">
          <stop offset="0" stopColor="#ffdf94" />
          <stop offset="0.45" stopColor="#e9b44c" />
          <stop offset="1" stopColor="#c28a2c" />
        </radialGradient>
      </defs>
      <circle r="98" fill={`url(#${rim})`} />
      <circle r="90" fill={`url(#${field})`} />
      {beads.map((bead) => (
        <circle key={`${bead.x}:${bead.y}`} cx={bead.x} cy={bead.y} r="1.7" fill={ENGRAVING} opacity="0.7" />
      ))}
      <circle r="74" fill="none" stroke={ENGRAVING} strokeWidth="1.2" opacity="0.7" />
      <Engraved y={-38} size={20} spaced={false}>
        {word}
      </Engraved>
      {big !== undefined && (
        <Engraved y={0} size={38}>
          {big}
        </Engraved>
      )}
      {small !== undefined && (
        <Engraved y={34} size={11}>
          {small}
        </Engraved>
      )}
    </svg>
  );
}

/** The light copy sits 0.9 lower, so the dark letters look cut into the metal. Tamil letters keep their natural spacing. */
function Engraved({ y, size, spaced = true, children }: { y: number; size: number; spaced?: boolean; children: ReactNode }) {
  const style: CSSProperties = spaced ? letters : { ...letters, letterSpacing: "0" };
  return (
    <>
      <text x="0" y={y + 0.9} textAnchor="middle" dominantBaseline="central" fontSize={size} fill={HIGHLIGHT} opacity="0.8" style={style}>
        {children}
      </text>
      <text x="0" y={y} textAnchor="middle" dominantBaseline="central" fontSize={size} fill={ENGRAVING} style={style}>
        {children}
      </text>
    </>
  );
}
