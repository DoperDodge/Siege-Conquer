// Movement/pathfinding API (owned by the movement agent; implemented in sim/nav/*, systems/pathing.ts,
// systems/movement.ts). Other systems ONLY use these functions to move units.
import type { MoveClass } from '../data/types';
import { unitDef } from '../data/registry';
import { H_SCALE, NEAREST_MAX_R } from './nav/consts';
import { getLayer, openFor, spiralFind, syncNav, teamKeyOf, tileCenterX, tileCenterY, tileOfSub } from './nav/grid';
import { compOf, getGraph } from './nav/hpa';
import { firstClosedTile, issueMoveImpl, planNow, stopImpl } from './nav/planner';
import { octileTiles } from './nav/search';
import type { GroundMove, NavState, NavWorld } from './nav/types';
import type { Unit, World } from './types';

/** Order a unit to move toward a point (sub-units). Requests a path (time-sliced) and starts moving. */
export function issueMove(world: World, u: Unit, x: number, y: number, opts?: { force?: boolean; arriveRange?: number }): void {
  issueMoveImpl(world, u, x, y, !!opts?.force, Math.max(0, opts?.arriveRange ?? 0));
}

/** Stop moving (clears path/goal). */
export function stopMoving(_world: World, u: Unit): void {
  stopImpl(u);
}

/** True while the unit has a goal it hasn't reached. */
export function isMoving(u: Unit): boolean {
  const st = u.fx.nav as NavState | undefined;
  return !!st && st.active;
}

/** True if the unit is within `rangeSub` sub-units of (x, y). */
export function arrived(u: Unit, x: number, y: number, rangeSub: number): boolean {
  const dx = u.x - x;
  const dy = u.y - y;
  return dx * dx + dy * dy <= rangeSub * rangeSub;
}

/** Can a unit of this movement class (and owner, for gates) stand on this tile right now? */
export function passable(world: World, tile: number, move: MoveClass, owner: number): boolean {
  if (tile < 0 || tile >= world.map.width * world.map.height) return false;
  if (move === 'air') return true;
  const nav = syncNav(world);
  return openFor(world, nav, getLayer(world, move), tile, teamKeyOf(world, owner));
}

/** Movement class of a unit (accounts for burrowing). */
export function moveClassOf(u: Unit): MoveClass {
  if (u.burrowed) return 'burrowed';
  return unitDef(u.def).move;
}

// ------------------------------------------------------------------------------------------ extras
export { firstClosedTile };

/** Was the unit's goal replaced by the closest reachable point (unreachable order)? */
export function goalWasUnreachable(u: Unit): boolean {
  const st = u.fx.nav as NavState | undefined;
  return !!st && st.partial;
}

/** Where the unit's path ends, or ended, if it can't get to its goal (`goalWasUnreachable`), else null. */
export function pathEnd(u: Unit): { x: number; y: number } | null {
  const st = u.fx.nav as NavState | undefined;
  return st && st.partial ? { x: st.gx, y: st.gy } : null;
}

/** Effective goal of a moving unit (sub-units), or null if idle. */
export function currentGoal(u: Unit): { x: number; y: number } | null {
  const st = u.fx.nav as NavState | undefined;
  return st && st.active ? { x: st.gx, y: st.gy } : null;
}

/** Cap a moving unit's speed (sub/tick) so formations travel together (0 = no cap). */
export function setSpeedCap(u: Unit, subPerTick: number): void {
  const st = u.fx.nav as NavState | undefined;
  if (st) st.speedCap = Math.max(0, subPerTick | 0);
}

/**
 * Synchronous full plan (tests, AI estimates, UI previews): refined tile path from (fromX, fromY) to
 * (toX, toY) for a ground movement class, ending at the closest reachable point if the goal is not
 * reachable. Not time-sliced; don't call per tick for many units. Air → straight line ([] path).
 */
export function findPath(world: World, move: MoveClass, owner: number, fromX: number, fromY: number, toX: number, toY: number): number[] | null {
  if (move === 'air') return [];
  const nav = syncNav(world);
  return planNow(world, move as GroundMove, owner, tileOfSub(nav, fromX, fromY), tileOfSub(nav, toX, toY));
}

/** Nearest point (tile center, sub-units) a unit of this class/owner can stand on, within maxR tiles. */
export function nearestPassable(world: World, x: number, y: number, move: MoveClass, owner = -1, maxR = NEAREST_MAX_R): { x: number; y: number } | null {
  const nav = syncNav(world);
  const t0 = tileOfSub(nav, x, y);
  if (move === 'air') return { x: tileCenterX(nav, t0), y: tileCenterY(nav, t0) };
  const layer = getLayer(world, move);
  const tk = teamKeyOf(world, owner);
  const t = spiralFind(nav, t0, maxR, (i) => openFor(world, nav, layer, i, tk), x - tileCenterX(nav, t0), y - tileCenterY(nav, t0));
  return t < 0 ? null : { x: tileCenterX(nav, t), y: tileCenterY(nav, t) };
}

/** O(1) reachability (connected components per movement class, §21.6). Team blockers are ignored. */
export function reachable(world: World, move: MoveClass, ax: number, ay: number, bx: number, by: number): boolean {
  if (move === 'air') return true;
  const nav = syncNav(world);
  const g = getGraph(nav, getLayer(world, move));
  const a = compOf(nav, g, tileOfSub(nav, ax, ay));
  return a >= 0 && a === compOf(nav, g, tileOfSub(nav, bx, by));
}

/**
 * Cheap travel-distance estimate in tiles (octile distance; −1 if unreachable for this class). Useful for
 * AI/target scoring without running a search.
 */
export function pathDistanceEstimate(world: World, move: MoveClass, ax: number, ay: number, bx: number, by: number): number {
  const nav = syncNav(world);
  if (move !== 'air' && !reachable(world, move, ax, ay, bx, by)) return -1;
  return Math.floor(octileTiles(nav, tileOfSub(nav, ax, ay), tileOfSub(nav, bx, by)) / H_SCALE);
}

/** Debug/perf counters of the nav engine (expansions, served requests, flow fields, cluster rebuilds). */
export function navStats(world: World): NavWorld['stats'] {
  return syncNav(world).stats;
}

/** Number of path requests waiting in the time-sliced queue. */
export function pendingPathRequests(world: World): number {
  const nav = syncNav(world);
  let n = 0;
  for (let i = nav.qhead; i < nav.queue.length; i++) {
    const u = world.units.get(nav.queue[i]);
    const st = u?.fx.nav as NavState | undefined;
    if (st && st.queued && st.seq === nav.queueSeq[i]) n++;
  }
  return n;
}
