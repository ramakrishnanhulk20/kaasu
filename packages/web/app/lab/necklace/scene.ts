import {
  BackSide,
  BoxGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NeutralToneMapping,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  Quaternion,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
} from "three";
import type { MeshStandardMaterial, WebGLRenderTarget } from "three";
import { buildCoinShapes, dressCoin, goldFaceMaterial, goldRimMaterial, makeCoin, setEngraving, settingMaterial, unpaidMaterial } from "./coin";
import type { Coin, CoinShapes } from "./coin";
import { BIG_COIN, BOX, COIN_R, COINS, chainAt, coinAt, slotArc, slotOfMonth } from "./geometry";
import {
  BEAD,
  BLEND_LAG,
  BRUSH,
  COMPACT_BELOW,
  EXPOSURE,
  ENGRAVE_SLICE_MS,
  EXTRA_COIN_PAUSE,
  FLARE,
  FLIGHT,
  GLOW,
  GLOW_LAG,
  GROW,
  HOME,
  KEY,
  KNOCK,
  LEAN,
  LEAVING,
  LEVELS,
  MAX_CATCH_UP,
  ODD_DEPTH,
  POINTER_LIGHT,
  PULLING,
  QUEUE_SPEEDUP,
  ROOM,
  SETTLE_GAP,
  SHIVER_LAG,
  SHRINK,
  SIM_STEP,
  SLOW,
  SPIN,
  SPRING,
  SWING,
  TOUCH,
  UNPAID_FALLBACK,
} from "./look";
import {
  approach,
  boundsInBox,
  chainRange,
  clamp,
  easeInCubic,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  frontAhead,
  lerp,
  smoothstep,
  swayAt,
  turnAt,
  floatAt,
} from "./motion";
import { Press } from "./press";
import { SPOKES, bigRelief, smallRelief, waitForInk } from "./relief";
import type { Face, Ink, Relief } from "./relief";
import type { NecklaceProps, Phase } from "./types";

/** What each finished scene left on the graphics card after dispose. The bench reads it to prove nothing is kept. */
export const leftovers: { geometries: number; textures: number }[] = [];

export type SceneOptions = {
  /** Called once the first 3D frame has been drawn. */
  onFirstFrame: () => void;
  /** Called if the graphics context is lost. The scene stops for good. */
  onLost: () => void;
};

type Story = Pick<NecklaceProps, "phase" | "paid" | "face" | "touch" | "lookKey">;

type Task = {
  name: string;
  /** Which update of the story this step belongs to. A later update speeds the earlier ones up. */
  batch: number;
  started?: boolean;
  begin?: () => void;
  /** Moves the step along. Returns true once it is finished. */
  tick: (seconds: number) => boolean;
  end?: () => void;
};

type Slot = {
  index: number;
  month: number;
  coin: Coin;
  /** Where the chain holds this coin, in box units. */
  px: number;
  py: number;
  angle: number;
  z: number;
  /** Offset, speed and acceleration of the hanging point. Box units, y down. */
  ux: number;
  uy: number;
  vx: number;
  vy: number;
  ax: number;
  ay: number;
  /** Swing of the coin about its loop. */
  swing: number;
  swingRate: number;
  gold: boolean;
  /** Offset used for drawing: the spring plus the shiver. */
  dx: number;
  dy: number;
  /** Where the coin centre ended up this frame, in box units. */
  cx: number;
  cy: number;
  theta: number;
};

type Pose = { x: number; y: number; z: number; r: number; yaw: number; pitch: number; roll: number };

type HomeCoin = {
  coin: Coin;
  month: number;
  from: { x: number; y: number; z: number; r: number; roll: number };
  progress: number;
  index: number;
  count: number;
};

const GAP = slotArc(1) - slotArc(0);
const MID = (COINS - 1) / 2;
const REACH = Math.hypot(coinAt(0).x - chainAt(slotArc(0)).x, coinAt(0).y - chainAt(slotArc(0)).y);
const MAX_BEADS = 1700;
const BOX_CENTRE = { x: BOX.width / 2, y: BOX.height / 2 };
const MONTH_OF_SLOT = (() => {
  const months = new Array<number>(COINS).fill(0);
  for (let month = 1; month <= COINS; month += 1) months[slotOfMonth(month)] = month;
  return months;
})();
const NO_OFFSET = [0, 0] as const;
const RAD = Math.PI / 180;

const hasBig = (phase: Phase) => phase === "idle" || phase === "paying";
const levelFor = (phase: Phase) => (phase === "home" ? LEVELS.home : phase === "idle" || phase === "paying" ? 1 : LEVELS.shut);
const goldSlots = (story: Story) => (story.phase === "home" ? 0 : Math.min(story.paid, COINS));

export class NecklaceScene {
  private readonly canvas: HTMLCanvasElement;
  private readonly stage: NecklaceProps["stage"];
  private readonly box: NecklaceProps["box"];
  private readonly options: SceneOptions;

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(24, 1, 10, 8000);
  private readonly root = new Group();
  private readonly key = new DirectionalLight(KEY.color, KEY.strength);
  private readonly pointerLight = new PointLight(POINTER_LIGHT.color, POINTER_LIGHT.strength);
  private readonly flareLight = new PointLight(POINTER_LIGHT.color, 0);
  private environment: WebGLRenderTarget | null = null;
  private readonly shapes: CoinShapes;
  private readonly beadShape: SphereGeometry;
  private readonly beads: InstancedMesh;
  private readonly anisotropy: number;
  private readonly press: Press;
  private engravings = 0;
  private sized = "";

  private readonly goldRim: MeshStandardMaterial;
  private readonly darkRim: MeshStandardMaterial;
  private readonly goldBackSmall: MeshStandardMaterial;
  private readonly darkBackSmall: MeshStandardMaterial;
  private readonly goldFront: MeshStandardMaterial[] = [];
  private readonly darkFront: MeshStandardMaterial[] = [];
  private readonly smallSets: Relief[] = [];
  private readonly smallBack: Relief;
  private readonly bigSets: [Relief, Relief];
  private readonly bigBackSet: Relief;
  private readonly bigFront: MeshStandardMaterial;
  private readonly bigBack: MeshStandardMaterial;
  private shown = 0;

  private readonly slots: Slot[] = [];
  private readonly bigCoin: Coin;
  private readonly home: HomeCoin[] = [];
  private homeScale = 1;
  private homeShown = false;

  private ink: Ink = { family: "sans-serif", weight: "700" };
  private readonly metal = new Color(UNPAID_FALLBACK);
  private lookKey: string | null = null;

  // Sizes, read only when something is resized.
  private width = 1;
  private height = 1;
  private scale = 1;
  private compact = false;
  private originX = 0;
  private originY = 0;
  private beadCount = 0;
  private readonly beadArc = new Float32Array(MAX_BEADS);
  private readonly beadX = new Float32Array(MAX_BEADS);
  private readonly beadY = new Float32Array(MAX_BEADS);
  private tail = { left: 1, right: 1 };
  private readonly beadScratch = { matrix: new Matrix4(), position: new Vector3(), rotation: new Quaternion(), size: new Vector3() };

  // The story
  private latest: Story | null = null;
  private planned: Story | null = null;
  private story: Story = { phase: "idle", paid: 0, face: { month: 1, grams: null }, touch: "none", lookKey: "" };
  private queue: Task[] = [];
  private batches = 0;
  private act = "";
  private time = 0;
  private level = 1;
  private levelFrom = 1;
  private levelTo = 1;
  private levelTime = LEVELS.seconds;
  private glow = 0;
  private shiverPull = 0;
  private shiverLeave = 0;
  private flare = { x: 0, y: 0, age: FLARE.seconds };

  private readonly big = {
    visible: true,
    grow: 1,
    yawBase: 0,
    spin: 0,
    spinTime: 0,
    swayBlend: 1,
    leanBlend: 1,
    leanYaw: 0,
    leanPitch: 0,
    touch: 1,
    driven: false,
    yawLock: null as number | null,
    flight: null as Pose | null,
  };

  // The pointer
  private pointer = { x: -1, y: -1, seen: false, moved: false };
  private pointerBox: { x: number; y: number } | null = null;
  private light = { x: 0, y: 0 };

  // The loop
  private ready = false;
  private disposed = false;
  private lost = false;
  private onscreen = true;
  private reduced = false;
  private raf = 0;
  private soon = 0;
  private last = 0;
  private accumulated = 0;
  private framed = false;
  private readonly watchers: ResizeObserver;
  private readonly sight: IntersectionObserver;
  private readonly motionQuery: MediaQueryList;
  private readonly toDispose: { dispose: () => void }[] = [];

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
    this.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.press = new Press(this.renderer, SPOKES);

    this.readLook();

    this.key.position.set(...KEY.position).multiplyScalar(1000);
    this.scene.add(this.key, this.pointerLight, this.flareLight, this.root);

    this.shapes = buildCoinShapes();
    this.toDispose.push(this.shapes.rim, this.shapes.front, this.shapes.back, this.shapes.loop);

    this.goldRim = goldRimMaterial();
    this.darkRim = settingMaterial();
    this.smallBack = smallRelief(this.press, this.anisotropy);
    this.goldBackSmall = goldFaceMaterial(this.smallBack);
    this.darkBackSmall = unpaidMaterial(this.metal, this.smallBack.normal);
    for (let month = 1; month <= COINS; month += 1) {
      const set = smallRelief(this.press, this.anisotropy);
      this.smallSets[month] = set;
      this.goldFront[month] = goldFaceMaterial(set);
      this.darkFront[month] = unpaidMaterial(this.metal, set.normal);
    }
    this.bigSets = [bigRelief(this.press, this.anisotropy), bigRelief(this.press, this.anisotropy)];
    this.bigBackSet = bigRelief(this.press, this.anisotropy);
    this.bigFront = goldFaceMaterial(this.bigSets[0]);
    this.bigBack = goldFaceMaterial(this.bigBackSet);
    this.toDispose.push(
      this.goldRim,
      this.darkRim,
      this.goldBackSmall,
      this.darkBackSmall,
      this.bigFront,
      this.bigBack,
      ...this.goldFront.filter(Boolean),
      ...this.darkFront.filter(Boolean),
      this.smallBack,
      this.bigBackSet,
      ...this.smallSets.filter(Boolean),
      ...this.bigSets,
      this.press,
    );

    for (let index = 0; index < COINS; index += 1) {
      const month = MONTH_OF_SLOT[index] ?? 1;
      const coin = makeCoin(this.shapes, {
        rim: this.darkRim,
        front: this.darkFront[month] ?? this.darkRim,
        back: this.darkBackSmall,
        loop: this.darkRim,
      });
      coin.group.scale.setScalar(COIN_R);
      this.root.add(coin.group);
      const pivot = chainAt(slotArc(index));
      this.slots.push({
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
        dx: 0,
        dy: 0,
        cx: 0,
        cy: 0,
        theta: 0,
      });
    }

    this.bigCoin = makeCoin(this.shapes, { rim: this.goldRim, front: this.bigFront, back: this.bigBack, loop: null });
    this.root.add(this.bigCoin.group);

    this.beadShape = new SphereGeometry(BEAD.radius, BEAD.widthSegments, BEAD.heightSegments);
    this.beads = new InstancedMesh(this.beadShape, this.goldRim, MAX_BEADS);
    this.beads.instanceMatrix.setUsage(DynamicDrawUsage);
    this.beads.frustumCulled = false;
    this.beads.count = 0;
    this.root.add(this.beads);
    this.toDispose.push(this.beadShape, this.beads);

    this.motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.reduced = this.motionQuery.matches;
    this.motionQuery.addEventListener("change", this.onMotionChange);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    window.addEventListener("pointermove", this.onPointer, { passive: true });
    document.addEventListener("visibilitychange", this.onVisibility);
    this.sight = new IntersectionObserver((entries) => {
      this.onscreen = entries.some((entry) => entry.isIntersecting);
      this.wake();
    });
    this.sight.observe(canvas);
    this.watchers = new ResizeObserver(this.measure);
    const stageEl = this.stage.current;
    const boxEl = this.box.current;
    this.watchers.observe(canvas);
    if (stageEl) this.watchers.observe(stageEl);
    // The observer reports the first size in a task of its own, so the sizing is not part of this one.
    if (boxEl) this.watchers.observe(boxEl);

    this.start().catch((error: unknown) => {
      if (this.disposed) return;
      console.error("The 3D necklace stopped while starting.", error);
      this.options.onLost();
    });
  }

  /** Tells the scene what the story looks like now. Animates from the last state to this one. */
  update(props: NecklaceProps) {
    if (this.disposed) return;
    this.latest = { phase: props.phase, paid: props.paid, face: { ...props.face }, touch: props.touch, lookKey: props.lookKey };
    if (!this.ready) return;
    this.apply(this.latest);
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
    window.removeEventListener("pointermove", this.onPointer);
    document.removeEventListener("visibilitychange", this.onVisibility);
    for (const item of this.toDispose) item.dispose();
    this.environment?.dispose();
    leftovers.push({ ...this.renderer.info.memory });
    this.renderer.dispose();
    delete this.canvas.dataset.act;
    delete this.canvas.dataset.gold;
  }

  // ---------------------------------------------------------------- set-up

  private async start() {
    const ink = waitForInk(this.ink);
    // The room map is the heaviest single piece of shader work, so it gets tasks of its own.
    await this.breathe();
    if (this.disposed) return;
    const environment = await this.buildEnvironment();
    if (this.disposed) {
      environment.dispose();
      return;
    }
    this.environment = environment;
    this.scene.environment = environment.texture;
    // Shaders build beside the font loading. Nothing waits for them until the first frame.
    const pressReady = this.press.compile();
    const sceneReady = this.renderer.compileAsync(this.scene, this.camera);
    await Promise.all([ink, pressReady]);
    if (this.disposed) return;
    await this.engraveAll();
    await sceneReady;
    if (this.disposed) return;
    this.ready = true;
    if (this.latest) this.apply(this.latest);
  }

  /** Lets the page paint and answer between two pieces of work, so a long run of them is never one long task. */
  private breathe() {
    return new Promise<void>((done) => setTimeout(done, 0));
  }

  private readLook() {
    const style = getComputedStyle(this.canvas);
    this.ink = { family: style.fontFamily || "sans-serif", weight: style.fontWeight || "700" };
    const stageEl = this.stage.current;
    const wanted = (stageEl ? getComputedStyle(stageEl).getPropertyValue("--stage-metal").trim() : "") || UNPAID_FALLBACK;
    const probe = new Color();
    try {
      probe.set(wanted);
      this.metal.copy(probe);
    } catch {
      this.metal.set(UNPAID_FALLBACK);
    }
  }

  private async buildEnvironment() {
    const room = new Scene();
    const parts: { dispose: () => void }[] = [];
    const add = (mesh: Mesh) => {
      room.add(mesh);
      parts.push(mesh.geometry, mesh.material as MeshBasicMaterial);
      return mesh;
    };
    add(new Mesh(new BoxGeometry(ROOM.size, ROOM.size, ROOM.size), new MeshBasicMaterial({ color: ROOM.wall, side: BackSide })));
    const lit = (color: string, strength: number) =>
      new MeshBasicMaterial({ color: new Color(color).multiplyScalar(strength), side: DoubleSide });

    const top = add(new Mesh(new PlaneGeometry(ROOM.overhead.width, ROOM.overhead.depth), lit(ROOM.overhead.color, ROOM.overhead.strength)));
    top.rotation.x = Math.PI / 2;
    top.position.set(0, ROOM.overhead.y, ROOM.overhead.z);

    const left = add(new Mesh(new PlaneGeometry(ROOM.left.width, ROOM.left.height), lit(ROOM.left.color, ROOM.left.strength)));
    left.rotation.y = Math.PI / 2;
    left.position.set(ROOM.left.x, 0, ROOM.left.z);

    const right = add(new Mesh(new PlaneGeometry(ROOM.right.width, ROOM.right.height), lit(ROOM.right.color, ROOM.right.strength)));
    right.rotation.y = -Math.PI / 2;
    right.position.set(ROOM.right.x, 0, ROOM.right.z);

    for (const band of ROOM.front) {
      const front = add(new Mesh(new PlaneGeometry(band.width, band.height), lit(band.color, band.strength)));
      front.rotation.set(0, Math.PI, band.tilt * RAD, "ZYX");
      front.position.set(band.x, band.y, band.z);
    }

    const generator = new PMREMGenerator(this.renderer);
    // A first, unblurred pass builds the room's shaders and the light filtering shaders. The blurred pass that follows adds one more.
    // Together they are too much for one task on a slow machine.
    await this.breathe();
    generator.fromScene(room, 0).dispose();
    await this.breathe();
    const target = generator.fromScene(room, ROOM.blur);
    generator.dispose();
    for (const part of parts) part.dispose();
    return target;
  }

  /**
   * Engraves every face. Called at the start and whenever the typeface or the
   * stage colour changes. The work goes in small slices with the page free in
   * between. A newer call stops an older one.
   */
  private async engraveAll() {
    const run = (this.engravings += 1);
    this.darkBackSmall.color.copy(this.metal);
    for (const material of this.darkFront) material?.color.copy(this.metal);
    for (const set of this.bigSets) set.key = "";
    const jobs: (() => void)[] = [
      () => this.bigBackSet.back(),
      () => this.showFace(this.latest?.face ?? this.story.face),
      () => this.smallBack.small(this.ink, 0),
    ];
    for (let month = 1; month <= COINS; month += 1) jobs.push(() => this.smallSets[month]?.small(this.ink, month));
    let started = performance.now();
    for (const job of jobs) {
      if (this.disposed || run !== this.engravings) return;
      job();
      if (performance.now() - started > ENGRAVE_SLICE_MS) {
        await this.breathe();
        if (this.disposed || run !== this.engravings) return;
        started = performance.now();
      }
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

  /** Puts a face on the large coin. A face already drawn on the spare set is swapped in without drawing. */
  private showFace(face: Face) {
    const key = this.faceKey(face);
    if (this.bigSets[this.shown]?.key === key) return;
    const other = 1 - this.shown;
    if (this.bigSets[other]?.key !== key) this.drawBig(other, face);
    this.shown = other;
    const set = this.bigSets[this.shown];
    if (set) setEngraving(this.bigFront, set);
  }

  /** Draws a coming face on the set that is not on show, so no drawing happens at the moment it is needed. */
  private stageFace(face: Face) {
    const key = this.faceKey(face);
    if (this.bigSets.some((set) => set.key === key)) return;
    this.drawBig(1 - this.shown, face);
  }

  // ------------------------------------------------------------- sizes

  private measure = () => {
    if (this.disposed) return;
    const boxEl = this.box.current;
    const c = this.canvas.getBoundingClientRect();
    if (!boxEl || c.width === 0 || c.height === 0) return;
    const b = boxEl.getBoundingClientRect();
    if (b.width === 0) return;
    this.width = c.width;
    this.height = c.height;
    this.scale = b.width / BOX.width;
    this.compact = b.width < COMPACT_BELOW;
    this.originX = c.left + window.scrollX;
    this.originY = c.top + window.scrollY;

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

    this.root.scale.setScalar(this.scale);
    this.root.position.set(b.left + b.width / 2 - (c.left + c.width / 2), c.top + c.height / 2 - (b.top + b.height / 2), 0);
    this.layoutBeads(boundsInBox(c, b));
    this.renderSoon();
  };

  private layoutBeads(bounds: ReturnType<typeof boundsInBox>) {
    const reach = chainRange(bounds, this.compact);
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

  // ---------------------------------------------------------- the story

  /** Takes a new state of the story and plays the way from the last state to it. */
  private apply(next: Story) {
    if (next.lookKey !== this.lookKey) {
      const first = this.lookKey === null;
      this.lookKey = next.lookKey;
      if (!first) void this.refreshLook(next);
    }
    this.story.touch = next.touch;
    if (this.planned === null || this.reduced) {
      this.planned = next;
      this.reach(next, true);
      this.wake();
      return;
    }
    if (hasBig(next.phase) && this.faceKey(next.face) !== this.faceKey(this.planned.face)) this.stageFace(next.face);
    this.plan(this.planned, next);
    this.planned = next;
    this.wake();
  }

  private async refreshLook(next: Story) {
    this.readLook();
    await waitForInk(this.ink);
    if (this.disposed) return;
    await this.engraveAll();
    if (this.disposed) return;
    this.showFace(next.face);
    this.renderSoon();
  }

  private plan(prev: Story, next: Story) {
    const tasks: Task[] = [];
    let bigThere = hasBig(prev.phase);
    const paidUp = next.paid > prev.paid;

    if (paidUp && prev.phase === "paying") {
      const first = prev.paid + 1;
      if (bigThere) {
        tasks.push(this.flight(first));
        bigThere = false;
      } else {
        tasks.push(this.landTask(first, 0));
      }
      for (let month = first + 1; month <= Math.min(next.paid, COINS); month += 1) tasks.push(this.landTask(month, EXTRA_COIN_PAUSE));
    }

    if (next.phase !== prev.phase) {
      if (next.phase === "idle" || next.phase === "paying") {
        if (prev.phase === "home") {
          tasks.push(this.restart(next.face, next.phase));
          bigThere = true;
        } else if (prev.phase === "paying" && !paidUp) {
          tasks.push(this.slowToFront());
          tasks.push(this.phaseTask(next.phase));
        } else {
          tasks.push(this.phaseTask(next.phase));
        }
      } else if (next.phase === "home") {
        tasks.push(this.exodus());
        bigThere = false;
      } else {
        tasks.push(this.shrinkAway(next.phase));
        bigThere = false;
      }
    }

    if (hasBig(next.phase) && !bigThere) tasks.push(this.growIn(next.face));
    tasks.push(this.reachTask(next));
    this.batches += 1;
    for (const task of tasks) task.batch = this.batches;
    this.queue.push(...tasks);
  }

  private reachTask(next: Story): Task {
    return { name: "reach", batch: 0, tick: () => true, begin: () => this.reach(next, false) };
  }

  private phaseTask(phase: Phase): Task {
    return { name: "phase", batch: 0, begin: () => this.setPhase(phase), tick: () => true };
  }

  private setPhase(phase: Phase) {
    if (this.story.phase === phase) return;
    this.story.phase = phase;
    this.levelFrom = this.level;
    this.levelTo = levelFor(phase);
    this.levelTime = 0;
    this.big.spinTime = 0;
  }

  /** Makes the whole scene match `next` at once. `hard` also stills the garland and drops everything in flight. */
  private reach(next: Story, hard: boolean) {
    if (hard) {
      this.queue = [];
      this.act = "rest";
      this.canvas.dataset.act = "rest";
      this.big.driven = false;
      this.big.yawLock = null;
      this.big.flight = null;
      this.flare.age = FLARE.seconds;
    }
    this.setPhase(next.phase);
    if (hard) {
      this.level = this.levelTo;
      this.levelTime = LEVELS.seconds;
    }
    this.story.paid = next.paid;
    this.story.face = next.face;
    if (hard) this.big.touch = TOUCH[next.touch];
    const wanted = goldSlots(next);
    for (const slot of this.slots) this.setGold(slot, slot.month <= wanted);

    const shows = hasBig(next.phase);
    if (shows) {
      // The price can come in, or change, while the coin is already on show.
      this.showFace(next.face);
      if (!this.big.visible || hard) {
        this.big.visible = true;
        this.big.grow = 1;
        this.big.yawBase = 0;
        this.big.spin = hard && next.phase === "paying" && !this.reduced ? SPIN.speed : 0;
        this.big.spinTime = hard && next.phase === "paying" ? SPIN.rampSeconds : 0;
      }
    } else {
      this.big.visible = false;
      this.big.grow = 1;
      this.big.spin = 0;
      this.big.yawBase = 0;
    }

    if (next.phase === "home") {
      if (hard || this.home.length === 0) this.buildHomeRow(false);
    } else {
      this.homeShown = false;
      this.homeScale = 1;
    }

    this.glow = hard ? (next.phase === "leaving" ? 1 : 0) : this.glow;
    if (hard) {
      for (const slot of this.slots) {
        const rest = this.restFor(slot);
        slot.ux = rest[0];
        slot.uy = rest[1];
        slot.vx = 0;
        slot.vy = 0;
        slot.ax = 0;
        slot.swing = 0;
        slot.swingRate = 0;
      }
      this.shiverPull = next.phase === "pulling" && !this.reduced ? 1 : 0;
      this.shiverLeave = next.phase === "leaving" && !this.reduced ? 1 : 0;
    }
    this.updateReadout();
  }

  private setGold(slot: Slot, gold: boolean) {
    if (slot.gold === gold) return;
    slot.gold = gold;
    dressCoin(slot.coin, {
      rim: gold ? this.goldRim : this.darkRim,
      front: (gold ? this.goldFront : this.darkFront)[slot.month] ?? this.darkRim,
      back: gold ? this.goldBackSmall : this.darkBackSmall,
      loop: gold ? this.goldRim : this.darkRim,
    });
    this.updateReadout();
  }

  private updateReadout() {
    this.canvas.dataset.gold = String(this.slots.filter((slot) => slot.gold).length);
  }

  private slotPose(month: number) {
    const slot = this.slots[slotOfMonth(month)];
    return slot ?? this.slots[0]!;
  }

  private landOn(slot: Slot) {
    this.setGold(slot, true);
    slot.vy = KNOCK;
    this.flare = { x: slot.cx, y: slot.cy, age: 0 };
  }

  private landTask(month: number, pause: number): Task {
    let t = 0;
    return {
      name: "land",
      batch: 0,
      begin: () => this.landOn(this.slotPose(month)),
      tick: (seconds) => {
        t += seconds;
        return t >= pause;
      },
    };
  }

  /** The large coin's rest pose, from the clock and the pointer. */
  private restPose(): Pose {
    const { big } = this;
    const sway = swayAt(this.time) * big.swayBlend;
    const float = this.reduced ? 0 : floatAt(this.time);
    return {
      x: BIG_COIN.x,
      y: BIG_COIN.y - float,
      z: 0,
      r: BIG_COIN.r * big.grow * big.touch,
      yaw: big.yawBase + (this.reduced ? 0 : sway) + big.leanYaw * big.leanBlend,
      pitch: big.leanPitch * big.leanBlend,
      roll: 0,
    };
  }

  private flight(month: number): Task {
    const slot = this.slotPose(month);
    let t = 0;
    let start: Pose = this.restPose();
    let target = 0;
    let spin = 0;
    return {
      name: "flight",
      batch: 0,
      begin: () => {
        start = this.restPose();
        spin = this.big.spin;
        target = frontAhead(start.yaw, spin, FLIGHT.seconds);
        this.big.driven = true;
        this.big.swayBlend = 0;
        this.big.leanBlend = 0;
      },
      tick: (seconds) => {
        t += seconds;
        const p = clamp(t / FLIGHT.seconds, 0, 1);
        const e = easeInOutCubic(p);
        this.big.flight = {
          x: lerp(start.x, slot.cx, e),
          y: lerp(start.y, slot.cy, e) - FLIGHT.lift * Math.sin(Math.PI * e),
          z: FLIGHT.depth * Math.sin(Math.PI * e) + lerp(0, slot.z, e),
          r: lerp(start.r, COIN_R, e),
          yaw: turnAt(start.yaw, spin, target, FLIGHT.seconds, p),
          pitch: start.pitch * (1 - e),
          roll: lerp(0, slot.theta, e),
        };
        return p >= 1;
      },
      end: () => {
        this.big.flight = null;
        this.big.visible = false;
        this.big.driven = false;
        this.big.spin = 0;
        this.big.yawBase = 0;
        this.big.grow = 1;
        this.landOn(slot);
      },
    };
  }

  private slowToFront(): Task {
    let t = 0;
    let from = 0;
    let spin = 0;
    let target = 0;
    return {
      name: "slow",
      batch: 0,
      begin: () => {
        from = this.restPose().yaw;
        spin = this.big.spin;
        target = frontAhead(from, spin, SLOW.seconds);
        this.big.driven = true;
        this.big.swayBlend = 0;
        this.big.leanBlend = 0;
      },
      tick: (seconds) => {
        t += seconds;
        const p = clamp(t / SLOW.seconds, 0, 1);
        this.big.yawLock = turnAt(from, spin, target, SLOW.seconds, p);
        return p >= 1;
      },
      end: () => {
        this.big.yawLock = null;
        this.big.yawBase = 0;
        this.big.spin = 0;
        this.big.driven = false;
      },
    };
  }

  private growIn(face: Face): Task {
    let t = 0;
    let spawned = false;
    return {
      name: "grow",
      batch: 0,
      begin: () => {
        this.big.visible = false;
        this.big.driven = true;
      },
      tick: (seconds) => {
        t += seconds;
        // The shop shutting right after a payment means no new coin comes.
        if (!spawned && this.queue.some((task) => task.name === "shrink" || task.name === "exodus")) return true;
        if (t < GROW.delay) return false;
        if (!spawned) {
          spawned = true;
          // A later payment already waiting means this coin shows the face it was planned with.
          const laterPayment = this.queue.some((task) => task.name === "flight");
          this.showFace(laterPayment || !this.latest ? face : this.latest.face);
          this.big.visible = true;
          this.big.spin = 0;
          this.big.spinTime = 0;
          this.big.swayBlend = 0;
          this.big.leanBlend = 0;
        }
        const p = clamp((t - GROW.delay) / GROW.seconds, 0, 1);
        this.big.grow = easeOutBack(p, GROW.overshoot);
        this.big.yawBase = -Math.PI * (1 - easeOutCubic(p));
        return p >= 1;
      },
      end: () => {
        this.big.grow = 1;
        this.big.yawBase = 0;
        this.big.driven = false;
      },
    };
  }

  private shrinkAway(phase: Phase): Task {
    let t = 0;
    return {
      name: "shrink",
      batch: 0,
      begin: () => this.setPhase(phase),
      tick: (seconds) => {
        if (!this.big.visible) return true;
        t += seconds;
        const p = clamp(t / SHRINK.seconds, 0, 1);
        this.big.grow = 1 - easeInCubic(p);
        return p >= 1;
      },
      end: () => {
        this.big.visible = false;
        this.big.grow = 1;
        this.big.spin = 0;
        this.big.yawBase = 0;
      },
    };
  }

  private exodus(): Task {
    let t = 0;
    return {
      name: "exodus",
      batch: 0,
      begin: () => {
        this.setPhase("home");
        this.buildHomeRow(true);
      },
      tick: (seconds) => {
        t += seconds;
        let done = true;
        for (const coin of this.home) {
          coin.progress = clamp((t - coin.index * HOME.every) / HOME.seconds, 0, 1);
          if (coin.progress > 0) {
            const slot = this.slots[slotOfMonth(coin.month)];
            if (slot) this.setGold(slot, false);
          }
          if (coin.progress < 1) done = false;
        }
        return done;
      },
      end: () => {
        for (const coin of this.home) coin.progress = 1;
      },
    };
  }

  private restart(face: Face, phase: Phase): Task {
    let t = 0;
    const grow = this.growIn(face);
    return {
      name: "restart",
      batch: 0,
      begin: () => {
        this.setPhase(phase);
        grow.begin?.();
      },
      tick: (seconds) => {
        t += seconds;
        this.homeScale = 1 - easeInCubic(t / SHRINK.seconds);
        const grown = grow.tick(seconds);
        return t >= SHRINK.seconds && grown;
      },
      end: () => {
        grow.end?.();
        this.homeShown = false;
        this.homeScale = 1;
        for (const coin of this.home) coin.coin.group.visible = false;
      },
    };
  }

  /** Makes the coins of the row for every gold coin on the chain. With `fly`, they start from their places on the chain. */
  private buildHomeRow(fly: boolean) {
    const golds = this.slots.filter((slot) => slot.gold).sort((a, b) => a.month - b.month);
    const months = fly ? golds.map((slot) => slot.month) : Array.from({ length: Math.min(this.story.paid, COINS) }, (_, i) => i + 1);
    for (const coin of this.home) coin.coin.group.visible = false;
    months.forEach((month, index) => {
      let entry = this.home[index];
      if (!entry) {
        const coin = makeCoin(this.shapes, { rim: this.goldRim, front: this.goldRim, back: this.goldBackSmall, loop: this.goldRim });
        coin.group.rotation.order = "ZXY";
        coin.group.visible = false;
        this.root.add(coin.group);
        entry = {
          coin,
          month,
          from: { x: 0, y: 0, z: 0, r: COIN_R, roll: 0 },
          progress: 0,
          index,
          count: months.length,
        };
        this.home[index] = entry;
      }
      entry.month = month;
      entry.index = index;
      entry.count = months.length;
      entry.coin.front.material = this.goldFront[month] ?? this.goldRim;
      const slot = this.slots[slotOfMonth(month)];
      if (slot) entry.from = { x: slot.cx, y: slot.cy, z: slot.z, r: COIN_R, roll: slot.theta };
      entry.progress = fly ? 0 : 1;
    });
    this.home.length = months.length;
    this.homeShown = true;
    this.homeScale = 1;
  }

  // -------------------------------------------------------------- the loop

  private wake() {
    if (this.disposed || !this.ready || this.lost) return;
    if (this.reduced) {
      this.renderSoon();
      return;
    }
    if (this.raf === 0 && this.onscreen && !document.hidden) {
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  private renderSoon() {
    if (this.disposed || !this.ready || this.lost || this.soon !== 0 || !this.reduced) return;
    this.soon = requestAnimationFrame(() => {
      this.soon = 0;
      this.sync();
      this.draw();
    });
  }

  private frame = (stamp: number) => {
    this.raf = 0;
    if (this.disposed || this.lost || !this.onscreen || document.hidden || this.reduced) return;
    const now = stamp / 1000;
    if (this.last === 0) this.last = now;
    let gap = now - this.last;
    this.last = now;
    if (gap > SETTLE_GAP) {
      this.settle();
      gap = 0;
    }
    this.accumulated += Math.min(gap, MAX_CATCH_UP);
    while (this.accumulated >= SIM_STEP) {
      this.step(SIM_STEP);
      this.accumulated -= SIM_STEP;
    }
    this.brush(gap);
    this.sync();
    this.draw();
    this.raf = requestAnimationFrame(this.frame);
  };

  /** After a long absence: finish every step in the queue and still the garland. */
  private settle() {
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
    if (this.planned) this.reach(this.planned, true);
  }

  private draw() {
    this.renderer.render(this.scene, this.camera);
    if (!this.framed) {
      this.framed = true;
      requestAnimationFrame(() => this.options.onFirstFrame());
    }
  }

  private step(seconds: number) {
    this.time += seconds;
    this.runTasks(seconds);
    this.moveGarland(seconds);
    this.moveBig(seconds);
    this.moveLight(seconds);
  }

  private runTasks(seconds: number) {
    let spare = seconds;
    for (let guard = 0; guard < 32; guard += 1) {
      const task = this.queue[0];
      if (!task) break;
      if (!task.started) {
        task.started = true;
        task.begin?.();
        if (this.act !== task.name) {
          this.act = task.name;
          this.canvas.dataset.act = task.name;
        }
      }
      const speed = this.queue.some((other) => other.batch > task.batch) ? QUEUE_SPEEDUP : 1;
      if (!task.tick(spare * speed)) return;
      task.end?.();
      this.queue.shift();
      spare = 0;
    }
    if (this.queue.length === 0 && this.act !== "rest") {
      this.act = "rest";
      this.canvas.dataset.act = "rest";
    }
  }

  private restFor(slot: Slot): readonly [number, number] {
    if (this.story.phase === "pulling") return slot.gold ? PULLING.gold : PULLING.rest;
    return NO_OFFSET;
  }

  private moveGarland(seconds: number) {
    const { slots } = this;
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      const left = slots[i - 1];
      const right = slots[i + 1];
      const rest = this.restFor(slot);
      const ax =
        -SPRING.pull * (slot.ux - rest[0]) - SPRING.damping * slot.vx + SPRING.neighbour * ((left?.ux ?? 0) + (right?.ux ?? 0) - 2 * slot.ux);
      slot.ax = ax;
      slot.ay =
        -SPRING.pull * (slot.uy - rest[1]) - SPRING.damping * slot.vy + SPRING.neighbour * ((left?.uy ?? 0) + (right?.uy ?? 0) - 2 * slot.uy);
    }
    for (const slot of slots) {
      slot.vx += slot.ax * seconds;
      slot.vy += slot.ay * seconds;
      slot.ux += slot.vx * seconds;
      slot.uy += slot.vy * seconds;
      const turn = -SWING.pull * slot.swing - SWING.damping * slot.swingRate - SWING.carry * slot.ax;
      slot.swingRate += turn * seconds;
      slot.swing += slot.swingRate * seconds;
    }
    this.shiverPull = approach(this.shiverPull, this.story.phase === "pulling" ? 1 : 0, seconds, SHIVER_LAG);
    this.shiverLeave = approach(this.shiverLeave, this.story.phase === "leaving" ? 1 : 0, seconds, SHIVER_LAG);
    this.glow = approach(this.glow, this.story.phase === "leaving" ? 1 : 0, seconds, GLOW_LAG);
  }

  private moveBig(seconds: number) {
    const { big } = this;
    big.touch = approach(big.touch, TOUCH[this.story.touch], seconds, TOUCH.lag);
    const target = this.leanTarget();
    big.leanYaw = approach(big.leanYaw, target.yaw, seconds, LEAN.lag);
    big.leanPitch = approach(big.leanPitch, target.pitch, seconds, LEAN.lag);
    const free = big.visible && !big.driven;
    big.swayBlend = approach(big.swayBlend, free ? 1 : 0, seconds, BLEND_LAG);
    big.leanBlend = approach(big.leanBlend, free ? 1 : 0, seconds, BLEND_LAG);
    if (free) {
      if (this.story.phase === "paying") {
        big.spinTime += seconds;
        big.spin = SPIN.speed * smoothstep(big.spinTime / SPIN.rampSeconds);
      } else {
        big.spin = approach(big.spin, 0, seconds, 0.15);
      }
      big.yawBase += big.spin * seconds;
    }
  }

  /** The pointer in canvas pixels, y down. Scrolling moves the page under a still pointer, so the scroll is read when needed. */
  private pointerInCanvas() {
    return { x: this.pointer.x + window.scrollX - this.originX, y: this.pointer.y + window.scrollY - this.originY };
  }

  /** The middle of the box in canvas pixels, y down. */
  private boxCentre() {
    return { x: this.root.position.x + this.width / 2, y: this.height / 2 - this.root.position.y };
  }

  private leanTarget() {
    if (this.reduced || !this.pointer.seen) return { yaw: 0, pitch: 0 };
    const centre = this.boxCentre();
    const pointer = this.pointerInCanvas();
    const coinY = centre.y + (BIG_COIN.y - BOX_CENTRE.y) * this.scale;
    const nx = clamp((pointer.x - centre.x) / (this.width / 2), -1, 1);
    const ny = clamp((coinY - pointer.y) / (this.height / 2), -1, 1);
    return { yaw: nx * LEAN.sideways * RAD, pitch: -ny * LEAN.upDown * RAD };
  }

  private moveLight(seconds: number) {
    if (this.levelTime < LEVELS.seconds) {
      this.levelTime = Math.min(LEVELS.seconds, this.levelTime + seconds);
      this.level = lerp(this.levelFrom, this.levelTo, smoothstep(this.levelTime / LEVELS.seconds));
    }
    if (this.flare.age < FLARE.seconds) this.flare.age += seconds;
    let wanted = { x: -this.width * 0.18, y: this.height * 0.2 };
    if (!this.reduced && this.pointer.seen) {
      const pointer = this.pointerInCanvas();
      wanted = { x: pointer.x - this.width / 2, y: this.height / 2 - pointer.y };
    }
    this.light.x = approach(this.light.x, wanted.x, seconds, POINTER_LIGHT.lag);
    this.light.y = approach(this.light.y, wanted.y, seconds, POINTER_LIGHT.lag);
  }

  /** The pointer brushes the coins it passes. Applied once a frame, from how far the pointer moved. */
  private brush(gap: number) {
    if (!this.pointer.moved || !this.pointer.seen || this.reduced) return;
    this.pointer.moved = false;
    const centre = this.boxCentre();
    const pointer = this.pointerInCanvas();
    const bx = (pointer.x - centre.x) / this.scale + BOX_CENTRE.x;
    const by = (pointer.y - centre.y) / this.scale + BOX_CENTRE.y;
    const before = this.pointerBox;
    this.pointerBox = { x: bx, y: by };
    if (before === null || gap <= 0) return;
    const vx = (bx - before.x) / gap;
    const vy = (by - before.y) / gap;
    for (const slot of this.slots) {
      const d = Math.hypot(bx - slot.cx, by - slot.cy);
      if (d >= BRUSH.reach) continue;
      const weight = BRUSH.gain * (1 - d / BRUSH.reach);
      slot.vx += vx * weight;
      slot.vy += vy * weight;
      const speed = Math.hypot(slot.vx, slot.vy);
      if (speed > BRUSH.top) {
        slot.vx *= BRUSH.top / speed;
        slot.vy *= BRUSH.top / speed;
      }
    }
  }

  private onPointer = (event: PointerEvent) => {
    this.pointer = { x: event.clientX, y: event.clientY, seen: true, moved: true };
  };

  private onVisibility = () => this.wake();

  private onMotionChange = () => {
    this.reduced = this.motionQuery.matches;
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    if (this.planned) this.reach(this.planned, true);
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

  // ------------------------------------------------------- showing it

  /** Moves every mesh to where the state says it is. */
  private sync() {
    const level = this.level;
    this.scene.environmentIntensity = level;
    this.key.intensity = KEY.strength * level;
    this.pointerLight.intensity = POINTER_LIGHT.strength * level;
    this.pointerLight.position.set(this.light.x, this.light.y, POINTER_LIGHT.z);
    const burn = this.flare.age < FLARE.seconds ? (1 - this.flare.age / FLARE.seconds) ** 2 : 0;
    this.flareLight.intensity = FLARE.peak * burn * level;
    this.flareLight.position.set(
      this.root.position.x + (this.flare.x - BOX_CENTRE.x) * this.scale,
      this.root.position.y + (BOX_CENTRE.y - this.flare.y) * this.scale,
      FLARE.z,
    );
    const glow = GLOW.strength * this.glow;
    this.goldRim.emissiveIntensity = glow;
    this.goldBackSmall.emissiveIntensity = glow;
    for (const material of this.goldFront) if (material) material.emissiveIntensity = glow;

    this.syncSlots();
    this.syncBeads();
    this.syncBig();
    this.syncHome();
  }

  private syncSlots() {
    const t = this.time;
    for (const slot of this.slots) {
      const wave = Math.sin(2 * Math.PI * (PULLING.hertz * t + slot.index * 0.37));
      const waveLeave = Math.sin(2 * Math.PI * (LEAVING.hertz * t + slot.index * 0.29));
      const pull = this.reduced ? 0 : this.shiverPull * PULLING.shiver * wave;
      const leave = this.reduced || !slot.gold ? 0 : this.shiverLeave * LEAVING.shiver * waveLeave;
      slot.dx = slot.ux + pull * 0.4 + leave * 0.4;
      slot.dy = slot.uy + pull + leave;
      slot.theta = slot.angle + slot.swing;
      slot.cx = slot.px + slot.dx + Math.sin(slot.theta) * REACH;
      slot.cy = slot.py + slot.dy + Math.cos(slot.theta) * REACH;
      const { group } = slot.coin;
      group.position.set(slot.cx - BOX_CENTRE.x, BOX_CENTRE.y - slot.cy, slot.z);
      group.rotation.z = slot.theta;
    }
  }

  private syncBeads() {
    const first = this.slots[0];
    const last = this.slots[COINS - 1];
    if (!first || !last) return;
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
        if (this.compact) shrink = 1 - fall;
      } else if (f >= COINS - 1) {
        const fall = clamp((arc - slotArc(COINS - 1)) / this.tail.right, 0, 1);
        dx = last.dx * (1 - fall);
        dy = last.dy * (1 - fall);
        z = last.z * (1 - fall);
        if (this.compact) shrink = 1 - fall;
      } else {
        const i = Math.floor(f);
        const a = this.slots[i]!;
        const b = this.slots[i + 1]!;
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

  private syncBig() {
    const { big, bigCoin } = this;
    const pose = big.flight ?? this.restPose();
    const yaw = big.flight ? big.flight.yaw : (big.yawLock ?? pose.yaw);
    const visible = big.visible && pose.r > 0.01;
    bigCoin.group.visible = visible;
    if (!visible) return;
    bigCoin.group.position.set(pose.x - BOX_CENTRE.x, BOX_CENTRE.y - pose.y, pose.z);
    bigCoin.group.rotation.set(pose.pitch, yaw, pose.roll);
    bigCoin.group.scale.setScalar(pose.r);
  }

  private syncHome() {
    for (const entry of this.home) {
      const { group } = entry.coin;
      if (!this.homeShown || entry.progress <= 0 || this.homeScale <= 0.001) {
        group.visible = false;
        continue;
      }
      group.visible = true;
      const e = easeInOutCubic(entry.progress);
      const centre = (entry.count - 1) / 2;
      const away = Math.abs(entry.index - centre) / Math.max(centre, 1);
      const x = BOX_CENTRE.x + (entry.index - centre) * HOME.spacing;
      const bob = this.reduced ? 0 : Math.sin((2 * Math.PI * this.time) / HOME.floatSeconds + entry.index * 1.1) * HOME.floatHeight * e;
      const y = HOME.y - bob;
      const z = HOME.nearest * (1 - away);
      const r = lerp(entry.from.r, HOME.radius, e) * this.homeScale;
      group.position.set(
        lerp(entry.from.x, x, e) - BOX_CENTRE.x,
        BOX_CENTRE.y - (lerp(entry.from.y, y, e) - HOME.lift * Math.sin(Math.PI * e)),
        lerp(entry.from.z, z, e),
      );
      group.rotation.set(0, this.reduced ? 0 : swayAt(this.time + entry.index) * 0.6 * e, lerp(entry.from.roll, 0, e));
      group.scale.setScalar(r);
    }
  }
}
