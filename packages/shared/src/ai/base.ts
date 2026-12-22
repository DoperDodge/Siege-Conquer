// Bot base layout (§24 Build manager): where a structure goes. Bots place through the same validator as
// humans (validatePlacement); this only chooses candidates. Every structure keeps a one-tile margin so
// units can always walk through the base, and anything that needs the Grid must be in reach of a node
// that still has link slots (otherwise the bot extends its node chain first).
//
// Fog fairness (§24, D-AI-13): structures the bot's team can't see (undetected Landmines, anything in fog
// it never saw) are treated as absent, exactly as a human's placement preview does. A plan the sim then
// rejects teaches the bot those tiles are taken (SpotQuery.blocked).
import { AI } from '../data/ai';
import { CORE_SIZE } from '../data/constants';
import { structureDef } from '../data/registry';
import type { StructureDef } from '../data/types';
import { SUB_PER_TILE } from '../math/fixed';
import { inBuildArea, PLACE_NO_GRID, touchesGrid, validatePlacement } from '../sim/buildarea';
import { footprintOf, needsGrid, nodeReaches, isOreDrill } from '../sim/placerules';
import type { Structure, World } from '../sim/types';
import { teamSeesStructure } from '../sim/vision/query';
import { areEnemies, teamPlanTiles } from '../sim/world';

export interface Spot {
  tx: number;
  ty: number;
  rot: number;
}

export interface SpotQuery {
  /** Search starts here (tile) and spirals outward. */
  ax: number;
  ay: number;
  /** Max ring radius (tiles). */
  maxR: number;
  /** Ore type the footprint must cover (drills); other structures avoid ore tiles. */
  ore?: number;
  minOre?: number;
  /** Extra filter (tile coords of the footprint's top-left and its size). */
  accept?: (tx: number, ty: number, w: number, h: number) => boolean;
  /** Tiles the bot learned are taken (its plans there were rejected): no footprint may cover one. */
  blocked?: TileSet;
}

export type SpotResult = { spot: Spot } | { spot: null; why: 'grid' | 'none' };

/** Anything that answers "is this tile in the set" (a Set, or a Map of tile → expiry). */
export interface TileSet {
  has(tile: number): boolean;
}

/** Core rectangle of a player (tiles), or null. */
export function coreRect(world: World, pid: number): { tx: number; ty: number; w: number; h: number } | null {
  const c = world.structures.get(world.players[pid].coreId);
  return c ? { tx: c.tx, ty: c.ty, w: c.w, h: c.h } : null;
}

/** Own power nodes (any state but selling), in id order. */
export function ownNodes(world: World, pid: number): Structure[] {
  const out: Structure[] = [];
  for (const s of world.structures.values()) if (s.owner === pid && s.state !== 'selling' && structureDef(s.def).node) out.push(s);
  return out;
}

/** Is there a node (or the Core edge) that will power this rectangle? */
function gridReady(world: World, pid: number, nodes: Structure[], tx: number, ty: number, w: number, h: number): boolean {
  for (const n of nodes) {
    if (n.links.length >= AI.nodeFullLinks) continue;
    const d = structureDef(n.def).node!;
    if (nodeReaches(n.tx, n.ty, n.w, n.h, d.range, tx, ty, w, h)) return true;
  }
  return false;
}

/**
 * Does the bot's team know about the structure occupying a tile? Own and allied structures always; others only
 * while seen or remembered as a ghost. Unknown ones are invisible to the bot's planning, as to a human's.
 */
export function knownOccupant(world: World, pid: number, id: number): boolean {
  const s = world.structures.get(id);
  if (!s) return true;
  if (s.owner >= 0 && !areEnemies(world, pid, s.owner)) return true;
  const team = world.players[pid].team;
  return world.vision[team].ghosts.has(id) || teamSeesStructure(world, team, s);
}

/** Ids of structures in the footprint that the bot's team can't know about (validated as absent). */
function hiddenIn(world: World, pid: number, tx: number, ty: number, w: number, h: number): Set<number> | undefined {
  let out: Set<number> | undefined;
  const W = world.map.width;
  for (let y = ty; y < ty + h; y++) {
    for (let x = tx; x < tx + w; x++) {
      const id = world.occ[y * W + x];
      if (id && !knownOccupant(world, pid, id)) (out ??= new Set()).add(id);
    }
  }
  return out;
}

function footprintClear(world: World, pid: number, plans: Map<number, number>, tx: number, ty: number, w: number, h: number, margin: number, blocked?: TileSet): boolean {
  const W = world.map.width;
  const H = world.map.height;
  for (let y = ty - margin; y < ty + h + margin; y++) {
    if (y < 0 || y >= H) {
      if (y < ty || y >= ty + h) continue; // the margin may hang off the map edge
      return false;
    }
    for (let x = tx - margin; x < tx + w + margin; x++) {
      if (x < 0 || x >= W) {
        if (x < tx || x >= tx + w) continue;
        return false;
      }
      const i = y * W + x;
      if (plans.has(i)) return false;
      const occ = world.occ[i];
      if (occ !== 0 && knownOccupant(world, pid, occ)) return false;
      if (blocked && blocked.has(i) && x >= tx && x < tx + w && y >= ty && y < ty + h) return false;
    }
  }
  return true;
}

function oreCount(world: World, tx: number, ty: number, w: number, h: number, ore: number): number {
  const W = world.map.width;
  let n = 0;
  for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) if (world.map.ore[y * W + x] === ore) n++;
  return n;
}

function anyOre(world: World, tx: number, ty: number, w: number, h: number): boolean {
  const W = world.map.width;
  for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) if (world.map.ore[y * W + x] !== 0) return true;
  return false;
}

function nearCore(core: { tx: number; ty: number; w: number; h: number } | null, tx: number, ty: number, w: number, h: number): boolean {
  if (!core) return false;
  const m = AI.coreClearTiles;
  return tx < core.tx + core.w + m && core.tx - m < tx + w && ty < core.ty + core.h + m && core.ty - m < ty + h;
}

/**
 * Find a spot for `defId` spiralling out from (ax, ay). Returns `why: 'grid'` when spots exist but none is
 * in reach of a node with free links (the caller extends the node chain toward the anchor).
 */
export function findSpot(world: World, pid: number, defId: string, q: SpotQuery): SpotResult {
  const d: StructureDef = structureDef(defId);
  const [w, h] = d.size;
  const grid = needsGrid(d);
  const drill = isOreDrill(d) && q.ore !== undefined;
  const plans = teamPlanTiles(world, world.players[pid].team);
  const nodes = grid ? ownNodes(world, pid) : [];
  const core = coreRect(world, pid);
  const W = world.map.width;
  const H = world.map.height;
  let checks = 0;
  let gridBlocked = false;
  const ox = Math.floor(w / 2);
  const oy = Math.floor(h / 2);
  for (let r = 0; r <= q.maxR; r++) {
    // Square ring of radius r around the anchor, walked in a fixed order (deterministic).
    for (let k = 0; k < Math.max(1, 8 * r); k++) {
      let dx: number;
      let dy: number;
      if (r === 0) {
        dx = 0;
        dy = 0;
      } else {
        const side = Math.floor(k / (2 * r));
        const o = (k % (2 * r)) - r;
        if (side === 0) [dx, dy] = [o, -r];
        else if (side === 1) [dx, dy] = [r, o];
        else if (side === 2) [dx, dy] = [-o, r];
        else [dx, dy] = [-r, -o];
      }
      const tx = q.ax + dx - ox;
      const ty = q.ay + dy - oy;
      if (tx < 0 || ty < 0 || tx + w > W || ty + h > H) continue;
      if (!inBuildArea(world, pid, tx, ty) || !inBuildArea(world, pid, tx + w - 1, ty + h - 1)) continue;
      if (nearCore(core, tx, ty, w, h)) continue;
      if (!footprintClear(world, pid, plans, tx, ty, w, h, AI.marginTiles, q.blocked)) continue;
      if (drill) {
        if (oreCount(world, tx, ty, w, h, q.ore!) < (q.minOre ?? 1)) continue;
      } else if (anyOre(world, tx, ty, w, h)) continue;
      if (q.accept && !q.accept(tx, ty, w, h)) continue;
      if (grid && !gridReady(world, pid, nodes, tx, ty, w, h)) {
        gridBlocked = true;
        continue;
      }
      if (++checks > AI.placeChecks) return { spot: null, why: gridBlocked ? 'grid' : 'none' };
      const v = validatePlacement(world, pid, defId, tx, ty, 0, hiddenIn(world, pid, tx, ty, w, h));
      if (!v.ok) continue;
      if (grid && v.tiles && v.tiles[0] === PLACE_NO_GRID) {
        gridBlocked = true;
        continue;
      }
      return { spot: { tx, ty, rot: v.rot ?? 0 } };
    }
  }
  return { spot: null, why: gridBlocked ? 'grid' : 'none' };
}

/** Can `defId` go up again on a spot it stood on before (a Rebuild Ghost, §10.4), as far as the bot knows? */
export function spotOpen(world: World, pid: number, defId: string, at: Spot, blocked?: TileSet): boolean {
  const d = structureDef(defId);
  const [w, h] = footprintOf(d, at.rot);
  if (!footprintClear(world, pid, teamPlanTiles(world, world.players[pid].team), at.tx, at.ty, w, h, 0, blocked)) return false;
  if (!validatePlacement(world, pid, defId, at.tx, at.ty, at.rot, hiddenIn(world, pid, at.tx, at.ty, w, h)).ok) return false;
  return !needsGrid(d) || gridReady(world, pid, ownNodes(world, pid), at.tx, at.ty, w, h);
}

/**
 * Next power node toward (ax, ay): a valid node spot on the Grid, at least `nodeSpacing` from other own
 * nodes, as close to the anchor as possible. Null when the chain can't grow.
 */
export function nodeSpotToward(world: World, pid: number, nodeDef: string, ax: number, ay: number, maxR: number, blocked?: TileSet): Spot | null {
  const nodes = ownNodes(world, pid);
  if (nodes.length >= AI.maxNodes) return null;
  const nd = structureDef(nodeDef);
  const range = nd.node?.range ?? 0;
  const sp2 = AI.nodeSpacing * AI.nodeSpacing;
  // Candidates sorted by distance to the anchor; each must be reachable from the existing grid.
  const r = findSpot(world, pid, nodeDef, {
    ax,
    ay,
    maxR,
    blocked,
    accept: (tx, ty) => {
      for (const n of nodes) {
        const dx = n.tx - tx;
        const dy = n.ty - ty;
        if (dx * dx + dy * dy < sp2) return false;
      }
      return range > 0 && touchesGrid(world, pid, nd, tx, ty, nd.size[0], nd.size[1]);
    },
  });
  return r.spot;
}

/** Tile center (sub-units). */
export function tileCenter(tx: number, ty: number): { x: number; y: number } {
  return { x: tx * SUB_PER_TILE + SUB_PER_TILE / 2, y: ty * SUB_PER_TILE + SUB_PER_TILE / 2 };
}

/** Core center tile. */
export function coreTile(world: World, pid: number): { tx: number; ty: number } | null {
  const c = coreRect(world, pid);
  return c ? { tx: c.tx + (CORE_SIZE >> 1), ty: c.ty + (CORE_SIZE >> 1) } : null;
}
