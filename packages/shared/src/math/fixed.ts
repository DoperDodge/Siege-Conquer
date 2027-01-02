/**
 * Fixed-point conventions (§21.3).
 *  - 1 native pixel = 256 sub-units, 1 tile (16 px) = 4096 sub-units.
 *  - All sim positions/velocities are integers in sub-units.
 *  - The sim runs at 20 ticks/s.
 *
 * Only IEEE-exact operations (+ - * / floor round trunc) are used here, so results are identical
 * on every JS engine. Never use float trig/sqrt/pow in the sim (see eslint.config.js).
 */

export const TICK_RATE = 20;
export const TICK_MS = 1000 / TICK_RATE;
export const PX_PER_TILE = 16;
export const SUB_PER_PX = 256;
export const SUB_PER_TILE = 4096;
export const TILE_SHIFT = 12;
export const HALF_TILE = SUB_PER_TILE >> 1;

/** Fixed-point "one" used for ratios/multipliers (permille-like but with 4096 resolution). */
export const FP_ONE = 4096;

/** Milli-units: cash and materials are stored as integer thousandths (§21.6). */
export const MILLI = 1000;

export function tileToSub(t: number): number {
  return t * SUB_PER_TILE;
}

/** Center of a tile in sub-units. */
export function tileCenter(t: number): number {
  return t * SUB_PER_TILE + HALF_TILE;
}

/** Tile containing a sub-unit coordinate. Works for negatives too. */
export function subToTile(s: number): number {
  return Math.floor(s / SUB_PER_TILE);
}

/** Convert tiles/second (data units) to sub-units per tick (sim units). */
export function tpsToSubPerTick(tilesPerSec: number): number {
  return Math.round((tilesPerSec * SUB_PER_TILE) / TICK_RATE);
}

/** Seconds → ticks (rounded). */
export function secToTicks(sec: number): number {
  return Math.round(sec * TICK_RATE);
}

export function ticksToSec(ticks: number): number {
  return ticks / TICK_RATE;
}

/** Tiles → sub-units (rounded), accepts fractional tiles from data (e.g. 1.5 tiles). */
export function tilesToSub(tiles: number): number {
  return Math.round(tiles * SUB_PER_TILE);
}

/** Integer floor(a * b / c) that stays exact for |a*b| < 2^53. */
export function mulDiv(a: number, b: number, c: number): number {
  return Math.floor((a * b) / c);
}

/** Apply a percentage (integer, e.g. 60 for 60%) with floor. */
export function pct(value: number, percent: number): number {
  return Math.floor((value * percent) / 100);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Bit length of a non-negative integer < 2^53. */
function bitLength(n: number): number {
  let bits = 0;
  // Handle the high part first so we never use bit ops on values ≥ 2^31.
  while (n >= 4294967296) {
    n = Math.floor(n / 4294967296);
    bits += 32;
  }
  return bits + (n === 0 ? 0 : 32 - Math.clz32(n));
}

/** Integer square root: floor(sqrt(n)) for 0 ≤ n < 2^53, using only integer-exact operations. */
export function isqrt(n: number): number {
  if (n < 0) throw new RangeError('isqrt of negative');
  if (n < 2) return n;
  // Initial guess ≥ sqrt(n): 2^ceil(bits/2)
  let x = 2 ** Math.ceil(bitLength(n) / 2);
  for (;;) {
    const y = Math.floor((x + Math.floor(n / x)) / 2);
    if (y >= x) return x;
    x = y;
  }
}

export function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return isqrt(dist2(ax, ay, bx, by));
}

/** Tile distance (integer, floor) between two sub-unit positions. */
export function tileDist(ax: number, ay: number, bx: number, by: number): number {
  return Math.floor(dist(ax, ay, bx, by) / SUB_PER_TILE);
}

/** Is (bx,by) within `rangeTiles` tiles of (ax,ay)? rangeTiles may be fractional data. */
export function withinTiles(ax: number, ay: number, bx: number, by: number, rangeTiles: number): boolean {
  const r = tilesToSub(rangeTiles);
  return dist2(ax, ay, bx, by) <= r * r;
}

/** Integer division rounding toward negative infinity. */
export function idiv(a: number, b: number): number {
  return Math.floor(a / b);
}

/** Linear interpolation in integers: a + (b-a)*t/den. */
export function ilerp(a: number, b: number, t: number, den: number): number {
  return a + Math.floor(((b - a) * t) / den);
}
