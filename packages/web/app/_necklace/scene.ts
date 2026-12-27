import { Group, NeutralToneMapping, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import type { WebGLRenderTarget } from "three";
import { Director } from "./director";
import { Garland } from "./garland";
import { BOX, COINS } from "./geometry";
import { HomeRow } from "./homerow";
import { LargeCoin } from "./largecoin";
import { COMPACT_BELOW, EXPOSURE, MAX_CATCH_UP, SETTLE_GAP, SIM_STEP } from "./look";
import { Mint } from "./mint";
import { boundsInBox } from "./motion";
import { Pointer } from "./pointer";
import { Lights, buildRoomMap } from "./room";
import type { Story } from "./story";
import type { NecklaceProps } from "./types";
import { View } from "./view";

/** What each finished scene left on the graphics card after dispose. The bench reads it to prove nothing is kept. */
export const leftovers: { geometries: number; textures: number }[] = [];

export type SceneOptions = {
  /** Called once the first 3D frame has been drawn. */
  onFirstFrame: () => void;
  /** Called if the graphics context is lost. The scene stops for good. */
  onLost: () => void;
};

const RAD = Math.PI / 180;

/**
 * The 3D necklace. It owns the renderer, the camera and the loop, and hands
 * each piece of the picture to the part that knows it: the mint makes the
 * coins, the garland hangs them, the large coin and the home row are the two
 * ways a coin is shown big, the lights light them, and the director plays the story.
 */
export class NecklaceScene {
  private readonly canvas: HTMLCanvasElement;
  private readonly stage: NecklaceProps["stage"];
  private readonly box: NecklaceProps["box"];
  private readonly options: SceneOptions;

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(24, 1, 10, 8000);
  private readonly root = new Group();
  private environment: WebGLRenderTarget | null = null;
  private sized = "";

  private readonly view = new View();
  private readonly clock = { time: 0, reduced: false };
  private readonly pointer = new Pointer(this.view);
  private readonly mint: Mint;
  private readonly lights: Lights;
  private readonly garland: Garland;
  private readonly big: LargeCoin;
  private readonly home: HomeRow;
  private readonly director: Director;

  private ready = false;
  private disposed = false;
  private lost = false;
  private onscreen = true;
  private raf = 0;
  private soon = 0;
  private last = 0;
  private accumulated = 0;
  private framed = false;
  private readonly watchers: ResizeObserver;
  private readonly sight: IntersectionObserver;
  private readonly motionQuery: MediaQueryList;

  constructor(canvas: HTMLCanvasElement, stage: NecklaceProps["stage"], box: NecklaceProps["box"], options: SceneOptions) {
    this.canvas = canvas;
    this.stage = stage;
    this.box = box;
    this.options = options;

    // The context is made here so a missing WebGL2 is a plain error to catch, not a console error from the renderer.
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, stencil: false, premultipliedAlpha: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 is not available");
    this.renderer = new WebGLRenderer({ canvas, context: gl, antialias: true, alpha: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.toneMappingExposure = EXPOSURE;

    this.mint = new Mint(this.renderer, canvas, stage.current);
    this.lights = new Lights(this.scene, this.view, this.clock, this.pointer);
    this.scene.add(this.root);
    this.garland = new Garland(this.root, this.mint, this.view, this.clock, (count) => {
      canvas.dataset.gold = String(count);
    });
    this.big = new LargeCoin(this.root, this.mint, this.view, this.clock, this.pointer);
    this.home = new HomeRow(this.root, this.mint, this.garland, this.clock);
    this.director = new Director(
      { big: this.big, garland: this.garland, home: this.home, lights: this.lights, mint: this.mint },
      this.clock,
      { wake: () => this.wake(), onAct: (name) => (canvas.dataset.act = name) },
    );

    this.motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.clock.reduced = this.motionQuery.matches;
    this.motionQuery.addEventListener("change", this.onMotionChange);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    this.pointer.listen();
    document.addEventListener("visibilitychange", this.onVisibility);
    this.sight = new IntersectionObserver((entries) => {
      this.onscreen = entries.some((entry) => entry.isIntersecting);
      this.wake();
    });
    this.sight.observe(canvas);
    this.watchers = new ResizeObserver(this.measure);
    this.watchers.observe(canvas);
    if (stage.current) this.watchers.observe(stage.current);
    // The observer reports the first size in a task of its own, so the sizing is not part of this one.
    if (box.current) this.watchers.observe(box.current);

    this.start().catch((error: unknown) => {
      if (this.disposed) return;
      console.error("The 3D necklace stopped while starting.", error);
      this.options.onLost();
    });
  }

  /** Tells the scene what the story looks like now. Animates from the last state to this one. */
  update(props: NecklaceProps) {
    if (this.disposed) return;
    const places = Math.max(0, Math.min(COINS, Math.round(props.places ?? COINS)));
    const story: Story = { phase: props.phase, paid: props.paid, places, face: { ...props.face }, touch: props.touch };
    this.director.receive(story);
    if (this.ready) this.director.play();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.soon) cancelAnimationFrame(this.soon);
    this.watchers.disconnect();
    this.sight.disconnect();
    this.motionQuery.removeEventListener("change", this.onMotionChange);
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.pointer.stop();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.mint.dispose();
    this.garland.dispose();
    this.environment?.dispose();
    leftovers.push({ ...this.renderer.info.memory });
    this.renderer.dispose();
    delete this.canvas.dataset.act;
    delete this.canvas.dataset.gold;
  }

  private async start() {
    const ink = this.mint.waitForInk();
    // The room map is the heaviest single piece of shader work, so it gets tasks of its own.
    await this.breathe();
    if (this.disposed) return;
    const environment = await buildRoomMap(this.renderer, this.breathe);
    if (this.disposed) {
      environment.dispose();
      return;
    }
    this.environment = environment;
    this.scene.environment = environment.texture;
    // Shaders build beside the font loading. Nothing waits for them until the first frame.
    const pressReady = this.mint.compile();
    const sceneReady = this.renderer.compileAsync(this.scene, this.camera);
    await Promise.all([ink, pressReady]);
    if (this.disposed) return;
    await this.mint.engraveAll(() => this.director.faceNow(), this.breathe, () => this.disposed);
    await sceneReady;
    if (this.disposed) return;
    this.ready = true;
    this.director.play();
  }

  /** Lets the page paint and answer between two pieces of work, so a long run of them is never one long task. */
  private breathe = () => new Promise<void>((done) => setTimeout(done, 0));

  private measure = () => {
    if (this.disposed) return;
    const boxEl = this.box.current;
    const c = this.canvas.getBoundingClientRect();
    if (!boxEl || c.width === 0 || c.height === 0) return;
    const b = boxEl.getBoundingClientRect();
    if (b.width === 0) return;
    const { view } = this;
    view.width = c.width;
    view.height = c.height;
    view.scale = b.width / BOX.width;
    view.compact = b.width < COMPACT_BELOW;
    view.originX = c.left + window.scrollX;
    view.originY = c.top + window.scrollY;
    view.shiftX = b.left + b.width / 2 - (c.left + c.width / 2);
    view.shiftY = c.top + c.height / 2 - (b.top + b.height / 2);

    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const sized = `${c.width}x${c.height}@${ratio}`;
    // Setting the size again, even to the same value, clears the canvas and costs a reallocation.
    if (sized !== this.sized) {
      this.sized = sized;
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(c.width, c.height, false);
    }
    this.camera.aspect = c.width / c.height;
    this.camera.position.set(0, 0, c.height / 2 / Math.tan(12 * RAD));
    this.camera.far = this.camera.position.z + 4000;
    this.camera.updateProjectionMatrix();

    this.root.scale.setScalar(view.scale);
    this.root.position.set(view.shiftX, view.shiftY, 0);
    this.garland.layout(boundsInBox(c, b));
    this.renderSoon();
  };

  private wake() {
    if (this.disposed || !this.ready || this.lost) return;
    if (this.clock.reduced) {
      this.renderSoon();
      return;
    }
    if (this.raf === 0 && this.onscreen && !document.hidden) {
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  /** With motion switched off there is no loop, so each change draws one still frame. */
  private renderSoon() {
    if (this.disposed || !this.ready || this.lost || this.soon !== 0 || !this.clock.reduced) return;
    this.soon = requestAnimationFrame(() => {
      this.soon = 0;
      this.sync();
      this.draw();
    });
  }

  private frame = (stamp: number) => {
    this.raf = 0;
    if (this.disposed || this.lost || !this.onscreen || document.hidden || this.clock.reduced) return;
    const now = stamp / 1000;
    if (this.last === 0) this.last = now;
    let gap = now - this.last;
    this.last = now;
    if (gap > SETTLE_GAP) {
      this.director.settle();
      gap = 0;
    }
    this.accumulated += Math.min(gap, MAX_CATCH_UP);
    while (this.accumulated >= SIM_STEP) {
      this.step(SIM_STEP);
      this.accumulated -= SIM_STEP;
    }
    const sweep = this.pointer.sweep(gap);
    if (sweep) this.garland.brush(sweep);
    this.sync();
    this.draw();
    this.raf = requestAnimationFrame(this.frame);
  };

  private step(seconds: number) {
    this.clock.time += seconds;
    this.director.run(seconds);
    this.garland.step(seconds, this.director.phase);
    this.big.step(seconds, this.director.phase, this.director.touch);
    this.lights.step(seconds, this.director.phase === "leaving");
  }

  /** Moves every mesh and light to where the state says it is. */
  private sync() {
    this.lights.sync();
    this.mint.setGlow(this.lights.glowStrength());
    this.garland.sync();
    this.big.sync();
    this.home.sync();
  }

  private draw() {
    this.renderer.render(this.scene, this.camera);
    if (!this.framed) {
      this.framed = true;
      requestAnimationFrame(() => this.options.onFirstFrame());
    }
  }

  private onVisibility = () => this.wake();

  private onMotionChange = () => {
    this.clock.reduced = this.motionQuery.matches;
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.director.snap();
    this.last = 0;
    this.wake();
    this.renderSoon();
  };

  private onContextLost = (event: Event) => {
    event.preventDefault();
    this.lost = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.options.onLost();
  };
}
