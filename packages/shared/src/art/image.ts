// Indexed pixel images for the placeholder art generator (§19.6). DOM-free: runs in browser, worker and node.
// One byte per pixel = palette index (data/palette.ts); 255 = transparent. Alpha is therefore always 0 or 255
// (§19.1 rule 8: no alpha gradients — use dithering instead).

import { BAYER4, OUTLINE_INDEX, PALETTE_RGBA32, TRANSPARENT, rampLUT32, type RampDef } from '../data/palette';

export const CLEAR = TRANSPARENT;

export interface IndexedImage {
  readonly w: number;
  readonly h: number;
  readonly px: Uint8Array;
}

export function createImage(w: number, h: number, fill = CLEAR): IndexedImage {
  const px = new Uint8Array(w * h);
  if (fill !== 0) px.fill(fill);
  return { w, h, px };
}

export function cloneImage(img: IndexedImage): IndexedImage {
  return { w: img.w, h: img.h, px: img.px.slice() };
}

export function getPx(img: IndexedImage, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= img.w || y >= img.h) return CLEAR;
  return img.px[y * img.w + x];
}

export function setPx(img: IndexedImage, x: number, y: number, c: number): void {
  if (x < 0 || y < 0 || x >= img.w || y >= img.h) return;
  img.px[y * img.w + x] = c;
}

/** Set only if the pixel is currently opaque (paint "on top of" existing art). */
export function setPxIfOpaque(img: IndexedImage, x: number, y: number, c: number): void {
  if (getPx(img, x, y) !== CLEAR) setPx(img, x, y, c);
}

export function fillRect(img: IndexedImage, x: number, y: number, w: number, h: number, c: number): void {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) setPx(img, i, j, c);
}

export function strokeRect(img: IndexedImage, x: number, y: number, w: number, h: number, c: number): void {
  for (let i = x; i < x + w; i++) {
    setPx(img, i, y, c);
    setPx(img, i, y + h - 1, c);
  }
  for (let j = y; j < y + h; j++) {
    setPx(img, x, j, c);
    setPx(img, x + w - 1, j, c);
  }
}

/** Bresenham line (inclusive). */
export function line(img: IndexedImage, x0: number, y0: number, x1: number, y1: number, c: number): void {
  let x = x0;
  let y = y0;
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    setPx(img, x, y, c);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

/** Filled ellipse by pixel-center test, centered at (cx, cy) (may be fractional), radii rx, ry. */
export function fillEllipse(img: IndexedImage, cx: number, cy: number, rx: number, ry: number, c: number): void {
  const x0 = Math.floor(cx - rx - 1);
  const x1 = Math.ceil(cx + rx + 1);
  const y0 = Math.floor(cy - ry - 1);
  const y1 = Math.ceil(cy + ry + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) setPx(img, x, y, c);
    }
  }
}

/** Ellipse ring (1 px) by pixel-center test. */
export function strokeEllipse(img: IndexedImage, cx: number, cy: number, rx: number, ry: number, c: number): void {
  const x0 = Math.floor(cx - rx - 1);
  const x1 = Math.ceil(cx + rx + 1);
  const y0 = Math.floor(cy - ry - 1);
  const y1 = Math.ceil(cy + ry + 1);
  const inside = (x: number, y: number) => {
    const dx = (x + 0.5 - cx) / rx;
    const dy = (y + 0.5 - cy) / ry;
    return dx * dx + dy * dy <= 1;
  };
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) setPx(img, x, y, c);
    }
  }
}

/** Copy opaque pixels of `src` onto `dst` at (dx, dy). */
export function blit(dst: IndexedImage, src: IndexedImage, dx: number, dy: number, mirror = false): void {
  for (let y = 0; y < src.h; y++) {
    const ty = y + dy;
    if (ty < 0 || ty >= dst.h) continue;
    for (let x = 0; x < src.w; x++) {
      const c = src.px[y * src.w + (mirror ? src.w - 1 - x : x)];
      if (c === CLEAR) continue;
      const tx = x + dx;
      if (tx < 0 || tx >= dst.w) continue;
      dst.px[ty * dst.w + tx] = c;
    }
  }
}

/** Copy opaque pixels with an integer upscale (nearest neighbour). */
export function blitScaled(dst: IndexedImage, src: IndexedImage, dx: number, dy: number, k: number): void {
  for (let y = 0; y < src.h * k; y++) {
    const ty = y + dy;
    if (ty < 0 || ty >= dst.h) continue;
    for (let x = 0; x < src.w * k; x++) {
      const c = src.px[((y / k) | 0) * src.w + ((x / k) | 0)];
      if (c === CLEAR) continue;
      const tx = x + dx;
      if (tx < 0 || tx >= dst.w) continue;
      dst.px[ty * dst.w + tx] = c;
    }
  }
}

/** Horizontal mirror (used for "draw 9, mirror 7" directions, §19.1 rule 4). */
export function mirrorX(img: IndexedImage): IndexedImage {
  const out = createImage(img.w, img.h);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) out.px[y * img.w + x] = img.px[y * img.w + img.w - 1 - x];
  return out;
}

/** Integer nearest-neighbour upscale. */
export function scaleImage(img: IndexedImage, k: number): IndexedImage {
  const out = createImage(img.w * k, img.h * k);
  blitScaled(out, img, 0, 0, k);
  return out;
}

/**
 * 1-px outline around the opaque silhouette (§19.1 rule 11 / §19.3 readability): every transparent pixel that
 * touches an opaque pixel (4-neighbourhood, or 8 with `diagonal`) becomes `color`. Returns a new image.
 */
export function outline(img: IndexedImage, color = OUTLINE_INDEX, diagonal = false): IndexedImage {
  const out = cloneImage(img);
  const { w, h, px } = img;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[y * w + x] !== CLEAR) continue;
      let touch = false;
      for (let dy = -1; dy <= 1 && !touch; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (!diagonal && dx !== 0 && dy !== 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const c = px[ny * w + nx];
          if (c !== CLEAR && c !== color) {
            touch = true;
            break;
          }
        }
      }
      if (touch) out.px[y * w + x] = color;
    }
  }
  return out;
}

/** Bayer 4×4 test: true if (x, y) is on for coverage level 0..16. */
export function dither(x: number, y: number, level: number): boolean {
  return BAYER4[(y & 3) * 4 + (x & 3)] < level;
}

/** Dithered fill: paints `c` on pixels where the Bayer threshold is below `level` (0..16). */
export function ditherRect(img: IndexedImage, x: number, y: number, w: number, h: number, c: number, level: number, onlyOpaque = false): void {
  for (let j = y; j < y + h; j++) {
    for (let i = x; i < x + w; i++) {
      if (!dither(i, j, level)) continue;
      if (onlyOpaque && getPx(img, i, j) === CLEAR) continue;
      setPx(img, i, j, c);
    }
  }
}

/** Remap every pixel through a 256-entry LUT (palette swaps, fog/night darkening). */
export function remap(img: IndexedImage, lut: ArrayLike<number>): IndexedImage {
  const out = createImage(img.w, img.h);
  for (let i = 0; i < img.px.length; i++) out.px[i] = lut[img.px[i]];
  return out;
}

/** Silhouette: every opaque pixel becomes `c` (shadows, disabled cameos). */
export function silhouette(img: IndexedImage, c: number, ditherLevel = 16): IndexedImage {
  const out = createImage(img.w, img.h);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (img.px[y * img.w + x] !== CLEAR && dither(x, y, ditherLevel)) out.px[y * img.w + x] = c;
    }
  }
  return out;
}

export function countOpaque(img: IndexedImage): number {
  let n = 0;
  for (let i = 0; i < img.px.length; i++) if (img.px[i] !== CLEAR) n++;
  return n;
}

export function countWhere(img: IndexedImage, pred: (c: number) => boolean): number {
  let n = 0;
  for (let i = 0; i < img.px.length; i++) if (pred(img.px[i])) n++;
  return n;
}

export function imagesEqual(a: IndexedImage, b: IndexedImage): boolean {
  if (a.w !== b.w || a.h !== b.h) return false;
  for (let i = 0; i < a.px.length; i++) if (a.px[i] !== b.px[i]) return false;
  return true;
}

/** Translate content by (dx, dy) (pixels shifted out are lost). */
export function shiftImage(img: IndexedImage, dx: number, dy: number): IndexedImage {
  const out = createImage(img.w, img.h);
  blit(out, img, dx, dy);
  return out;
}

/**
 * Convert to RGBA bytes (R,G,B,A per pixel). Team ramp indices are swapped for `ramp` when given, otherwise
 * kept as the magenta placeholders. Transparent pixels are (0,0,0,0).
 */
export function toRGBA(img: IndexedImage, ramp: RampDef | null = null, out?: Uint8Array): Uint8Array {
  const bytes = out ?? new Uint8Array(img.w * img.h * 4);
  const u32 = new Uint32Array(bytes.buffer, bytes.byteOffset, img.w * img.h);
  const lut = ramp ? rampLUT32(ramp) : PALETTE_RGBA32;
  for (let i = 0; i < img.px.length; i++) u32[i] = lut[img.px[i]];
  return bytes;
}
