import { LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace, UnsignedByteType, WebGLRenderTarget } from "three";
import type { Texture } from "three";
import { kolam } from "../_site/kolam";
import type { Development, Press } from "./press";

export type Ink = { family: string; weight: string };
export type Face = { month: number; grams: string | null };

type Pen = CanvasRenderingContext2D;

const BIG = 1024;
const SMALL = 512;
/** How steeply the engraving tilts the light, per size. The small coins are softer because the 1 px blur is a larger share of them. */
const STRENGTH = { [BIG]: 3.2, [SMALL]: 2.6 } as Record<number, number>;
/** Width of the dark outline just outside the raised parts, as a share of the picture. */
const HALO_WIDTH = 0.009;

const WORD = "காசு";

// Colours of the engraving, as sRGB bytes: the field, the raised parts, and the dark edge just outside them.
const GOLD_FIELD = [0xe0, 0xb4, 0x5a] as const;
const GOLD_RAISED = [0xff, 0xec, 0xb8] as const;
const GOLD_HALO = [0x5c, 0x3d, 0x0e] as const;
const ROUGH_FIELD = 0.34;
const ROUGH_RAISED = 0.32;
/**
 * Struck coins carry fine lines from the centre outward, and light runs round
 * them like spokes as the coin turns. How far those lines tilt the light.
 */
const LUSTRE = 0.075;
export const SPOKES = lustre(1440);

/**
 * One engraved face as three pictures that line up: the colour, the normal map
 * that bends the light and the roughness. They are drawn from one height picture.
 */
export class Relief {
  readonly size: number;
  /** The three maps are the outputs of one render target, so they line up and share a size. */
  private readonly target: WebGLRenderTarget;
  private readonly press: Press;
  /** What was drawn last, so the same face is never drawn twice. */
  key = "";

  constructor(press: Press, size: number, anisotropy: number) {
    this.press = press;
    this.size = size;
    this.target = new WebGLRenderTarget(size, size, {
      count: 3,
      type: UnsignedByteType,
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      anisotropy,
    });
    // The colour map is stored as sRGB, the others as plain numbers.
    this.target.textures[0]!.colorSpace = SRGBColorSpace;
  }

  get colour(): Texture {
    return this.target.textures[0]!;
  }

  get normal(): Texture {
    return this.target.textures[1]!;
  }

  get rough(): Texture {
    return this.target.textures[2]!;
  }

  textures() {
    return this.target.textures;
  }

  dispose() {
    this.target.dispose();
  }

  /** Draws the front of the large coin. */
  front(ink: Ink, face: Face) {
    this.paint((pen, r) => {
      rimDecoration(pen, r);
      if (face.grams === null) {
        engrave(pen, ink, WORD, 0.05, 0.56, r, {});
      } else {
        engrave(pen, ink, WORD, -0.47, 0.27, r, {});
        engrave(pen, ink, face.grams, 0.04, 0.5, r, { fit: 1.45 });
        engrave(pen, ink, "GRAMS", 0.4, 0.15, r, { spacing: 0.06 });
      }
      engrave(pen, ink, `MONTH ${face.month}`, 0.625, 0.13, r, { spacing: 0.05 });
    });
  }

  /** Draws the back of the large coin, the kolam. */
  back() {
    this.paint((pen, r) => {
      rimDecoration(pen, r);
      const { path, dots, reach } = kolam(5);
      const scale = (0.72 * r) / reach;
      pen.save();
      pen.scale(scale, scale);
      pen.lineWidth = (0.022 * r) / scale;
      pen.lineCap = "round";
      pen.lineJoin = "round";
      pen.strokeStyle = "#fff";
      pen.stroke(new Path2D(path));
      pen.fillStyle = "#fff";
      for (const [x, y] of dots) {
        pen.beginPath();
        pen.arc(x, y, (0.03 * r) / scale, 0, Math.PI * 2);
        pen.fill();
      }
      pen.restore();
    });
  }

  /** Draws a small coin. A month of 0 leaves the ring only, for the back. */
  small(ink: Ink, month: number) {
    this.paint((pen, r) => {
      pen.strokeStyle = "#fff";
      pen.lineWidth = 0.05 * r;
      pen.beginPath();
      pen.arc(0, 0, 0.84 * r, 0, Math.PI * 2);
      pen.stroke();
      if (month > 0) engrave(pen, ink, String(month), 0, 0.95, r, { fit: 1.3 });
    });
  }

  private paint(draw: (pen: Pen, radius: number) => void) {
    const pen = this.press.pen(this.size);
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.fillStyle = "#808080";
    pen.fillRect(0, 0, this.size, this.size);
    pen.translate(this.size / 2, this.size / 2);
    draw(pen, this.size / 2);
    this.press.engrave(this.size, this.target, {
      strength: STRENGTH[this.size] ?? 2,
      haloRadius: Math.max(2, Math.round(HALO_WIDTH * this.size)),
      lustre: LUSTRE,
      field: GOLD_FIELD,
      raised: GOLD_RAISED,
      halo: GOLD_HALO,
      roughField: ROUGH_FIELD,
      roughRaised: ROUGH_RAISED,
    } satisfies Development);
  }
}

export function bigRelief(press: Press, anisotropy: number) {
  return new Relief(press, BIG, anisotropy);
}

export function smallRelief(press: Press, anisotropy: number) {
  return new Relief(press, SMALL, anisotropy);
}

/**
 * Waits for the display typeface, at most two seconds, so the first drawing
 * uses it. After that it draws with whatever there is.
 */
export async function waitForInk(ink: Ink) {
  if (typeof document === "undefined" || !document.fonts) return;
  const load = document.fonts.load(`${ink.weight} 64px ${ink.family}`, `${WORD}0`).catch(() => []);
  await Promise.race([load, new Promise((done) => setTimeout(done, 2000))]);
}

function rimDecoration(pen: Pen, r: number) {
  pen.fillStyle = "#fff";
  for (let i = 0; i < 72; i += 1) {
    const turn = (i / 72) * Math.PI * 2;
    pen.beginPath();
    pen.arc(Math.cos(turn) * 0.915 * r, Math.sin(turn) * 0.915 * r, 0.02 * r, 0, Math.PI * 2);
    pen.fill();
  }
  pen.strokeStyle = "#fff";
  pen.lineWidth = 0.014 * r;
  pen.beginPath();
  pen.arc(0, 0, 0.845 * r, 0, Math.PI * 2);
  pen.stroke();
}

type Engraving = { spacing?: number; fit?: number };

/**
 * Writes text centred on `y`, measured by the ink and not the line box. All
 * sizes are shares of the disc radius `r`. Text wider than `fit` is narrowed.
 */
function engrave(pen: Pen, ink: Ink, text: string, y: number, size: number, r: number, options: Engraving) {
  const px = size * r;
  pen.font = `${ink.weight} ${px}px ${ink.family}`;
  pen.textAlign = "center";
  pen.textBaseline = "alphabetic";
  pen.fillStyle = "#fff";
  const spacing = (options.spacing ?? 0) * px;
  const native = typeof pen.letterSpacing === "string";
  if (native) pen.letterSpacing = `${spacing}px`;
  const measure = pen.measureText(text);
  const up = measure.actualBoundingBoxAscent;
  const down = measure.actualBoundingBoxDescent;
  const squeeze = options.fit !== undefined && measure.width > options.fit * r ? (options.fit * r) / measure.width : 1;
  pen.save();
  pen.translate(0, y * r + (up - down) / 2);
  pen.scale(squeeze, 1);
  if (native || spacing === 0) {
    // The trailing gap that letter spacing adds would push the text off centre.
    pen.fillText(text, spacing / 2, 0);
  } else {
    const letters = [...text];
    const widths = letters.map((letter) => pen.measureText(letter).width + spacing);
    let x = -widths.reduce((sum, width) => sum + width, 0) / 2 + spacing / 2;
    pen.textAlign = "left";
    letters.forEach((letter, index) => {
      pen.fillText(letter, x, 0);
      x += widths[index] ?? 0;
    });
  }
  pen.restore();
  if (native) pen.letterSpacing = "0px";
}

/** Uneven spokes, the same on every visit: a few broad ones with finer ones among them. */
function lustre(count: number): Float32Array {
  const spokes = new Float32Array(count);
  let seed = 11;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
  for (const [step, share] of [[24, 0.45], [8, 0.35], [2, 0.2]] as const) {
    const knots = Array.from({ length: count / step }, next);
    for (let i = 0; i < count; i += 1) {
      const at = i / step;
      const from = knots[Math.floor(at)] ?? 0;
      const to = knots[(Math.floor(at) + 1) % knots.length] ?? 0;
      spokes[i] = (spokes[i] ?? 0) + (from + (to - from) * (at % 1)) * share;
    }
  }
  return spokes;
}
