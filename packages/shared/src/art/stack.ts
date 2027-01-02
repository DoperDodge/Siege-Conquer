// Voxel "sprite stacking" rasterizer for placeholder vehicles, aircraft and structures (§19.6).
//
// A model is a small voxel grid (x = forward, y = right, z = up; 1 voxel = 1 native pixel). Each of the 16
// directions is rasterized ONCE at generation time with nearest sampling into its own pre-drawn frame, so the
// game never rotates sprites (§19.1 rule 4). Projection is 3/4 oblique: each z layer moves 1 px up on screen.
// Shading is palette-indexed: top faces use the material color, visible sides a darker partner, top rims a
// lighter partner; no blending ever happens, so every pixel stays on the master palette / team ramp.
//
// Angles use the integer trig tables (math/trig.ts) so output is identical in every JS engine.

import { cosInt, sinInt, TRIG_ONE } from '../math/trig';
import { SHADOW_LUT, TEAM_RAMP_BASE } from '../data/palette';
import { CLEAR, createImage, type IndexedImage } from './image';

/** Material id = palette index + 1 (0 = empty). Ids ≥ MARKER_BASE are per-frame markers (see remap). */
export const MARKER_BASE = 100;
export function mat(paletteIndex: number): number {
  return paletteIndex + 1;
}

export interface Voxels {
  sx: number;
  sy: number;
  sz: number;
  data: Uint8Array;
}

export function voxels(sx: number, sy: number, sz: number): Voxels {
  return { sx, sy, sz, data: new Uint8Array(sx * sy * sz) };
}

export function vget(v: Voxels, x: number, y: number, z: number): number {
  if (x < 0 || y < 0 || z < 0 || x >= v.sx || y >= v.sy || z >= v.sz) return 0;
  return v.data[(z * v.sy + y) * v.sx + x];
}

export function vset(v: Voxels, x: number, y: number, z: number, m: number): void {
  if (x < 0 || y < 0 || z < 0 || x >= v.sx || y >= v.sy || z >= v.sz) return;
  v.data[(z * v.sy + y) * v.sx + x] = m;
}

/** Fill the half-open box [x0,x1) × [y0,y1) × [z0,z1). */
export function vbox(v: Voxels, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, m: number): void {
  for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) vset(v, x, y, z, m);
}

/** Vertical cylinder centred at (cx, cy) (may be fractional) with radius r over [z0, z1). */
export function vcyl(v: Voxels, cx: number, cy: number, r: number, z0: number, z1: number, m: number): void {
  const r2 = r * r;
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) for (let z = z0; z < z1; z++) vset(v, x, y, z, m);
    }
  }
}

/** Dome / ellipsoid cap: radius r at z0 shrinking to 0 at z0+h. */
export function vdome(v: Voxels, cx: number, cy: number, r: number, z0: number, h: number, m: number): void {
  for (let k = 0; k < h; k++) {
    const t = (k + 0.5) / h;
    const rr = r * Math.sqrt(Math.max(0, 1 - t * t));
    vcyl(v, cx, cy, rr, z0 + k, z0 + k + 1, m);
  }
}

/** Polygon prism: fills cells whose centre lies inside the polygon (model x/y) over [z0, z1). */
export function vpoly(v: Voxels, pts: readonly (readonly [number, number])[], z0: number, z1: number, m: number): void {
  for (let y = 0; y < v.sy; y++) {
    for (let x = 0; x < v.sx; x++) {
      if (pointInPoly(x + 0.5, y + 0.5, pts)) for (let z = z0; z < z1; z++) vset(v, x, y, z, m);
    }
  }
}

function pointInPoly(px: number, py: number, pts: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ------------------------------------------------------------------------------------------- shading tables

/** Side (darker) partner of a top color. Hand-picked along Resurrect-64 hue ramps; fallback SHADOW_LUT. */
const SIDE: Record<number, number> = {
  0: 0, 1: 0, 2: 1, 3: 5, 4: 3, 5: 1, 6: 2, 7: 6, 8: 7, 9: 8,
  10: 49, 11: 10, 12: 11, 13: 12, 14: 10, 15: 14, 16: 20, 17: 21, 18: 17, 19: 49, 20: 10, 21: 20, 22: 21, 23: 22,
  24: 0, 25: 24, 26: 25, 27: 26, 28: 27, 29: 35, 30: 29, 31: 30, 32: 31, 33: 32, 34: 0, 35: 34, 36: 35, 37: 36, 38: 37,
  39: 35, 40: 39, 41: 40, 42: 41, 43: 42, 44: 1, 45: 44, 46: 45, 47: 46, 48: 47, 49: 0, 50: 49, 51: 50, 52: 51, 53: 52,
  54: 49, 55: 54, 56: 55, 57: 56, 58: 49, 59: 58, 60: 59, 61: 56, 62: 61, 63: 62,
};
/** Rim-highlight (lighter) partner of a top color. */
const HI: Record<number, number> = {
  0: 1, 1: 2, 2: 6, 3: 4, 4: 8, 5: 6, 6: 7, 7: 8, 8: 9, 9: 9,
  10: 11, 11: 12, 12: 13, 13: 62, 14: 15, 15: 61, 16: 17, 17: 18, 18: 28, 19: 20, 20: 21, 21: 22, 22: 23, 23: 63,
  24: 25, 25: 26, 26: 27, 27: 28, 28: 9, 29: 30, 30: 31, 31: 32, 32: 33, 33: 28, 34: 35, 35: 36, 36: 37, 37: 38, 38: 8,
  39: 40, 40: 41, 41: 42, 42: 43, 43: 9, 44: 45, 45: 46, 46: 47, 47: 48, 48: 9, 49: 50, 50: 51, 51: 52, 52: 53, 53: 9,
  54: 55, 55: 56, 56: 57, 57: 63, 58: 59, 59: 60, 60: 61, 61: 62, 62: 63, 63: 9,
};

export function sideColor(c: number): number {
  if (c >= TEAM_RAMP_BASE && c < TEAM_RAMP_BASE + 4) return c === TEAM_RAMP_BASE ? c : c - 1;
  return SIDE[c] ?? SHADOW_LUT[c];
}
export function hiColor(c: number): number {
  if (c >= TEAM_RAMP_BASE && c < TEAM_RAMP_BASE + 4) return c === TEAM_RAMP_BASE + 3 ? c : c + 1;
  return HI[c] ?? c;
}

// ------------------------------------------------------------------------------------------------ rendering

export interface StackRenderOptions {
  /** Canvas size. */
  w: number;
  h: number;
  /** Screen position of the model's ground centre (x = sx/2, y = sy/2, z = 0). */
  ax: number;
  ay: number;
  /** Extra screen lift in pixels (draws the model higher, e.g. turret on a hull). */
  lift?: number;
  /** Per-frame marker remap: material id → material id (0 hides the voxel). */
  remap?: (m: number) => number;
  /** Only voxels with z < zMax are drawn (construction stages). */
  zMax?: number;
  /** Disable side/rim shading (flat silhouettes). */
  flat?: boolean;
}

const enum Face {
  None = 0,
  Top = 1,
  Side = 2,
}

/**
 * Rasterize a voxel model facing `angle` (0..1023, 0 = east, clockwise on screen) into a new indexed image.
 * Painter-correct for the oblique projection: per pixel, the highest voxel along the view ray wins.
 */
export function renderStack(v: Voxels, angle: number, o: StackRenderOptions): IndexedImage {
  const img = createImage(o.w, o.h);
  const zbuf = new Int16Array(o.w * o.h).fill(-1);
  const face = new Uint8Array(o.w * o.h);
  const c = cosInt(angle) / TRIG_ONE;
  const s = sinInt(angle) / TRIG_ONE;
  const hx = v.sx / 2;
  const hy = v.sy / 2;
  const lift = o.lift ?? 0;
  const zTop = Math.min(v.sz, o.zMax ?? v.sz);
  for (let py = 0; py < o.h; py++) {
    for (let px = 0; px < o.w; px++) {
      const gx = px + 0.5 - o.ax;
      for (let z = zTop - 1; z >= 0; z--) {
        const gy = py + 0.5 - o.ay + z + lift;
        const mx = gx * c + gy * s;
        const my = -gx * s + gy * c;
        const ix = Math.floor(mx + hx);
        const iy = Math.floor(my + hy);
        let m = vget(v, ix, iy, z);
        if (m === 0) continue;
        if (m >= MARKER_BASE) m = o.remap ? o.remap(m) : 0;
        if (m === 0) continue;
        const above = z + 1 < zTop ? vget(v, ix, iy, z + 1) : 0;
        const aboveVisible = above !== 0 && (above < MARKER_BASE || (o.remap ? o.remap(above) : 0) !== 0);
        const top = m - 1;
        const i = py * o.w + px;
        const f = aboveVisible ? Face.Side : Face.Top;
        img.px[i] = o.flat ? top : f === Face.Side ? sideColor(top) : top;
        zbuf[i] = z;
        face[i] = f;
        break;
      }
    }
  }
  if (!o.flat) {
    // Rim light: top-face pixels whose screen-up neighbour is empty or lower get the lighter partner.
    for (let py = 0; py < o.h; py++) {
      for (let px = 0; px < o.w; px++) {
        const i = py * o.w + px;
        if (face[i] !== Face.Top) continue;
        const up = py > 0 ? zbuf[i - o.w] : -1;
        if (up < zbuf[i]) img.px[i] = hiColor(img.px[i]);
      }
    }
  }
  return img;
}

/** Flat ground footprint (all z collapsed) as a mask image, for aircraft shadows. */
export function renderFootprint(v: Voxels, angle: number, o: Pick<StackRenderOptions, 'w' | 'h' | 'ax' | 'ay'>, color: number): IndexedImage {
  const img = createImage(o.w, o.h);
  const c = cosInt(angle) / TRIG_ONE;
  const s = sinInt(angle) / TRIG_ONE;
  for (let py = 0; py < o.h; py++) {
    for (let px = 0; px < o.w; px++) {
      const gx = px + 0.5 - o.ax;
      const gy = py + 0.5 - o.ay;
      const ix = Math.floor(gx * c + gy * s + v.sx / 2);
      const iy = Math.floor(-gx * s + gy * c + v.sy / 2);
      for (let z = 0; z < v.sz; z++) {
        const m = vget(v, ix, iy, z);
        if (m !== 0) {
          img.px[py * o.w + px] = color;
          break;
        }
      }
    }
  }
  return img;
}

/** Screen-space offset of a model point (forward f, right r, height z) for a direction angle. */
export function projectPoint(angle: number, f: number, r: number, z: number): { x: number; y: number } {
  const c = cosInt(angle) / TRIG_ONE;
  const s = sinInt(angle) / TRIG_ONE;
  return { x: f * c - r * s, y: f * s + r * c - z };
}

/** True if any opaque pixel touches the canvas border (content was probably clipped). */
export function touchesBorder(img: IndexedImage): boolean {
  for (let x = 0; x < img.w; x++) if (img.px[x] !== CLEAR || img.px[(img.h - 1) * img.w + x] !== CLEAR) return true;
  for (let y = 0; y < img.h; y++) if (img.px[y * img.w] !== CLEAR || img.px[y * img.w + img.w - 1] !== CLEAR) return true;
  return false;
}
