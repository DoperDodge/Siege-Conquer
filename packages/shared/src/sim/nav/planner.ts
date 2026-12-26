// Path requests (§21.6): a deterministic FIFO, time-sliced by a node-expansion budget per tick (no wall
// clock). Serving picks the cheapest adequate strategy:
//   unreachable goal → closest reachable point (component ids, O(1) check)
//   near goal → one bounded A*;  group order → shared flow field;  otherwise → HPA* + lazy refinement.
// Wall crushers (§11.1) plan with a full-map A* that may cross crushable walls.
import { MOVEMENT } from '../../data/constants';
import { structureDef, unitDef } from '../../data/registry';
import { SUB_PER_TILE } from '../../math/fixed';
import type { Unit, World } from '../types';
import { areEnemies, pvpAllowed } from '../world';
import {
  CLUSTER,
  COST_PER_TILE,
  DIRECT_CAP,
  DIRECT_MARGIN,
  FLOW_MIN_GROUP,
  FULL_CAP,
  H_SCALE,
  INF,
  MAX_DEBT_BUDGETS,
  NEAREST_MAX_R,
  NEAR_DIRECT,
  PATH_BUDGET,
  THROUGH_CAP,
  THROUGH_MAX_TOLL,
  REFINE_AHEAD,
  REFINE_CAP,
  WARM_MOVES,
} from './consts';
import { markParked } from './collide';
import { buildFlow, cachedFlow, flowKeyOf, flowValue } from './flow';
import { TF_VEIL, clusterOfTile, getLayer, moveIndex, openFor, spiralFind, syncNav, teamKeyOf, tileCenterX, tileCenterY, tileOfSub } from './grid';
import { compOf, getGraph, hpaSearch, warmGraph } from './hpa';
import { moveInfo, type MoveInfo } from './info';
import { WORK, astar, octileTiles, type CrushFn, type SearchOpts } from './search';
import type { GroundMove, HpaGraph, NavLayer, NavState, NavWorld } from './types';

// ------------------------------------------------------------------------------------------ unit state
export function navState(u: Unit): NavState {
  let st = u.fx.nav as NavState | undefined;
  if (!st) {
    st = {
      active: false,
      gx: u.x,
      gy: u.y,
      arrive: 0,
      force: false,
      speedCap: 0,
      queued: false,
      seq: 0,
      qkey: 0,
      mode: 0,
      abs: null,
      absI: 0,
      refTail: -1,
      refineQueued: false,
      flowKey: -1,
      ft: -1,
      ftFrom: -1,
      noFlow: false,
      repaths: 0,
      progD: INF,
      progTick: 0,
      lastTile: -1,
      slotTile: -1,
      waitTicks: 0,
      detourAt: 0,
      partial: false,
      slide: 0,
      slideTick: -1000,
    };
    u.fx.nav = st;
  }
  return st;
}

/** Ground movement class of a unit (burrowed units use the burrowed grid), or null for air. */
export function groundMoveOf(u: Unit): GroundMove | null {
  if (u.burrowed) return 'burrowed';
  const m = unitDef(u.def).move;
  return m === 'air' ? null : m;
}

function clearPlan(u: Unit, st: NavState): void {
  u.path = null;
  u.pathI = 0;
  st.abs = null;
  st.absI = 0;
  st.refTail = -1;
  st.refineQueued = false;
  st.flowKey = -1;
  st.ft = -1;
  st.ftFrom = -1;
  st.lastTile = -1;
}

// ------------------------------------------------------------------------------------------ queue
/** Queue (or re-queue) a path request for the unit's current goal (deterministic FIFO by sequence). */
export function requestPath(world: World, nav: NavWorld, u: Unit, st: NavState): void {
  const move = groundMoveOf(u);
  if (!move) return;
  if (st.queued) cancelRequest(st);
  if (nav.seqTick !== world.tick) {
    nav.seqTick = world.tick;
    nav.seqN = 0;
  }
  st.seq = world.tick * 65536 + nav.seqN++;
  st.queued = true;
  const layer = getLayer(world, move);
  const g = getGraph(nav, layer);
  const t = tileOfSub(nav, st.gx, st.gy);
  st.qkey = flowKeyOf(layer.idx, teamKeyOf(world, u.owner), clusterOfTile(nav, t), g.region[t]);
  nav.queue.push(u.id);
  nav.queueSeq.push(st.seq);
  nav.queueKey.push(st.qkey);
  nav.groupCount.set(st.qkey, (nav.groupCount.get(st.qkey) ?? 0) + 1);
  u.pathPending = true;
  clearPlan(u, st);
  st.progD = INF;
  st.progTick = world.tick;
}

/** Drop a pending request (the FIFO entry goes stale and is skipped when reached). */
export function cancelRequest(st: NavState): void {
  st.queued = false;
}

// ------------------------------------------------------------------------------------------ issue / stop
/**
 * Order a move (nav.ts issueMove). Re-issuing nearly the same goal while already moving only retargets
 * the goal point (cheap for chase behaviors that call this every tick).
 */
export function issueMoveImpl(world: World, u: Unit, x: number, y: number, force: boolean, arriveRange: number): void {
  const nav = syncNav(world);
  const maxX = nav.w * SUB_PER_TILE - 1;
  const maxY = nav.h * SUB_PER_TILE - 1;
  x = x < 0 ? 0 : x > maxX ? maxX : x;
  y = y < 0 ? 0 : y > maxY ? maxY : y;
  const st = navState(u);
  if (st.active && !force && !st.partial && st.arrive === arriveRange && sameGoal(nav, u, st, x, y)) {
    u.goalX = x;
    u.goalY = y;
    st.gx = x;
    st.gy = y;
    return;
  }
  // The same goal again (a chase asks every few ticks): a vehicle that waits for a tile goes on waiting, then pushes.
  if (!st.active || u.goalX !== x || u.goalY !== y) st.waitTicks = 0;
  u.goalX = x;
  u.goalY = y;
  st.gx = x;
  st.gy = y;
  st.active = true;
  st.force = force;
  st.arrive = arriveRange;
  st.partial = false;
  st.repaths = 0;
  st.noFlow = false;
  st.slotTile = -1;
  st.mode = 0;
  u.stuckTicks = 0;
  if (!groundMoveOf(u)) {
    // Air units fly straight (§11.1: air ignores terrain); no path request.
    if (st.queued) cancelRequest(st);
    u.pathPending = false;
    clearPlan(u, st);
    return;
  }
  requestPath(world, nav, u, st);
}

/** Goal moved by at most ~1/8 of the remaining distance (min 1 tile): keep the current plan. */
function sameGoal(nav: NavWorld, u: Unit, st: NavState, x: number, y: number): boolean {
  const ot = tileOfSub(nav, st.gx, st.gy);
  const nt = tileOfSub(nav, x, y);
  if (ot === nt) return true;
  const W = nav.w;
  const moved = Math.max(Math.abs((ot % W) - (nt % W)), Math.abs(Math.floor(ot / W) - Math.floor(nt / W)));
  const ut = tileOfSub(nav, u.x, u.y);
  const remaining = Math.max(Math.abs((ut % W) - (nt % W)), Math.abs(Math.floor(ut / W) - Math.floor(nt / W)));
  return moved <= Math.max(1, remaining >> 3);
}

export function stopImpl(u: Unit): void {
  const st = u.fx.nav as NavState | undefined;
  if (st) {
    if (st.queued) cancelRequest(st);
    st.active = false;
    st.mode = 0;
    st.partial = false;
    clearPlan(u, st);
  } else {
    u.path = null;
    u.pathI = 0;
  }
  u.pathPending = false;
  u.vx = 0;
  u.vy = 0;
}

// ------------------------------------------------------------------------------------------ pathing system body
/** System 5 (§21.3): refinements first, then FIFO requests until the expansion budget is spent. */
export function servePaths(world: World): void {
  const nav = syncNav(world);
  markParked(world, nav);
  const w0 = WORK.n;
  // Refinements keep moving units fed; they are small and always served.
  if (nav.refineQ.length > 0) {
    const q = nav.refineQ;
    for (let i = 0; i < q.length; i++) {
      const u = world.units.get(q[i]);
      const st = u?.fx.nav as NavState | undefined;
      if (!u || !st || !st.refineQueued) continue;
      st.refineQueued = false;
      if (st.active && st.mode === 1 && st.abs) refineMore(world, nav, u, st);
    }
    q.length = 0;
  }
  const avail = PATH_BUDGET - nav.debt;
  const more = (): boolean => WORK.n - w0 < avail;
  while (nav.qhead < nav.queue.length && more()) {
    const h = nav.qhead;
    const key = nav.queueKey[h];
    // A layer with unbuilt clusters is warmed (within budget) before its requests are served, so one
    // request never pays for hundreds of lazy cluster builds in a single tick (§21.4 tick budget).
    const layer = nav.layers[key & 7];
    if (layer && layer.graph && !layer.graph.warmDone && !warmGraph(world, nav, layer, getGraph(nav, layer), more)) break;
    nav.qhead++;
    const id = nav.queue[h];
    const seq = nav.queueSeq[h];
    const left = (nav.groupCount.get(key) ?? 1) - 1;
    if (left > 0) nav.groupCount.set(key, left);
    else nav.groupCount.delete(key);
    const u = world.units.get(id);
    const st = u?.fx.nav as NavState | undefined;
    if (!u || !st || !st.queued || st.seq !== seq) continue;
    serve(world, nav, u, st, left);
    nav.stats.served++;
  }
  if (nav.qhead >= nav.queue.length) warmUp(world, nav, more);
  const used = WORK.n - w0;
  nav.debt = Math.min(MAX_DEBT_BUDGETS * PATH_BUDGET, Math.max(0, used - avail));
  nav.stats.lastTickExp = used;
  nav.stats.expansions += used;
  compactQueue(nav);
}

/**
 * Leftover budget pre-builds HPA* clusters (§21.6): the common ground classes first (creating at most one
 * new layer per tick), then any other layer already in use. Deterministic: fixed order, budget-driven.
 */
function warmUp(world: World, nav: NavWorld, more: () => boolean): void {
  for (const m of WARM_MOVES) {
    const existed = nav.layers[moveIndex(m)] !== null;
    const layer = getLayer(world, m);
    if (!warmGraph(world, nav, layer, getGraph(nav, layer), more)) return;
    if (!existed) return;
  }
  for (const layer of nav.layers) {
    if (layer && !warmGraph(world, nav, layer, getGraph(nav, layer), more)) return;
  }
}

function compactQueue(nav: NavWorld): void {
  if (nav.qhead === nav.queue.length) {
    nav.queue.length = 0;
    nav.queueSeq.length = 0;
    nav.queueKey.length = 0;
    nav.qhead = 0;
  } else if (nav.qhead > 256 && nav.qhead * 2 > nav.queue.length) {
    nav.queue.splice(0, nav.qhead);
    nav.queueSeq.splice(0, nav.qhead);
    nav.queueKey.splice(0, nav.qhead);
    nav.qhead = 0;
  }
}

// ------------------------------------------------------------------------------------------ serving one request
/** No way to the goal, not even to a point closer to it (an enemy's gate or beam right in front of the unit). */
function fail(u: Unit, st: NavState): void {
  st.partial = true;
  st.gx = u.x;
  st.gy = u.y;
  st.active = false;
  st.mode = 0;
  clearPlan(u, st);
}

function setPath(u: Unit, st: NavState, tiles: number[]): void {
  u.path = tiles.slice();
  u.pathI = 0;
  st.mode = 1;
}

/** Closest tile to `t` in the start's component that the team may enter (−1 = none). */
function closestReachable(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, tk: number, comp: number, t: number): number {
  const ok = (i: number): boolean => compOf(nav, g, i) === comp && openFor(world, nav, layer, i, tk);
  const r = spiralFind(nav, t, NEAREST_MAX_R, ok);
  return r >= 0 ? r : spiralFind(nav, t, Math.max(nav.w, nav.h), ok);
}

function boundsAround(nav: NavWorld, a: number, b: number, margin: number, o: SearchOpts): void {
  const ax = a % nav.w;
  const ay = (a - ax) / nav.w;
  const bx = b % nav.w;
  const by = (b - bx) / nav.w;
  o.x0 = Math.max(0, Math.min(ax, bx) - margin);
  o.y0 = Math.max(0, Math.min(ay, by) - margin);
  o.x1 = Math.min(nav.w, Math.max(ax, bx) + margin + 1);
  o.y1 = Math.min(nav.h, Math.max(ay, by) + margin + 1);
}

const opts: SearchOpts = { x0: 0, y0: 0, x1: 0, y1: 0, tk: -1, cap: 0, partial: false, crush: null, parked: 0 };
const absBuf: number[] = [];

/** What a parked vehicle in the way costs this unit in a path search (D-NAV-13). */
function parkedCost(info: MoveInfo): number {
  return COST_PER_TILE * (info.infantry ? MOVEMENT.parkedCostTiles.infantry : MOVEMENT.parkedCostTiles.vehicle);
}

function serve(world: World, nav: NavWorld, u: Unit, st: NavState, groupLeft: number): void {
  st.queued = false;
  u.pathPending = false;
  st.progD = INF;
  st.progTick = world.tick;
  const move = groundMoveOf(u);
  if (!move || !st.active) return;
  const layer = getLayer(world, move);
  const g = getGraph(nav, layer);
  const tk = teamKeyOf(world, u.owner);
  // Start: the unit's tile, or the nearest open tile if it stands on a blocked one.
  let s = tileOfSub(nav, u.x, u.y);
  if (!openFor(world, nav, layer, s, tk)) {
    // Inside an enemy Grace Veil the unit is being pushed out (§5.1): plan from the nearest tile outside.
    const inVeil = nav.graceActive && (nav.tflags[s] & TF_VEIL) !== 0;
    const r = inVeil ? Math.ceil(nav.veilR / SUB_PER_TILE) + 2 : 4;
    s = spiralFind(nav, s, r, (i) => openFor(world, nav, layer, i, tk));
    if (s < 0) return fail(u, st);
  }
  const info = moveInfo(u.def);
  opts.parked = parkedCost(info);
  if (info.crushesWalls) {
    if (serveCrusher(world, nav, layer, tk, u, st, s)) return;
  }
  // Goal: replace an unreachable/forbidden goal with the closest reachable point (§21.6).
  let t = tileOfSub(nav, st.gx, st.gy);
  const comp = compOf(nav, g, s);
  if (!openFor(world, nav, layer, t, tk) || compOf(nav, g, t) !== comp) {
    const t2 = closestReachable(world, nav, layer, g, tk, comp, t);
    if (t2 < 0) return fail(u, st);
    t = t2;
    st.partial = true;
    st.gx = tileCenterX(nav, t);
    st.gy = tileCenterY(nav, t);
  }
  if (s === t) {
    st.mode = 0;
    return;
  }
  const W = nav.w;
  const cheb = Math.max(Math.abs((s % W) - (t % W)), Math.abs(Math.floor(s / W) - Math.floor(t / W)));
  if (cheb <= NEAR_DIRECT) {
    boundsAround(nav, s, t, DIRECT_MARGIN, opts);
    opts.tk = tk;
    opts.cap = DIRECT_CAP;
    opts.partial = false;
    opts.crush = null;
    if (astar(world, nav, layer, s, t, opts).status === 0) return setPath(u, st, nav.out);
  }
  if (!st.noFlow && clusterOfTile(nav, s) !== clusterOfTile(nav, t) && tryFlow(world, nav, layer, g, tk, u, st, s, t, groupLeft)) return;
  // HPA* with lazy refinement.
  const status = hpaSearch(world, nav, layer, g, tk, s, t, absBuf);
  if (status >= 0 && absBuf.length > 0) {
    if (status === 1) {
      const end = absBuf[absBuf.length - 1];
      st.partial = true;
      st.gx = tileCenterX(nav, end);
      st.gy = tileCenterY(nav, end);
    }
    st.abs = absBuf.slice();
    st.absI = 0;
    st.refTail = s;
    u.path = [];
    u.pathI = 0;
    st.mode = 1;
    refineMore(world, nav, u, st);
    return;
  }
  // Last resort: bounded full-map A* toward the closest point it can reach.
  fullAstar(world, nav, layer, tk, u, st, s, t, null);
}

function fullAstar(world: World, nav: NavWorld, layer: NavLayer, tk: number, u: Unit, st: NavState, s: number, t: number, crush: CrushFn | null): boolean {
  opts.x0 = 0;
  opts.y0 = 0;
  opts.x1 = nav.w;
  opts.y1 = nav.h;
  opts.tk = tk;
  opts.cap = FULL_CAP;
  opts.partial = true;
  opts.crush = crush;
  const r = astar(world, nav, layer, s, t, opts);
  opts.crush = null;
  if (r.status < 0) {
    fail(u, st);
    return false;
  }
  if (r.status === 1) {
    st.partial = true;
    st.gx = tileCenterX(nav, r.end);
    st.gy = tileCenterY(nav, r.end);
  }
  setPath(u, st, nav.out);
  return true;
}

/** Wall crushers (§11.1 "T3 units also crush walls ≤ 1×1") may plan through crushable enemy walls. */
function serveCrusher(world: World, nav: NavWorld, layer: NavLayer, tk: number, u: Unit, st: NavState, s: number): boolean {
  const t = tileOfSub(nav, st.gx, st.gy);
  if (t === s) return false;
  const crush: CrushFn = (i) => {
    if (layer.terrainCost[nav.eff[i]] === 0) return 0;
    return crushableWallAt(world, u.owner, i) ? layer.terrainCost[nav.eff[i]] * 3 : 0;
  };
  return fullAstar(world, nav, layer, tk, u, st, s, t, crush);
}

/**
 * Where to begin when there is no way to (x, y): the first closed tile on the cheapest way through closed ones, or −1.
 * `toll` says how many tiles of way each of them is worth (0 = it can't be opened). High ones make it look far around
 * for a better place; where that takes too long none of them counts for more than a short way round, so that the way
 * goes straight through. Counts toward the tick's path budget.
 */
export function firstClosedTile(world: World, u: Unit, x: number, y: number, toll: (tile: number) => number): number {
  const move = groundMoveOf(u);
  if (!move) return -1;
  const nav = syncNav(world);
  const layer = getLayer(world, move);
  const tk = teamKeyOf(world, u.owner);
  opts.x0 = 0;
  opts.y0 = 0;
  opts.x1 = nav.w;
  opts.y1 = nav.h;
  opts.tk = tk;
  opts.cap = THROUGH_CAP;
  opts.partial = false;
  opts.parked = 0;
  // (Nothing opens a tile of rock: the nearest one that isn't will do.)
  const t = spiralFind(nav, tileOfSub(nav, x, y), NEAREST_MAX_R, (i) => layer.terrainCost[nav.eff[i]] !== 0);
  if (t < 0) return -1;
  for (const most of [Infinity, THROUGH_MAX_TOLL]) {
    opts.crush = (i) => (layer.terrainCost[nav.eff[i]] === 0 ? 0 : Math.min(most, toll(i)) * H_SCALE);
    const r = astar(world, nav, layer, tileOfSub(nav, u.x, u.y), t, opts);
    opts.crush = null;
    nav.debt += r.expansions;
    if (r.status === 0) return nav.out.find((i) => !openFor(world, nav, layer, i, tk)) ?? -1;
  }
  return -1;
}

/** Is there a 1×1 enemy wall on this tile that `owner` may crush right now? */
export function crushableWallAt(world: World, owner: number, tile: number): boolean {
  const sid = world.occ[tile];
  if (sid === 0) return false;
  const s = world.structures.get(sid);
  if (!s || s.w !== 1 || s.h !== 1 || s.state === 'plan') return false;
  const d = structureDef(s.def);
  if (d.armor !== 'wall' || d.gate) return false;
  return areEnemies(world, owner, s.owner) && pvpAllowed(world, owner, s.owner);
}

/** Use (or build, for a group) the shared flow field toward the goal's cluster region. */
function tryFlow(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, tk: number, u: Unit, st: NavState, s: number, t: number, groupLeft: number): boolean {
  const gc = clusterOfTile(nav, t);
  const gr = g.region[t];
  const key = flowKeyOf(layer.idx, tk, gc, gr);
  let ff = cachedFlow(world, nav, g, key);
  if (!ff) {
    if (groupLeft + 1 < FLOW_MIN_GROUP) return false;
    // Bound the abstract Dijkstra by the farthest pending group member (+ slack for detours).
    let far = octileTiles(nav, s, t);
    for (let i = nav.qhead; i < nav.queue.length; i++) {
      if (nav.queueKey[i] !== st.qkey) continue;
      const m = world.units.get(nav.queue[i]);
      if (m) far = Math.max(far, octileTiles(nav, tileOfSub(nav, m.x, m.y), t));
    }
    ff = buildFlow(world, nav, layer, g, tk, key, gc, gr, 2 * far + 4 * CLUSTER * H_SCALE);
  }
  if (flowValue(world, nav, layer, g, ff, s) >= INF) return false;
  st.mode = 2;
  st.flowKey = key;
  st.ft = -1;
  st.ftFrom = -1;
  u.path = null;
  return true;
}

// ------------------------------------------------------------------------------------------ refinement
/** Refine abstract waypoints into u.path until REFINE_AHEAD tiles are buffered (or the plan is done). */
export function refineMore(world: World, nav: NavWorld, u: Unit, st: NavState): void {
  const move = groundMoveOf(u);
  if (!move || !st.abs || !u.path) return;
  const layer = getLayer(world, move);
  const tk = teamKeyOf(world, u.owner);
  const parked = parkedCost(moveInfo(u.def));
  const path = u.path;
  if (u.pathI > 64) {
    path.splice(0, u.pathI);
    u.pathI = 0;
  }
  while (st.abs && st.absI < st.abs.length && path.length - u.pathI < REFINE_AHEAD) {
    const to = st.abs[st.absI];
    if (!refineSegment(world, nav, layer, tk, st.refTail, to, path, parked)) {
      // The map changed under the plan: replan from where the unit is (bounded like stuck repaths).
      if (st.repaths >= MOVEMENT.maxRepaths) {
        // Keep what is refined; the unit stops at its end and arrives there.
        st.abs = null;
        return;
      }
      st.repaths++;
      st.noFlow = true;
      requestPath(world, nav, u, st);
      return;
    }
    st.refTail = to;
    st.absI++;
  }
  if (st.abs && st.absI >= st.abs.length) st.abs = null;
}

function refineSegment(world: World, nav: NavWorld, layer: NavLayer, tk: number, from: number, to: number, path: number[], parked: number): boolean {
  if (from === to) return true;
  const W = nav.w;
  const dx = (to % W) - (from % W);
  const dy = Math.floor(to / W) - Math.floor(from / W);
  if ((dx === 0 || dy === 0) && Math.abs(dx) + Math.abs(dy) === 1) {
    if (!openFor(world, nav, layer, to, tk)) return false;
    path.push(to);
    return true;
  }
  boundsAround(nav, from, to, 1, opts);
  const c = clusterOfTile(nav, to);
  const cx0 = (c % nav.cw) * CLUSTER;
  const cy0 = Math.floor(c / nav.cw) * CLUSTER;
  opts.x0 = Math.min(opts.x0, cx0);
  opts.y0 = Math.min(opts.y0, cy0);
  opts.x1 = Math.max(opts.x1, Math.min(nav.w, cx0 + CLUSTER));
  opts.y1 = Math.max(opts.y1, Math.min(nav.h, cy0 + CLUSTER));
  opts.tk = tk;
  opts.cap = REFINE_CAP;
  opts.partial = false;
  opts.crush = null;
  opts.parked = parked;
  let r = astar(world, nav, layer, from, to, opts);
  if (r.status !== 0) {
    boundsAround(nav, from, to, CLUSTER, opts);
    opts.cap = REFINE_CAP * 4;
    r = astar(world, nav, layer, from, to, opts);
    if (r.status !== 0) return false;
  }
  const out = nav.out;
  for (let i = 0; i < out.length; i++) path.push(out[i]);
  return true;
}

/** Ask the pathing system to refine more of this unit's plan next tick. */
export function queueRefine(nav: NavWorld, u: Unit, st: NavState): void {
  if (st.refineQueued) return;
  st.refineQueued = true;
  nav.refineQ.push(u.id);
}

/** Synchronous plan (tests/tools/AI estimates): full refined tile path from a to b, or null. */
export function planNow(world: World, move: GroundMove, owner: number, s: number, t: number): number[] | null {
  const nav = syncNav(world);
  const layer = getLayer(world, move);
  const g = getGraph(nav, layer);
  const tk = teamKeyOf(world, owner);
  if (!openFor(world, nav, layer, s, tk)) return null;
  if (!openFor(world, nav, layer, t, tk) || compOf(nav, g, t) !== compOf(nav, g, s)) {
    t = closestReachable(world, nav, layer, g, tk, compOf(nav, g, s), t);
    if (t < 0) return null;
  }
  if (s === t) return [];
  const status = hpaSearch(world, nav, layer, g, tk, s, t, absBuf);
  if (status < 0) return null;
  const path: number[] = [];
  let from = s;
  for (const to of absBuf.slice()) {
    if (!refineSegment(world, nav, layer, tk, from, to, path, 0)) return null;
    from = to;
  }
  return path;
}
