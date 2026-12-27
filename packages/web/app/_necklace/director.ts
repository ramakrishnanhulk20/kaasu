import { COINS } from "./geometry";
import type { Garland } from "./garland";
import type { HomeRow } from "./homerow";
import type { LargeCoin } from "./largecoin";
import { EXTRA_COIN_PAUSE, QUEUE_SPEEDUP } from "./look";
import type { Mint } from "./mint";
import type { Lights } from "./room";
import type { Face } from "./relief";
import { exodus, flight, growIn, landing, restart, shrinkAway, slowToFront } from "./steps";
import type { Stage } from "./steps";
import { goldCount, hasBig, levelFor } from "./story";
import type { Story, Task } from "./story";
import type { NecklaceProps, Phase } from "./types";
import type { Clock } from "./view";

type Parts = { big: LargeCoin; garland: Garland; home: HomeRow; lights: Lights; mint: Mint };

type Hooks = {
  /** Something changed, so the loop should run. */
  wake: () => void;
  /** The name of the step that is playing, or "rest". */
  onAct: (name: string) => void;
};

/**
 * The story's brain. It takes each new state of the story, works out the
 * steps that lead from the last state to it, and plays them one after another.
 * A step is slowed down for a payment that arrives while an older step still plays.
 */
export class Director {
  private readonly parts: Parts;
  private readonly clock: Clock;
  private readonly hooks: Hooks;
  private readonly stage: Stage;
  /** The newest state that came in, and the state the queue is playing toward. */
  private latest: Story | null = null;
  private planned: Story | null = null;
  /** What is on show now. It changes as steps run. */
  private readonly story: Story = { phase: "idle", paid: 0, places: COINS, face: { month: 1, grams: null }, touch: "none" };
  private queue: Task[] = [];
  private batches = 0;
  private act = "";

  constructor(parts: Parts, clock: Clock, hooks: Hooks) {
    this.parts = parts;
    this.clock = clock;
    this.hooks = hooks;
    this.stage = {
      ...parts,
      setPhase: (phase) => this.setPhase(phase),
      queued: (...names) => this.queue.some((task) => names.includes(task.name)),
      newestFace: () => this.latest?.face ?? null,
    };
  }

  get phase(): Phase {
    return this.story.phase;
  }

  get touch(): NecklaceProps["touch"] {
    return this.story.touch;
  }

  /** The face the large coin should carry now. */
  faceNow(): Face {
    return this.latest?.face ?? this.story.face;
  }

  /** Remembers the newest state. It is played by `play`, once the scene is ready. */
  receive(next: Story) {
    this.latest = next;
  }

  play() {
    if (this.latest) this.apply(this.latest);
  }

  /** Advances the queue by `seconds`. */
  run(seconds: number) {
    let spare = seconds;
    for (let guard = 0; guard < 32; guard += 1) {
      const task = this.queue[0];
      if (!task) break;
      if (!task.started) {
        task.started = true;
        task.begin?.();
        if (this.act !== task.name) this.setAct(task.name);
      }
      const speed = this.queue.some((other) => other.batch > task.batch) ? QUEUE_SPEEDUP : 1;
      if (!task.tick(spare * speed)) return;
      task.end?.();
      this.queue.shift();
      spare = 0;
    }
    if (this.queue.length === 0 && this.act !== "rest") this.setAct("rest");
  }

  /** After a long absence: finish every step in the queue and still the garland. */
  settle() {
    while (this.queue.length > 0) {
      const task = this.queue[0];
      if (!task) break;
      if (!task.started) {
        task.started = true;
        task.begin?.();
      }
      task.tick(1e9);
      task.end?.();
      this.queue.shift();
    }
    this.snap();
  }

  /** Drops whatever is playing and shows the planned state at once. */
  snap() {
    if (this.planned) this.reach(this.planned, true);
  }

  /** Takes a new state of the story and plays the way from the last state to it. */
  private apply(next: Story) {
    this.story.touch = next.touch;
    if (this.planned === null || this.clock.reduced) {
      this.planned = next;
      this.reach(next, true);
      this.hooks.wake();
      return;
    }
    if (hasBig(next.phase) && !this.parts.mint.sameFace(next.face, this.planned.face)) this.parts.mint.stageFace(next.face);
    // The length of the plan does not wait for the steps ahead of it: the settings answer at once.
    if (next.places !== this.planned.places) this.parts.garland.resize(next.places);
    this.plan(this.planned, next);
    this.planned = next;
    this.hooks.wake();
  }

  private plan(prev: Story, next: Story) {
    const { stage } = this;
    const tasks: Task[] = [];
    let bigThere = hasBig(prev.phase);
    const paidUp = next.paid > prev.paid;

    if (paidUp && prev.phase === "paying") {
      const first = prev.paid + 1;
      if (bigThere) {
        tasks.push(flight(stage, first));
        bigThere = false;
      } else {
        tasks.push(landing(stage, first, 0));
      }
      for (let month = first + 1; month <= Math.min(next.paid, next.places); month += 1) tasks.push(landing(stage, month, EXTRA_COIN_PAUSE));
    }

    if (next.phase !== prev.phase) {
      if (next.phase === "idle" || next.phase === "paying") {
        if (prev.phase === "home" || (prev.phase === "full" && next.paid === 0)) {
          tasks.push(restart(stage, next.face, next.phase));
          bigThere = true;
        } else if (prev.phase === "paying" && !paidUp) {
          tasks.push(slowToFront(stage));
          tasks.push(this.phaseTask(next.phase));
        } else {
          tasks.push(this.phaseTask(next.phase));
        }
      } else if (next.phase === "home") {
        tasks.push(exodus(stage));
        bigThere = false;
      } else {
        tasks.push(shrinkAway(stage, next.phase));
        bigThere = false;
      }
    }

    if (hasBig(next.phase) && !bigThere) tasks.push(growIn(stage, next.face));
    tasks.push({ name: "reach", batch: 0, tick: () => true, begin: () => this.reach(next, false) });
    this.batches += 1;
    for (const task of tasks) task.batch = this.batches;
    this.queue.push(...tasks);
  }

  private phaseTask(phase: Phase): Task {
    return { name: "phase", batch: 0, begin: () => this.setPhase(phase), tick: () => true };
  }

  private setPhase(phase: Phase) {
    if (this.story.phase === phase) return;
    this.story.phase = phase;
    this.parts.lights.dimTo(levelFor(phase));
    this.parts.big.restartSpin();
  }

  private setAct(name: string) {
    this.act = name;
    this.hooks.onAct(name);
  }

  /** Makes the whole scene match `next` at once. `hard` also stills the garland and drops everything in flight. */
  private reach(next: Story, hard: boolean) {
    const { big, garland, home, lights, mint } = this.parts;
    if (hard) {
      this.queue = [];
      this.setAct("rest");
      big.dropEverything(next.touch);
      lights.endFlare();
    }
    this.setPhase(next.phase);
    if (hard) lights.settle();
    this.story.paid = next.paid;
    this.story.face = next.face;
    this.story.places = next.places;
    garland.match(next.places, goldCount(next), hard);

    const shows = hasBig(next.phase);
    // The price can come in, or change, while the coin is already on show.
    if (shows) mint.showFace(next.face);
    big.settleAs(shows, hard, next.phase === "paying");

    if (next.phase !== "home") {
      home.hide();
    } else if (hard || home.empty) {
      home.gather(Array.from({ length: Math.min(next.paid, next.places) }, (_, i) => i + 1), false);
    }

    if (hard) {
      lights.holdGlow(next.phase === "leaving");
      garland.still(next.phase);
    }
  }
}
