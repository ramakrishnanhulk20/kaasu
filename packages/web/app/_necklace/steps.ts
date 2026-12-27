import { COIN_R } from "./geometry";
import type { Garland } from "./garland";
import type { HomeRow } from "./homerow";
import type { LargeCoin } from "./largecoin";
import type { Lights } from "./room";
import { FLIGHT, GROW, SHRINK, SLOW } from "./look";
import type { Mint } from "./mint";
import { clamp, easeInCubic, easeInOutCubic, easeOutBack, easeOutCubic, frontAhead, lerp, turnAt } from "./motion";
import type { Face } from "./relief";
import type { Task } from "./story";
import type { Phase } from "./types";

/** What a step may touch: the parts of the scene, and three questions about the story. */
export type Stage = {
  big: LargeCoin;
  garland: Garland;
  home: HomeRow;
  lights: Lights;
  mint: Mint;
  setPhase: (phase: Phase) => void;
  /** True while a step with one of these names is waiting in the queue, or running. */
  queued: (...names: string[]) => boolean;
  /** The face of the newest update of the story, or null before the first one. */
  newestFace: () => Face | null;
};

/** A coin lands on its setting. With a pause, the next step waits that long, so two coins that arrive together land one after the other. */
export function landing(stage: Stage, month: number, pause: number): Task {
  let t = 0;
  return {
    name: "land",
    batch: 0,
    begin: () => land(stage, month),
    tick: (seconds) => {
      t += seconds;
      return t >= pause;
    },
  };
}

/** The large coin flies to the setting of a month and becomes its small coin. */
export function flight(stage: Stage, month: number): Task {
  const { big, garland } = stage;
  const setting = garland.setting(month);
  let t = 0;
  let start = big.restPose();
  let target = 0;
  let spin = 0;
  return {
    name: "flight",
    batch: 0,
    begin: () => {
      start = big.restPose();
      spin = big.turnSpeed;
      target = frontAhead(start.yaw, spin, FLIGHT.seconds);
      big.takeOver();
    },
    tick: (seconds) => {
      t += seconds;
      const p = clamp(t / FLIGHT.seconds, 0, 1);
      const e = easeInOutCubic(p);
      big.fly({
        x: lerp(start.x, setting.cx, e),
        y: lerp(start.y, setting.cy, e) - FLIGHT.lift * Math.sin(Math.PI * e),
        z: FLIGHT.depth * Math.sin(Math.PI * e) + lerp(0, setting.z, e),
        r: lerp(start.r, COIN_R, e),
        yaw: turnAt(start.yaw, spin, target, FLIGHT.seconds, p),
        pitch: start.pitch * (1 - e),
        roll: lerp(0, setting.theta, e),
      });
      return p >= 1;
    },
    end: () => {
      big.arrived();
      land(stage, month);
    },
  };
}

/** A payment is refused or ends: the spinning coin slows down and stops facing front. */
export function slowToFront(stage: Stage): Task {
  const { big } = stage;
  let t = 0;
  let from = 0;
  let spin = 0;
  let target = 0;
  return {
    name: "slow",
    batch: 0,
    begin: () => {
      from = big.restPose().yaw;
      spin = big.turnSpeed;
      target = frontAhead(from, spin, SLOW.seconds);
      big.takeOver();
    },
    tick: (seconds) => {
      t += seconds;
      const p = clamp(t / SLOW.seconds, 0, 1);
      big.turnTo(turnAt(from, spin, target, SLOW.seconds, p));
      return p >= 1;
    },
    end: () => big.stopTurning(),
  };
}

/** A new large coin grows in, turning to face front. */
export function growIn(stage: Stage, face: Face): Task {
  const { big, mint } = stage;
  let t = 0;
  let spawned = false;
  return {
    name: "grow",
    batch: 0,
    begin: () => big.prepareGrowth(),
    tick: (seconds) => {
      t += seconds;
      // The shop shutting right after a payment means no new coin comes.
      if (!spawned && stage.queued("shrink", "exodus")) return true;
      if (t < GROW.delay) return false;
      if (!spawned) {
        spawned = true;
        // A later payment already waiting means this coin shows the face it was planned with.
        const ahead = stage.newestFace();
        mint.showFace(stage.queued("flight") || ahead === null ? face : ahead);
        big.appear();
      }
      const p = clamp((t - GROW.delay) / GROW.seconds, 0, 1);
      big.growTo(easeOutBack(p, GROW.overshoot), -Math.PI * (1 - easeOutCubic(p)));
      return p >= 1;
    },
    end: () => big.finishGrowth(),
  };
}

/** The large coin shrinks away as the phase turns to `phase`. */
export function shrinkAway(stage: Stage, phase: Phase): Task {
  const { big } = stage;
  let t = 0;
  return {
    name: "shrink",
    batch: 0,
    begin: () => stage.setPhase(phase),
    tick: (seconds) => {
      if (!big.shown) return true;
      t += seconds;
      const p = clamp(t / SHRINK.seconds, 0, 1);
      big.shrinkTo(1 - easeInCubic(p));
      return p >= 1;
    },
    end: () => big.goneAway(),
  };
}

/** The gold leaves the chain and flies home, one coin after another. */
export function exodus(stage: Stage): Task {
  const { garland, home } = stage;
  let t = 0;
  return {
    name: "exodus",
    batch: 0,
    begin: () => {
      stage.setPhase("home");
      home.gather(garland.goldMonths(), true);
    },
    tick: (seconds) => {
      t += seconds;
      return home.advance(t, (month) => garland.darken(month));
    },
    end: () => home.arriveAll(),
  };
}

/** A new round after the last plan ended: a row of coins still on show shrinks away and a new large coin grows. */
export function restart(stage: Stage, face: Face, phase: Phase): Task {
  const { garland, home } = stage;
  let t = 0;
  const grow = growIn(stage, face);
  return {
    name: "restart",
    batch: 0,
    begin: () => {
      // Coins of the last round may still be gold. They all go dark as the new one begins.
      garland.darkenAll();
      stage.setPhase(phase);
      grow.begin?.();
    },
    tick: (seconds) => {
      t += seconds;
      home.shrink(t);
      const grown = grow.tick(seconds);
      return t >= SHRINK.seconds && grown;
    },
    end: () => {
      grow.end?.();
      home.hide();
    },
  };
}

function land(stage: Stage, month: number) {
  const at = stage.garland.land(month);
  stage.lights.flareAt(at.x, at.y);
}
