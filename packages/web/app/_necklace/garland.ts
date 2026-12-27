import { DynamicDrawUsage, InstancedMesh, Matrix4, Quaternion, SphereGeometry, Vector3 } from "three";
import type { Group } from "three";
import type { Coin } from "./coin";
import { COIN_R, COINS, chainAt, coinAt, slotArc, slotOfMonth } from "./geometry";
import { BEAD, BRUSH, KNOCK, LEAVING, ODD_DEPTH, PLACES, PULLING, SHIVER_LAG, SPRING, SWING } from "./look";
import type { Mint } from "./mint";
import { approach, chainRange, clamp, easeInOutCubic, lerp } from "./motion";
import type { Bounds } from "./motion";
import type { Sweep } from "./pointer";
import type { Phase } from "./types";
import { BOX_CENTRE } from "./view";
import type { Clock, View } from "./view";

/** What the other parts may read of a setting: where its coin is this frame, in box units with y down. */
export type SettingView = {
  readonly month: number;
  readonly gold: boolean;
  readonly cx: number;
  readonly cy: number;
  readonly z: number;
  /** The tilt of the coin in the picture plane. */
  readonly theta: number;
};

type Setting = {
  -readonly [K in keyof SettingView]: SettingView[K];
} & {
  index: number;
  coin: Coin;
  /** Where the chain holds this coin. */
  px: number;
  py: number;
  angle: number;
  /** Offset, speed and acceleration of the hanging point. */
  ux: number;
  uy: number;
  vx: number;
  vy: number;
  ax: number;
  ay: number;
  /** Swing of the coin about its loop. */
  swing: number;
  swingRate: number;
  /** How much of the coin shows, 0 to 1. It grows and shrinks when the plan gets longer or shorter. */
  shown: number;
  shownFrom: number;
  shownTo: number;
  /** Seconds since the change began. Below zero while the setting waits for the ones nearer the middle. */
  shownClock: number;
  /** Offset used for drawing: the spring plus the shiver. */
  dx: number;
  dy: number;
};

const GAP = slotArc(1) - slotArc(0);
const MID = (COINS - 1) / 2;
const REACH = Math.hypot(coinAt(0).x - chainAt(slotArc(0)).x, coinAt(0).y - chainAt(slotArc(0)).y);
const MAX_BEADS = 1700;
const NO_OFFSET = [0, 0] as const;
const MONTH_OF_SLOT = (() => {
  const months = new Array<number>(COINS).fill(0);
  for (let month = 1; month <= COINS; month += 1) months[slotOfMonth(month)] = month;
  return months;
})();

/**
 * The chain and the settings that hang on it. Every setting is a coin on a
 * spring: it sways, answers the pointer and shivers when the story asks. The
 * chain itself is a row of beads that follows the springs of the coins.
 */
export class Garland {
  private readonly mint: Mint;
  private readonly view: View;
  private readonly clock: Clock;
  private readonly onGold: (count: number) => void;
  private readonly settings: Setting[] = [];
  private readonly beadShape: SphereGeometry;
  private readonly beads: InstancedMesh;
  private readonly beadArc = new Float32Array(MAX_BEADS);
  private readonly beadX = new Float32Array(MAX_BEADS);
  private readonly beadY = new Float32Array(MAX_BEADS);
  private readonly beadScratch = { matrix: new Matrix4(), position: new Vector3(), rotation: new Quaternion(), size: new Vector3() };
  private beadCount = 0;
  private tail = { left: 1, right: 1 };
  private shiverPull = 0;
  private shiverLeave = 0;

  /** `onGold` is told how many coins are gold each time that changes. */
  constructor(root: Group, mint: Mint, view: View, clock: Clock, onGold: (count: number) => void) {
    this.mint = mint;
    this.view = view;
    this.clock = clock;
    this.onGold = onGold;
    for (let index = 0; index < COINS; index += 1) {
      const month = MONTH_OF_SLOT[index] ?? 1;
      const coin = mint.smallCoin(month, false);
      coin.group.scale.setScalar(COIN_R);
      root.add(coin.group);
      const pivot = chainAt(slotArc(index));
      this.settings.push({
        index,
        month,
        coin,
        px: pivot.x,
        py: pivot.y,
        angle: pivot.angle,
        z: index % 2 === 0 ? 0 : ODD_DEPTH,
        ux: 0,
        uy: 0,
        vx: 0,
        vy: 0,
        ax: 0,
        ay: 0,
        swing: 0,
        swingRate: 0,
        gold: false,
        shown: 1,
        shownFrom: 1,
        shownTo: 1,
        shownClock: 0,
        dx: 0,
        dy: 0,
        cx: 0,
        cy: 0,
        theta: 0,
      });
    }
    this.beadShape = new SphereGeometry(BEAD.radius, BEAD.widthSegments, BEAD.heightSegments);
    this.beads = new InstancedMesh(this.beadShape, mint.rimGold, MAX_BEADS);
    this.beads.instanceMatrix.setUsage(DynamicDrawUsage);
    this.beads.frustumCulled = false;
    this.beads.count = 0;
    root.add(this.beads);
  }

  /** The setting of a month. The object stays the same and its numbers follow the coin. */
  setting(month: number): SettingView {
    return this.settingOf(month);
  }

  /** The months that hold a gold coin, lowest first. */
  goldMonths() {
    return this.settings
      .filter((setting) => setting.gold)
      .map((setting) => setting.month)
      .sort((a, b) => a - b);
  }

  /** Makes a coin gold. */
  light(month: number) {
    this.setGold(this.settingOf(month), true);
  }

  /** Makes a coin dark again. */
  darken(month: number) {
    this.setGold(this.settingOf(month), false);
  }

  darkenAll() {
    for (const setting of this.settings) this.setGold(setting, false);
  }

  /** A coin lands on its setting: it turns gold and the chain takes a knock. Returns where it came down, in box units. */
  land(month: number) {
    const setting = this.settingOf(month);
    this.setGold(setting, true);
    setting.vy = KNOCK;
    return { x: setting.cx, y: setting.cy };
  }

  /** The plan got longer or shorter: settings of its months grow in and the others shrink away, from the middle outward. */
  resize(places: number) {
    this.retarget(places, false);
  }

  /**
   * Makes the garland match a plan of `places` months with `golds` of them paid.
   * `hard` skips the motion of settings coming and going.
   */
  match(places: number, golds: number, hard: boolean) {
    this.retarget(places, hard);
    for (const setting of this.settings) {
      // A setting on its way out keeps its colour until it is gone, so it does not flash dark while it shrinks.
      if (setting.month <= places) this.setGold(setting, setting.month <= golds);
      else if (hard) this.setGold(setting, false);
    }
    this.onGold(this.goldTotal());
  }

  /** Stills the springs and sets the shiver for a phase, with no motion between. */
  still(phase: Phase) {
    for (const setting of this.settings) {
      const rest = this.restFor(setting, phase);
      setting.ux = rest[0];
      setting.uy = rest[1];
      setting.vx = 0;
      setting.vy = 0;
      setting.ax = 0;
      setting.swing = 0;
      setting.swingRate = 0;
    }
    this.shiverPull = phase === "pulling" && !this.clock.reduced ? 1 : 0;
    this.shiverLeave = phase === "leaving" && !this.clock.reduced ? 1 : 0;
  }

  step(seconds: number, phase: Phase) {
    const { settings } = this;
    for (let i = 0; i < settings.length; i += 1) {
      const setting = settings[i]!;
      const left = settings[i - 1];
      const right = settings[i + 1];
      const rest = this.restFor(setting, phase);
      setting.ax =
        -SPRING.pull * (setting.ux - rest[0]) - SPRING.damping * setting.vx + SPRING.neighbour * ((left?.ux ?? 0) + (right?.ux ?? 0) - 2 * setting.ux);
      setting.ay =
        -SPRING.pull * (setting.uy - rest[1]) - SPRING.damping * setting.vy + SPRING.neighbour * ((left?.uy ?? 0) + (right?.uy ?? 0) - 2 * setting.uy);
    }
    for (const setting of settings) {
      setting.vx += setting.ax * seconds;
      setting.vy += setting.ay * seconds;
      setting.ux += setting.vx * seconds;
      setting.uy += setting.vy * seconds;
      const turn = -SWING.pull * setting.swing - SWING.damping * setting.swingRate - SWING.carry * setting.ax;
      setting.swingRate += turn * seconds;
      setting.swing += setting.swingRate * seconds;
    }
    this.shiverPull = approach(this.shiverPull, phase === "pulling" ? 1 : 0, seconds, SHIVER_LAG);
    this.shiverLeave = approach(this.shiverLeave, phase === "leaving" ? 1 : 0, seconds, SHIVER_LAG);
    this.moveSettingsIn(seconds);
  }

  /** The pointer brushes the coins it passes. Applied once a frame, from how far the pointer moved. */
  brush(sweep: Sweep) {
    for (const setting of this.settings) {
      const d = Math.hypot(sweep.x - setting.cx, sweep.y - setting.cy);
      if (d >= BRUSH.reach) continue;
      const weight = BRUSH.gain * (1 - d / BRUSH.reach);
      setting.vx += sweep.vx * weight;
      setting.vy += sweep.vy * weight;
      const speed = Math.hypot(setting.vx, setting.vy);
      if (speed > BRUSH.top) {
        setting.vx *= BRUSH.top / speed;
        setting.vy *= BRUSH.top / speed;
      }
    }
  }

  /** Lays the beads along as much chain as the canvas shows. Called whenever the canvas is resized. */
  layout(bounds: Bounds) {
    const reach = chainRange(bounds, this.view.compact);
    this.tail = { left: Math.max(1, reach.left - slotArc(COINS - 1)), right: Math.max(1, reach.right - slotArc(COINS - 1)) };
    const first = -Math.floor(reach.left / BEAD.every);
    const last = Math.floor(reach.right / BEAD.every);
    let count = 0;
    for (let k = first; k <= last && count < MAX_BEADS; k += 1) {
      const arc = k * BEAD.every;
      const at = chainAt(arc);
      this.beadArc[count] = arc;
      this.beadX[count] = at.x;
      this.beadY[count] = at.y;
      count += 1;
    }
    this.beadCount = count;
    this.beads.count = count;
  }

  /** Moves every coin and bead to where the springs say they are. */
  sync() {
    this.syncSettings();
    this.syncBeads();
  }

  dispose() {
    this.beadShape.dispose();
    this.beads.dispose();
  }

  private settingOf(month: number) {
    const found = this.settings[slotOfMonth(month)];
    return found ?? this.settings[0]!;
  }

  private retarget(places: number, hard: boolean) {
    let rank = 0;
    for (const setting of [...this.settings].sort((a, b) => a.month - b.month)) {
      const target = setting.month <= places ? 1 : 0;
      if (hard) {
        setting.shown = target;
        setting.shownFrom = target;
        setting.shownTo = target;
      } else if (setting.shownTo !== target) {
        setting.shownFrom = setting.shown;
        setting.shownTo = target;
        setting.shownClock = -rank * PLACES.every;
        rank += 1;
      }
    }
  }

  private goldTotal() {
    return this.settings.filter((setting) => setting.gold).length;
  }

  private setGold(setting: Setting, gold: boolean) {
    if (setting.gold === gold) return;
    setting.gold = gold;
    this.mint.dress(setting.coin, setting.month, gold);
    this.onGold(this.goldTotal());
  }

  private restFor(setting: Setting, phase: Phase): readonly [number, number] {
    if (phase === "pulling") return setting.gold ? PULLING.gold : PULLING.rest;
    return NO_OFFSET;
  }

  private moveSettingsIn(seconds: number) {
    for (const setting of this.settings) {
      if (setting.shown === setting.shownTo) continue;
      setting.shownClock += seconds;
      const progress = clamp(setting.shownClock / PLACES.seconds, 0, 1);
      setting.shown = progress >= 1 ? setting.shownTo : lerp(setting.shownFrom, setting.shownTo, easeInOutCubic(progress));
      if (progress >= 1 && setting.shownTo === 0) this.setGold(setting, false);
    }
  }

  private syncSettings() {
    const t = this.clock.time;
    const reduced = this.clock.reduced;
    for (const setting of this.settings) {
      const wave = Math.sin(2 * Math.PI * (PULLING.hertz * t + setting.index * 0.37));
      const waveLeave = Math.sin(2 * Math.PI * (LEAVING.hertz * t + setting.index * 0.29));
      const pull = reduced ? 0 : this.shiverPull * PULLING.shiver * wave;
      const leave = reduced || !setting.gold ? 0 : this.shiverLeave * LEAVING.shiver * waveLeave;
      setting.dx = setting.ux + pull * 0.4 + leave * 0.4;
      setting.dy = setting.uy + pull + leave;
      setting.theta = setting.angle + setting.swing;
      setting.cx = setting.px + setting.dx + Math.sin(setting.theta) * REACH;
      setting.cy = setting.py + setting.dy + Math.cos(setting.theta) * REACH;
      const { group } = setting.coin;
      group.visible = setting.shown > 0.001;
      if (!group.visible) continue;
      if (setting.shown >= 1) {
        group.position.set(setting.cx - BOX_CENTRE.x, BOX_CENTRE.y - setting.cy, setting.z);
      } else {
        // A coming or going setting grows out of the chain, so it is scaled about its hanging point.
        const hangX = setting.px + setting.dx;
        const hangY = setting.py + setting.dy;
        group.position.set(
          hangX + (setting.cx - hangX) * setting.shown - BOX_CENTRE.x,
          BOX_CENTRE.y - (hangY + (setting.cy - hangY) * setting.shown),
          setting.z,
        );
      }
      group.scale.setScalar(COIN_R * setting.shown);
      group.rotation.z = setting.theta;
    }
  }

  private syncBeads() {
    const first = this.settings[0];
    const last = this.settings[COINS - 1];
    if (!first || !last) return;
    const compact = this.view.compact;
    const { matrix, position, rotation, size } = this.beadScratch;
    for (let k = 0; k < this.beadCount; k += 1) {
      const arc = this.beadArc[k] ?? 0;
      const f = arc / GAP + MID;
      let dx: number;
      let dy: number;
      let z: number;
      let shrink = 1;
      if (f <= 0) {
        const fall = clamp((slotArc(0) - arc) / this.tail.left, 0, 1);
        dx = first.dx * (1 - fall);
        dy = first.dy * (1 - fall);
        z = first.z * (1 - fall);
        if (compact) shrink = 1 - fall;
      } else if (f >= COINS - 1) {
        const fall = clamp((arc - slotArc(COINS - 1)) / this.tail.right, 0, 1);
        dx = last.dx * (1 - fall);
        dy = last.dy * (1 - fall);
        z = last.z * (1 - fall);
        if (compact) shrink = 1 - fall;
      } else {
        const i = Math.floor(f);
        const a = this.settings[i]!;
        const b = this.settings[i + 1]!;
        const s = f - i;
        dx = lerp(a.dx, b.dx, s);
        dy = lerp(a.dy, b.dy, s);
        z = lerp(a.z, b.z, s);
      }
      position.set((this.beadX[k] ?? 0) + dx - BOX_CENTRE.x, BOX_CENTRE.y - ((this.beadY[k] ?? 0) + dy), z);
      size.setScalar(Math.max(shrink, 0.0001));
      matrix.compose(position, rotation, size);
      this.beads.setMatrixAt(k, matrix);
    }
    this.beads.instanceMatrix.needsUpdate = true;
  }
}
