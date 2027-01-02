// Uniform-grid spatial hash over units (rebuilt after movement each tick). Used by targeting, splash,
// collision and AI queries. Buckets are BUCKET_TILES tiles wide; iteration order is deterministic.
import { unitDef } from '../data/registry';
import { SUB_PER_TILE } from '../math/fixed';
import type { Unit, World } from './types';

export const BUCKET_TILES = 8;
const BUCKET_SUB = BUCKET_TILES * SUB_PER_TILE;

export interface SpatialHash {
  cols: number;
  rows: number;
  buckets: Unit[][];
  tick: number;
}

export function rebuildSpatial(world: World): SpatialHash {
  const cols = Math.ceil(world.map.width / BUCKET_TILES);
  const rows = Math.ceil(world.map.height / BUCKET_TILES);
  let sh = world.cache.spatial as SpatialHash | undefined;
  if (!sh || sh.cols !== cols || sh.rows !== rows) {
    sh = { cols, rows, buckets: Array.from({ length: cols * rows }, () => []), tick: -1 };
    world.cache.spatial = sh;
  } else {
    for (const b of sh.buckets) b.length = 0;
  }
  for (const u of world.units.values()) {
    if (u.inside) continue;
    const bx = Math.min(cols - 1, Math.max(0, Math.floor(u.x / BUCKET_SUB)));
    const by = Math.min(rows - 1, Math.max(0, Math.floor(u.y / BUCKET_SUB)));
    sh.buckets[by * cols + bx].push(u);
  }
  sh.tick = world.tick;
  return sh;
}

export function getSpatial(world: World): SpatialHash {
  const sh = world.cache.spatial as SpatialHash | undefined;
  if (!sh || sh.tick !== world.tick) return rebuildSpatial(world);
  return sh;
}

/** Visit units within radius (sub-units) of (x, y), in deterministic bucket/id order. */
export function forUnitsInRadius(world: World, x: number, y: number, r: number, fn: (u: Unit, d2: number) => void): void {
  const sh = getSpatial(world);
  const r2 = r * r;
  const bx0 = Math.max(0, Math.floor((x - r) / BUCKET_SUB));
  const by0 = Math.max(0, Math.floor((y - r) / BUCKET_SUB));
  const bx1 = Math.min(sh.cols - 1, Math.floor((x + r) / BUCKET_SUB));
  const by1 = Math.min(sh.rows - 1, Math.floor((y + r) / BUCKET_SUB));
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      for (const u of sh.buckets[by * sh.cols + bx]) {
        const dx = u.x - x;
        const dy = u.y - y;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r2) fn(u, d2);
      }
    }
  }
}

export function unitsInRadius(world: World, x: number, y: number, r: number, filter?: (u: Unit) => boolean): Unit[] {
  const out: Unit[] = [];
  forUnitsInRadius(world, x, y, r, (u) => {
    if (!filter || filter(u)) out.push(u);
  });
  out.sort((a, b) => a.id - b.id);
  return out;
}

export function isAir(u: Unit): boolean {
  return unitDef(u.def).move === 'air' && !u.burrowed;
}
