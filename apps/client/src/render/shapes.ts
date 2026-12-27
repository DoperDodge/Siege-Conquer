// Pixel-exact raster shapes for overlays and effects (§19.1: 1-px lines, dithered circles, no anti-aliasing). Pure.
//
// Lines are Bresenham runs (horizontal spans merged so a line costs few rectangles); circles are midpoint-circle
// outlines in angular order, optionally dotted (every other outline pixel) so rings read as "transparent"
// without alpha (§19.1 rule 8). Dotting by outline index, not by a checkerboard: a checkerboard would keep or
// drop whole 45° diagonal stretches of a circle.
import { TRANSPARENT } from '@fallpoint/shared/data/palette';
import type { IndexedImage } from '@fallpoint/shared/art/index';

/** Receives one horizontal run of a line: `len` pixels starting at (x, y). */
export type RunFn = (x: number, y: number, len: number) => void;

/**
 * Bresenham line from (x0, y0) to (x1, y1) inclusive (rounded to whole px), emitted as horizontal runs. With
 * `dash` > 0 only pixels whose step index i satisfies (i + phase) mod (2·dash) < dash are kept (dashed lines).
 * Allocation-free.
 */
export function lineRuns(x0: number, y0: number, x1: number, y1: number, run: RunFn, dash = 0, phase = 0): void {
  x0 = Math.round(x0);
  y0 = Math.round(y0);
  x1 = Math.round(x1);
  y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  const period = 2 * dash;
  const ph = dash > 0 ? ((phase % period) + period) % period : 0;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  // Current run: start x (first pixel visited), row, length.
  let rx = 0;
  let ry = 0;
  let rl = 0;
  const steps = Math.max(dx, -dy);
  for (let i = 0; i <= steps; i++) {
    const on = dash <= 0 || (i + ph) % period < dash;
    if (on && rl > 0 && ry === y && rx + sx * rl === x) rl++;
    else {
      if (rl > 0) run(sx > 0 ? rx : rx - rl + 1, ry, rl);
      rl = 0;
      if (on) {
        rx = x;
        ry = y;
        rl = 1;
      }
    }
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
  if (rl > 0) run(sx > 0 ? rx : rx - rl + 1, ry, rl);
}

const outlineCache = new Map<number, Int16Array>();

/**
 * Midpoint-circle outline of an integer radius ≥ 0 as (dx, dy) pairs in angular order (clockwise on screen from
 * east), without duplicates. Cached per radius.
 */
export function circleOutline(r: number): Int16Array {
  r = Math.max(0, Math.round(r));
  const hit = outlineCache.get(r);
  if (hit) return hit;
  // First octant (east → south-east on a y-down screen): x from r down, y from 0 up, while x ≥ y.
  const ox: number[] = [];
  const oy: number[] = [];
  let x = r;
  let y = 0;
  let err = 1 - r;
  while (x >= y) {
    ox.push(x);
    oy.push(y);
    y++;
    if (err < 0) err += 2 * y + 1;
    else {
      x--;
      err += 2 * (y - x) + 1;
    }
  }
  const n = ox.length;
  const pts: number[] = [];
  const seen = new Set<number>();
  const add = (dx: number, dy: number) => {
    const k = (dx + 32768) * 65536 + (dy + 32768);
    if (seen.has(k)) return;
    seen.add(k);
    pts.push(dx, dy);
  };
  // Eight octants, alternating direction so consecutive points stay adjacent around the circle.
  for (let i = 0; i < n; i++) add(ox[i], oy[i]);
  for (let i = n - 1; i >= 0; i--) add(oy[i], ox[i]);
  for (let i = 0; i < n; i++) add(-oy[i], ox[i]);
  for (let i = n - 1; i >= 0; i--) add(-ox[i], oy[i]);
  for (let i = 0; i < n; i++) add(-ox[i], -oy[i]);
  for (let i = n - 1; i >= 0; i--) add(-oy[i], -ox[i]);
  for (let i = 0; i < n; i++) add(oy[i], -ox[i]);
  for (let i = n - 1; i >= 0; i--) add(ox[i], -oy[i]);
  const out = Int16Array.from(pts);
  if (outlineCache.size > 256) outlineCache.clear();
  outlineCache.set(r, out);
  return out;
}

const reachCache = new Map<string, Int16Array>();

/**
 * Outline of everything within r px of a w×h box whose top-left pixel is (0, 0): a circle's quarters at the corners,
 * straight sides between them. Points in the order of `circleOutline`, without duplicates. Cached.
 */
export function reachOutline(w: number, h: number, r: number): Int16Array {
  const key = `${w},${h},${r}`;
  const hit = reachCache.get(key);
  if (hit) return hit;
  const c = circleOutline(r);
  const pts: number[] = [];
  let px = 0;
  let py = 0;
  const to = (x: number, y: number, last: boolean) => {
    while (pts.length && Math.max(Math.abs(x - px), Math.abs(y - py)) > 1) {
      px += Math.sign(x - px);
      py += Math.sign(y - py);
      pts.push(px, py);
    }
    if (last) return;
    pts.push(x, y);
    px = x;
    py = y;
  };
  for (let i = 0; i < c.length; i += 2) to(c[i] + (c[i] >= 0 ? w - 1 : 0), c[i + 1] + (c[i + 1] >= 0 ? h - 1 : 0), false);
  to(pts[0], pts[1], true); // the side that closes the loop
  const out = Int16Array.from(pts);
  if (reachCache.size > 64) reachCache.clear();
  reachCache.set(key, out);
  return out;
}

/** A disc around a whole pixel. */
export interface Disc {
  x: number;
  y: number;
  r: number;
}

/**
 * Outline of all these discs together as (x, y) pairs without duplicates: of each one's circle, in the order of
 * `circleOutline`, the part that lies in none of the others.
 */
export function unionOutline(discs: readonly Disc[]): Int32Array {
  const list = discs.filter((d, i) => !discs.slice(0, i).some((o) => o.x === d.x && o.y === d.y && o.r === d.r));
  const pts: number[] = [];
  const seen = new Set<number>();
  for (const d of list) {
    const near = list.filter((o) => o !== d && Math.hypot(o.x - d.x, o.y - d.y) < o.r + d.r);
    const c = circleOutline(d.r);
    for (let i = 0; i < c.length; i += 2) {
      const x = d.x + c[i];
      const y = d.y + c[i + 1];
      const k = (x + 32768) * 65536 + (y + 32768);
      if (seen.has(k) || near.some((o) => (x - o.x) ** 2 + (y - o.y) ** 2 < (o.r - 0.5) ** 2)) continue;
      seen.add(k);
      pts.push(x, y);
    }
  }
  return Int32Array.from(pts);
}

/** Keeps such an outline for as long as the discs stay the same. */
export class UnionCache {
  private key = '';
  private points: Int32Array = new Int32Array();

  get(discs: readonly Disc[]): Int32Array {
    let key = '';
    for (const d of discs) key += `${d.x},${d.y},${d.r};`;
    if (key !== this.key) {
      this.key = key;
      this.points = unionOutline(discs);
    }
    return this.points;
  }
}

/**
 * A `thick`-px ring of outer radius r around (cx, cy) as horizontal runs (two per row through the hole, one across
 * the top and bottom rows): every pixel whose centre lies between radii r − thick + ½ and r + ½. Gap-free at the
 * diagonals (two stacked midpoint circles leave holes there), no overdraw, allocation-free. §4.4 impact shockwave.
 */
export function annulusRuns(cx: number, cy: number, r: number, thick: number, run: RunFn): void {
  cx = Math.round(cx);
  cy = Math.round(cy);
  r = Math.max(1, Math.round(r));
  const ri = Math.max(0, r - Math.max(1, Math.round(thick)));
  const ro2 = (r + 0.5) * (r + 0.5);
  const ri2 = ri > 0 ? (ri + 0.5) * (ri + 0.5) : 0;
  for (let dy = -r; dy <= r; dy++) {
    const yy = dy * dy;
    const xo = Math.floor(Math.sqrt(ro2 - yy));
    if (yy >= ri2) {
      run(cx - xo, cy + dy, 2 * xo + 1);
      continue;
    }
    const xin = Math.floor(Math.sqrt(ri2 - yy));
    const len = xo - xin;
    if (len <= 0) continue;
    run(cx - xo, cy + dy, len);
    run(cx + xin + 1, cy + dy, len);
  }
}

/**
 * annulusRuns limited to the clip rect x0..x1 × y0..y1 (inclusive): only rows inside it are walked and runs are cut
 * to it, so a ring hundreds of px wide (a Locator ping, §6.2) costs what is on screen. Same pixels as annulusRuns
 * inside the rect.
 */
export function annulusRunsClipped(cx: number, cy: number, r: number, thick: number, x0: number, y0: number, x1: number, y1: number, run: RunFn): void {
  cx = Math.round(cx);
  cy = Math.round(cy);
  r = Math.max(1, Math.round(r));
  if (cx + r < x0 || cx - r > x1 || cy + r < y0 || cy - r > y1) return;
  const ri = Math.max(0, r - Math.max(1, Math.round(thick)));
  const ro2 = (r + 0.5) * (r + 0.5);
  const ri2 = ri > 0 ? (ri + 0.5) * (ri + 0.5) : 0;
  const top = Math.max(-r, Math.ceil(y0) - cy);
  const bottom = Math.min(r, Math.floor(y1) - cy);
  for (let dy = top; dy <= bottom; dy++) {
    const y = cy + dy;
    const yy = dy * dy;
    const xo = Math.floor(Math.sqrt(ro2 - yy));
    let a: number;
    let b: number;
    if (yy >= ri2) {
      a = Math.max(cx - xo, x0);
      b = Math.min(cx + xo, x1);
      if (b >= a) run(a, y, b - a + 1);
      continue;
    }
    const xin = Math.floor(Math.sqrt(ri2 - yy));
    const len = xo - xin;
    if (len <= 0) continue;
    a = Math.max(cx - xo, x0);
    b = Math.min(cx - xo + len - 1, x1);
    if (b >= a) run(a, y, b - a + 1);
    a = Math.max(cx + xin + 1, x0);
    b = Math.min(cx + xin + len, x1);
    if (b >= a) run(a, y, b - a + 1);
  }
}

/**
 * Indexed image of a circle outline of radius r (canvas (2r+1)², centre at (r, r)) in palette index `color`.
 * `dotted` keeps every other outline pixel.
 */
export function ringImage(r: number, color: number, dotted: boolean): IndexedImage {
  r = Math.max(0, Math.round(r));
  const w = 2 * r + 1;
  const px = new Uint8Array(w * w).fill(TRANSPARENT);
  const o = circleOutline(r);
  for (let k = 0; k < o.length; k += 2) {
    if (dotted && (k >> 1) % 2 === 1) continue;
    px[(r + o[k + 1]) * w + r + o[k]] = color;
  }
  return { w, h: w, px };
}

/**
 * The first `k` px of a w × h box outline (w, h ≥ 2; top-left (x, y)), clockwise from the middle of its top edge, as at
 * most five rectangles: a progress frame. The whole outline is `framePerimeter(w, h)` px.
 */
export function frameRuns(x: number, y: number, w: number, h: number, k: number, emit: (x: number, y: number, w: number, h: number) => void): void {
  const mid = w >> 1;
  let left = Math.max(0, Math.round(k));
  const take = (max: number): number => {
    const n = Math.min(left, max);
    left -= n;
    return n;
  };
  let n = take(w - mid); // top edge, middle → right corner
  if (n) emit(x + mid, y, n, 1);
  n = take(h - 1); // right edge, down
  if (n) emit(x + w - 1, y + 1, 1, n);
  n = take(w - 1); // bottom edge, right to left
  if (n) emit(x + w - 1 - n, y + h - 1, n, 1);
  n = take(h - 2); // left edge, up
  if (n) emit(x, y + h - 1 - n, 1, n);
  n = take(mid); // top edge, left corner → middle
  if (n) emit(x, y, n, 1);
}

/** Pixels in a w × h box outline. */
export function framePerimeter(w: number, h: number): number {
  return 2 * (w + h) - 4;
}

/** A w × h box outline keeping every other pixel (the box a commander has to be in, §13.5). */
export function dottedFrameImage(w: number, h: number, color: number): IndexedImage {
  const px = new Uint8Array(w * h).fill(TRANSPARENT);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && ((x + y) & 1) === 0) px[y * w + x] = color;
    }
  }
  return { w, h, px };
}

/** Indexed image from string art: '.' transparent, any other character mapped through `colors`. */
export function stringImage(rows: readonly string[], colors: Readonly<Record<string, number>>): IndexedImage {
  const h = rows.length;
  const w = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const px = new Uint8Array(w * h).fill(TRANSPARENT);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < rows[y].length; x++) {
      const c = colors[rows[y][x]];
      if (c !== undefined) px[y * w + x] = c;
    }
  }
  return { w, h, px };
}
