import {
  CanvasTexture,
  DataTexture,
  FloatType,
  GLSL3,
  HalfFloatType,
  Mesh,
  NearestFilter,
  NoBlending,
  OrthographicCamera,
  PlaneGeometry,
  RawShaderMaterial,
  RedFormat,
  RGBAFormat,
  Scene,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  Color,
} from "three";
import type { WebGLRenderer } from "three";

/** The numbers one engraving is developed with. Colours are sRGB bytes. */
export type Development = {
  strength: number;
  haloRadius: number;
  lustre: number;
  field: readonly number[];
  raised: readonly number[];
  halo: readonly number[];
  roughField: number;
  roughRaised: number;
};

type Picture = {
  canvas: HTMLCanvasElement;
  pen: CanvasRenderingContext2D;
  texture: CanvasTexture;
  height: WebGLRenderTarget;
  blurred: [WebGLRenderTarget, WebGLRenderTarget];
};

const HEADER = "precision highp float;\nprecision highp int;\nprecision highp sampler2D;\n";

const VERTEX = `
in vec3 position;
void main() { gl_Position = vec4(position, 1.0); }
`;

/** Pass one: the 1 px blur of the picture, and the raised share of every pixel. Rows stay as they are in the picture. */
const HEIGHT = `${HEADER}
uniform sampler2D uPicture;
uniform int uSize;
out vec4 outValue;
float raw(int x, int y) { return texelFetch(uPicture, clamp(ivec2(x, y), ivec2(0), ivec2(uSize - 1)), 0).r; }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float h = 0.0;
  for (int j = -1; j <= 1; j += 1) {
    for (int i = -1; i <= 1; i += 1) h += float((2 - abs(i)) * (2 - abs(j))) * raw(c.x + i, c.y + j);
  }
  h /= 16.0;
  float t = clamp(h * 2.0 - 1.0, 0.0, 1.0);
  outValue = vec4(h, t * t * (3.0 - 2.0 * t), 0.0, 1.0);
}
`;

/** Passes two to five: a running average of the raised share, one direction at a time, twice over. */
const BLUR = `${HEADER}
uniform sampler2D uSource;
uniform ivec2 uAxis;
uniform int uRadius;
uniform int uSize;
out vec4 outValue;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float sum = 0.0;
  for (int k = -uRadius; k <= uRadius; k += 1) {
    sum += texelFetch(uSource, clamp(c + uAxis * k, ivec2(0), ivec2(uSize - 1)), 0).g;
  }
  float v = sum / float(2 * uRadius + 1);
  outValue = vec4(v, v, v, 1.0);
}
`;

/** The last pass writes all three maps at once. Rows are turned over because a texture starts at its bottom. */
const DEVELOP = `${HEADER}
uniform sampler2D uHeight;
uniform sampler2D uHalo;
uniform sampler2D uSpokes;
uniform int uSize;
uniform int uSpokeCount;
uniform float uStrength;
uniform float uLustre;
uniform vec3 uField;
uniform vec3 uRaised;
uniform vec3 uHaloColour;
uniform float uRoughField;
uniform float uRoughRaised;
layout(location = 0) out vec4 outColour;
layout(location = 1) out vec4 outNormal;
layout(location = 2) out vec4 outRough;

float at(int x, int y) { return texelFetch(uHeight, clamp(ivec2(x, y), ivec2(0), ivec2(uSize - 1)), 0).r; }
vec3 linearOf(vec3 c) { return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, step(c, vec3(0.04045))); }

void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  int x = cell.x;
  int y = uSize - 1 - cell.y;
  float gx = (at(x + 1, y - 1) + 2.0 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2.0 * at(x - 1, y) - at(x - 1, y + 1)) / 8.0;
  float gy = (at(x - 1, y + 1) + 2.0 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2.0 * at(x, y - 1) - at(x + 1, y - 1)) / 8.0;
  float m = texelFetch(uHeight, ivec2(x, y), 0).g;
  float halo = texelFetch(uHalo, ivec2(x, y), 0).g;

  float dx = float(x) - float(uSize) / 2.0;
  float dy = float(uSize) / 2.0 - float(y);
  float away = length(vec2(dx, dy));
  float turn = away == 0.0 ? 0.0 : fract(atan(dy, dx) / 6.28318530718 + 1.0);
  int spoke = min(int(floor(turn * float(uSpokeCount))), uSpokeCount - 1);
  away = away == 0.0 ? 1.0 : away;
  float lean = texelFetch(uSpokes, ivec2(spoke, 0), 0).r * uLustre * (1.0 - m) * min(1.0, away / (float(uSize) * 0.12));
  vec3 n = normalize(vec3(-gx * uStrength - (dy / away) * lean, gy * uStrength + (dx / away) * lean, 1.0));
  outNormal = vec4(n * 0.5 + 0.5, 1.0);

  float dark = clamp((halo - m) * 2.4, 0.0, 1.0);
  vec3 lit = mix(uField, uRaised, m);
  outColour = vec4(linearOf(mix(lit, uHaloColour, dark)), 1.0);

  float roughness = mix(uRoughField, uRoughRaised, m);
  outRough = vec4(vec3(roughness), 1.0);
}
`;

/**
 * Turns the engraved picture of a coin face into its three maps on the
 * graphics card. The page only draws the picture and uploads it, so engraving
 * a face takes a few milliseconds instead of a second.
 */
export class Press {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: Mesh;
  private readonly height: RawShaderMaterial;
  private readonly blur: RawShaderMaterial;
  private readonly develop: RawShaderMaterial;
  private readonly spokes: DataTexture;
  private readonly pictures = new Map<number, Picture>();

  constructor(renderer: WebGLRenderer, spokes: Float32Array) {
    this.renderer = renderer;
    if (!renderer.extensions.has("EXT_color_buffer_float") && !renderer.extensions.has("EXT_color_buffer_half_float")) {
      throw new Error("This graphics card cannot draw into half float pictures");
    }
    const make = (fragmentShader: string, uniforms: RawShaderMaterial["uniforms"]) =>
      new RawShaderMaterial({
        glslVersion: GLSL3,
        vertexShader: VERTEX,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
        blending: NoBlending,
      });
    this.height = make(HEIGHT, { uPicture: { value: null }, uSize: { value: 0 } });
    this.blur = make(BLUR, { uSource: { value: null }, uAxis: { value: new Vector2(1, 0) }, uRadius: { value: 2 }, uSize: { value: 0 } });
    this.develop = make(DEVELOP, {
      uHeight: { value: null },
      uHalo: { value: null },
      uSpokes: { value: null },
      uSize: { value: 0 },
      uSpokeCount: { value: spokes.length },
      uStrength: { value: 1 },
      uLustre: { value: 0 },
      uField: { value: new Vector3() },
      uRaised: { value: new Vector3() },
      uHaloColour: { value: new Vector3() },
      uRoughField: { value: 0 },
      uRoughRaised: { value: 0 },
    });
    this.spokes = new DataTexture(spokes, spokes.length, 1, RedFormat, FloatType);
    this.spokes.minFilter = NearestFilter;
    this.spokes.magFilter = NearestFilter;
    this.spokes.needsUpdate = true;
    this.develop.uniforms.uSpokes!.value = this.spokes;

    const plane = new PlaneGeometry(2, 2);
    this.quad = new Mesh(plane, this.height);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** The canvas an engraving is drawn on, one for each size. */
  pen(size: number) {
    return this.picture(size).pen;
  }

  /** Builds the three shaders without blocking the page. */
  compile() {
    const probe = new Scene();
    for (const material of [this.height, this.blur, this.develop]) {
      const mesh = new Mesh(this.quad.geometry, material);
      mesh.frustumCulled = false;
      probe.add(mesh);
    }
    return this.renderer.compileAsync(probe, this.camera);
  }

  /** Reads the picture drawn on `pen(size)` and writes the colour, normal and roughness maps into `target`. */
  engrave(size: number, target: WebGLRenderTarget, look: Development) {
    const picture = this.picture(size);
    picture.texture.needsUpdate = true;
    const { renderer } = this;

    const was = {
      target: renderer.getRenderTarget(),
      face: renderer.getActiveCubeFace(),
      level: renderer.getActiveMipmapLevel(),
      viewport: renderer.getViewport(new Vector4()),
      clear: renderer.getClearColor(new Color()),
      alpha: renderer.getClearAlpha(),
      auto: renderer.autoClear,
      tone: renderer.toneMapping,
    };
    renderer.autoClear = false;

    const run = (material: RawShaderMaterial, into: WebGLRenderTarget) => {
      this.quad.material = material;
      renderer.setRenderTarget(into);
      renderer.render(this.scene, this.camera);
    };

    this.height.uniforms.uPicture!.value = picture.texture;
    this.height.uniforms.uSize!.value = size;
    run(this.height, picture.height);

    const [a, b] = picture.blurred;
    const blurUniforms = this.blur.uniforms;
    blurUniforms.uSize!.value = size;
    blurUniforms.uRadius!.value = look.haloRadius;
    // Two running averages, each along one axis then the other.
    const passes: [WebGLRenderTarget, WebGLRenderTarget, number, number][] = [
      [picture.height, a, 1, 0],
      [a, b, 0, 1],
      [b, a, 1, 0],
      [a, b, 0, 1],
    ];
    for (const [from, into, x, y] of passes) {
      blurUniforms.uSource!.value = from.texture;
      (blurUniforms.uAxis!.value as Vector2).set(x, y);
      run(this.blur, into);
    }

    const u = this.develop.uniforms;
    u.uHeight!.value = picture.height.texture;
    u.uHalo!.value = b.texture;
    u.uSize!.value = size;
    u.uStrength!.value = look.strength;
    u.uLustre!.value = look.lustre;
    (u.uField!.value as Vector3).fromArray(look.field.map((v) => v / 255));
    (u.uRaised!.value as Vector3).fromArray(look.raised.map((v) => v / 255));
    (u.uHaloColour!.value as Vector3).fromArray(look.halo.map((v) => v / 255));
    u.uRoughField!.value = look.roughField;
    u.uRoughRaised!.value = look.roughRaised;
    run(this.develop, target);

    renderer.setRenderTarget(was.target, was.face, was.level);
    renderer.setViewport(was.viewport);
    renderer.setClearColor(was.clear, was.alpha);
    renderer.autoClear = was.auto;
    renderer.toneMapping = was.tone;
  }

  dispose() {
    for (const picture of this.pictures.values()) {
      picture.texture.dispose();
      picture.height.dispose();
      picture.blurred[0].dispose();
      picture.blurred[1].dispose();
    }
    this.pictures.clear();
    this.spokes.dispose();
    this.height.dispose();
    this.blur.dispose();
    this.develop.dispose();
    this.quad.geometry.dispose();
  }

  private picture(size: number): Picture {
    const found = this.pictures.get(size);
    if (found) return found;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const pen = canvas.getContext("2d");
    if (!pen) throw new Error("no 2d canvas");
    const texture = new CanvasTexture(canvas);
    texture.flipY = false;
    texture.minFilter = NearestFilter;
    texture.magFilter = NearestFilter;
    texture.generateMipmaps = false;
    const middle = () =>
      new WebGLRenderTarget(size, size, {
        type: HalfFloatType,
        format: RGBAFormat,
        minFilter: NearestFilter,
        magFilter: NearestFilter,
        depthBuffer: false,
        generateMipmaps: false,
      });
    const made = { canvas, pen, texture, height: middle(), blurred: [middle(), middle()] as [WebGLRenderTarget, WebGLRenderTarget] };
    this.pictures.set(size, made);
    return made;
  }
}
