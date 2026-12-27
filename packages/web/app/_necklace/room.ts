import {
  BackSide,
  BoxGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  Scene as RoomScene,
} from "three";
import type { Scene, WebGLRenderTarget, WebGLRenderer } from "three";
import { FLARE, GLOW, GLOW_LAG, KEY, LEVELS, POINTER_LIGHT, ROOM } from "./look";
import { approach, lerp, smoothstep } from "./motion";
import type { Pointer } from "./pointer";
import { BOX_CENTRE } from "./view";
import type { Clock, View } from "./view";

const RAD = Math.PI / 180;

/**
 * The room the gold reflects: a dark box with a few bright panels, blurred
 * into the map every metal surface reads. Gold looks like gold because it
 * reflects dark right beside bright. The work is cut into pieces by `breathe`.
 */
export async function buildRoomMap(renderer: WebGLRenderer, breathe: () => Promise<void>): Promise<WebGLRenderTarget> {
  const room = new RoomScene();
  const parts: { dispose: () => void }[] = [];
  const add = (mesh: Mesh) => {
    room.add(mesh);
    parts.push(mesh.geometry, mesh.material as MeshBasicMaterial);
    return mesh;
  };
  add(new Mesh(new BoxGeometry(ROOM.size, ROOM.size, ROOM.size), new MeshBasicMaterial({ color: ROOM.wall, side: BackSide })));
  const lit = (color: string, strength: number) => new MeshBasicMaterial({ color: new Color(color).multiplyScalar(strength), side: DoubleSide });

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

  const generator = new PMREMGenerator(renderer);
  // A first, unblurred pass builds the room's shaders and the light filtering shaders. The blurred pass that follows adds one more.
  // Together they are too much for one task on a slow machine.
  await breathe();
  generator.fromScene(room, 0).dispose();
  await breathe();
  const target = generator.fromScene(room, ROOM.blur);
  generator.dispose();
  for (const part of parts) part.dispose();
  return target;
}

/**
 * The three lights, the brightness of the whole room and the warm glow of
 * the gold. Brightness and glow ease toward what the phase asks for.
 */
export class Lights {
  private readonly scene: Scene;
  private readonly view: View;
  private readonly clock: Clock;
  private readonly pointer: Pointer;
  private readonly key = new DirectionalLight(KEY.color, KEY.strength);
  private readonly pointerLight = new PointLight(POINTER_LIGHT.color, POINTER_LIGHT.strength);
  private readonly flareLight = new PointLight(POINTER_LIGHT.color, 0);
  private level = 1;
  private levelFrom = 1;
  private levelTo = 1;
  private levelTime: number = LEVELS.seconds;
  private glow = 0;
  private flare: { x: number; y: number; age: number } = { x: 0, y: 0, age: FLARE.seconds };
  private light = { x: 0, y: 0 };

  constructor(scene: Scene, view: View, clock: Clock, pointer: Pointer) {
    this.scene = scene;
    this.view = view;
    this.clock = clock;
    this.pointer = pointer;
    this.key.position.set(...KEY.position).multiplyScalar(1000);
    scene.add(this.key, this.pointerLight, this.flareLight);
  }

  /** The emissive strength the gold should have now. */
  glowStrength() {
    return GLOW.strength * this.glow;
  }

  /** Starts easing the room toward a new brightness. */
  dimTo(level: number) {
    this.levelFrom = this.level;
    this.levelTo = level;
    this.levelTime = 0;
  }

  /** Jumps to the brightness the last `dimTo` asked for. */
  settle() {
    this.level = this.levelTo;
    this.levelTime = LEVELS.seconds;
  }

  /** A short burst of light where a coin has just landed. Positions are in box units. */
  flareAt(x: number, y: number) {
    this.flare = { x, y, age: 0 };
  }

  endFlare() {
    this.flare.age = FLARE.seconds;
  }

  /** Sets the glow without easing: on while the chain is leaving. */
  holdGlow(on: boolean) {
    this.glow = on ? 1 : 0;
  }

  step(seconds: number, leaving: boolean) {
    this.glow = approach(this.glow, leaving ? 1 : 0, seconds, GLOW_LAG);
    if (this.levelTime < LEVELS.seconds) {
      this.levelTime = Math.min(LEVELS.seconds, this.levelTime + seconds);
      this.level = lerp(this.levelFrom, this.levelTo, smoothstep(this.levelTime / LEVELS.seconds));
    }
    if (this.flare.age < FLARE.seconds) this.flare.age += seconds;
    const { width, height } = this.view;
    let wanted = { x: -width * 0.18, y: height * 0.2 };
    if (!this.clock.reduced && this.pointer.seen) {
      const point = this.pointer.inCanvas();
      wanted = { x: point.x - width / 2, y: height / 2 - point.y };
    }
    this.light.x = approach(this.light.x, wanted.x, seconds, POINTER_LIGHT.lag);
    this.light.y = approach(this.light.y, wanted.y, seconds, POINTER_LIGHT.lag);
  }

  /** Puts the lights where the state says they are. */
  sync() {
    const { level } = this;
    this.scene.environmentIntensity = level;
    this.key.intensity = KEY.strength * level;
    this.pointerLight.intensity = POINTER_LIGHT.strength * level;
    this.pointerLight.position.set(this.light.x, this.light.y, POINTER_LIGHT.z);
    const burn = this.flare.age < FLARE.seconds ? (1 - this.flare.age / FLARE.seconds) ** 2 : 0;
    this.flareLight.intensity = FLARE.peak * burn * level;
    this.flareLight.position.set(
      this.view.shiftX + (this.flare.x - BOX_CENTRE.x) * this.view.scale,
      this.view.shiftY + (BOX_CENTRE.y - this.flare.y) * this.view.scale,
      FLARE.z,
    );
  }
}
