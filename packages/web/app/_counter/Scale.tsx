import type { CSSProperties } from "react";
import { GoldCoin } from "../_site/GoldCoin";

/** The drawing is 520 wide: a 360 long beam with a pan of 150 hanging from each end. */
const PIVOT_X = 260;
const PIVOT_Y = 40;
const HALF_BEAM = 180;
const HANG = 140;
const LEFT = PIVOT_X - HALF_BEAM;
const RIGHT = PIVOT_X + HALF_BEAM;
const RIM_Y = PIVOT_Y + HANG;
const PAN_HALF = 75;
const COIN_R = 26;
const MOST_COINS = 11;
/** How far the pans slide along the level beam when the jewellery changes hands. */
const SLIDE = 2 * HALF_BEAM;

type Props = {
  /** Months paid. One coin for each, overlapping, at most 11. */
  paid: number;
  /** The side that has not agreed hangs lower: -1 the family's, 1 the shop's, 0 level. */
  tilt: -1 | 0 | 1;
  /** The coins ride to the shop's end of the beam and the box to the family's. */
  swapped: boolean;
  /** No plan yet: both pans stand empty. */
  empty: boolean;
};

/**
 * The balance across the counter. It is only a picture: the words around it
 * say everything it shows. The beam swings about the post, and each pan turns
 * the opposite way so it always hangs straight down.
 */
export function Scale({ paid, tilt, swapped, empty }: Props) {
  const style = { "--tilt": `${tilt * 6}deg`, "--slide": `${SLIDE}px` } as CSSProperties;
  const coins = Math.min(Math.max(paid, 0), MOST_COINS);

  return (
    <svg className="ct-scale" viewBox="0 0 520 346" aria-hidden="true" focusable="false" data-swapped={swapped} style={style}>
      <path className="ct-foot" d="M180 342 Q182 322 214 318 H306 Q338 322 340 342 Z" />
      <rect className="ct-metal" x={PIVOT_X - 7} y={PIVOT_Y} width="14" height="284" rx="4" />

      <g className="ct-beam" style={about(PIVOT_X)}>
        <rect className="ct-metal" x={LEFT} y={PIVOT_Y - 6} width={2 * HALF_BEAM} height="12" rx="6" />
        <circle className="ct-metal" cx={LEFT} cy={PIVOT_Y} r="6" />
        <circle className="ct-metal" cx={RIGHT} cy={PIVOT_Y} r="6" />

        <g className="ct-slide" data-pan="left">
          <g className="ct-hang" style={about(LEFT)}>
            <Chains x={LEFT} />
            {Array.from({ length: coins }, (_, index) => {
              const step = coins <= 1 ? 0 : Math.min(26, 104 / (coins - 1));
              const x = LEFT + (index - (coins - 1) / 2) * step;
              const y = RIM_Y - COIN_R + 9 + (index % 2 === 0 ? 0 : 3);
              return (
                <g key={index} transform={`translate(${x - COIN_R} ${y - COIN_R})`}>
                  <GoldCoin r={COIN_R} big={String(index + 1)} />
                </g>
              );
            })}
            <Bowl x={LEFT} />
          </g>
        </g>

        <g className="ct-slide" data-pan="right">
          <g className="ct-hang" style={about(RIGHT)}>
            <Chains x={RIGHT} />
            {!empty && <Box x={RIGHT} />}
            <Bowl x={RIGHT} />
          </g>
        </g>
      </g>

      <circle className="ct-metal" cx={PIVOT_X} cy={PIVOT_Y} r="12" />
      <circle className="ct-dark" cx={PIVOT_X} cy={PIVOT_Y} r="4" />
    </svg>
  );
}

/** The point a group turns about, in the drawing's own units. */
function about(x: number): CSSProperties {
  return { transformOrigin: `${x}px ${PIVOT_Y}px` };
}

function Chains({ x }: { x: number }) {
  return (
    <g className="ct-chain">
      <line x1={x} y1={PIVOT_Y} x2={x - PAN_HALF + 4} y2={RIM_Y} />
      <line x1={x} y1={PIVOT_Y} x2={x + PAN_HALF - 4} y2={RIM_Y} />
    </g>
  );
}

/** The bowl is drawn after what sits in it, so the lower edge of every coin and of the box hides behind its front. */
function Bowl({ x }: { x: number }) {
  return (
    <>
      <path
        className="ct-metal"
        d={`M${x - PAN_HALF} ${RIM_Y} H${x + PAN_HALF} Q${x + PAN_HALF - 8} ${RIM_Y + 28} ${x} ${RIM_Y + 28} Q${x - PAN_HALF + 8} ${RIM_Y + 28} ${x - PAN_HALF} ${RIM_Y} Z`}
      />
      <rect className="ct-metal" x={x - PAN_HALF - 3} y={RIM_Y - 4} width={2 * PAN_HALF + 6} height="8" rx="4" />
    </>
  );
}

/** A jewellery box in the stage's metal green, with a gold clasp on the lid. */
function Box({ x }: { x: number }) {
  const left = x - 50;
  const top = RIM_Y - 52;
  return (
    <g>
      <rect className="ct-box" x={left} y={top} width="100" height="62" rx="9" />
      <rect className="ct-box-lid" x={left} y={top} width="100" height="24" rx="9" />
      <line className="ct-box-seam" x1={left + 1} y1={top + 24} x2={left + 99} y2={top + 24} />
      <rect className="ct-metal" x={x - 8} y={top + 15} width="16" height="18" rx="4" />
      <circle className="ct-dark" cx={x} cy={top + 25} r="2.4" />
    </g>
  );
}
