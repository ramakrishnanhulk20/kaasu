import type { Group } from "three";
import type { Coin } from "./coin";
import { COIN_R } from "./geometry";
import type { Garland } from "./garland";
import { HOME, SHRINK } from "./look";
import type { Mint } from "./mint";
import { clamp, easeInCubic, easeInOutCubic, lerp, swayAt } from "./motion";
import { BOX_CENTRE } from "./view";
import type { Clock } from "./view";

type Traveller = {
  coin: Coin;
  month: number;
  /** Where the coin starts its journey, in box units. */
  from: { x: number; y: number; z: number; r: number; roll: number };
  progress: number;
  index: number;
  count: number;
};

/**
 * The row of gold coins that stands where the large coin was once the gold is
 * home. Each coin flies there from its setting on the chain, one after another.
 */
export class HomeRow {
  private readonly root: Group;
  private readonly mint: Mint;
  private readonly garland: Garland;
  private readonly clock: Clock;
  private readonly travellers: Traveller[] = [];
  private scale = 1;
  private shown = false;

  constructor(root: Group, mint: Mint, garland: Garland, clock: Clock) {
    this.root = root;
    this.mint = mint;
    this.garland = garland;
    this.clock = clock;
  }

  get empty() {
    return this.travellers.length === 0;
  }

  /** Makes a coin for each month of the row. With `fly`, they start from their settings on the chain, otherwise they are already home. */
  gather(months: readonly number[], fly: boolean) {
    for (const traveller of this.travellers) traveller.coin.group.visible = false;
    months.forEach((month, index) => {
      let traveller = this.travellers[index];
      if (!traveller) {
        const coin = this.mint.smallCoin(month, true);
        coin.group.visible = false;
        this.root.add(coin.group);
        traveller = { coin, month, from: { x: 0, y: 0, z: 0, r: COIN_R, roll: 0 }, progress: 0, index, count: months.length };
        this.travellers[index] = traveller;
      }
      traveller.month = month;
      traveller.index = index;
      traveller.count = months.length;
      this.mint.dress(traveller.coin, month, true);
      const setting = this.garland.setting(month);
      traveller.from = { x: setting.cx, y: setting.cy, z: setting.z, r: COIN_R, roll: setting.theta };
      traveller.progress = fly ? 0 : 1;
    });
    this.travellers.length = months.length;
    this.shown = true;
    this.scale = 1;
  }

  /** Moves the flight along to `seconds` since it began. `left` hears of each coin the moment it leaves its setting. Returns true once all are home. */
  advance(seconds: number, left: (month: number) => void) {
    let done = true;
    for (const traveller of this.travellers) {
      traveller.progress = clamp((seconds - traveller.index * HOME.every) / HOME.seconds, 0, 1);
      if (traveller.progress > 0) left(traveller.month);
      if (traveller.progress < 1) done = false;
    }
    return done;
  }

  /** Puts every coin at its place in the row. */
  arriveAll() {
    for (const traveller of this.travellers) traveller.progress = 1;
  }

  /** The row shrinks away as a new round begins. */
  shrink(seconds: number) {
    this.scale = 1 - easeInCubic(seconds / SHRINK.seconds);
  }

  hide() {
    this.shown = false;
    this.scale = 1;
    for (const traveller of this.travellers) traveller.coin.group.visible = false;
  }

  sync() {
    const { time, reduced } = this.clock;
    for (const traveller of this.travellers) {
      const { group } = traveller.coin;
      if (!this.shown || traveller.progress <= 0 || this.scale <= 0.001) {
        group.visible = false;
        continue;
      }
      group.visible = true;
      const e = easeInOutCubic(traveller.progress);
      const centre = (traveller.count - 1) / 2;
      const away = Math.abs(traveller.index - centre) / Math.max(centre, 1);
      const x = BOX_CENTRE.x + (traveller.index - centre) * HOME.spacing;
      const bob = reduced ? 0 : Math.sin((2 * Math.PI * time) / HOME.floatSeconds + traveller.index * 1.1) * HOME.floatHeight * e;
      const y = HOME.y - bob;
      const z = HOME.nearest * (1 - away);
      const r = lerp(traveller.from.r, HOME.radius, e) * this.scale;
      group.position.set(
        lerp(traveller.from.x, x, e) - BOX_CENTRE.x,
        BOX_CENTRE.y - (lerp(traveller.from.y, y, e) - HOME.lift * Math.sin(Math.PI * e)),
        lerp(traveller.from.z, z, e),
      );
      group.rotation.set(0, reduced ? 0 : swayAt(time + traveller.index) * 0.6 * e, lerp(traveller.from.roll, 0, e));
      group.scale.setScalar(r);
    }
  }
}
