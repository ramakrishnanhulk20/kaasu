import { Color } from "three";
import type { MeshStandardMaterial, WebGLRenderer } from "three";
import { buildCoinShapes, dressCoin, goldFaceMaterial, goldRimMaterial, makeCoin, setEngraving, settingMaterial, unpaidMaterial } from "./coin";
import type { Coin, CoinShapes } from "./coin";
import { COINS } from "./geometry";
import { ENGRAVE_SLICE_MS, UNPAID_FALLBACK } from "./look";
import { Press } from "./press";
import { SPOKES, bigRelief, smallRelief, waitForInk } from "./relief";
import type { Face, Ink, Relief } from "./relief";

/**
 * Everything the coins are made of: their shapes, the gold and the dark metal,
 * and the engraving on each face. The typeface and the stage colour are read
 * once, when the mint is made.
 */
export class Mint {
  /** The gold of a rim. The beads of the chain are made of it too. */
  readonly rimGold: MeshStandardMaterial;

  private readonly canvas: HTMLCanvasElement;
  private readonly shapes: CoinShapes;
  private readonly press: Press;
  private readonly darkRim: MeshStandardMaterial;
  private readonly goldBackSmall: MeshStandardMaterial;
  private readonly darkBackSmall: MeshStandardMaterial;
  /** The faces of the small coins, indexed by month minus one. */
  private readonly goldFront: MeshStandardMaterial[] = [];
  private readonly darkFront: MeshStandardMaterial[] = [];
  private readonly smallSets: Relief[] = [];
  private readonly smallBack: Relief;
  private readonly bigSets: [Relief, Relief];
  private readonly bigBackSet: Relief;
  private readonly bigFront: MeshStandardMaterial;
  private readonly bigBack: MeshStandardMaterial;
  /** Which of the two large faces is on the coin. The other one is where the next figure is drawn ahead of time. */
  private shown = 0;
  private ink: Ink = { family: "sans-serif", weight: "700" };
  private readonly metal = new Color(UNPAID_FALLBACK);

  constructor(renderer: WebGLRenderer, canvas: HTMLCanvasElement, stage: HTMLElement | null) {
    this.canvas = canvas;
    const anisotropy = renderer.capabilities.getMaxAnisotropy();
    this.press = new Press(renderer, SPOKES);
    this.readLook(stage);

    this.shapes = buildCoinShapes();
    this.rimGold = goldRimMaterial();
    this.darkRim = settingMaterial();
    this.smallBack = smallRelief(this.press, anisotropy);
    this.goldBackSmall = goldFaceMaterial(this.smallBack);
    this.darkBackSmall = unpaidMaterial(this.metal, this.smallBack.normal);
    for (let month = 1; month <= COINS; month += 1) {
      const set = smallRelief(this.press, anisotropy);
      this.smallSets.push(set);
      this.goldFront.push(goldFaceMaterial(set));
      this.darkFront.push(unpaidMaterial(this.metal, set.normal));
    }
    this.bigSets = [bigRelief(this.press, anisotropy), bigRelief(this.press, anisotropy)];
    this.bigBackSet = bigRelief(this.press, anisotropy);
    this.bigFront = goldFaceMaterial(this.bigSets[0]);
    this.bigBack = goldFaceMaterial(this.bigBackSet);
  }

  /** A small coin for a month, gold when that month is paid and dark while its setting waits. */
  smallCoin(month: number, gold: boolean): Coin {
    return makeCoin(this.shapes, this.smallMaterials(month, gold));
  }

  /** Switches a small coin between gold and dark. */
  dress(coin: Coin, month: number, gold: boolean) {
    dressCoin(coin, this.smallMaterials(month, gold));
  }

  largeCoin(): Coin {
    return makeCoin(this.shapes, { rim: this.rimGold, front: this.bigFront, back: this.bigBack, loop: null });
  }

  /** Lights the gold from inside. Only the small coins and the rims glow, never the large face. */
  setGlow(strength: number) {
    this.rimGold.emissiveIntensity = strength;
    this.goldBackSmall.emissiveIntensity = strength;
    for (const material of this.goldFront) material.emissiveIntensity = strength;
  }

  /** Resolves once the display typeface is in, or after two seconds. */
  waitForInk() {
    return waitForInk(this.ink);
  }

  /** Builds the shaders the engraving needs, so the first drawing does not stall the page. */
  compile() {
    return this.press.compile();
  }

  sameFace(a: Face, b: Face) {
    return this.faceKey(a) === this.faceKey(b);
  }

  /** Puts a face on the large coin. A face already drawn on the spare set is swapped in without drawing. */
  showFace(face: Face) {
    const key = this.faceKey(face);
    if (this.bigSets[this.shown]?.key === key) return;
    const other = 1 - this.shown;
    if (this.bigSets[other]?.key !== key) this.drawBig(other, face);
    this.shown = other;
    const set = this.bigSets[this.shown];
    if (set) setEngraving(this.bigFront, set);
  }

  /** Draws a coming face on the set that is not on show, so no drawing happens at the moment it is needed. */
  stageFace(face: Face) {
    const key = this.faceKey(face);
    if (this.bigSets.some((set) => set.key === key)) return;
    this.drawBig(1 - this.shown, face);
  }

  /**
   * Engraves every face, in small slices with the page free in between.
   * `faceNow` is asked when its turn comes, so the large coin gets the newest figure.
   */
  async engraveAll(faceNow: () => Face, breathe: () => Promise<void>, stopped: () => boolean) {
    this.darkBackSmall.color.copy(this.metal);
    for (const material of this.darkFront) material.color.copy(this.metal);
    for (const set of this.bigSets) set.key = "";
    const jobs: (() => void)[] = [
      () => this.bigBackSet.back(),
      () => this.showFace(faceNow()),
      () => this.smallBack.small(this.ink, 0),
    ];
    this.smallSets.forEach((set, index) => jobs.push(() => set.small(this.ink, index + 1)));
    let started = performance.now();
    for (const job of jobs) {
      if (stopped()) return;
      job();
      if (performance.now() - started > ENGRAVE_SLICE_MS) {
        await breathe();
        if (stopped()) return;
        started = performance.now();
      }
    }
  }

  dispose() {
    for (const item of [
      this.shapes.rim,
      this.shapes.front,
      this.shapes.back,
      this.shapes.loop,
      this.rimGold,
      this.darkRim,
      this.goldBackSmall,
      this.darkBackSmall,
      this.bigFront,
      this.bigBack,
      ...this.goldFront,
      ...this.darkFront,
      this.smallBack,
      this.bigBackSet,
      ...this.smallSets,
      ...this.bigSets,
      this.press,
    ]) {
      item.dispose();
    }
  }

  private smallMaterials(month: number, gold: boolean) {
    const rim = gold ? this.rimGold : this.darkRim;
    const fronts = gold ? this.goldFront : this.darkFront;
    return {
      rim,
      front: fronts[month - 1] ?? rim,
      back: gold ? this.goldBackSmall : this.darkBackSmall,
      loop: rim,
    };
  }

  private readLook(stage: HTMLElement | null) {
    const style = getComputedStyle(this.canvas);
    this.ink = { family: style.fontFamily || "sans-serif", weight: style.fontWeight || "700" };
    const wanted = (stage ? getComputedStyle(stage).getPropertyValue("--stage-metal").trim() : "") || UNPAID_FALLBACK;
    const probe = new Color();
    try {
      probe.set(wanted);
      this.metal.copy(probe);
    } catch {
      this.metal.set(UNPAID_FALLBACK);
    }
  }

  private faceKey(face: Face) {
    return `${face.month}|${face.grams ?? ""}|${this.ink.family}|${this.ink.weight}`;
  }

  private drawBig(index: number, face: Face) {
    const set = this.bigSets[index];
    if (!set) return;
    const began = performance.now();
    set.front(this.ink, face);
    set.key = this.faceKey(face);
    this.canvas.dataset.engraved = (performance.now() - began).toFixed(1);
  }
}
