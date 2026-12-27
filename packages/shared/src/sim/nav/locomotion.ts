// Unit locomotion (§11.1, §12.6, §21.6): follow refined paths (with straight-line smoothing) or flow
// fields, terrain speed multipliers × status speed, turn rates (vehicles turn in place), tile collision
// with axis sliding (no corner cutting), vehicle next-tile reservations, stuck detection → repath,
// arrival tolerance + infantry sub-cell slots. Air units fly straight and never enter enemy veils.
import { MOVEMENT } from '../../data/constants';
import { HALF_TILE, SUB_PER_TILE, isqrt } from '../../math/fixed';
import { angleDiff, atan2Int, turnToward } from '../../math/trig';
import { damageEntity } from '../damage';
import { forUnitsInRadius } from '../spatial';
import { statusSpeedPct } from '../status';
import type { Unit, World } from '../types';
import { areEnemies } from '../world';
import { CROWD_ARRIVE_TILES, FLOW_LOOKAHEAD, PROGRESS_TICKS, REFINE_AHEAD, SKIP_LOOKAHEAD } from './consts';
import { flowStep, inFlowGoal } from './flow';
import { PK_DUG, TF_VEIL, openFor, parkedOn, spiralFind, tileCenterX, tileCenterY, tileOfSub } from './grid';
import { getGraph } from './hpa';
import type { MoveInfo } from './info';
import { cancelRequest, crushableWallAt, queueRefine, requestPath } from './planner';
import { closedOnLine, lineClear } from './search';
import { meetsVeil, slideStep } from './slide';
import type { HpaGraph, NavLayer, NavState, NavWorld } from './types';
// Imported constants snapshotted into module locals (hot loops; avoids live-binding getters).
const L_SUB_PER_TILE = SUB_PER_TILE;
const L_HALF_TILE = HALF_TILE;
const L_TURN_IN_PLACE = MOVEMENT.turnInPlaceAbove;
const L_RESERVE_WAIT = MOVEMENT.reserveWaitTicks;
const L_STUCK_TICKS = MOVEMENT.stuckRepathTicks;
const L_MAX_REPATHS = MOVEMENT.maxRepaths;
const L_DETOUR_AFTER = MOVEMENT.detourAfterTicks;
const L_DETOUR_EVERY = MOVEMENT.detourEveryTicks;
const L_DETOUR_LOOK = MOVEMENT.detourLookTiles;
const L_CLOSED_LOOK = MOVEMENT.closedLookTiles;
const L_SKIP_LOOKAHEAD = SKIP_LOOKAHEAD;
const L_REFINE_AHEAD = REFINE_AHEAD;
const L_FLOW_LOOKAHEAD = FLOW_LOOKAHEAD;
const L_PROGRESS_TICKS = PROGRESS_TICKS;
const L_CROWD_ARRIVE_TILES = CROWD_ARRIVE_TILES;
const L_SLIDE_TICKS = MOVEMENT.veilSlideTicks;

/** Infantry sub-cell offsets (§11.1: center + 4 corners). */
export const SLOT_DX = [0, -1024, 1024, -1024, 1024];
export const SLOT_DY = [0, -1024, -1024, 1024, 1024];

export const DIAG_OK = 0;
const BLOCKED = 1;
const WAITING = 2;
/** Waiting for a tile taken up by a parked vehicle. */
const PARKED = 3;

// ------------------------------------------------------------------------------------------ helpers
function canEnter(world: World, nav: NavWorld, layer: NavLayer, tk: number, from: number, to: number): boolean {
  if (!openFor(world, nav, layer, to, tk)) return false;
  const W = nav.w;
  const fx = from % W;
  const tx = to % W;
  if (fx !== tx && from - fx !== to - tx) {
    // Diagonal step: both orthogonal neighbors must be open (no corner cutting).
    const fy = (from - fx) / W;
    const ty = (to - tx) / W;
    if (!openFor(world, nav, layer, fy * W + tx, tk) || !openFor(world, nav, layer, ty * W + fx, tk)) return false;
  }
  return true;
}

/** Effective ground speed (sub/tick): base × terrain% (§12.6) × status% (§11.7), optional formation cap. */
function groundSpeed(nav: NavWorld, u: Unit, st: NavState, layer: NavLayer, tile: number): number {
  let sp = Math.floor((u.speed * layer.terrainPct[nav.eff[tile]]) / 100);
  sp = Math.floor((sp * statusSpeedPct(u)) / 100);
  if (st.speedCap > 0 && sp > st.speedCap) sp = st.speedCap;
  return sp > 0 ? sp : u.speed > 0 ? 1 : 0;
}

/**
 * Move by (mx, my) with tile collision: blocked tiles are never entered; a blocked diagonal slides along
 * one axis. Vehicles reserve the tile they enter (§21.6, C&C-style) and wait briefly if another vehicle
 * holds it. Returns DIAG_OK (moved), BLOCKED, WAITING or PARKED.
 */
export function tryMove(world: World, nav: NavWorld, u: Unit, st: NavState | null, mi: MoveInfo, layer: NavLayer, tk: number, mx: number, my: number, selfPropelled: boolean): number {
  const maxX = nav.w * L_SUB_PER_TILE - 1;
  const maxY = nav.h * L_SUB_PER_TILE - 1;
  let nx = u.x + mx;
  let ny = u.y + my;
  nx = nx < 0 ? 0 : nx > maxX ? maxX : nx;
  ny = ny < 0 ? 0 : ny > maxY ? maxY : ny;
  const from = tileOfSub(nav, u.x, u.y);
  let to = tileOfSub(nav, nx, ny);
  if (to !== from && !canEnter(world, nav, layer, tk, from, to)) {
    if (selfPropelled && mi.crushesWalls && crushableWallAt(world, u.owner, to)) {
      const wall = world.structures.get(world.occ[to])!;
      damageEntity(world, wall, wall.hp, { type: 'kinetic', attackerId: u.id, attackerOwner: u.owner, trueDamage: true });
      return BLOCKED;
    }
    const ax = tileOfSub(nav, nx, u.y);
    const ay = tileOfSub(nav, u.x, ny);
    if (nx !== u.x && (ax === from || canEnter(world, nav, layer, tk, from, ax))) {
      ny = u.y;
      to = ax;
    } else if (ny !== u.y && (ay === from || canEnter(world, nav, layer, tk, from, ay))) {
      nx = u.x;
      to = ay;
    } else return BLOCKED;
  }
  if (selfPropelled && mi.vehicle && to !== from && st) {
    if (nav.resvTick[to] === world.tick && nav.resvId[to] !== u.id && st.waitTicks < L_RESERVE_WAIT) {
      st.waitTicks++;
      u.vx = 0;
      u.vy = 0;
      return parkedOn(nav, to, world.tick) > 0 ? PARKED : WAITING;
    }
    nav.resvTick[to] = world.tick;
    nav.resvId[to] = u.id;
    st.waitTicks = 0;
  }
  if (selfPropelled) {
    u.vx = nx - u.x;
    u.vy = ny - u.y;
    u.lastMovedTick = world.tick;
    u.idleSinceTick = world.tick;
  }
  u.x = nx;
  u.y = ny;
  return DIAG_OK;
}

/** Turn toward (tx, ty) and step up to `sp` sub-units. Vehicles turn in place first when far off-heading. */
function stepToward(world: World, nav: NavWorld, u: Unit, st: NavState, mi: MoveInfo, layer: NavLayer, tk: number, tx: number, ty: number, sp: number): number {
  const dx = tx - u.x;
  const dy = ty - u.y;
  if (dx === 0 && dy === 0) return DIAG_OK;
  const want = atan2Int(dy, dx);
  u.facing = turnToward(u.facing, want, mi.turn);
  if (mi.vehicle && Math.abs(angleDiff(u.facing, want)) > L_TURN_IN_PLACE) {
    u.vx = 0;
    u.vy = 0;
    return WAITING;
  }
  const d = isqrt(dx * dx + dy * dy);
  const step = sp < d ? sp : d;
  return tryMove(world, nav, u, st, mi, layer, tk, Math.trunc((dx * step) / d), Math.trunc((dy * step) / d), true);
}

// ------------------------------------------------------------------------------------------ arrival
export function arrive(world: World, nav: NavWorld, u: Unit, st: NavState, mi: MoveInfo, layer: NavLayer | null, tk: number): void {
  st.active = false;
  st.mode = 0;
  if (st.queued) cancelRequest(st);
  u.pathPending = false;
  u.path = null;
  u.pathI = 0;
  st.abs = null;
  st.flowKey = -1;
  st.ft = -1;
  st.waitTicks = 0;
  u.stuckTicks = 0;
  u.vx = 0;
  u.vy = 0;
  if (mi.infantry && layer && st.arrive === 0) assignSlot(world, nav, u, st, layer, tk);
}

/** Pick a free infantry sub-cell near the goal (§11.1: up to 5 infantry per tile). */
function assignSlot(world: World, nav: NavWorld, u: Unit, st: NavState, layer: NavLayer, tk: number): void {
  const tick = world.tick;
  const goal = tileOfSub(nav, st.gx, st.gy);
  const free = (i: number): boolean => openFor(world, nav, layer, i, tk) && (nav.slotTick[i] !== tick || nav.slotMask[i] !== 31);
  const tile = spiralFind(nav, goal, 3, free);
  if (tile < 0) return;
  const mask = nav.slotTick[tile] === tick ? nav.slotMask[tile] : 0;
  const cx = tileCenterX(nav, tile);
  const cy = tileCenterY(nav, tile);
  let best = -1;
  let bestD = Infinity;
  for (let s = 0; s < 5; s++) {
    if (mask & (1 << s)) continue;
    const dx = cx + SLOT_DX[s] - st.gx;
    const dy = cy + SLOT_DY[s] - st.gy;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  if (best < 0) return;
  nav.slotTick[tile] = tick;
  nav.slotMask[tile] = mask | (1 << best);
  st.slotTile = tile;
  u.subcell = best;
}

/** Idle infantry walk back to their sub-cell after being shoved; slots far away or blocked are dropped. */
export function slotNudge(world: World, nav: NavWorld, u: Unit, st: NavState, mi: MoveInfo, layer: NavLayer, tk: number): void {
  const tx = tileCenterX(nav, st.slotTile) + SLOT_DX[u.subcell];
  const ty = tileCenterY(nav, st.slotTile) + SLOT_DY[u.subcell];
  const dx = tx - u.x;
  const dy = ty - u.y;
  if (dx >= -16 && dx <= 16 && dy >= -16 && dy <= 16) return;
  const lim = 2 * L_SUB_PER_TILE;
  if (dx > lim || dx < -lim || dy > lim || dy < -lim || !openFor(world, nav, layer, st.slotTile, tk)) {
    st.slotTile = -1;
    return;
  }
  const d = isqrt(dx * dx + dy * dy);
  const sp = Math.max(1, Math.floor((u.speed * statusSpeedPct(u)) / 100));
  const step = sp < d ? sp : d;
  if (tryMove(world, nav, u, st, mi, layer, tk, Math.trunc((dx * step) / d), Math.trunc((dy * step) / d), true) !== DIAG_OK) st.slotTile = -1;
}

// ------------------------------------------------------------------------------------------ stuck handling
function touchingIdleFriend(world: World, u: Unit, mi: MoveInfo): boolean {
  let hit = false;
  const r = mi.radius + L_SUB_PER_TILE;
  forUnitsInRadius(world, u.x, u.y, r, (v, d2) => {
    if (hit || v === u || v.inside || areEnemies(world, u.owner, v.owner)) return;
    const vs = v.fx.nav as NavState | undefined;
    if (vs && vs.active) return;
    const rr = mi.radius + (L_SUB_PER_TILE >> 1) + (L_SUB_PER_TILE >> 2);
    if (d2 <= rr * rr) hit = true;
  });
  return hit;
}

function onStuck(world: World, nav: NavWorld, u: Unit, st: NavState, mi: MoveInfo, layer: NavLayer, tk: number, d2g: number): void {
  u.stuckTicks = 0;
  const d = isqrt(d2g);
  st.progD = d;
  st.progTick = world.tick;
  if (d <= L_CROWD_ARRIVE_TILES * L_SUB_PER_TILE && touchingIdleFriend(world, u, mi)) return arrive(world, nav, u, st, mi, layer, tk);
  if (st.repaths >= L_MAX_REPATHS) return arrive(world, nav, u, st, mi, layer, tk);
  st.repaths++;
  st.noFlow = true;
  requestPath(world, nav, u, st);
}

// ------------------------------------------------------------------------------------------ ground
const prefMax: number[] = [];
const chain: number[] = [];
const tgt = { x: 0, y: 0 };

/** Straight-line skip ahead along the path (§21.6 smoothing): steer at the farthest visible waypoint. */
function smoothPath(world: World, nav: NavWorld, u: Unit, layer: NavLayer, tk: number, path: number[]): void {
  const lim = Math.min(path.length - 1, u.pathI + L_SKIP_LOOKAHEAD);
  if (lim <= u.pathI) return;
  const cost = layer.cost;
  let mx = cost[tileOfSub(nav, u.x, u.y)];
  prefMax.length = 0;
  for (let j = u.pathI; j <= lim; j++) {
    const c = cost[path[j]];
    if (c > mx) mx = c;
    prefMax.push(mx);
  }
  for (let j = lim; j > u.pathI; j--) {
    if (lineClear(world, nav, layer, tk, u.x, u.y, tileCenterX(nav, path[j]), tileCenterY(nav, path[j]), prefMax[j - u.pathI])) {
      u.pathI = j;
      return;
    }
  }
}

/** Does the path run into a parked vehicle within the next few tiles (not counting one at the goal itself)? */
function parkedAhead(world: World, nav: NavWorld, u: Unit, st: NavState, path: number[]): boolean {
  const lim = Math.min(u.pathI + L_DETOUR_LOOK, st.abs ? path.length : path.length - 1);
  for (let j = u.pathI; j < lim; j++) if (parkedOn(nav, path[j], world.tick) > 0) return true;
  return false;
}

/** Has its way been closed within the next few tiles: on the straight line to where it is heading, or on its path from there on? */
function closedAhead(world: World, nav: NavWorld, u: Unit, st: NavState, mi: MoveInfo, layer: NavLayer, tk: number): boolean {
  const path = st.mode === 1 && u.path && u.pathI < u.path.length ? u.path : null;
  let dx = (path ? tileCenterX(nav, path[u.pathI]) : st.gx) - u.x;
  let dy = (path ? tileCenterY(nav, path[u.pathI]) : st.gy) - u.y;
  const look = L_CLOSED_LOOK * L_SUB_PER_TILE;
  const d2 = dx * dx + dy * dy;
  const far = d2 > look * look;
  if (far) {
    const d = isqrt(d2);
    dx = Math.trunc((dx * look) / d);
    dy = Math.trunc((dy * look) / d);
  }
  const closed = (i: number): boolean => !(mi.crushesWalls && crushableWallAt(world, u.owner, i));
  const i = closedOnLine(world, nav, layer, tk, u.x, u.y, u.x + dx, u.y + dy, 0xffff, false);
  if (i >= 0) return closed(i);
  if (far || !path) return false;
  for (let j = u.pathI + 1; j < path.length; j++) {
    const x = tileCenterX(nav, path[j]) - u.x;
    const y = tileCenterY(nav, path[j]) - u.y;
    if (x * x + y * y > look * look) break;
    if (!openFor(world, nav, layer, path[j], tk)) return closed(path[j]);
  }
  return false;
}

/** Steering target for path mode; returns false if the unit must wait for refinement or for a new path. */
function pathTarget(world: World, nav: NavWorld, u: Unit, st: NavState, mi: MoveInfo, layer: NavLayer, tk: number, tile: number, news: boolean): boolean {
  const path = u.path;
  if (!path) {
    st.mode = 0;
    return true;
  }
  if (tile !== st.lastTile || news) {
    st.lastTile = tile;
    const lim = Math.min(path.length, u.pathI + L_SKIP_LOOKAHEAD + 1);
    for (let j = lim - 1; j >= u.pathI; j--) {
      if (path[j] === tile) {
        u.pathI = j + 1;
        break;
      }
    }
    if (closedAhead(world, nav, u, st, mi, layer, tk)) return repath(world, nav, u, st);
    // Somebody has parked on the way since it was planned: drive around them (or, without room for that, on).
    if (world.tick >= st.detourAt && parkedAhead(world, nav, u, st, path)) return detour(world, nav, u, st);
    smoothPath(world, nav, u, layer, tk, path);
  }
  if (st.abs && path.length - u.pathI < L_REFINE_AHEAD) queueRefine(nav, u, st);
  if (u.pathI >= path.length) {
    if (st.abs) return false;
    st.mode = 0;
    return true;
  }
  if (u.pathI === path.length - 1 && !st.abs) {
    tgt.x = st.gx;
    tgt.y = st.gy;
  } else {
    tgt.x = tileCenterX(nav, path[u.pathI]);
    tgt.y = tileCenterY(nav, path[u.pathI]);
  }
  return true;
}

/** Steering target for flow mode; returns false if the unit had to request an individual path. */
function flowTarget(world: World, nav: NavWorld, u: Unit, st: NavState, layer: NavLayer, tk: number, tile: number, g: HpaGraph, news: boolean): boolean {
  const ff = nav.flows.get(st.flowKey);
  if (!ff) return repath(world, nav, u, st);
  if (inFlowGoal(nav, g, ff, tile)) {
    // Final approach (§21.6): straight if visible, else an individual short path.
    if (lineClear(world, nav, layer, tk, u.x, u.y, st.gx, st.gy, 0xffff)) {
      st.mode = 0;
      tgt.x = st.gx;
      tgt.y = st.gy;
      return true;
    }
    return repath(world, nav, u, st);
  }
  if (tile !== st.ftFrom || st.ft < 0 || news) {
    st.ftFrom = tile;
    chain.length = 0;
    let cur = tile;
    let nxt = 0;
    for (let i = 0; i < L_FLOW_LOOKAHEAD; i++) {
      nxt = flowStep(world, nav, layer, g, ff, cur);
      if (nxt < 0) break;
      chain.push(nxt);
      cur = nxt;
      if (inFlowGoal(nav, g, ff, nxt)) break;
    }
    // It leads nowhere from here, or only up to what has gone up since it was made.
    if (chain.length === 0 || (nxt < 0 && ff.graphVersion !== g.version)) return repath(world, nav, u, st);
    // Fields know nothing of parked vehicles. Most make way, but not one that has dug in.
    if (world.tick >= st.detourAt && chain.slice(0, L_DETOUR_LOOK).some((i) => parkedOn(nav, i, world.tick) === PK_DUG)) return detour(world, nav, u, st);
    st.ft = chain[0];
    for (let i = chain.length - 1; i > 0; i--) {
      const c = chain[i];
      if (lineClear(world, nav, layer, tk, u.x, u.y, tileCenterX(nav, c), tileCenterY(nav, c), 0xffff)) {
        st.ft = c;
        break;
      }
    }
  }
  tgt.x = tileCenterX(nav, st.ft);
  tgt.y = tileCenterY(nav, st.ft);
  return true;
}

function repath(world: World, nav: NavWorld, u: Unit, st: NavState): boolean {
  st.noFlow = true;
  requestPath(world, nav, u, st);
  u.vx = 0;
  u.vy = 0;
  return false;
}

/** Look for a way around parked vehicles, now and then only: where there is none the unit pushes through. */
function detour(world: World, nav: NavWorld, u: Unit, st: NavState): boolean {
  st.detourAt = world.tick + L_DETOUR_EVERY;
  return repath(world, nav, u, st);
}

/** One tick of ground movement for an active, served unit. Returns true if it moved. */
export function moveGround(world: World, nav: NavWorld, u: Unit, st: NavState, mi: MoveInfo, layer: NavLayer, tk: number): boolean {
  const tile = tileOfSub(nav, u.x, u.y);
  const dxg = st.gx - u.x;
  const dyg = st.gy - u.y;
  const d2g = dxg * dxg + dyg * dyg;
  const tol = st.arrive > 0 ? st.arrive : Math.max(u.speed, mi.infantry ? 256 : 512);
  if (d2g <= tol * tol) {
    arrive(world, nav, u, st, mi, layer, tk);
    return false;
  }
  let ok = true;
  const g = getGraph(nav, layer);
  const news = st.seen !== g.version;
  st.seen = g.version;
  if (st.mode === 1) ok = pathTarget(world, nav, u, st, mi, layer, tk, tile, news);
  else if (st.mode === 2) ok = flowTarget(world, nav, u, st, layer, tk, tile, g, news);
  else if (news && closedAhead(world, nav, u, st, mi, layer, tk)) ok = repath(world, nav, u, st);
  if (!ok) {
    u.vx = 0;
    u.vy = 0;
    return false;
  }
  if (st.mode === 0) {
    tgt.x = st.gx;
    tgt.y = st.gy;
  }
  // Progress checkpoint: no ½-tile of progress toward the goal in L_PROGRESS_TICKS → stuck.
  if (world.tick - st.progTick >= L_PROGRESS_TICKS) {
    const d = isqrt(d2g);
    if (d > st.progD - L_HALF_TILE) {
      onStuck(world, nav, u, st, mi, layer, tk, d2g);
      return false;
    }
    st.progD = d;
    st.progTick = world.tick;
  }
  const sp = groundSpeed(nav, u, st, layer, tile);
  const r = stepToward(world, nav, u, st, mi, layer, tk, tgt.x, tgt.y, sp);
  if (r === BLOCKED) {
    u.vx = 0;
    u.vy = 0;
    if (++u.stuckTicks >= L_STUCK_TICKS) onStuck(world, nav, u, st, mi, layer, tk, d2g);
    return false;
  }
  if (r === PARKED && st.waitTicks >= L_DETOUR_AFTER && world.tick >= st.detourAt) return detour(world, nav, u, st);
  if (r === DIAG_OK) u.stuckTicks = 0;
  return r === DIAG_OK;
}

// ------------------------------------------------------------------------------------------ air
/** True if (x, y) lies in a Grace Veil of another team (§5.1). */
export function inEnemyVeil(nav: NavWorld, tk: number, x: number, y: number): boolean {
  if (!nav.graceActive) return false;
  const t = tileOfSub(nav, x, y);
  return (nav.tflags[t] & TF_VEIL) !== 0 && nav.veilTeam[t] !== tk;
}

/**
 * Along an enemy's Grace Veil instead of into it: a held stick slides to the side it points to, an order goes all the
 * way around on one side (a squad's veils overlap, so its edge has dents), or the other way where the map ends.
 */
function slideAlong(world: World, nav: NavWorld, u: Unit, st: NavState, tk: number, want: number, step: number, inVeil: (x: number, y: number) => boolean): { dx: number; dy: number } | null {
  let v = null;
  let best = Infinity;
  for (const o of nav.veils) {
    const d2 = (o.x - u.x) ** 2 + (o.y - u.y) ** 2;
    if (o.tk === tk || d2 >= best) continue;
    best = d2;
    v = o;
  }
  if (!v) return null;
  const { x: cx, y: cy } = v;
  const go = (side: number) => slideStep(u.x, u.y, cx, cy, want, step, side, inVeil, nav.w * L_SUB_PER_TILE - 1, nav.h * L_SUB_PER_TILE - 1);
  const side = u.fx.flying || world.tick - st.slideTick > L_SLIDE_TICKS ? 0 : st.slide;
  let s = go(side);
  if (!s && !u.fx.flying) s = go(side ? -side : 1) ?? go(-1);
  st.slide = s?.side ?? 0;
  st.slideTick = world.tick;
  return s;
}

/** Air units fly straight (§11.1 "Air ignores terrain"), sliding along enemy veils instead of entering. */
export function moveAir(world: World, nav: NavWorld, u: Unit, st: NavState, mi: MoveInfo, tk: number): boolean {
  const dx = st.gx - u.x;
  const dy = st.gy - u.y;
  const d2 = dx * dx + dy * dy;
  const tol = st.arrive > 0 ? st.arrive : Math.max(u.speed, 1024);
  if (d2 <= tol * tol) {
    arrive(world, nav, u, st, mi, null, tk);
    return false;
  }
  let sp = Math.floor((u.speed * statusSpeedPct(u)) / 100);
  if (st.speedCap > 0 && sp > st.speedCap) sp = st.speedCap;
  if (sp <= 0) return false;
  const want = atan2Int(dy, dx);
  u.facing = turnToward(u.facing, want, mi.turn);
  const d = isqrt(d2);
  const step = sp < d ? sp : d;
  let mx = Math.trunc((dx * step) / d);
  let my = Math.trunc((dy * step) / d);
  const inVeil = (x: number, y: number): boolean => inEnemyVeil(nav, tk, x, y);
  if (nav.graceActive && meetsVeil(u.x, u.y, dx, dy, d, step, world.tick - st.slideTick <= L_SLIDE_TICKS, inVeil)) {
    if (!u.fx.flying && inVeil(st.gx, st.gy)) {
      st.partial = true; // an order into a veil ends at its edge
      arrive(world, nav, u, st, mi, null, tk);
      return false;
    }
    const s = slideAlong(world, nav, u, st, tk, want, step, inVeil);
    if (!s) {
      u.vx = 0;
      u.vy = 0;
      return false;
    }
    mx = s.dx;
    my = s.dy;
  }
  const maxX = nav.w * L_SUB_PER_TILE - 1;
  const maxY = nav.h * L_SUB_PER_TILE - 1;
  const nx = Math.max(0, Math.min(maxX, u.x + mx));
  const ny = Math.max(0, Math.min(maxY, u.y + my));
  u.vx = nx - u.x;
  u.vy = ny - u.y;
  u.x = nx;
  u.y = ny;
  u.lastMovedTick = world.tick;
  u.idleSinceTick = world.tick;
  return true;
}
