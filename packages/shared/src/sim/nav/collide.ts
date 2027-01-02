// Unit-unit interactions for the movement system (§11.1, §21.6): per-tick tile buckets (one for ground,
// one for air), vehicle tile reservations, infantry sub-cell masks, deterministic push-apart separation
// (heavier/moving units shove lighter/idle ones; air only soft-separates) and crushing.
import { COMBAT, MOVEMENT } from '../../data/constants';
import { HALF_TILE, SUB_PER_TILE, isqrt, tilesToSub } from '../../math/fixed';
import { cosInt, sinInt } from '../../math/trig';
import { damageEntity } from '../damage';
import type { Unit, World } from '../types';
import { areEnemies, pvpAllowed } from '../world';
import { getLayer, moveIndex, openFor, park, PK_DUG, PK_SHOVE, teamKeyOf, tileOfSub } from './grid';
import { moveInfo, type MoveInfo } from './info';
import { tryMove } from './locomotion';
import { groundMoveOf } from './planner';
import type { NavLayer, NavState, NavWorld } from './types';
// Imported constants snapshotted into module locals (hot loops; avoids live-binding getters).
const L_SUB_PER_TILE = SUB_PER_TILE;
const L_HALF_TILE = HALF_TILE;
const L_AIR_SEP_PCT = MOVEMENT.airSeparationPct;
const L_DODGE_PCT = COMBAT.crushDodgePct;

const ents: Unit[] = [];
let nxt = new Int32Array(1024);
const SEP_MAX = tilesToSub(MOVEMENT.separationMaxTiles);
/** A parked vehicle takes up every tile whose center is this close to its edge (a T3 unit: the four around it too). */
const PARK_REACH = tilesToSub(0.23);

export function layerFor(world: World, nav: NavWorld, u: Unit): NavLayer | null {
  const m = groundMoveOf(u);
  if (!m) return null;
  return nav.layers[moveIndex(m)] ?? getLayer(world, m);
}

/** Start-of-movement pass: vehicles reserve their current tile, idle infantry mark their sub-cells. */
export function prepass(world: World, nav: NavWorld): void {
  const tick = world.tick;
  for (const u of world.units.values()) {
    if (u.inside || u.hp <= 0 || u.burrowed) continue;
    const mi = moveInfo(u.def);
    if (mi.vehicle) {
      const t = tileOfSub(nav, u.x, u.y);
      nav.resvTick[t] = tick;
      nav.resvId[t] = u.id;
    } else if (mi.infantry) {
      const st = u.fx.nav as NavState | undefined;
      if (!st || st.active || st.slotTile < 0) continue;
      const t = st.slotTile;
      if (nav.slotTick[t] !== tick) {
        nav.slotTick[t] = tick;
        nav.slotMask[t] = 0;
      }
      nav.slotMask[t] |= 1 << u.subcell;
    }
  }
}

/**
 * Mark the tiles taken up by ground vehicles that stand still, before this tick's paths are served: paths lead around
 * them where there is room (D-NAV-13). Derived from the world alone, so a restored match plans the same paths.
 */
export function markParked(world: World, nav: NavWorld): void {
  const tick = world.tick;
  const W = nav.w;
  for (const u of world.units.values()) {
    if (u.inside || u.hp <= 0 || u.burrowed) continue;
    const mi = moveInfo(u.def);
    if (!mi.vehicle || (isActive(u) && !u.deployed && u.speed > 0)) continue;
    const kind = u.deployed ? PK_DUG : PK_SHOVE;
    const t = tileOfSub(nav, u.x, u.y);
    park(nav, t, tick, kind);
    const tx = t % W;
    const ty = (t - tx) / W;
    const r = mi.radius + PARK_REACH;
    for (let y = Math.max(0, ty - 1); y <= ty + 1 && y < nav.h; y++) {
      for (let x = Math.max(0, tx - 1); x <= tx + 1 && x < W; x++) {
        const dx = x * L_SUB_PER_TILE + L_HALF_TILE - u.x;
        const dy = y * L_SUB_PER_TILE + L_HALF_TILE - u.y;
        if (dx * dx + dy * dy < r * r) park(nav, y * W + x, tick, kind);
      }
    }
  }
}

/** Bucket surface units by tile (after movement). Entries are in unit id order. */
export function buildBuckets(world: World, nav: NavWorld): void {
  const tick = world.tick;
  ents.length = 0;
  for (const u of world.units.values()) {
    if (u.inside || u.hp <= 0 || u.burrowed) continue;
    const k = ents.length;
    ents.push(u);
    if (k >= nxt.length) {
      const bigger = new Int32Array(nxt.length * 2);
      bigger.set(nxt);
      nxt = bigger;
    }
    const t = tileOfSub(nav, u.x, u.y);
    if (moveInfo(u.def).air) {
      nxt[k] = nav.airTick[t] === tick ? nav.airHead[t] : -1;
      nav.airHead[t] = k;
      nav.airTick[t] = tick;
    } else {
      nxt[k] = nav.bucketTick[t] === tick ? nav.bucketHead[t] : -1;
      nav.bucketHead[t] = k;
      nav.bucketTick[t] = tick;
    }
  }
}

/** Crusher vs. enemy infantry pairs don't separate: the crush pass resolves them (§11.1). */
function crushPair(world: World, a: Unit, ai: MoveInfo, b: Unit, bi: MoveInfo): boolean {
  if (ai.crushes && bi.infantry) return areEnemies(world, a.owner, b.owner) && pvpAllowed(world, a.owner, b.owner);
  if (bi.crushes && ai.infantry) return areEnemies(world, a.owner, b.owner) && pvpAllowed(world, b.owner, a.owner);
  return false;
}

function isActive(u: Unit): boolean {
  const st = u.fx.nav as NavState | undefined;
  return !!st && st.active;
}

/** Push-apart for every surface unit, in id order (Gauss-Seidel, deterministic). One that is set up stays put: the others make way. */
export function separate(world: World, nav: NavWorld): void {
  const tick = world.tick;
  for (let k = 0; k < ents.length; k++) {
    const u = ents[k];
    if (u.hp <= 0 || u.deployed) continue;
    const mi = moveInfo(u.def);
    const air = mi.air;
    const head = air ? nav.airHead : nav.bucketHead;
    const stamp = air ? nav.airTick : nav.bucketTick;
    const ma = mi.mass * (isActive(u) ? 2 : 1);
    const t = tileOfSub(nav, u.x, u.y);
    const W = nav.w;
    const tx = t % W;
    const ty = (t - tx) / W;
    const R = mi.large ? 2 : 1;
    let px = 0;
    let py = 0;
    for (let y = ty - R; y <= ty + R; y++) {
      if (y < 0 || y >= nav.h) continue;
      for (let x = tx - R; x <= tx + R; x++) {
        if (x < 0 || x >= W) continue;
        const bt = y * W + x;
        if (stamp[bt] !== tick) continue;
        for (let j = head[bt]; j >= 0; j = nxt[j]) {
          const v = ents[j];
          if (v === u || v.hp <= 0) continue;
          const vi = moveInfo(v.def);
          const rr = mi.radius + vi.radius;
          const dx = u.x - v.x;
          const dy = u.y - v.y;
          if (dx >= rr || dx <= -rr || dy >= rr || dy <= -rr) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 >= rr * rr) continue;
          if (!air && crushPair(world, u, mi, v, vi)) continue;
          const mb = vi.mass * (isActive(v) ? 2 : 1);
          const d = isqrt(d2);
          let push = Math.trunc(((rr - d) * mb) / (ma + mb));
          if (air) push = Math.trunc((push * L_AIR_SEP_PCT) / 100);
          if (push <= 0) continue;
          if (d === 0) {
            const a = (u.id * 167 + v.id * 89) & 1023;
            px += Math.trunc((cosInt(a) * push) / 4096);
            py += Math.trunc((sinInt(a) * push) / 4096);
          } else {
            px += Math.trunc((dx * push) / d);
            py += Math.trunc((dy * push) / d);
          }
        }
      }
    }
    if (px === 0 && py === 0) continue;
    const m = Math.max(Math.abs(px), Math.abs(py));
    if (m > SEP_MAX) {
      px = Math.trunc((px * SEP_MAX) / m);
      py = Math.trunc((py * SEP_MAX) / m);
    }
    applyPush(world, nav, u, mi, px, py);
  }
}

function applyPush(world: World, nav: NavWorld, u: Unit, mi: MoveInfo, px: number, py: number): void {
  if (mi.air) {
    const maxX = nav.w * L_SUB_PER_TILE - 1;
    const maxY = nav.h * L_SUB_PER_TILE - 1;
    u.x = Math.max(0, Math.min(maxX, u.x + px));
    u.y = Math.max(0, Math.min(maxY, u.y + py));
    return;
  }
  const layer = layerFor(world, nav, u);
  if (!layer) return;
  const st = (u.fx.nav as NavState | undefined) ?? null;
  tryMove(world, nav, u, st, mi, layer, teamKeyOf(world, u.owner), px, py, false);
}

/** §11.1 crush: enemy infantry under a moving crusher die (idle ones dodge 50% of the time, once). */
export function crushPass(world: World, nav: NavWorld, crushers: Unit[]): void {
  const tick = world.tick;
  const W = nav.w;
  for (let c = 0; c < crushers.length; c++) {
    const cr = crushers[c];
    if (cr.hp <= 0) continue;
    const mi = moveInfo(cr.def);
    const t = tileOfSub(nav, cr.x, cr.y);
    const tx = t % W;
    const ty = (t - tx) / W;
    for (let y = ty - 1; y <= ty + 1; y++) {
      if (y < 0 || y >= nav.h) continue;
      for (let x = tx - 1; x <= tx + 1; x++) {
        if (x < 0 || x >= W) continue;
        const bt = y * W + x;
        if (nav.bucketTick[bt] !== tick) continue;
        for (let j = nav.bucketHead[bt]; j >= 0; j = nxt[j]) {
          const v = ents[j];
          if (v.hp <= 0 || v === cr) continue;
          const vi = moveInfo(v.def);
          if (!vi.infantry || !areEnemies(world, cr.owner, v.owner) || !pvpAllowed(world, cr.owner, v.owner)) continue;
          const dx = v.x - cr.x;
          const dy = v.y - cr.y;
          if (dx * dx + dy * dy > mi.radius * mi.radius) continue;
          if (!isActive(v)) {
            if (v.fx.dodgeBy === cr.id && tick - v.fx.dodgeTick < 20) continue;
            v.fx.dodgeBy = cr.id;
            v.fx.dodgeTick = tick;
            if (world.rng.combat.chance(L_DODGE_PCT) && dodge(world, nav, cr, mi, v, vi)) continue;
          }
          damageEntity(world, v, v.hp, { type: 'kinetic', attackerId: cr.id, attackerOwner: cr.owner, trueDamage: true });
        }
      }
    }
  }
}

/** Idle infantry jump clear of the crusher (to its side), if there is room. */
function dodge(world: World, nav: NavWorld, cr: Unit, mi: MoveInfo, v: Unit, vi: MoveInfo): boolean {
  const layer = layerFor(world, nav, v);
  if (!layer) return false;
  let dx = v.x - cr.x;
  let dy = v.y - cr.y;
  let d = isqrt(dx * dx + dy * dy);
  if (d === 0) {
    // Dead center: step perpendicular to the crusher's motion.
    dx = -cr.vy;
    dy = cr.vx;
    d = isqrt(dx * dx + dy * dy);
    if (d === 0) {
      dx = 4096;
      dy = 0;
      d = 4096;
    }
  }
  const want = mi.radius + vi.radius + 128;
  const nx = cr.x + Math.trunc((dx * want) / d);
  const ny = cr.y + Math.trunc((dy * want) / d);
  const tk = teamKeyOf(world, v.owner);
  if (!openFor(world, nav, layer, tileOfSub(nav, nx, ny), tk)) return false;
  v.x = nx;
  v.y = ny;
  return true;
}
