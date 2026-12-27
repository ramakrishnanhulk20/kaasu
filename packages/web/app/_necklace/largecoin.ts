import type { Group } from "three";
import type { Coin } from "./coin";
import { BIG_COIN } from "./geometry";
import { BLEND_LAG, LEAN, SPIN, TOUCH } from "./look";
import type { Mint } from "./mint";
import { approach, clamp, floatAt, smoothstep, swayAt } from "./motion";
import type { Pointer } from "./pointer";
import type { NecklaceProps, Phase } from "./types";
import { BOX_CENTRE } from "./view";
import type { Clock, View } from "./view";

const RAD = Math.PI / 180;

type Touch = NecklaceProps["touch"];

/** Where the large coin is and how it is turned. Positions are in box units with y down, angles in radians. */
export type Pose = { x: number; y: number; z: number; r: number; yaw: number; pitch: number; roll: number };

/**
 * The large coin you press to pay. At rest it floats, sways, leans toward the
 * pointer and swells under it. The story steps take it over for a flight, a
 * slow-down, a growth or a shrink, and hand it back through the methods below.
 */
export class LargeCoin {
  private readonly coin: Coin;
  private readonly view: View;
  private readonly clock: Clock;
  private readonly pointer: Pointer;
  private visible = true;
  private grow = 1;
  private yawBase = 0;
  private spin = 0;
  private spinTime = 0;
  private swayBlend = 1;
  private leanBlend = 1;
  private leanYaw = 0;
  private leanPitch = 0;
  private touchSize = 1;
  /** True while a step moves the coin, so the sway and the lean stay out of it. */
  private driven = false;
  private yawLock: number | null = null;
  private flight: Pose | null = null;

  constructor(root: Group, mint: Mint, view: View, clock: Clock, pointer: Pointer) {
    this.coin = mint.largeCoin();
    this.view = view;
    this.clock = clock;
    this.pointer = pointer;
    root.add(this.coin.group);
  }

  get shown() {
    return this.visible;
  }

  get turnSpeed() {
    return this.spin;
  }

  /** The rest pose, from the clock and the pointer. */
  restPose(): Pose {
    const sway = swayAt(this.clock.time) * this.swayBlend;
    const float = this.clock.reduced ? 0 : floatAt(this.clock.time);
    return {
      x: BIG_COIN.x,
      y: BIG_COIN.y - float,
      z: 0,
      r: BIG_COIN.r * this.grow * this.touchSize,
      yaw: this.yawBase + (this.clock.reduced ? 0 : sway) + this.leanYaw * this.leanBlend,
      pitch: this.leanPitch * this.leanBlend,
      roll: 0,
    };
  }

  /** Takes the coin out of the hands of the sway and the lean, for a flight or a slow-down. */
  takeOver() {
    this.driven = true;
    this.swayBlend = 0;
    this.leanBlend = 0;
  }

  /** Where the coin is during a flight. */
  fly(pose: Pose) {
    this.flight = pose;
  }

  /** The flight is over: the coin is gone, because it has become a small one on the chain. */
  arrived() {
    this.flight = null;
    this.visible = false;
    this.driven = false;
    this.spin = 0;
    this.yawBase = 0;
    this.grow = 1;
  }

  /** Holds the turn at this angle while the spin slows to face front. */
  turnTo(yaw: number) {
    this.yawLock = yaw;
  }

  stopTurning() {
    this.yawLock = null;
    this.yawBase = 0;
    this.spin = 0;
    this.driven = false;
  }

  /** A new coin is coming: hidden, and out of the sway's hands until it has grown. */
  prepareGrowth() {
    this.visible = false;
    this.driven = true;
  }

  /** The new coin shows for the first time. */
  appear() {
    this.visible = true;
    this.spin = 0;
    this.spinTime = 0;
    this.swayBlend = 0;
    this.leanBlend = 0;
  }

  growTo(size: number, yaw: number) {
    this.grow = size;
    this.yawBase = yaw;
  }

  finishGrowth() {
    this.grow = 1;
    this.yawBase = 0;
    this.driven = false;
  }

  shrinkTo(size: number) {
    this.grow = size;
  }

  goneAway() {
    this.visible = false;
    this.grow = 1;
    this.spin = 0;
    this.yawBase = 0;
  }

  /** The spin builds up again from the start of each phase. */
  restartSpin() {
    this.spinTime = 0;
  }

  /** Drops any flight or hold and takes the size the touch asks for, at once. */
  dropEverything(touch: Touch) {
    this.driven = false;
    this.yawLock = null;
    this.flight = null;
    this.touchSize = TOUCH[touch];
  }

  /** Makes the coin match a phase at once: on show while a payment can be made, hidden otherwise. */
  settleAs(shows: boolean, hard: boolean, paying: boolean) {
    if (!shows) {
      this.visible = false;
      this.grow = 1;
      this.spin = 0;
      this.yawBase = 0;
      return;
    }
    if (this.visible && !hard) return;
    this.visible = true;
    this.grow = 1;
    this.yawBase = 0;
    this.spin = hard && paying && !this.clock.reduced ? SPIN.speed : 0;
    this.spinTime = hard && paying ? SPIN.rampSeconds : 0;
  }

  step(seconds: number, phase: Phase, touch: Touch) {
    this.touchSize = approach(this.touchSize, TOUCH[touch], seconds, TOUCH.lag);
    const target = this.leanTarget();
    this.leanYaw = approach(this.leanYaw, target.yaw, seconds, LEAN.lag);
    this.leanPitch = approach(this.leanPitch, target.pitch, seconds, LEAN.lag);
    const free = this.visible && !this.driven;
    this.swayBlend = approach(this.swayBlend, free ? 1 : 0, seconds, BLEND_LAG);
    this.leanBlend = approach(this.leanBlend, free ? 1 : 0, seconds, BLEND_LAG);
    if (!free) return;
    if (phase === "paying") {
      this.spinTime += seconds;
      this.spin = SPIN.speed * smoothstep(this.spinTime / SPIN.rampSeconds);
    } else {
      this.spin = approach(this.spin, 0, seconds, 0.15);
    }
    this.yawBase += this.spin * seconds;
  }

  sync() {
    const pose = this.flight ?? this.restPose();
    const yaw = this.flight ? this.flight.yaw : (this.yawLock ?? pose.yaw);
    const visible = this.visible && pose.r > 0.01;
    const { group } = this.coin;
    group.visible = visible;
    if (!visible) return;
    group.position.set(pose.x - BOX_CENTRE.x, BOX_CENTRE.y - pose.y, pose.z);
    group.rotation.set(pose.pitch, yaw, pose.roll);
    group.scale.setScalar(pose.r);
  }

  private leanTarget() {
    if (this.clock.reduced || !this.pointer.seen) return { yaw: 0, pitch: 0 };
    const { view } = this;
    const centre = view.boxCentre();
    const point = this.pointer.inCanvas();
    const coinY = centre.y + (BIG_COIN.y - BOX_CENTRE.y) * view.scale;
    const nx = clamp((point.x - centre.x) / (view.width / 2), -1, 1);
    const ny = clamp((coinY - point.y) / (view.height / 2), -1, 1);
    return { yaw: nx * LEAN.sideways * RAD, pitch: -ny * LEAN.upDown * RAD };
  }
}
