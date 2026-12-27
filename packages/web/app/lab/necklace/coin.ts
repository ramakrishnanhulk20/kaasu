import {
  CircleGeometry,
  Color,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  TorusGeometry,
  Vector2,
} from "three";
import type { BufferGeometry, Texture } from "three";
import { DOME_DEGREES, GLOW, GOLD_FACE, GOLD_RIM, SETTING, UNPAID } from "./look";
import type { Relief } from "./relief";

/** The shapes of one coin of radius 1, shared by every coin on the chain. */
export type CoinShapes = { rim: BufferGeometry; front: BufferGeometry; back: BufferGeometry; loop: BufferGeometry };

export function buildCoinShapes(): CoinShapes {
  // Listed from the bottom of the inner edge round the outside to the top of it,
  // so the lathe faces outward. The first and last points sit on the inner edge
  // and keep a crisp normal. Every point between them is smoothed.
  const profile = [
    [0.905, -0.04],
    [0.925, -0.058],
    [0.975, -0.058],
    [1.0, -0.034],
    [1.0, 0.034],
    [0.975, 0.058],
    [0.925, 0.058],
    [0.905, 0.04],
  ].map(([radius, z]) => new Vector2(radius, z));
  const rim = new LatheGeometry(profile, 96);
  // The lathe turns about y, and a coin turns about z.
  rim.rotateX(Math.PI / 2);

  const front = new CircleGeometry(0.905, 96);
  front.translate(0, 0, 0.04);
  lean(front, 1);
  const back = new CircleGeometry(0.905, 96);
  back.rotateY(Math.PI);
  back.translate(0, 0, -0.04);
  lean(back, -1);

  const loop = new TorusGeometry(0.13, 0.04, 10, 28);
  loop.translate(0, 1.1, 0);
  return { rim, front, back, loop };
}

/** Tilts the normals of a flat disc outward from its centre, so the face catches different parts of the room across its width. */
function lean(disc: BufferGeometry, side: 1 | -1) {
  const position = disc.getAttribute("position");
  const normal = disc.getAttribute("normal");
  const slope = Math.tan((DOME_DEGREES * Math.PI) / 180) / 0.905;
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i) * slope;
    const y = position.getY(i) * slope;
    const length = Math.hypot(x, y, 1);
    normal.setXYZ(i, x / length, y / length, side / length);
  }
  normal.needsUpdate = true;
}

export function goldRimMaterial() {
  return new MeshStandardMaterial({
    color: GOLD_RIM.color,
    metalness: GOLD_FACE.metalness,
    roughness: GOLD_RIM.roughness,
    emissive: GLOW.color,
    emissiveIntensity: 0,
  });
}

/** A gold face that takes its colour, bend and roughness from an engraving. */
export function goldFaceMaterial(relief: Relief) {
  const material = new MeshStandardMaterial({
    color: "#ffffff",
    metalness: GOLD_FACE.metalness,
    roughness: GOLD_FACE.roughness,
    emissive: GLOW.color,
    emissiveIntensity: 0,
  });
  setEngraving(material, relief);
  return material;
}

export function setEngraving(material: MeshStandardMaterial, relief: Relief) {
  material.map = relief.colour;
  material.normalMap = relief.normal;
  material.roughnessMap = relief.rough;
}

/** The rim and loop of an empty place, as a jeweller leaves a setting open for its stone. */
export function settingMaterial() {
  return new MeshStandardMaterial(SETTING);
}

/** The floor of an empty place, in the colour of the stage. */
export function unpaidMaterial(color: Color, normal: Texture | null) {
  return new MeshStandardMaterial({
    color,
    metalness: UNPAID.metalness,
    roughness: UNPAID.roughness,
    normalMap: normal,
  });
}

/** One coin ready to place: a group holding the rim, the two faces and, if asked for, the loop. */
export type Coin = {
  group: Group;
  rim: Mesh;
  front: Mesh;
  back: Mesh;
  loop: Mesh | null;
};

export function makeCoin(
  shapes: CoinShapes,
  materials: {
    rim: MeshStandardMaterial;
    front: MeshStandardMaterial;
    back: MeshStandardMaterial;
    loop: MeshStandardMaterial | null;
  },
): Coin {
  const group = new Group();
  // Spin first about the coin's own upright, then tilt, then turn in the picture plane.
  group.rotation.order = "ZXY";
  const rim = new Mesh(shapes.rim, materials.rim);
  const front = new Mesh(shapes.front, materials.front);
  const back = new Mesh(shapes.back, materials.back);
  group.add(rim, front, back);
  let loop: Mesh | null = null;
  if (materials.loop) {
    loop = new Mesh(shapes.loop, materials.loop);
    group.add(loop);
  }
  return { group, rim, front, back, loop };
}

export function dressCoin(
  coin: Coin,
  materials: {
    rim: MeshStandardMaterial;
    front: MeshStandardMaterial;
    back: MeshStandardMaterial;
    loop: MeshStandardMaterial;
  },
) {
  coin.rim.material = materials.rim;
  coin.front.material = materials.front;
  coin.back.material = materials.back;
  if (coin.loop) coin.loop.material = materials.loop;
}
