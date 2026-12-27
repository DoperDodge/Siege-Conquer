// Bot base layout (§24 Build manager): where a structure goes. Bots place through the same validator as
// humans (validatePlacement); this only chooses candidates. Every structure keeps a one-tile margin so
// units can always walk through the base, and anything that needs the Grid must be in reach of a node
// that can take one more (otherwise the bot brings a node to the site first).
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
import { nodeRange, nodeRangeOf, nodeTakes } from '../sim/grid';
import { footprintOf, isOreDrill, needsGrid, nodeReaches, TILE_BLOCKED, tileRule } from '../sim/placerules';
import type { Structure, World } from '../sim/types';
import { tileExplored } from '../sim/visibility';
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
  /** A site with power may lie at most this many tiles behind the first one without; if none does, power has to come there. */
  detour?: number;
}

/** Where it goes, or else the nearest site that only lacks power (`want`): a node has to come there first. */
export type SpotResult = { spot: Spot } | { spot: null; want: Spot | null };

/** A footprint on the map (tiles). */
export interface Rect {
  tx: number;
  ty: number;
  w: number;
  h: number;
}

/** Anything that answers "is this tile in the set" (a Set, or a Map of tile → expiry). */
export interface TileSet {
  has(tile: number): boolean;
}

/** Core rectangle of a player (tiles), or null. */
export function coreRect(world: World, pid: number): Rect | null {
  const c = world.structures.get(world.players[pid].coreId);
  return c ? { tx: c.tx, ty: c.ty, w: c.w, h: c.h } : null;
}

/** The tiles of a footprint and the walkable margin around it (added to `into`). */
export function withMargin(world: World, r: Rect, into = new Set<number>()): Set<number> {
  const { width: W, height: H } = world.map;
  const m = AI.marginTiles;
  for (let y = Math.max(0, r.ty - m); y < Math.min(H, r.ty + r.h + m); y++) {
    for (let x = Math.max(0, r.tx - m); x < Math.min(W, r.tx + r.w + m); x++) into.add(y * W + x);
  }
  return into;
}

/** Own power nodes (any state but selling), in id order. */
export function ownNodes(world: World, pid: number): Structure[] {
  const out: Structure[] = [];
  for (const s of world.structures.values()) if (s.owner === pid && s.state !== 'selling' && structureDef(s.def).node) out.push(s);
  return out;
}

/** Is there a node that will power this rectangle? `nodes` are those that can take one more. */
function gridReady(world: World, nodes: readonly Structure[], tx: number, ty: number, w: number, h: number): boolean {
  return nodes.some((n) => nodeReaches(n.tx, n.ty, n.w, n.h, nodeRange(world, n), tx, ty, w, h));
}

const takingNodes = (world: World, pid: number) => ownNodes(world, pid).filter((n) => nodeTakes(world, n));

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

/** Explored ground this can stand on: ruled out here, cliffs and shroud don't use up the search's full checks. */
function groundOk(world: World, pid: number, d: StructureDef, tx: number, ty: number, w: number, h: number): boolean {
  const { width: W, terrain, ore, oreAmount } = world.map;
  const team = world.players[pid].team;
  for (let y = ty; y < ty + h; y++) {
    for (let x = tx; x < tx + w; x++) {
      const i = y * W + x;
      if (!tileExplored(world, team, i) || tileRule(d, w, h, terrain[i], ore[i], oreAmount[i] > 0) === TILE_BLOCKED) return false;
    }
  }
  return true;
}

function nearCore(core: Rect | null, tx: number, ty: number, w: number, h: number): boolean {
  if (!core) return false;
  const m = AI.coreClearTiles;
  return tx < core.tx + core.w + m && core.tx - m < tx + w && ty < core.ty + core.h + m && core.ty - m < ty + h;
}

/**
 * Find a spot for `defId` spiralling out from (ax, ay). When there is none (or only one too far behind, see `detour`),
 * `want` is the nearest site that would do if a node with a link to give reached it (the caller brings one there).
 */
export function findSpot(world: World, pid: number, defId: string, q: SpotQuery): SpotResult {
  const d: StructureDef = structureDef(defId);
  const [w, h] = d.size;
  const grid = needsGrid(d);
  const drill = isOreDrill(d) && q.ore !== undefined;
  const plans = teamPlanTiles(world, world.players[pid].team);
  const nodes = grid ? takingNodes(world, pid) : [];
  const core = coreRect(world, pid);
  const W = world.map.width;
  const H = world.map.height;
  let checks = 0;
  let want: Spot | null = null;
  const ox = Math.floor(w / 2);
  const oy = Math.floor(h / 2);
  for (let r = 0, last = q.maxR; r <= last; r++) {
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
      if (!groundOk(world, pid, d, tx, ty, w, h)) continue;
      if (q.accept && !q.accept(tx, ty, w, h)) continue;
      const ready = !grid || gridReady(world, nodes, tx, ty, w, h);
      if (!ready && want) continue; // one site to bring power to is enough
      if (++checks > AI.placeChecks) return { spot: null, want };
      const v = validatePlacement(world, pid, defId, tx, ty, 0, hiddenIn(world, pid, tx, ty, w, h));
      if (!v.ok) continue;
      const spot = { tx, ty, rot: v.rot ?? 0 };
      if (ready && !(grid && v.tiles?.[0] === PLACE_NO_GRID)) return { spot };
      want ??= spot;
      last = Math.min(last, r + (q.detour ?? last));
    }
  }
  return { spot: null, want };
}

/** Can `defId` go up again on a spot it stood on before (a Rebuild Ghost, §10.4), as far as the bot knows? */
export function spotOpen(world: World, pid: number, defId: string, at: Spot, blocked?: TileSet): boolean {
  const d = structureDef(defId);
  const [w, h] = footprintOf(d, at.rot);
  if (!footprintClear(world, pid, teamPlanTiles(world, world.players[pid].team), at.tx, at.ty, w, h, 0, blocked)) return false;
  if (!validatePlacement(world, pid, defId, at.tx, at.ty, at.rot, hiddenIn(world, pid, at.tx, at.ty, w, h)).ok) return false;
  return !needsGrid(d) || gridReady(world, takingNodes(world, pid), at.tx, at.ty, w, h);
}

/**
 * The next power node to bring the Grid to `to` (a site or a building without power): the valid spot nearest to it that
 * hangs on the Grid and either reaches it or gets nearer than the nodes there are, `nodeSpacing` from every node that
 * has links to give. Null when the chain can't grow.
 */
export function nodeSpotToward(world: World, pid: number, nodeDef: string, to: Rect, maxR: number, blocked?: TileSet): Spot | null {
  const all = ownNodes(world, pid);
  if (all.length >= AI.maxNodes) return null;
  const nd = structureDef(nodeDef);
  const [w, h] = nd.size;
  const range = nodeRangeOf(world, pid, nd);
  const taking = takingNodes(world, pid);
  /** From a node to the middle of the site, squared, in half tiles. */
  const far = (tx: number, ty: number, nw: number, nh: number) => (2 * tx + nw - 2 * to.tx - to.w) ** 2 + (2 * ty + nh - 2 * to.ty - to.h) ** 2;
  const nearest = Math.min(...all.map((n) => far(n.tx, n.ty, n.w, n.h)));
  const r = findSpot(world, pid, nodeDef, {
    ax: to.tx + (to.w >> 1),
    ay: to.ty + (to.h >> 1),
    maxR,
    blocked,
    accept: (tx, ty) => {
      if (far(tx, ty, w, h) >= nearest && !nodeReaches(tx, ty, w, h, range, to.tx, to.ty, to.w, to.h)) return false;
      if (taking.some((n) => (n.tx - tx) ** 2 + (n.ty - ty) ** 2 < AI.nodeSpacing ** 2)) return false;
      return touchesGrid(world, pid, nd, tx, ty, w, h);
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
