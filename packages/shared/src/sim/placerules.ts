// Pure per-tile placement rules (§9.1, §9.4, §9.5) shared by the authoritative validator
// (sim/buildarea.ts validatePlacement) and the client preview (net/placement.ts previewPlacement), so a
// ghost the client paints white is never rejected by the server for a terrain reason.

import { ORE_MATERIAL, Ore, T, TERRAIN } from '../data/terrain';
import type { StructureDef } from '../data/types';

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

/** Field works ignore the Build Area (§9.1): landmines, Sapper walls, ability-created defenses. */
export function isFieldWork(d: StructureDef): boolean {
  return !!d.flags?.includes('fieldWork');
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
