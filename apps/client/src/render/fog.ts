// Fog of war layer (§12.1, §21.7 step 6, §19.1 rule 8): a 1-texel-per-tile fog-state texture and a full-target
// shader pass over the native-resolution world image.
//
// Per native pixel (world px wx, wy):
//  - the visible / explored state of the 4 nearest tile centres is interpolated bilinearly, sharpened ×2 (so the
//    transition spans the 8 px around a tile edge) and compared against the 4×4 Bayer threshold of the pixel's
//    WORLD coordinate (the dither pattern is glued to the ground, it never crawls when the camera moves);
//  - shroud (never explored, or outside the map) → palette index 0 (black, §12.1);
//  - fog (explored, not visible) → the pixel's palette color remapped through FOG_LUT (a palette-LUT shift, not
//    alpha); at night visible pixels go through NIGHT_LUT instead (§12.7);
//  - otherwise the pixel is untouched.
// Every output color is a master palette color, and all the arithmetic is on exact binary fractions, so the CPU
// reference `fogDecision` below gives bit-identical answers (unit-tested).
//
// The LUT texture maps a color to its darkened color by its top 4 bits per channel: the 64 master colors are all
// distinct at that precision (checked by the tests), so the lookup is exact for every on-palette input.
import { BAYER4, FOG_LUT, MASTER_COUNT, MASTER_PALETTE, NIGHT_LUT, SHROUD_INDEX, colorDistance } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_VISIBLE } from '@fallpoint/shared/net/index';
import { BufferImageSource, GlProgram, Mesh, MeshGeometry, Shader, Texture, type TextureSource } from 'pixi.js';

/** Sharpening of the interpolated fog field: 2 → an 8 px dithered band across each tile edge. */
export const FOG_EDGE_SHARPNESS = 2;
/** LUT rows: 0 = fog, 1 = night. */
export const LUT_FOG = 0;
export const LUT_NIGHT = 1;

/** 12-bit LUT key of an RGB color (top 4 bits per channel). */
export function lutKey(rgb: number): number {
  return (((rgb >> 20) & 15) << 8) | (((rgb >> 12) & 15) << 4) | ((rgb >> 4) & 15);
}

/** Nearest master palette index to an RGB color. */
function nearestMaster(rgb: number): number {
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < MASTER_COUNT; i++) {
    const d = colorDistance(rgb, MASTER_PALETTE[i]);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

/**
 * RGBA bytes of a 64 × (64·luts) LUT texture: texel (key & 63, (key >> 6) + 64·row) holds the color that master
 * color `key` becomes through `luts[row]`. Keys of off-palette colors fall back to their nearest master color.
 */
export function buildLutRGBA(luts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(64 * 64 * luts.length * 4);
  // Bucket → master index (exact for palette colors; nearest for the rest).
  const bucket = new Int16Array(4096).fill(-1);
  for (let i = 0; i < MASTER_COUNT; i++) bucket[lutKey(MASTER_PALETTE[i])] = i;
  for (let k = 0; k < 4096; k++) {
    if (bucket[k] >= 0) continue;
    const r = ((k >> 8) & 15) * 17;
    const g = ((k >> 4) & 15) * 17;
    const b = (k & 15) * 17;
    bucket[k] = nearestMaster((r << 16) | (g << 8) | b);
  }
  for (let row = 0; row < luts.length; row++) {
    const lut = luts[row];
    for (let k = 0; k < 4096; k++) {
      const to = lut[bucket[k]];
      const c = MASTER_PALETTE[to < MASTER_COUNT ? to : SHROUD_INDEX];
      const o = (row * 4096 + k) * 4;
      out[o] = (c >> 16) & 255;
      out[o + 1] = (c >> 8) & 255;
      out[o + 2] = c & 255;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Pixel outcome of the fog pass. */
export const FOG_PX_CLEAR = 0;
export const FOG_PX_FOG = 1;
export const FOG_PX_SHROUD = 2;

/**
 * CPU reference of the shader: what happens to world pixel (wx, wy) given per-tile FOG_* states. Used by tests
 * (and documents the shader's math step by step).
 */
export function fogDecision(fog: ArrayLike<number>, mapW: number, mapH: number, wx: number, wy: number): number {
  const fx = (wx + 0.5) / 16 - 0.5;
  const fy = (wy + 0.5) / 16 - 0.5;
  const tx0 = Math.floor(fx);
  const ty0 = Math.floor(fy);
  const ax = fx - tx0;
  const ay = fy - ty0;
  const vis = (tx: number, ty: number) => (tx < 0 || ty < 0 || tx >= mapW || ty >= mapH ? 0 : fog[ty * mapW + tx] === FOG_VISIBLE ? 1 : 0);
  const exp = (tx: number, ty: number) => (tx < 0 || ty < 0 || tx >= mapW || ty >= mapH ? 0 : fog[ty * mapW + tx] >= FOG_EXPLORED ? 1 : 0);
  const mix = (a: number, b: number, t: number) => a * (1 - t) + b * t;
  const bil = (f: (x: number, y: number) => number) => mix(mix(f(tx0, ty0), f(tx0 + 1, ty0), ax), mix(f(tx0, ty0 + 1), f(tx0 + 1, ty0 + 1), ax), ay);
  const sharpen = (v: number) => Math.min(1, Math.max(0, (v - 0.5) * FOG_EDGE_SHARPNESS + 0.5));
  const shroud = sharpen(1 - bil(exp));
  const fogged = sharpen(1 - bil(vis));
  const t = (BAYER4[(wy & 3) * 4 + (wx & 3)] + 0.5) / 16;
  if (shroud > t) return FOG_PX_SHROUD;
  if (fogged > t) return FOG_PX_FOG;
  return FOG_PX_CLEAR;
}

/** Pack FOG_* states into RGBA texels: R = visible, G = explored (255 / 0). */
export function packFogStates(fog: ArrayLike<number>, out: Uint32Array): void {
  // Little-endian RGBA bytes: R is the low byte.
  for (let i = 0; i < out.length; i++) {
    const f = fog[i];
    out[i] = f === FOG_VISIBLE ? 0xff00ffff : f === FOG_EXPLORED ? 0xff00ff00 : 0xff000000;
  }
}

const VERTEX = `
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
}
`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUV;
out vec4 finalColor;
uniform sampler2D uWorld;
uniform sampler2D uFog;
uniform sampler2D uLut;
// viewX, viewY (world px of texel 0,0), target w, h
uniform vec4 uView;
// mapW, mapH, night (0/1), sharpness
uniform vec4 uMap;
uniform vec3 uShroud;

const int BAYER[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);

vec2 st(int tx, int ty) {
  if (tx < 0 || ty < 0 || tx >= int(uMap.x) || ty >= int(uMap.y)) return vec2(0.0);
  vec4 f = texelFetch(uFog, ivec2(tx, ty), 0);
  return vec2(step(0.5, f.r), step(0.5, f.g));
}

vec3 lut(vec3 c, int row) {
  ivec3 q = ivec3(floor(c * 255.0 + 0.5)) >> 4;
  int k = (q.r << 8) | (q.g << 4) | q.b;
  return texelFetch(uLut, ivec2(k & 63, (k >> 6) + row * 64), 0).rgb;
}

void main() {
  ivec2 p = ivec2(floor(vUV * uView.zw));
  vec4 c = texelFetch(uWorld, p, 0);
  int wx = int(uView.x) + p.x;
  int wy = int(uView.y) + p.y;
  float fx = (float(wx) + 0.5) / 16.0 - 0.5;
  float fy = (float(wy) + 0.5) / 16.0 - 0.5;
  int tx0 = int(floor(fx));
  int ty0 = int(floor(fy));
  float ax = fx - float(tx0);
  float ay = fy - float(ty0);
  vec2 v = mix(mix(st(tx0, ty0), st(tx0 + 1, ty0), ax), mix(st(tx0, ty0 + 1), st(tx0 + 1, ty0 + 1), ax), ay);
  float shroud = clamp((0.5 - v.y) * uMap.w + 0.5, 0.0, 1.0);
  float fogged = clamp((0.5 - v.x) * uMap.w + 0.5, 0.0, 1.0);
  float t = (float(BAYER[(wy & 3) * 4 + (wx & 3)]) + 0.5) / 16.0;
  vec3 rgb = c.rgb;
  if (shroud > t) rgb = uShroud;
  else if (fogged > t) rgb = lut(rgb, 0);
  else if (uMap.z > 0.5) rgb = lut(rgb, 1);
  finalColor = vec4(rgb, 1.0);
}
`;

/**
 * The fog pass: a unit-quad Mesh (scaled to the target size) whose shader samples the world target, the fog-state
 * texture and the LUT texture. Render it into the final native target before the overlays.
 */
export class FogLayer {
  readonly mesh: Mesh<MeshGeometry, Shader>;
  private readonly lutTex: Texture;
  private fogTex: Texture | null = null;
  private fogData: Uint32Array | null = null;
  private fogW = 0;
  private fogH = 0;
  private version = -1;
  private readonly shader: Shader;

  constructor() {
    const lut = buildLutRGBA([FOG_LUT, NIGHT_LUT]);
    this.lutTex = new Texture({ source: new BufferImageSource({ resource: lut, width: 64, height: 128, scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' }) });
    const empty = new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1, scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' });
    this.fogTex = new Texture({ source: empty });
    const sh = MASTER_PALETTE[SHROUD_INDEX];
    this.shader = new Shader({
      glProgram: GlProgram.from({ vertex: VERTEX, fragment: FRAGMENT, name: 'fallpoint-fog', preferredFragmentPrecision: 'highp' }),
      resources: {
        uWorld: Texture.EMPTY.source,
        uFog: this.fogTex.source,
        uLut: this.lutTex.source,
        fogUniforms: {
          uView: { value: new Float32Array(4), type: 'vec4<f32>' },
          uMap: { value: new Float32Array([1, 1, 0, FOG_EDGE_SHARPNESS]), type: 'vec4<f32>' },
          uShroud: { value: new Float32Array([((sh >> 16) & 255) / 255, ((sh >> 8) & 255) / 255, (sh & 255) / 255]), type: 'vec3<f32>' },
        },
      },
    });
    const geometry = new MeshGeometry({
      positions: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    this.mesh = new Mesh({ geometry, shader: this.shader });
  }

  /** Upload the fog states when their version changed (1 texel per tile). */
  updateFog(fog: Uint8Array | null, mapW: number, mapH: number, version: number): void {
    if (!fog || (version === this.version && mapW === this.fogW && mapH === this.fogH)) return;
    this.version = version;
    if (!this.fogData || this.fogW !== mapW || this.fogH !== mapH) {
      const old = this.fogTex;
      this.fogW = mapW;
      this.fogH = mapH;
      const bytes = new Uint8Array(mapW * mapH * 4);
      this.fogData = new Uint32Array(bytes.buffer);
      packFogStates(fog, this.fogData);
      this.fogTex = new Texture({ source: new BufferImageSource({ resource: bytes, width: mapW, height: mapH, scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' }) });
      // Rebind before destroying the old texture (a destroyed source must not stay bound to the shader).
      this.shader.resources.uFog = this.fogTex.source;
      old?.destroy(true);
    } else {
      packFogStates(fog, this.fogData);
      this.fogTex!.source.update();
    }
    const u = this.shader.resources.fogUniforms.uniforms.uMap as Float32Array;
    u[0] = mapW;
    u[1] = mapH;
  }

  /** Point the pass at this frame's world target and view origin. */
  setView(world: TextureSource, viewX: number, viewY: number, w: number, h: number, night: boolean): void {
    this.shader.resources.uWorld = world;
    const v = this.shader.resources.fogUniforms.uniforms.uView as Float32Array;
    v[0] = viewX;
    v[1] = viewY;
    v[2] = w;
    v[3] = h;
    (this.shader.resources.fogUniforms.uniforms.uMap as Float32Array)[2] = night ? 1 : 0;
    this.mesh.scale.set(w, h);
  }

  /** Unbind the world target (call before destroying it, e.g. when the targets are recreated). */
  releaseWorld(): void {
    this.shader.resources.uWorld = Texture.EMPTY.source;
  }

  destroy(): void {
    const geometry = this.mesh.geometry;
    this.mesh.destroy();
    geometry.destroy();
    this.shader.destroy(false);
    this.lutTex.destroy(true);
    this.fogTex?.destroy(true);
    this.fogTex = null;
    this.fogData = null;
  }
}
