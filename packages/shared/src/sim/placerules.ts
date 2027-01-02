// Pure per-tile placement rules (§9.1, §9.4, §9.5) shared by the authoritative validator
// (sim/buildarea.ts validatePlacement) and the client preview (net/placement.ts previewPlacement), so a
// ghost the client paints white is never rejected by the server for a terrain reason.

import { ORE_MATERIAL, Ore, T, TERRAIN } from '../data/terrain';
import type { StructureDef } from '../data/types';
import { SUB_PER_TILE } from '../math/fixed';

/** Rotated footprint (rot 1/3 swap w and h). */
export function footprintOf(def: StructureDef, rot: number): [number, number] {
  const [w, h] = def.size;
  return rot % 2 === 1 ? [h, w] : [w, h];
}

/** Rotation actually used: only structures with 4 pre-drawn rotations rotate (§19). */
export function normalizeRot(d: StructureDef, rot: number): number {
  return d.sprite.rotations === 4 ? ((rot % 4) + 4) % 4 : 0;
}

/** Does this structure need a Grid connection to work (power, extraction, crafting, storage, production)? */
export function needsGrid(d: StructureDef): boolean {
  return !!(d.powerUse || d.extractor || d.crafter || d.storage || d.powerGen || d.batteryPU || d.waterStorage || d.produces);
}

/** Is it worse off without the Main Grid? What needs the Grid is, and the nodes others hang on; not a wall or a Derrick. */
export function missesGrid(d: StructureDef): boolean {
  return needsGrid(d) || !!d.node;
}

/** Does it carry the Grid (§8.5)? Everything but walls, landmines and field works. */
export function conducts(d: StructureDef): boolean {
  return !d.flags?.some((f) => f === 'wall' || f === 'landmine' || f === 'fieldWork');
}

/** Field works ignore the Build Area (§9.1): landmines, Sapper walls, ability-created defenses. */
export function isFieldWork(d: StructureDef): boolean {
  return !!d.flags?.includes('fieldWork');
}

/**
 * `n` tiles in a row across the way from one point to another: the one with that point in it first, then further and
 * further out to both sides. There are no gaps: nobody gets past between two that touch at a corner.
 */
export function rowAcross(fromX: number, fromY: number, x: number, y: number, n: number): [number, number][] {
  const [dx, dy] = [x - fromX, y - fromY];
  const [cx, cy] = [Math.floor(x / SUB_PER_TILE), Math.floor(y / SUB_PER_TILE)];
  const flat = Math.abs(dx) <= Math.abs(dy);
  const lean = flat ? -dx / (dy || 1) : -dy / dx;
  return Array.from({ length: n }, (_, i) => {
    const k = i % 2 ? -(i + 1) / 2 : i / 2;
    const off = Math.sign(k * lean) * Math.round(Math.abs(k * lean));
    return flat ? [cx + k, cy + off] : [cx + off, cy + k];
  });
}

/** The tiles of the wall that a unit on (tx, ty) makes of itself (§15.6 Rampart Walker), across the way it looks. */
export function wallTiles(tx: number, ty: number, northSouth: boolean, n: number): [number, number][] {
  return Array.from({ length: n }, (_, i) => (northSouth ? [tx + i - (n >> 1), ty] : [tx, ty + i - (n >> 1)]));
}

const ORE_OF_MATERIAL: Record<string, number> = {};
for (let o = 1; o < ORE_MATERIAL.length; o++) ORE_OF_MATERIAL[ORE_MATERIAL[o]] = o;

/** Drill-like extractors must cover ore they can extract (pumps, tappers and water extractors excluded). */
export function isOreDrill(d: StructureDef): boolean {
  if (!d.extractor || d.placeOn) return false;
  for (const o of d.extractor.outputs) if (ORE_OF_MATERIAL[o] !== undefined || o === 'sand') return true;
  return false;
}

/** Which material an extractor gets from a tile ('' if none): ore it can mine (with ore left), else sand from sandy ground. */
export function extractedMaterial(d: StructureDef, terrain: number, ore: number, hasOre: boolean): string {
  const outs = d.extractor?.outputs;
  if (!outs) return '';
  if (ore !== Ore.None && hasOre) {
    const m = ORE_MATERIAL[ore];
    if (outs.includes(m)) return m;
  }
  if (outs.includes('sand') && TERRAIN[terrain]?.sandy) return 'sand';
  return '';
}

/** Rule outcome for one footprint tile: blocked, plain OK, or OK and meets the structure's special requirement. */
export const TILE_BLOCKED = -1;
export const TILE_OK = 0;
export const TILE_SPECIAL = 1;

/**
 * Terrain rule for one footprint tile of a `w×h` structure: placeOn water (pumps; a 1×1 pump must sit on
 * water, bigger pumps may overhang buildable shore), vent, Aetherite, or ordinary buildable ground (drills
 * score TILE_SPECIAL on tiles they can extract from).
 */
export function tileRule(d: StructureDef, w: number, h: number, terrain: number, ore: number, hasOre: boolean): number {
  const ter = TERRAIN[terrain];
  if (!ter) return TILE_BLOCKED;
  switch (d.placeOn) {
    case 'water':
      if (ter.water) return TILE_SPECIAL;
      return w * h === 1 || !ter.buildable ? TILE_BLOCKED : TILE_OK;
    case 'vent':
      if (ter.vent) return TILE_SPECIAL;
      return ter.buildable ? TILE_OK : TILE_BLOCKED;
    case 'aetherite':
      if (ore === Ore.Aetherite) return TILE_SPECIAL;
      return ter.buildable ? TILE_OK : TILE_BLOCKED;
    default:
      if (!ter.buildable) return TILE_BLOCKED;
      return isOreDrill(d) && extractedMaterial(d, terrain, ore, hasOre) ? TILE_SPECIAL : TILE_OK;
  }
}

/** Does this structure need at least one TILE_SPECIAL tile? Returns the reason shown when it has none, or null. */
export function specialRequirement(d: StructureDef): string | null {
  switch (d.placeOn) {
    case 'water':
      return 'Must be placed on water';
    case 'vent':
      return 'Must be placed on a vent';
    case 'aetherite':
      return 'Must be placed on Aetherite';
    default:
      return isOreDrill(d) ? 'No ore here' : null;
  }
}

/** Two tile rectangles share an edge or overlap (corner contact doesn't count) — Grid adjacency (§8.5). */
export function rectsTouch(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number): boolean {
  const ox = ax < bx + bw && bx < ax + aw;
  const oy = ay < by + bh && by < ay + ah;
  const oxc = ax <= bx + bw && bx <= ax + aw;
  const oyc = ay <= by + bh && by <= ay + ah;
  return (ox && oyc) || (oy && oxc);
}

/**
 * Does a Power Node (footprint ntx,nty,nw,nh) with `range` tiles reach the rectangle (tx,ty,w,h)?
 * Distance from the node's center to the closest point of the rectangle, computed exactly in half-tiles.
 */
export function nodeReaches(ntx: number, nty: number, nw: number, nh: number, range: number, tx: number, ty: number, w: number, h: number): boolean {
  const cx = ntx * 2 + nw;
  const cy = nty * 2 + nh;
  const minX = tx * 2;
  const minY = ty * 2;
  const maxX = (tx + w) * 2;
  const maxY = (ty + h) * 2;
  const dx = cx < minX ? minX - cx : cx > maxX ? cx - maxX : 0;
  const dy = cy < minY ? minY - cy : cy > maxY ? cy - maxY : 0;
  return dx * dx + dy * dy <= 4 * range * range;
}

interface Rect {
  tx: number;
  ty: number;
  w: number;
  h: number;
}

/**
 * Would a structure of type `d` on footprint `at` be wired to `s`, one of your structures (of type `sd`) that is on the
 * Grid or will be (§8.5)? They share an edge, or a Power Node on either side reaches the other. `reach` says how far a
 * node of a type reaches (0 = it is no node), `takes` whether that node can take one more.
 */
export function wiredTo<S extends Rect>(d: StructureDef, at: Rect, sd: StructureDef, s: S, reach: (d: StructureDef) => number, takes: (s: S) => boolean): boolean {
  if (!conducts(sd)) return false;
  if (rectsTouch(s.tx, s.ty, s.w, s.h, at.tx, at.ty, at.w, at.h)) return true;
  const reached = !!d.node && nodeReaches(at.tx, at.ty, at.w, at.h, reach(d), s.tx, s.ty, s.w, s.h);
  if (sd.node) return (reached || nodeReaches(s.tx, s.ty, s.w, s.h, reach(sd), at.tx, at.ty, at.w, at.h)) && takes(s);
  return reached && needsGrid(sd);
}

/** A structure as the Grid's wiring sees it. */
export interface Wired extends Rect {
  id: number;
  links: readonly number[];
}

/**
 * Links that could go without cutting anything off (§8.5): their two ends stay connected through shared edges or
 * other links. For each structure that has any, the ids at the far ends. `list` is what conducts one player's Grid.
 * (The other links are the graph's bridges, found in one depth-first walk.)
 */
export function spareLinks(list: readonly Wired[]): Map<number, number[]> {
  const n = list.length;
  const index = new Map<number, number>();
  for (let i = 0; i < n; i++) index.set(list[i].id, i);
  const from: number[] = [];
  const to: number[] = [];
  const isLink: boolean[] = [];
  const edges: number[][] = list.map(() => []);
  const join = (a: number, b: number, l: boolean) => {
    edges[a].push(from.length);
    edges[b].push(from.length);
    from.push(a);
    to.push(b);
    isLink.push(l);
  };
  for (let i = 0; i < n; i++) {
    const a = list[i];
    for (let j = i + 1; j < n; j++) {
      const b = list[j];
      if (rectsTouch(a.tx, a.ty, a.w, a.h, b.tx, b.ty, b.w, b.h)) join(i, j, false);
    }
    for (const id of a.links) {
      const j = index.get(id);
      if (j !== undefined && j > i) join(i, j, true);
    }
  }
  const seen = new Int32Array(n); // when the walk first came here (0 = not yet)
  const low = new Int32Array(n); // the earliest place reachable without the edge it came by
  const via = new Int32Array(n).fill(-1);
  const next = new Int32Array(n);
  const needed = new Uint8Array(from.length);
  let clock = 0;
  for (let r = 0; r < n; r++) {
    if (seen[r]) continue;
    seen[r] = low[r] = ++clock;
    const path = [r];
    while (path.length) {
      const v = path[path.length - 1];
      if (next[v] < edges[v].length) {
        const e = edges[v][next[v]++];
        if (e === via[v]) continue;
        const o = from[e] === v ? to[e] : from[e];
        if (seen[o]) low[v] = Math.min(low[v], seen[o]);
        else {
          seen[o] = low[o] = ++clock;
          via[o] = e;
          path.push(o);
        }
        continue;
      }
      path.pop();
      const e = via[v];
      if (e < 0) continue;
      const u = from[e] === v ? to[e] : from[e];
      low[u] = Math.min(low[u], low[v]);
      if (low[v] > seen[u]) needed[e] = 1;
    }
  }
  const out = new Map<number, number[]>();
  const add = (a: number, b: number) => {
    const l = out.get(list[a].id);
    if (l) l.push(list[b].id);
    else out.set(list[a].id, [list[b].id]);
  };
  for (let e = 0; e < from.length; e++) {
    if (!isLink[e] || needed[e]) continue;
    add(from[e], to[e]);
    add(to[e], from[e]);
  }
  return out;
}

/** Latex tappers (any extractor of latex) must touch at least one rubber tree. */
export function needsRubberTree(d: StructureDef): boolean {
  return !!d.extractor?.outputs.includes('latex');
}

/** Orthogonally adjacent rubber-tree tiles around a footprint (latex tapper output, max 4 counted). */
export function adjacentRubberTrees(terrain: ArrayLike<number>, W: number, H: number, tx: number, ty: number, w: number, h: number): number {
  let n = 0;
  const check = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < W && y < H && terrain[y * W + x] === T.RubberTree) n++;
  };
  for (let x = tx; x < tx + w; x++) {
    check(x, ty - 1);
    check(x, ty + h);
  }
  for (let y = ty; y < ty + h; y++) {
    check(tx - 1, y);
    check(tx + w, y);
  }
  return n;
}
