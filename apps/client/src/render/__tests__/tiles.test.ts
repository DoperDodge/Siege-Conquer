// Tile layer logic (§21.7 step 1): deterministic variants, Wang edges, ore overlays, chunk invalidation, LRU.
import '@fallpoint/shared';
import { T } from '@fallpoint/shared';
import { EDGE_TERRAINS, TERRAIN_VARIANTS, WANG_E, WANG_N, WANG_S, WANG_W, oreKey, terrainEdgeKey, terrainKey } from '@fallpoint/shared/art/index';
import { describe, expect, it } from 'vitest';
import { CHUNK_TILES, ChunkLru, ORE_COVERAGE, chunkKey, chunkX, chunkY, chunksForTiles, createTileLayers, tileHash, tileLayers, tileVariant, wangMaskAt, type TileSource } from '../tiles';

function map(w: number, h: number, fill: number): TileSource & { terrain: Uint8Array; ore: Uint8Array; oreAmount: Uint8Array } {
  return { mapW: w, mapH: h, terrain: new Uint8Array(w * h).fill(fill), ore: new Uint8Array(w * h), oreAmount: new Uint8Array(w * h) };
}

describe('tile variants', () => {
  it('are a deterministic hash of (tx, ty) spread over every variant', () => {
    expect(tileHash(12, 34)).toBe(tileHash(12, 34));
    expect(tileHash(12, 34)).not.toBe(tileHash(34, 12));
    const seen = new Set<number>();
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 32; x++) {
        const v = tileVariant(x, y);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(TERRAIN_VARIANTS);
        seen.add(v);
      }
    expect(seen.size).toBe(TERRAIN_VARIANTS);
  });
});

describe('tileLayers', () => {
  const edge = EDGE_TERRAINS[0];
  const base = EDGE_TERRAINS.includes(T.Grass) ? T.Dirt : T.Grass;

  it('draws the terrain sheet variant, then Wang edges of neighbouring edge terrains', () => {
    const m = map(5, 5, base);
    // Edge terrain north and east of (2, 2).
    m.terrain[1 * 5 + 2] = edge;
    m.terrain[2 * 5 + 3] = edge;
    const L = tileLayers(m, 2, 2, createTileLayers());
    expect(L.keys[0]).toBe(terrainKey(base));
    expect(L.anims[0]).toBe('var');
    expect(L.frames[0]).toBe(tileVariant(2, 2));
    const i = L.keys.indexOf(terrainEdgeKey(edge));
    expect(i).toBeGreaterThan(0);
    expect(L.anims[i]).toBe('mask');
    expect(L.frames[i]).toBe(WANG_N | WANG_E);
    expect(wangMaskAt(m, 2, 2, edge)).toBe(WANG_N | WANG_E);
    expect(L.n).toBe(2);
  });

  it('never treats out-of-map neighbours as edge terrain and skips tiles outside the map', () => {
    const m = map(3, 3, edge);
    m.terrain[4] = base;
    expect(wangMaskAt(m, 1, 1, edge)).toBe(WANG_N | WANG_E | WANG_S | WANG_W);
    expect(wangMaskAt(m, 0, 0, base)).toBe(0);
    expect(tileLayers(m, -1, 0, createTileLayers()).n).toBe(0);
    expect(tileLayers(m, 3, 0, createTileLayers()).n).toBe(0);
  });

  it('adds the ore overlay thinned by amount bucket', () => {
    const m = map(2, 1, base);
    m.ore[0] = 1;
    for (let b = 0; b <= 3; b++) {
      m.oreAmount[0] = b;
      const L = tileLayers(m, 0, 0, createTileLayers());
      const i = L.keys.indexOf(oreKey(1));
      if (b === 0) expect(i).toBe(-1);
      else expect(L.coverage[i]).toBe(ORE_COVERAGE[b]);
    }
    expect(ORE_COVERAGE[3]).toBe(16);
  });
});

describe('chunks', () => {
  it('encodes chunk keys reversibly', () => {
    const k = chunkKey(7, 3);
    expect([chunkX(k), chunkY(k)]).toEqual([7, 3]);
  });

  it('invalidates a tile’s chunk and the neighbours whose Wang edges depend on it', () => {
    const W = 128;
    const H = 128;
    const inner = chunksForTiles([40 * W + 40], W, H, new Set());
    expect([...inner]).toEqual([chunkKey(1, 1)]);
    const corner = chunksForTiles([CHUNK_TILES * W + CHUNK_TILES], W, H, new Set());
    expect(new Set(corner)).toEqual(new Set([chunkKey(0, 0), chunkKey(1, 0), chunkKey(0, 1), chunkKey(1, 1)]));
    const mapEdge = chunksForTiles([0], W, H, new Set());
    expect([...mapEdge]).toEqual([chunkKey(0, 0)]);
  });

  it('LRU never evicts a chunk used this frame', () => {
    const lru = new ChunkLru<string>(3);
    lru.set(1, 'a', 1);
    lru.set(2, 'b', 1);
    lru.set(3, 'c', 2);
    expect(lru.full).toBe(true);
    lru.touch(1, 5);
    expect(lru.victim(5)).toBe(2);
    lru.touch(2, 5);
    lru.touch(3, 5);
    expect(lru.victim(5)).toBeUndefined();
    lru.capacity = 4;
    expect(lru.full).toBe(false);
    expect(lru.delete(2)).toBe('b');
    expect(lru.size).toBe(2);
  });
});
