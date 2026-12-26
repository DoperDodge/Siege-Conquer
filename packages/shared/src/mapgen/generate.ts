// MapDef + seed → tiles (§16.0 "macro layout + seeded fill").
import { ECON } from '../data/constants';
import { NEUTRAL_SITE_STRUCTURE } from '../data/structures';
import { Ore, T } from '../data/terrain';
import type { MapDef, Polygon, Polyline, TileXY } from '../data/types';
import { MILLI } from '../math/fixed';
import { Rng } from '../math/prng';
import type { TileMap } from '../sim/types';

export interface GeneratedSite {
  type: string;
  structure: string;
  tx: number;
  ty: number;
}

export interface GeneratedMap {
  map: TileMap;
  sites: GeneratedSite[];
}

const TERRAIN_BY_NAME: Record<string, T> = {
  grass: T.Grass, dirt: T.Dirt, road: T.Road, sand: T.Sand, dark_sand: T.DarkSand, snow: T.Snow, mud: T.Mud,
  shallow_water: T.ShallowWater, deep_water: T.DeepWater, thin_ice: T.ThinIce, thick_ice: T.ThickIce,
  forest: T.Forest, tall_grass: T.TallGrass, rubble: T.Rubble, cliff: T.Cliff, ramp: T.Ramp, lava: T.Lava,
  vent: T.Vent, rail: T.Rail, rubber_tree: T.RubberTree, ash: T.Ash, basalt: T.Basalt, salt_flat: T.SaltFlat,
  metal: T.Metal, ruins: T.Ruins, swamp: T.Mud,
};

const ORE_BY_NAME: Record<string, Ore> = {
  copper: Ore.Copper, iron: Ore.Iron, coal: Ore.Coal, titanium: Ore.Titanium, gold: Ore.Gold, scrap: Ore.Scrap, aetherite: Ore.Aetherite,
};

export function terrainId(name: string): T {
  const t = TERRAIN_BY_NAME[name];
  if (t === undefined) throw new Error(`Unknown terrain ${name}`);
  return t;
}

export function createTileMap(width: number, height: number, base: T): TileMap {
  const n = width * height;
  const terrain = new Uint8Array(n).fill(base);
  return {
    width,
    height,
    terrain,
    elevation: new Uint8Array(n),
    ore: new Uint8Array(n),
    oreAmount: new Int32Array(n).fill(-1),
    oreCap: new Int32Array(n),
    veinHeart: new Uint8Array(n),
    version: 0,
    burning: new Uint16Array(n),
    tempTerrain: new Map(),
  };
}

// ------------------------------------------------------------------------------------------ rasterization
export function pointInPolygon(px: number, py: number, poly: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if (yi > py !== yj > py) {
      // x-intersection compared via cross-multiplication to stay integer-exact.
      const lhs = (px - xi) * (yj - yi);
      const rhs = (xj - xi) * (py - yi);
      if (yj - yi > 0 ? lhs < rhs : lhs > rhs) inside = !inside;
    }
  }
  return inside;
}

/** Calls fn for every tile whose center lies inside the polygon. */
export function fillPolygon(map: TileMap, poly: Polygon, fn: (i: number, x: number, y: number) => void): void {
  if (poly.length < 3) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  // Test tile centers at doubled resolution so the polygon math stays integer.
  const dbl = poly.map((p) => ({ x: p.x * 2, y: p.y * 2 }));
  for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(map.height - 1, Math.ceil(maxY)); y++) {
    for (let x = Math.max(0, Math.floor(minX)); x <= Math.min(map.width - 1, Math.ceil(maxX)); x++) {
      if (pointInPolygon(x * 2 + 1, y * 2 + 1, dbl)) fn(y * map.width + x, x, y);
    }
  }
}

/** Calls fn for every tile within `halfWidth` tiles of a polyline (square brush along Bresenham). */
export function strokePolyline(map: TileMap, line: Polyline, halfWidth: number, fn: (i: number, x: number, y: number) => void): void {
  const seen = new Set<number>();
  const plot = (cx: number, cy: number) => {
    for (let dy = -halfWidth; dy <= halfWidth; dy++) {
      for (let dx = -halfWidth; dx <= halfWidth; dx++) {
        if (dx * dx + dy * dy > halfWidth * halfWidth + halfWidth) continue;
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= map.width || y >= map.height) continue;
        const i = y * map.width + x;
        if (seen.has(i)) continue;
        seen.add(i);
        fn(i, x, y);
      }
    }
  };
  for (let k = 0; k + 1 < line.length; k++) bresenham(line[k], line[k + 1], plot);
  if (line.length === 1) plot(line[0].x, line[0].y);
}

export function bresenham(a: TileXY, b: TileXY, plot: (x: number, y: number) => void): void {
  let x0 = Math.round(a.x), y0 = Math.round(a.y);
  const x1 = Math.round(b.x), y1 = Math.round(b.y);
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    plot(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

// ------------------------------------------------------------------------------------------ generation
/** Terrain that never carries ore (also the Gold Seeder relic's rule). */
export const NON_ORE_TERRAIN = new Set<number>([T.DeepWater, T.ShallowWater, T.Cliff, T.Lava, T.Rail, T.RailCrossing, T.Ruins, T.Vent, T.Ramp, T.Forest, T.RubberTree]);

/**
 * Generate the tile map for a MapDef and seed. Deterministic: only uses the seeded PRNG and integer math.
 * Order: base fill → plateaus (high ground + cliff rims) → water → rivers → forests → tall grass → roads/rails
 * → lava → special areas → ramps → resource patches → neutral sites.
 */
export function generateMap(def: MapDef, seed: number): GeneratedMap {
  const rng = Rng.stream(seed, `mapgen:${def.id}`);
  const base = def.baseTerrain ? terrainId(def.baseTerrain) : T.Grass;
  const map = createTileMap(def.width, def.height, base);
  const W = def.width;
  const L = def.layout;

  // Plateaus: high ground with a 1-tile cliff rim (ramps punch through later).
  for (const poly of L.plateaus) {
    const inside = new Uint8Array(W * def.height);
    fillPolygon(map, poly, (i) => {
      inside[i] = 1;
      map.elevation[i] = 1;
    });
    for (let y = 0; y < def.height; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!inside[i]) continue;
        const edge =
          x === 0 || y === 0 || x === W - 1 || y === def.height - 1 ||
          !inside[i - 1] || !inside[i + 1] || !inside[i - W] || !inside[i + W];
        if (edge) map.terrain[i] = T.Cliff;
      }
    }
  }
  for (const poly of L.water) fillPolygon(map, poly, (i) => (map.terrain[i] = T.DeepWater));
  // Shallow shores around deep water.
  shoreline(map);
  for (const r of L.rivers) strokePolyline(map, r, 2, (i) => (map.terrain[i] = map.terrain[i] === T.Cliff ? T.Cliff : T.ShallowWater));
  for (const r of L.rivers) strokePolyline(map, r, 1, (i) => (map.terrain[i] = map.terrain[i] === T.Cliff ? T.Cliff : T.DeepWater));
  for (const poly of L.forests) {
    fillPolygon(map, poly, (i) => {
      if (map.terrain[i] === base || map.terrain[i] === T.Grass || map.terrain[i] === T.Dirt) {
        // Seeded scatter: ~80% forest, some clearings.
        if (rng.int(100) < 80) map.terrain[i] = T.Forest;
      }
    });
  }
  for (const poly of L.tallGrass) fillPolygon(map, poly, (i) => {
    if (map.terrain[i] === base || map.terrain[i] === T.Grass) map.terrain[i] = T.TallGrass;
  });
  for (const r of L.roads) strokePolyline(map, r, 1, (i) => {
    const t = map.terrain[i];
    if (t === T.DeepWater || t === T.ShallowWater) map.terrain[i] = T.Road; // bridges
    else if (t !== T.Cliff) map.terrain[i] = T.Road;
  });
  for (const r of L.rails ?? []) strokePolyline(map, r, 0, (i) => {
    map.terrain[i] = map.terrain[i] === T.Road ? T.RailCrossing : T.Rail;
  });
  for (const lv of L.lava ?? []) strokePolyline(map, lv.path, 1, (i) => (map.terrain[i] = T.Lava));
  for (const sp of L.special) {
    const t = TERRAIN_BY_NAME[sp.type];
    if (t !== undefined) fillPolygon(map, sp.area, (i) => (map.terrain[i] = t));
  }
  for (const r of L.ramps) strokePolyline(map, r, 1, (i) => {
    if (map.terrain[i] === T.Cliff || map.elevation[i] === 1) map.terrain[i] = T.Ramp;
  });

  // Resource zones: seeded blob patches.
  const goldAmount = (def.sizeClass === 'S' || def.sizeClass === 'M' ? ECON.goldTileAmountSM : ECON.goldTileAmountLXL) * MILLI;
  for (const z of def.resourceZones) {
    const tiles: number[] = [];
    fillPolygon(map, z.area, (i) => tiles.push(i));
    if (tiles.length === 0) continue;
    const isTree = z.resource === 'rubber_tree';
    const isSand = z.resource === 'sand';
    const isVent = z.resource === 'vent';
    const ore = ORE_BY_NAME[z.resource];
    const patches = rng.range(z.patches[0], z.patches[1]);
    for (let p = 0; p < patches; p++) {
      const start = tiles[rng.int(tiles.length)];
      const size = isVent ? 9 : Math.max(4, Math.round((z.richness || 1) * (z.resource === 'gold' ? rng.range(12, 40) : rng.range(10, 24))));
      const blob = growBlob(map, start, size, rng, (i) => {
        const t = map.terrain[i];
        if (NON_ORE_TERRAIN.has(t) && !(isTree && t === T.Forest)) return false;
        return true;
      });
      for (const i of blob) {
        if (isTree) map.terrain[i] = T.RubberTree;
        else if (isSand) map.terrain[i] = T.Sand;
        else if (isVent) map.terrain[i] = T.Vent;
        else if (ore !== undefined) {
          map.ore[i] = ore;
          if (ore === Ore.Gold) {
            map.oreAmount[i] = goldAmount;
            map.oreCap[i] = goldAmount;
          }
        }
      }
      // Vein Hearts: 1–3 per gold vein (§8.3).
      if (ore === Ore.Gold && blob.length > 0) {
        const hearts = Math.min(blob.length, rng.range(1, 3));
        for (let h = 0; h < hearts; h++) map.veinHeart[blob[rng.int(blob.length)]] = 1;
      }
    }
  }

  // Neutral sites (structures placed by the world). Aetherite nodes are ore overlays.
  const sites: GeneratedSite[] = [];
  for (const ns of def.neutralSites) {
    const ats = Array.isArray(ns.at) ? ns.at : [ns.at];
    for (const at of ats) {
      if (ns.type === 'aetherite_node') {
        for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) {
          const x = at.x + dx, y = at.y + dy;
          if (x < W && y < def.height) {
            const i = y * W + x;
            map.ore[i] = Ore.Aetherite;
            if (NON_ORE_TERRAIN.has(map.terrain[i])) map.terrain[i] = T.Dirt;
          }
        }
        continue;
      }
      const structure = NEUTRAL_SITE_STRUCTURE[ns.type];
      if (!structure) continue;
      // Clear the footprint so the site is always placeable.
      const size = ns.type === 'derelict_core' || ns.type === 'spire' || ns.type === 'fallen_star' ? 4 : ns.type === 'derrick' || ns.type === 'comms_tower' || ns.type === 'dig_site' ? 2 : 3;
      for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
        const x = at.x + dx, y = at.y + dy;
        if (x >= 0 && y >= 0 && x < W && y < def.height) {
          const i = y * W + x;
          const t = map.terrain[i];
          if (t !== T.Ramp && (NON_ORE_TERRAIN.has(t) || t === T.Mud)) map.terrain[i] = map.elevation[i] ? T.Dirt : T.Dirt;
          map.ore[i] = 0;
        }
      }
      sites.push({ type: ns.type, structure, tx: at.x, ty: at.y });
    }
  }
  return { map, sites };
}

function shoreline(map: TileMap): void {
  const W = map.width, H = map.height;
  const out: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (map.terrain[i] === T.DeepWater || map.terrain[i] === T.Cliff) continue;
    let nearDeep = false;
    for (let dy = -1; dy <= 1 && !nearDeep; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < W && ny < H && map.terrain[ny * W + nx] === T.DeepWater) { nearDeep = true; break; }
    }
    if (nearDeep) out.push(i);
  }
  for (const i of out) map.terrain[i] = T.ShallowWater;
}

/** Seeded blob growth (random frontier expansion) from a start tile. */
export function growBlob(map: TileMap, start: number, size: number, rng: Rng, ok: (i: number) => boolean): number[] {
  if (!ok(start)) return [];
  const W = map.width, H = map.height;
  const inBlob = new Set<number>([start]);
  const frontier: number[] = [start];
  const out = [start];
  while (out.length < size && frontier.length > 0) {
    const fi = rng.int(frontier.length);
    const cur = frontier[fi];
    const cx = cur % W, cy = Math.floor(cur / W);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const [dx, dy] = dirs[rng.int(4)];
    const nx = cx + dx, ny = cy + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) { frontier.splice(fi, 1); continue; }
    const ni = ny * W + nx;
    if (inBlob.has(ni) || !ok(ni)) {
      // Occasionally drop exhausted frontier tiles.
      if (rng.int(4) === 0) frontier.splice(fi, 1);
      continue;
    }
    inBlob.add(ni);
    frontier.push(ni);
    out.push(ni);
  }
  return out;
}
