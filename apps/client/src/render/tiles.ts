// Tile layer logic (§21.7 step 1, §19.2 terrain autotiles): what to draw on each tile, which chunks a terrain
// change invalidates, and the chunk LRU. Pure (no Pixi); chunks.ts turns this into render textures.
//
// Per tile, bottom to top:
//  1. the terrain sheet `tile/<t>`, variant picked by a deterministic hash of (tx, ty) so the map never shimmers
//     and every client draws the same ground;
//  2. Wang edge overlays (art/terrain.ts contract): for each edge terrain X ≠ the tile's terrain, frame
//     mask = N·1 | E·2 | S·4 | W·8 over the 4 neighbours that are X (out-of-map neighbours never are);
//  3. the ore overlay `ore/<id>` when the tile has ore with a non-zero amount bucket (view.ts oreBucket):
//     bucket 1 (low) is drawn Bayer-thinned to half its pixels, 2 to three quarters, 3 (full) whole.
import { EDGE_TERRAINS, TERRAIN_VARIANTS, WANG_E, WANG_N, WANG_S, WANG_W, oreKey, terrainEdgeKey, terrainKey } from '@fallpoint/shared/art/index';
import { ORE_COLOR, T } from '@fallpoint/shared';

/** Tiles per chunk side (32 × 16 px = 512 px render textures, §21.7 step 1). */
export const CHUNK_TILES = 32;
export const CHUNK_PX = CHUNK_TILES * 16;
/** Chunk LRU capacity (§21.7: about 64 chunks). */
export const CHUNK_CACHE_MAX = 64;
/** Ore overlay variants per ore sheet (art/terrain.ts oreFrame: `var: 3`). */
export const ORE_VARIANTS = 3;
/** Bayer coverage (0..16) of the ore overlay per amount bucket 0..3. */
export const ORE_COVERAGE: readonly number[] = [0, 8, 12, 16];

/** Deterministic 32-bit hash of a tile coordinate (variants never depend on frame order or camera). */
export function tileHash(tx: number, ty: number, salt = 0): number {
  let h = Math.imul(tx | 0, 0x27d4eb2d) ^ Math.imul(ty | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x2f6b4a8f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

/** Terrain variant 0..n−1 for a tile. */
export function tileVariant(tx: number, ty: number, n = TERRAIN_VARIANTS): number {
  return tileHash(tx, ty) % n;
}

/** Chunk key for chunk coordinates (cx, cy ≥ 0). */
export function chunkKey(cx: number, cy: number): number {
  return cy * 65536 + cx;
}

export function chunkX(key: number): number {
  return key % 65536;
}

export function chunkY(key: number): number {
  return Math.floor(key / 65536);
}

/** Minimal map view needed to compose tiles (MatchInfo satisfies it). */
export interface TileSource {
  mapW: number;
  mapH: number;
  terrain: ArrayLike<number>;
  ore: ArrayLike<number>;
  oreAmount: ArrayLike<number>;
}

/** Draw list for one tile: parallel arrays, `n` entries, reused between calls (no allocation). */
export interface TileLayers {
  n: number;
  keys: string[];
  /** Animation name inside the sheet ('var' for terrain / ore variants, 'mask' for Wang edges). */
  anims: string[];
  frames: number[];
  /** Bayer coverage 0..16 (16 = draw every pixel). */
  coverage: number[];
}

export function createTileLayers(): TileLayers {
  return { n: 0, keys: [], anims: [], frames: [], coverage: [] };
}

// Sheet keys precomputed once (no string building per tile).
const TERRAIN_KEYS: string[] = [];
for (let t = 0; t < T.Count; t++) TERRAIN_KEYS.push(terrainKey(t));
const EDGE_KEYS: string[] = EDGE_TERRAINS.map((t) => terrainEdgeKey(t));
const ORE_KEYS: string[] = ORE_COLOR.map((_, o) => oreKey(o));
const IS_EDGE = new Uint8Array(256);
for (const t of EDGE_TERRAINS) IS_EDGE[t] = 1;

function push(out: TileLayers, key: string, anim: string, frame: number, coverage: number): void {
  const i = out.n++;
  out.keys[i] = key;
  out.anims[i] = anim;
  out.frames[i] = frame;
  out.coverage[i] = coverage;
}

/** Wang mask of terrain `x` around tile (tx, ty) (neighbours that are `x`; outside the map never is). */
export function wangMaskAt(src: TileSource, tx: number, ty: number, x: number): number {
  const W = src.mapW;
  const H = src.mapH;
  const t = src.terrain;
  let m = 0;
  if (ty > 0 && t[(ty - 1) * W + tx] === x) m |= WANG_N;
  if (tx < W - 1 && t[ty * W + tx + 1] === x) m |= WANG_E;
  if (ty < H - 1 && t[(ty + 1) * W + tx] === x) m |= WANG_S;
  if (tx > 0 && t[ty * W + tx - 1] === x) m |= WANG_W;
  return m;
}

/** Fill `out` with the layers of tile (tx, ty), bottom to top. Tiles outside the map get no layers. */
export function tileLayers(src: TileSource, tx: number, ty: number, out: TileLayers): TileLayers {
  out.n = 0;
  if (tx < 0 || ty < 0 || tx >= src.mapW || ty >= src.mapH) return out;
  const i = ty * src.mapW + tx;
  const t = src.terrain[i];
  push(out, TERRAIN_KEYS[t] ?? TERRAIN_KEYS[0], 'var', tileVariant(tx, ty), 16);
  // Edge overlays: only when some neighbour is an edge terrain different from this tile.
  const W = src.mapW;
  const ter = src.terrain;
  const n = ty > 0 ? ter[i - W] : -1;
  const e = tx < W - 1 ? ter[i + 1] : -1;
  const s = ty < src.mapH - 1 ? ter[i + W] : -1;
  const w = tx > 0 ? ter[i - 1] : -1;
  if ((n >= 0 && IS_EDGE[n] && n !== t) || (e >= 0 && IS_EDGE[e] && e !== t) || (s >= 0 && IS_EDGE[s] && s !== t) || (w >= 0 && IS_EDGE[w] && w !== t)) {
    for (let k = 0; k < EDGE_TERRAINS.length; k++) {
      const x = EDGE_TERRAINS[k];
      if (x === t) continue;
      const m = (n === x ? WANG_N : 0) | (e === x ? WANG_E : 0) | (s === x ? WANG_S : 0) | (w === x ? WANG_W : 0);
      if (m) push(out, EDGE_KEYS[k], 'mask', m, 16);
    }
  }
  const ore = src.ore[i];
  const bucket = src.oreAmount[i];
  if (ore > 0 && bucket > 0 && ORE_KEYS[ore]) push(out, ORE_KEYS[ore], 'var', tileHash(tx, ty, 7) % ORE_VARIANTS, ORE_COVERAGE[Math.min(3, bucket)]);
  return out;
}

/**
 * Chunks a set of changed tiles invalidates. A tile's own chunk always; neighbouring chunks too when the tile
 * sits on a chunk border, because their Wang edges depend on it.
 */
export function chunksForTiles(tiles: readonly number[], mapW: number, mapH: number, out: Set<number>): Set<number> {
  const ncx = Math.ceil(mapW / CHUNK_TILES);
  const ncy = Math.ceil(mapH / CHUNK_TILES);
  for (let k = 0; k < tiles.length; k++) {
    const i = tiles[k];
    const tx = i % mapW;
    const ty = (i - tx) / mapW;
    const x0 = Math.max(0, Math.floor((tx - 1) / CHUNK_TILES));
    const x1 = Math.min(ncx - 1, Math.floor((tx + 1) / CHUNK_TILES));
    const y0 = Math.max(0, Math.floor((ty - 1) / CHUNK_TILES));
    const y1 = Math.min(ncy - 1, Math.floor((ty + 1) / CHUNK_TILES));
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) out.add(chunkKey(cx, cy));
  }
  return out;
}

/**
 * Least-recently-used set of chunk keys (Map insertion order = recency). `touch` marks a key used in frame
 * `frame`; `victim` returns the oldest key not used in `frame` (so visible chunks are never evicted).
 */
export class ChunkLru<V> {
  private readonly map = new Map<number, { value: V; frame: number }>();
  /** Maximum entries; the chunk layer raises it when more chunks than this are visible at once. */
  capacity: number;

  constructor(capacity: number = CHUNK_CACHE_MAX) {
    this.capacity = capacity;
  }

  get size(): number {
    return this.map.size;
  }

  get(key: number): V | undefined {
    return this.map.get(key)?.value;
  }

  has(key: number): boolean {
    return this.map.has(key);
  }

  /** Mark used this frame (moves to the most-recent end). */
  touch(key: number, frame: number): void {
    const e = this.map.get(key);
    if (!e) return;
    this.map.delete(key);
    e.frame = frame;
    this.map.set(key, e);
  }

  set(key: number, value: V, frame: number): void {
    this.map.delete(key);
    this.map.set(key, { value, frame });
  }

  delete(key: number): V | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    this.map.delete(key);
    return e.value;
  }

  /** Oldest key not used in `frame`, or undefined when every entry is in use. */
  victim(frame: number): number | undefined {
    for (const [k, e] of this.map) if (e.frame !== frame) return k;
    return undefined;
  }

  get full(): boolean {
    return this.map.size >= this.capacity;
  }

  values(): IterableIterator<{ value: V; frame: number }> {
    return this.map.values();
  }

  keys(): IterableIterator<number> {
    return this.map.keys();
  }

  clear(): void {
    this.map.clear();
  }
}
