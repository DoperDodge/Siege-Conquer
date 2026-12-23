// System 4 (§21.3): unit behaviors. Orders and waypoint queues (§11.6), stances, target acquisition, Guardian
// tethers and Repair Drones (§10.3), Engineer capture (§11.3, §13.1), transports and garrisons (§11.9), trips to a
// Repair Depot (§9.2), unit abilities and claims (§13.2). The commander (commander.ts), Harvesters on a harvest order (harvest.ts) and
// builders on a build order (construction.ts) are driven elsewhere.
//
// Contract (docs/M1-CONTRACT.md): behavior sets `u.targetId`, `u.fx.groundTarget` and `u.fx.forceTarget` and
// moves units only through sim/nav.ts. Combat does the firing. Decisions: D-BEHAV-* in docs/DECISIONS.md.
//
// Per-unit scratch state lives in `u.fx` (not checksummed, but deterministic):
//   anchor {x,y}     guard post of an idle unit (set when it goes idle)
//   resume           the current order's movement was interrupted (engaging, taunt) and must be re-issued
//   chasing, chaseAt a chase move is in progress / tick it was last issued
//   breach {to,at}   to get at target `to`, first break Energy Barrier emitter `at` (no way round)
//   leash {x,y}      where an attack-move / patrol engagement started
//   approach         id of the thing an approach move was issued for (stopping short of it = unreachable)
//   lastSeen {x,y}   last seen position of an attack order's target
//   tries            times a repair order had to push toward its Depot again
//   pendingCast      an ability waiting until the unit is in range
//   taunt {by,until} set by the Warden's Taunt (abilities.ts)
//   scripted         a script (tutorial, map event, test) drives this unit: behavior leaves it alone
import { BEHAVIOR, CACHES, COMBAT, GUARDIAN, MOVEMENT, NEUTRAL_SITES, VAULT } from '../../data/constants';
import { structureDef, structureRole, unitDef } from '../../data/registry';
import type { AbilityDef, UnitDef } from '../../data/types';
import { isqrt, MILLI, secToTicks, SUB_PER_TILE } from '../../math/fixed';
import { atan2Int, turnToward } from '../../math/trig';
import { abilityCooldownLeft, castAbility } from '../abilities';
import { beamCrossing, beams } from '../beams';
import { ensureGrids, mainSatisfaction } from '../grid';
import { currentGoal, goalWasUnreachable, isMoving, issueMove, moveClassOf, nearestPassable, setSpeedCap, stopMoving } from '../nav';
import { claimContested, grantPickup, ownVault } from '../pickups';
import { inMendRange, mends } from '../repair';
import { addCash } from '../resources';
import { forUnitsInRadius } from '../spatial';
import { applyStatus, canAct, hasStatus, removeStatus } from '../status';
import { behindBarrier, dist2ToRect, dist2ToTarget, findTarget, fromEdge, inWeaponRange, isValidTarget, maxWeaponRangeSub, pointInWeaponRange, weaponCanHit, weaponsOf } from '../targeting';
import type { Entity, Order, Pickup, Structure, Unit, World } from '../types';
import { teamCanSee } from '../visibility';
import { areEnemies, emit, getEntity, markStructuresChanged, pvpAllowed, removeUnit, teamOf, vox } from '../world';
import { defineCommand, ownedUnits } from './apply';

const tiles = (t: number): number => Math.round(t * SUB_PER_TILE);

interface Pt {
  x: number;
  y: number;
}

function d2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

/** Staggered cadence: true once every `every` ticks for this unit. */
function due(world: World, u: Unit, every: number): boolean {
  return (world.tick + u.id) % every === 0;
}

function flagged(d: UnitDef, f: string): boolean {
  return !!d.flags && d.flags.includes(f);
}

// ------------------------------------------------------------------------------------------ order state
/** Forget everything tied to the current order (targets, chase, approach, pending casts, formation cap). */
function resetOrderState(world: World, u: Unit): void {
  const o = u.order;
  if (o?.k === 'capture') {
    const s = world.structures.get(o.target);
    if (s?.capture?.by === u.id) s.capture = null;
  } else if (o?.k === 'claim') {
    const pk = world.pickups.get(o.target);
    if (pk?.claim?.by === u.id) pk.claim = null;
  }
  u.targetId = 0;
  const fx = u.fx;
  delete fx.forceTarget;
  delete fx.groundTarget;
  delete fx.resume;
  delete fx.chasing;
  delete fx.chaseAt;
  delete fx.breach;
  delete fx.leash;
  delete fx.approach;
  delete fx.lastSeen;
  delete fx.pendingCast;
  delete fx.tries;
  setSpeedCap(u, 0);
}

function setAnchor(u: Unit, x: number, y: number): void {
  u.fx.anchor = { x, y };
}

function anchorOf(u: Unit): Pt {
  let a = u.fx.anchor as Pt | undefined;
  if (!a) u.fx.anchor = a = { x: u.x, y: u.y };
  return a;
}

/** Start executing an order that just became current (movement is issued here; the rest happens per tick). */
function startOrder(world: World, u: Unit, o: Order): void {
  switch (o.k) {
    case 'move':
      issueMove(world, u, o.x, o.y);
      setSpeedCap(u, o.cap ?? 0);
      break;
    case 'patrol':
      o.ax = u.x;
      o.ay = u.y;
      o.leg = 0;
      issueMove(world, u, o.bx, o.by);
      break;
    case 'attack_ground':
      u.fx.groundTarget = { x: o.x, y: o.y };
      break;
    case 'unload':
    case 'repair':
      issueMove(world, u, o.x, o.y);
      break;
    default:
      break;
  }
}

/** Give a unit an order now, or append it to its waypoint queue. */
function assign(world: World, u: Unit, o: Order, queue: boolean): void {
  if (queue && (u.order || u.queue.length)) {
    if (u.queue.length < BEHAVIOR.maxQueue) u.queue.push(o);
    return;
  }
  resetOrderState(world, u);
  u.queue.length = 0;
  u.order = o;
  startOrder(world, u, o);
}

/** The current order is done: start the next queued one, or go idle here. */
function finishOrder(world: World, u: Unit): void {
  resetOrderState(world, u);
  if (isMoving(u)) stopMoving(world, u);
  const next = u.queue.shift() ?? null;
  u.order = next;
  if (next) startOrder(world, u, next);
  else setAnchor(u, u.x, u.y);
}

/** Drop everything: no order, no queue, stand still (the stop command, boarding, being ejected). */
function clearOrders(world: World, u: Unit): void {
  resetOrderState(world, u);
  u.order = null;
  u.queue.length = 0;
  if (isMoving(u)) stopMoving(world, u);
  setAnchor(u, u.x, u.y);
}

// ------------------------------------------------------------------------------------------ Guardian tether (§10.3)
interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Footprints of each player's powered structures, cached for the tick (same rule as grid.inPowerTether). */
function poweredRects(world: World, pid: number): Rect[] {
  let c = world.cache.tetherRects as { tick: number; by: Map<number, Rect[]> } | undefined;
  if (!c || c.tick !== world.tick) world.cache.tetherRects = c = { tick: world.tick, by: new Map() };
  let l = c.by.get(pid);
  if (l) return l;
  l = [];
  for (const g of ensureGrids(world).grids.values()) {
    if (g.owner !== pid || g.satisfaction <= 0 || (g.gen <= 0 && g.stored <= 0)) continue;
    for (const s of g.members) l.push({ x0: s.tx * SUB_PER_TILE, y0: s.ty * SUB_PER_TILE, x1: (s.tx + s.w) * SUB_PER_TILE, y1: (s.ty + s.h) * SUB_PER_TILE });
  }
  c.by.set(pid, l);
  return l;
}

function rectD2(r: Rect, x: number, y: number): { d2: number; px: number; py: number } {
  const px = x < r.x0 ? r.x0 : x > r.x1 ? r.x1 : x;
  const py = y < r.y0 ? r.y0 : y > r.y1 ? r.y1 : y;
  return { d2: d2(x, y, px, py), px, py };
}

function inTether(world: World, pid: number, x: number, y: number): boolean {
  const r = tiles(GUARDIAN.tetherRange);
  for (const rc of poweredRects(world, pid)) if (rectD2(rc, x, y).d2 <= r * r) return true;
  return false;
}

/** Clamp a destination to the tether: the point just inside the edge, toward (x, y), of the closest powered structure. */
function clampToTether(world: World, pid: number, x: number, y: number): Pt | null {
  const rects = poweredRects(world, pid);
  if (!rects.length) return null;
  const r = tiles(GUARDIAN.tetherRange);
  let best: { d2: number; px: number; py: number } | null = null;
  for (const rc of rects) {
    const c = rectD2(rc, x, y);
    if (c.d2 <= r * r) return { x, y };
    if (!best || c.d2 < best.d2) best = c;
  }
  const b = best!;
  const len = isqrt(b.d2);
  const k = tiles(BEHAVIOR.tetherClampTiles);
  return { x: b.px + Math.trunc(((x - b.px) * k) / len), y: b.py + Math.trunc(((y - b.py) * k) / len) };
}

function isTethered(u: Unit): boolean {
  return u.owner >= 0 && flagged(unitDef(u.def), 'tethered');
}

/** Tether check (every few ticks): outside → Tether lost (−50% speed, −5% HP/s) and walk back automatically. */
function tetherTick(world: World, u: Unit): void {
  const returning = u.order?.k === 'return_home';
  if (!returning && !due(world, u, BEHAVIOR.tetherCheckTicks)) return;
  if (inTether(world, u.owner, u.x, u.y)) {
    if (u.statuses.length && hasStatus(u, 'tether_lost')) removeStatus(u, 'tether_lost');
    if (returning) finishOrder(world, u);
    return;
  }
  applyStatus(world, u, 'tether_lost', 1, BEHAVIOR.tetherCheckTicks + 2);
  if (returning) return;
  const p = clampToTether(world, u.owner, u.x, u.y);
  if (!p) return; // no powered structure left: nowhere to go
  clearOrders(world, u);
  u.order = { k: 'return_home' };
  issueMove(world, u, p.x, p.y);
}

/** Where a unit may move: tethered units are clamped to their Grid. */
function moveGoal(world: World, u: Unit, x: number, y: number): Pt {
  if (!isTethered(u)) return { x, y };
  // No powered structure at all: nothing to clamp to (the tether check marks them and they suffer).
  return clampToTether(world, u.owner, x, y) ?? { x, y };
}

// ------------------------------------------------------------------------------------------ targeting helpers
/** Can some weapon hit `t` from where the unit is (range and minimum range)? */
function inRangeOf(world: World, u: Unit, t: Entity): boolean {
  for (const w of weaponsOf(u)) if (weaponCanHit(w, t) && inWeaponRange(world, u, w, t)) return true;
  return false;
}

/**
 * Is `t` worth picking as a target: some weapon can hit it, it is outside that weapon's minimum range (artillery
 * can't fire point-blank), and no enemy's Energy Barrier stands in between (its emitters are targets themselves)?
 */
function hittable(world: World, u: Unit, t: Entity): boolean {
  for (const w of weaponsOf(u)) {
    if (!weaponCanHit(w, t) || behindBarrier(world, u, w, t)) continue;
    if (!w.minRange) return true;
    const m = w.minRange * SUB_PER_TILE;
    if (dist2ToTarget(u.x, u.y, t) >= m * m) return true;
  }
  return false;
}

/** The unit's current target if still valid, else clears it. */
function currentTarget(world: World, u: Unit): Entity | null {
  if (!u.targetId) return null;
  const t = getEntity(world, u.targetId);
  if (t && isValidTarget(world, u.owner, t, !!u.fx.forceTarget)) return t;
  u.targetId = 0;
  delete u.fx.forceTarget;
  return null;
}

function acquire(world: World, u: Unit, cx: number, cy: number, r: number, extra?: (e: Entity) => boolean): Entity | null {
  return findTarget(world, u, cx, cy, r, 'nearest', extra ? (e) => hittable(world, u, e) && extra(e) : (e) => hittable(world, u, e));
}

/** Whoever hit this unit in the last 2 ticks, if it can shoot back. */
function retaliationTarget(world: World, u: Unit): Entity | null {
  if (u.lastDamagedTick < world.tick - 2 || !u.damageLog.length) return null;
  const rec = u.damageLog[u.damageLog.length - 1];
  const a = getEntity(world, rec.attacker);
  return a && isValidTarget(world, u.owner, a) && hittable(world, u, a) ? a : null;
}

function faceToward(u: Unit, x: number, y: number): void {
  if (x === u.x && y === u.y) return;
  u.facing = turnToward(u.facing, atan2Int(y - u.y, x - u.x), MOVEMENT.turnRate[moveClassOf(u)] ?? 64);
}

/** Where to go to get at `t`: a building has a near side (its center may be closer to a tile behind it). */
function nearSide(u: Unit, t: Entity): Pt {
  if (t.kind !== 'structure') return t;
  const hw = ((t.w - 1) * SUB_PER_TILE) >> 1;
  const hh = ((t.h - 1) * SUB_PER_TILE) >> 1;
  return { x: Math.max(t.x - hw, Math.min(t.x + hw, u.x)), y: Math.max(t.y - hh, Math.min(t.y + hh, u.y)) };
}

/** Move toward a target (re-issued at most every chaseRepathTicks, or when idle). Tethered units stay on their Grid. */
function chaseMove(world: World, u: Unit, t: Entity): void {
  const last = (u.fx.chaseAt as number | undefined) ?? -1000;
  if (isMoving(u) && u.fx.chasing && world.tick - last < BEHAVIOR.chaseRepathTicks) return;
  if (!isMoving(u) && u.fx.chasing && goalWasUnreachable(u) && world.tick - last < BEHAVIOR.chaseRepathTicks) return;
  const at = nearSide(u, t);
  const g = moveGoal(world, u, at.x, at.y);
  issueMove(world, u, g.x, g.y);
  u.fx.chasing = true;
  u.fx.chaseAt = world.tick;
}

/**
 * What to shoot at to get at `t`: usually `t` itself. When an enemy's Energy Barrier is in between and the chase has
 * found no way round, the nearer of its emitters, until it holds no beam any more.
 */
function breach(world: World, u: Unit, t: Entity): Entity {
  const was = u.fx.breach as { to: number; at: number } | undefined;
  const at = was?.to === t.id ? was.at : 0;
  if (was) delete u.fx.breach;
  if (!at && !(u.fx.chasing && !isMoving(u) && goalWasUnreachable(u))) return t;
  const standing = beams(world);
  if (!standing.length) return t;
  const emitter = (id: number): Structure | undefined => {
    const e = world.structures.get(id);
    return e && isValidTarget(world, u.owner, e) ? e : undefined;
  };
  let e = standing.some((b) => b.a === at || b.b === at) ? emitter(at) : undefined;
  if (!e) {
    const hit = beamCrossing(world, u.owner, u.x, u.y, t.x, t.y);
    if (!hit) return t;
    const a = emitter(hit.beam.a);
    const b = emitter(hit.beam.b);
    e = a && b ? (dist2ToTarget(u.x, u.y, b) < dist2ToTarget(u.x, u.y, a) ? b : a) : (a ?? b);
    if (!e) return t;
  }
  u.fx.breach = { to: t.id, at: e.id };
  return e;
}

/**
 * Fight `target`: stop and face it once in range, otherwise chase it (if allowed). Returns false if it can neither
 * shoot nor chase. Interrupting a move marks the order for `resume`.
 */
function engage(world: World, u: Unit, target: Entity, chase: boolean): boolean {
  const t = breach(world, u, target);
  u.targetId = t.id;
  if (inRangeOf(world, u, t)) {
    if (isMoving(u)) {
      stopMoving(world, u);
      u.fx.resume = true;
    }
    delete u.fx.chasing;
    delete u.fx.approach;
    faceToward(u, t.x, t.y);
    return true;
  }
  if (!chase || u.deployed) return false;
  if (isTethered(u) && !inTether(world, u.owner, t.x, t.y)) return false;
  chaseMove(world, u, t);
  u.fx.resume = true;
  delete u.fx.approach;
  return true;
}

/** Re-issue the order's movement after an interruption. Returns true if it did. */
function resumeMove(world: World, u: Unit, x: number, y: number, cap = 0): boolean {
  if (!u.fx.resume) return false;
  delete u.fx.resume;
  delete u.fx.chasing;
  delete u.fx.leash;
  u.targetId = 0;
  issueMove(world, u, x, y);
  if (cap) setSpeedCap(u, cap);
  return true;
}

/** Guard stance / patrol radius in sub-units (Guardians use their own guard radius). */
function guardRadius(u: Unit): number {
  return tiles(isTethered(u) ? GUARDIAN.guardRadius : COMBAT.guardStanceRadius);
}

// ------------------------------------------------------------------------------------------ idle (stances)
/** Guard stance: walk back to the post once nothing is left to fight. Gives up on a post it can't reach. */
function returnToAnchor(world: World, u: Unit, a: Pt): void {
  if (isMoving(u)) return;
  delete u.fx.chasing;
  const slack = tiles(BEHAVIOR.anchorSlackTiles);
  const far = d2(u.x, u.y, a.x, a.y) > slack * slack;
  if (u.fx.returning) {
    delete u.fx.returning;
    if (far) setAnchor(u, u.x, u.y); // unreachable post: this is the new one
    return;
  }
  if (!far || !due(world, u, 4)) return;
  const g = moveGoal(world, u, a.x, a.y);
  issueMove(world, u, g.x, g.y);
  u.fx.returning = true;
}

function idleTick(world: World, u: Unit, d: UnitDef): void {
  if (!d.weapons.length) {
    if (flagged(d, 'repairer') && u.owner >= 0) repairDroneTick(world, u);
    return;
  }
  delete u.fx.resume;
  const anchor = anchorOf(u);
  const stance = u.deployed ? 'hold' : u.owner < 0 ? 'guard' : u.stance;
  let t = currentTarget(world, u);
  if (stance === 'hold_fire') {
    if (t && !u.fx.forceTarget) u.targetId = 0;
    return;
  }
  const range = maxWeaponRangeSub(world, u);
  if (stance === 'hold') {
    if (t && !inRangeOf(world, u, t)) t = null;
    if (!t && due(world, u, BEHAVIOR.acquireTicks)) t = acquire(world, u, u.x, u.y, range, (e) => inRangeOf(world, u, e));
    u.targetId = t ? t.id : 0;
    if (t && !isMoving(u)) faceToward(u, t.x, t.y);
    return;
  }
  if (stance === 'aggressive') {
    if (!t) t = retaliationTarget(world, u);
    if (!t && due(world, u, BEHAVIOR.acquireTicks)) t = acquire(world, u, u.x, u.y, Math.max(range, tiles(d.vision)));
    if (t && engage(world, u, t, true)) {
      setAnchor(u, u.x, u.y); // aggressive units don't walk back
      return;
    }
    u.targetId = 0;
    if (u.fx.chasing && !isMoving(u)) delete u.fx.chasing;
    return;
  }
  // Guard (default): engage within the guard radius of the post (or anything in weapon range), then return.
  const gr = guardRadius(u);
  const leash = gr + tiles(BEHAVIOR.leashExtraTiles);
  const nearPost = (e: Entity) => dist2ToTarget(anchor.x, anchor.y, e) <= gr * gr;
  if (t && !inRangeOf(world, u, t) && dist2ToTarget(anchor.x, anchor.y, t) > leash * leash) t = null;
  if (!t) {
    const r = retaliationTarget(world, u);
    if (r && (inRangeOf(world, u, r) || dist2ToTarget(anchor.x, anchor.y, r) <= leash * leash)) t = r;
  }
  if (!t && due(world, u, BEHAVIOR.acquireTicks)) t = acquire(world, u, u.x, u.y, Math.max(range, gr + isqrt(d2(u.x, u.y, anchor.x, anchor.y))), (e) => nearPost(e) || inRangeOf(world, u, e));
  if (t && engage(world, u, t, true)) return;
  u.targetId = 0;
  if (u.fx.chasing && isMoving(u)) stopMoving(world, u);
  returnToAnchor(world, u, anchor);
}

// ------------------------------------------------------------------------------------------ Repair Drone (§10.3)
function repairable(world: World, u: Unit, s: Structure | undefined, a: Pt): s is Structure {
  if (!s || s.owner !== u.owner || s.state !== 'active' || s.hp <= 0 || s.hp >= s.maxHp || s.derelict) return false;
  const r = tiles(BEHAVIOR.repairDroneScanTiles);
  return dist2ToRect(a.x, a.y, s) <= r * r && inTether(world, u.owner, s.x, s.y);
}

function repairDroneTick(world: World, u: Unit): void {
  const a = anchorOf(u);
  let s = u.fx.repairT ? world.structures.get(u.fx.repairT as number) : undefined;
  if (!repairable(world, u, s, a)) s = undefined;
  if (!s && due(world, u, 10)) {
    let bestD = Infinity;
    for (const c of world.structures.values()) {
      if (c.owner !== u.owner || c.hp >= c.maxHp || !repairable(world, u, c, a)) continue;
      const dd = dist2ToRect(u.x, u.y, c);
      if (dd < bestD) {
        bestD = dd;
        s = c;
      }
    }
  }
  if (!s) {
    delete u.fx.repairT;
    u.buildTarget = 0;
    returnToAnchor(world, u, a);
    return;
  }
  u.fx.repairT = s.id;
  const r = tiles(BEHAVIOR.repairDroneRangeTiles);
  if (dist2ToRect(u.x, u.y, s) > r * r) {
    u.buildTarget = 0;
    if (!isMoving(u) || due(world, u, BEHAVIOR.chaseRepathTicks)) issueMove(world, u, s.x, s.y);
    return;
  }
  if (isMoving(u)) stopMoving(world, u);
  u.buildTarget = s.id;
  // 25 HP/s × Main Grid satisfaction (Guardians work at × satisfaction, §10.3).
  const acc = ((u.fx.healAcc as number | undefined) ?? 0) + Math.floor((BEHAVIOR.repairDroneHpPerSec * mainSatisfaction(world, u.owner)) / 20);
  const hp = Math.floor(acc / 1_000_000);
  u.fx.healAcc = acc - hp * 1_000_000;
  if (hp > 0) s.hp = Math.min(s.maxHp, s.hp + hp);
}

// ------------------------------------------------------------------------------------------ approach helper
type Approach = 'there' | 'moving' | 'failed';

/** Walk until within `reach` (`dist2Now` = current squared distance). Stopping short of it means it can't be reached. */
function approach(world: World, u: Unit, x: number, y: number, dist2Now: number, reach: number, key: number): Approach {
  if (dist2Now <= reach * reach) {
    if (isMoving(u)) stopMoving(world, u);
    delete u.fx.approach;
    return 'there';
  }
  if (isMoving(u)) {
    // Moving targets (transports): keep the goal fresh.
    if (due(world, u, BEHAVIOR.chaseRepathTicks)) {
      const g = currentGoal(u);
      if (g && d2(g.x, g.y, x, y) > SUB_PER_TILE * SUB_PER_TILE) issueMove(world, u, x, y);
    }
    return 'moving';
  }
  if (u.fx.approach === key) {
    delete u.fx.approach;
    return 'failed';
  }
  issueMove(world, u, x, y);
  u.fx.approach = key;
  return 'moving';
}

// ------------------------------------------------------------------------------------------ capture (§11.3, §13.1)
/** Never capturable: Cores, Locators, Superweapons (§11.3) and sites taken another way (relic, derelict core, dig). */
const NO_CAPTURE = new Set(['core', 'locator_array', 'superweapon', 'relic_site', 'derelict_core', 'dig_site']);

function guarded(world: World, s: Structure): boolean {
  let g = false;
  forUnitsInRadius(world, s.x, s.y, tiles(BEHAVIOR.captureGuardTiles), (u) => {
    if (!g && u.owner < 0 && u.hp > 0 && unitDef(u.def).weapons.length) g = true;
  });
  return g;
}

/** Can player `pid`'s Engineers capture this structure right now? */
export function canCaptureStructure(world: World, pid: number, s: Structure): boolean {
  if (s.hp <= 0 || s.state !== 'active' || NO_CAPTURE.has(s.def) || NO_CAPTURE.has(structureRole(s.def))) return false;
  if (s.owner < 0) {
    if (s.site?.cracked) return false;
    return !guarded(world, s);
  }
  if (!areEnemies(world, pid, s.owner) || !pvpAllowed(world, pid, s.owner)) return false;
  return s.hp * 2 < s.maxHp;
}

/** Take the structure (or crack a Bank Vault). The Engineer is consumed. */
export function captureStructure(world: World, eng: Unit, s: Structure): void {
  const pid = eng.owner;
  const p = world.players[pid];
  s.capture = null;
  emit(world, { t: 'fx', id: 'capture', x: s.x, y: s.y, owner: pid });
  if (s.def === 'bank_vault' || structureRole(s.def) === 'bank_vault') {
    // Bank Vault (§16): cracking it pays out; the vault stays neutral and empty.
    s.site = { ...(s.site ?? { type: 'bank_vault' }), cracked: true };
    addCash(world, p, NEUTRAL_SITES.bankVaultCash * MILLI, 'vault');
    vox(world, pid, 'Building captured.');
  } else {
    const old = s.owner;
    // Units of the old side inside a garrison get out.
    for (const id of [...s.garrison]) {
      const g = world.units.get(id);
      if (g && teamOf(world, g.owner) !== teamOf(world, pid)) ejectFrom(world, g, s.x, s.y, s.garrison.indexOf(id));
    }
    s.garrison = s.garrison.filter((id) => world.units.get(id)?.inside === s.id);
    // A factory goes on making the troops of the faction that built it (§11.3, production.ts capturedUnits).
    if (old >= 0) s.origin ??= world.players[old].faction;
    s.owner = pid;
    s.derelict = false;
    s.targetId = 0;
    s.repairing = false;
    s.on = true;
    s.damageLog = [];
    s.rallyTarget = 0;
    markStructuresChanged(world, old);
    markStructuresChanged(world, pid);
    vox(world, pid, 'Building captured.');
    if (old >= 0) {
      vox(world, old, 'Structure lost.', 2);
      world.players[old].stats.structuresLost++;
    }
  }
  removeUnit(world, eng);
}

function captureTick(world: World, u: Unit, target: number): void {
  const s = world.structures.get(target);
  if (!s || !flagged(unitDef(u.def), 'canCapture') || !canCaptureStructure(world, u.owner, s)) {
    finishOrder(world, u);
    return;
  }
  const r = approach(world, u, s.x, s.y, dist2ToRect(u.x, u.y, s), tiles(BEHAVIOR.interactTiles), s.id);
  if (r === 'failed') finishOrder(world, u);
  if (r !== 'there') return;
  const sec = BEHAVIOR.captureSec[s.def] ?? BEHAVIOR.captureSec[structureRole(s.def)] ?? 0;
  if (!sec) {
    captureStructure(world, u, s);
    return;
  }
  // Channelled capture: one Engineer at a time; it restarts if the channeller is gone.
  const c = s.capture;
  if (c && c.by !== u.id) {
    const other = world.units.get(c.by);
    if (other && other.hp > 0 && other.order?.k === 'capture' && other.order.target === s.id) return;
  }
  if (!c || c.by !== u.id) s.capture = { by: u.id, owner: u.owner, progress: 0, total: secToTicks(sec) };
  const cap = s.capture!;
  if (++cap.progress >= cap.total) captureStructure(world, u, s);
}

// ------------------------------------------------------------------------------------------ transports & garrisons (§11.9)
function slotCost(d: UnitDef, slots: number): number {
  return d.armor === 'infantry' ? 1 : slots;
}

function slotsUsed(world: World, host: Unit): number {
  const tr = unitDef(host.def).transport!;
  let n = 0;
  for (const id of host.passengers) {
    const p = world.units.get(id);
    if (p) n += slotCost(unitDef(p.def), tr.slots);
  }
  return n;
}

/** Can this unit get into `host` (own/allied transport with room, or a garrisonable building)? */
export function canBoard(world: World, u: Unit, host: Entity | undefined): host is Entity {
  if (!host || host.hp <= 0 || host.id === u.id || u.isCommander || u.passengers.length) return false;
  const d = unitDef(u.def);
  if (d.move === 'air') return false;
  if (host.kind === 'unit') {
    const tr = unitDef(host.def).transport;
    if (!tr || host.inside || host.owner < 0 || teamOf(world, host.owner) !== teamOf(world, u.owner)) return false;
    const cls = d.armor === 'infantry' ? 'infantry' : d.armor === 'light' ? 'light' : null;
    if (!cls || !tr.accepts.includes(cls)) return false;
    return slotsUsed(world, host) + slotCost(d, tr.slots) <= tr.slots;
  }
  const cap = structureDef(host.def).garrison ?? 0;
  if (!cap || host.state !== 'active' || d.armor !== 'infantry' || host.garrison.length >= cap) return false;
  if (host.owner >= 0 && teamOf(world, host.owner) !== teamOf(world, u.owner)) return false;
  for (const id of host.garrison) {
    const g = world.units.get(id);
    if (g && teamOf(world, g.owner) !== teamOf(world, u.owner)) return false;
  }
  return true;
}

function board(world: World, u: Unit, host: Entity): void {
  clearOrders(world, u);
  u.inside = host.id;
  u.x = host.x;
  u.y = host.y;
  if (host.kind === 'unit') host.passengers.push(u.id);
  else host.garrison.push(u.id);
  emit(world, { t: 'fx', id: 'board', x: host.x, y: host.y, owner: u.owner });
}

/** Spiral of tile offsets for unloading (center first, then rings). */
const SPIRAL: [number, number][] = [[0, 0]];
for (let r = 1; r <= 3; r++) {
  for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r) SPIRAL.push([dx, dy]);
}

/** Put a unit back on the map near (x, y), spread by its index. */
function ejectFrom(world: World, u: Unit, x: number, y: number, i: number): boolean {
  const [ox, oy] = SPIRAL[i % SPIRAL.length];
  const spot = nearestPassable(world, x + ox * SUB_PER_TILE, y + oy * SUB_PER_TILE, moveClassOf(u), u.owner) ?? nearestPassable(world, x, y, moveClassOf(u), u.owner);
  if (!spot) return false;
  u.inside = 0;
  u.x = spot.x;
  u.y = spot.y;
  u.vx = 0;
  u.vy = 0;
  u.path = null;
  clearOrders(world, u);
  return true;
}

/** Unload every passenger around the transport. */
function unloadAll(world: World, t: Unit): void {
  const keep: number[] = [];
  let i = 1;
  for (const id of t.passengers) {
    const p = world.units.get(id);
    if (!p) continue;
    if (!ejectFrom(world, p, t.x, t.y, i++)) keep.push(id);
  }
  t.passengers = keep;
  emit(world, { t: 'fx', id: 'unload', x: t.x, y: t.y, owner: t.owner });
}

function enterTick(world: World, u: Unit, target: number): void {
  const host = getEntity(world, target);
  if (!canBoard(world, u, host)) {
    finishOrder(world, u);
    return;
  }
  const dd = host.kind === 'unit' ? d2(u.x, u.y, host.x, host.y) : dist2ToRect(u.x, u.y, host);
  const r = approach(world, u, host.x, host.y, dd, tiles(host.kind === 'unit' ? BEHAVIOR.boardTiles : BEHAVIOR.interactTiles), host.id);
  if (r === 'failed') finishOrder(world, u);
  else if (r === 'there') board(world, u, host);
}

// ------------------------------------------------------------------------------------------ repairs (§9.2)
/** Go to the slot by the Depot and stay until whole, shooting at what comes into range. */
function repairTick(world: World, u: Unit, o: Extract<Order, { k: 'repair' }>): void {
  const s = world.structures.get(o.target);
  if (u.hp >= u.maxHp || !s || !mends(world, s, u)) {
    finishOrder(world, u);
    return;
  }
  fireOnTheMove(world, u);
  if (isMoving(u) || inMendRange(s, u) || !due(world, u, BEHAVIOR.repairRetryTicks)) return;
  // Crowded out: push in again as room opens up, but not forever.
  const tries = ((u.fx.tries as number | undefined) ?? 0) + 1;
  if (tries > BEHAVIOR.repairTries) {
    finishOrder(world, u);
    return;
  }
  u.fx.tries = tries;
  issueMove(world, u, o.x, o.y);
}

/** Garrisoned infantry shoot from the building (hold-ground rules, +1 range from targeting.ts). */
function garrisonTick(world: World, u: Unit): void {
  if (u.stance === 'hold_fire' || !unitDef(u.def).weapons.length || !canAct(u)) {
    if (!u.fx.forceTarget) u.targetId = 0;
    return;
  }
  let t = currentTarget(world, u);
  if (t && !inRangeOf(world, u, t)) t = null;
  if (!t && due(world, u, BEHAVIOR.acquireTicks)) {
    const g = world.structures.get(u.inside);
    if (g) t = acquire(world, u, g.x, g.y, fromEdge(g, maxWeaponRangeSub(world, u)), (e) => inRangeOf(world, u, e));
  }
  u.targetId = t ? t.id : 0;
}

// ------------------------------------------------------------------------------------------ claims (§13.2, §13.4)
function claimSecFor(u: Unit, pk: Pickup): number {
  const d = unitDef(u.def);
  const base = pk.kind === 'vault' ? VAULT.claimSec : CACHES.claimSec;
  return flagged(d, 'fastClaim') ? base / 2 : base;
}

/** Orbital Caches and ground Relics: any unit. Core Vaults: Harvesters (and units flagged 'claimsVaults', e.g. Magpie). */
export function canClaim(u: Unit, pk: Pickup): boolean {
  if (u.owner < 0 || ownVault(pk, u.owner)) return false;
  const d = unitDef(u.def);
  if (pk.kind === 'cache' || pk.kind === 'relic') return true;
  if (pk.kind === 'vault') return flagged(d, 'harvester') || flagged(d, 'claimsVaults');
  return flagged(d, 'claimsVaults');
}

function claimTick(world: World, u: Unit, target: number): void {
  const pk = world.pickups.get(target);
  if (!pk || !canClaim(u, pk)) {
    finishOrder(world, u);
    return;
  }
  const reach = tiles(CACHES.claimRange);
  const r = approach(world, u, pk.x, pk.y, d2(u.x, u.y, pk.x, pk.y), reach, pk.id);
  if (r === 'failed') finishOrder(world, u);
  if (r !== 'there' || pk.landTick > world.tick) return;
  const c = pk.claim;
  if (c && c.by !== u.id) {
    // Someone else is channeling: wait (allies) or contest (enemies pause it).
    const other = world.units.get(c.by);
    const slack = reach + (SUB_PER_TILE >> 1);
    if (other && other.hp > 0 && d2(other.x, other.y, pk.x, pk.y) <= slack * slack) return;
  }
  if (!c || c.by !== u.id) pk.claim = { by: u.id, progress: 0, total: secToTicks(claimSecFor(u, pk)) };
  const cl = pk.claim!;
  if (u.lastDamagedTick >= world.tick - 1) {
    cl.progress = 0; // taking damage interrupts
    return;
  }
  if (claimContested(world, pk, u.owner)) return; // the timer pauses while teams contest it
  if (++cl.progress >= cl.total) {
    grantPickup(world, pk, u.owner);
    finishOrder(world, u);
  }
}

// ------------------------------------------------------------------------------------------ abilities
function abilityOf(u: Unit, id: string): AbilityDef | undefined {
  for (const a of unitDef(u.def).abilities) if (a.id === id) return a;
  return undefined;
}

interface PendingCast {
  id: string;
  x: number;
  y: number;
  target: number;
}

function castPoint(world: World, pc: PendingCast): Pt | null {
  if (!pc.target) return { x: pc.x, y: pc.y };
  const e = getEntity(world, pc.target);
  return e && e.hp > 0 ? { x: e.x, y: e.y } : null;
}

/** Walk into range of a targeted ability, then cast it. Returns true while it owns the unit this tick. */
function pendingCastTick(world: World, u: Unit): boolean {
  const pc = u.fx.pendingCast as PendingCast;
  const a = abilityOf(u, pc.id);
  const pt = castPoint(world, pc);
  if (!a || !pt || abilityCooldownLeft(world, u, a.id) > 0) {
    finishOrder(world, u);
    return true;
  }
  const r = (a.range ?? 0) * SUB_PER_TILE;
  if (d2(u.x, u.y, pt.x, pt.y) <= r * r) {
    castAbility(world, u, a, pt.x, pt.y, pc.target);
    finishOrder(world, u);
    return true;
  }
  if (!isMoving(u)) {
    finishOrder(world, u); // couldn't get in range
    return true;
  }
  if (pc.target && due(world, u, BEHAVIOR.chaseRepathTicks)) issueMove(world, u, pt.x, pt.y);
  return true;
}

// ------------------------------------------------------------------------------------------ order ticks
function tauntTick(world: World, u: Unit): boolean {
  const tt = u.fx.taunt as { by: number; until: number } | undefined;
  if (!tt) return false;
  const w = tt.until >= world.tick ? world.units.get(tt.by) : undefined;
  if (!w || !isValidTarget(world, u.owner, w) || !hittable(world, u, w)) {
    delete u.fx.taunt;
    return false;
  }
  const o = u.order;
  const forced = o?.k === 'move' && !!o.force;
  if (forced) {
    u.targetId = w.id; // shoots back on the move, keeps going
    return false;
  }
  engage(world, u, w, u.stance !== 'hold' && u.order?.k !== 'return_home');
  return true;
}

/** Attack-move / patrol: fight anything seen on the way (leashed to where the fight started). */
function advanceEngage(world: World, u: Unit, vision: number): boolean {
  if (!weaponsOf(u).length) return false;
  let t = currentTarget(world, u);
  const leash = u.fx.leash as Pt | undefined;
  const lr = COMBAT.guardStanceRadius * SUB_PER_TILE + tiles(BEHAVIOR.leashExtraTiles);
  if (t && leash && !inRangeOf(world, u, t) && dist2ToTarget(leash.x, leash.y, t) > lr * lr) {
    u.targetId = 0;
    t = null;
  }
  if (!t) t = retaliationTarget(world, u);
  // Right after a kill (resume pending) look again at once, so the group doesn't lurch forward between fights.
  if (!t && (u.fx.resume || due(world, u, BEHAVIOR.acquireTicks))) t = acquire(world, u, u.x, u.y, Math.max(maxWeaponRangeSub(world, u), tiles(vision)));
  if (!t) return false;
  if (!leash) u.fx.leash = { x: u.x, y: u.y };
  return engage(world, u, t, !u.deployed);
}

/** Plain move: shoot targets of opportunity in range without stopping. */
function fireOnTheMove(world: World, u: Unit): void {
  if (u.stance === 'hold_fire' || !weaponsOf(u).length) return;
  let t = currentTarget(world, u);
  if (t && !inRangeOf(world, u, t)) t = null;
  if (!t && due(world, u, BEHAVIOR.acquireTicks)) t = acquire(world, u, u.x, u.y, maxWeaponRangeSub(world, u), (e) => inRangeOf(world, u, e));
  u.targetId = t ? t.id : 0;
}

function attackTick(world: World, u: Unit, target: number, force: boolean): void {
  const t = getEntity(world, target);
  if (!t || t.hp <= 0 || (t.kind === 'unit' && world.units.get(t.id) !== t) || (t.kind === 'structure' && world.structures.get(t.id) !== t)) {
    finishOrder(world, u);
    return;
  }
  const forced = force || t.owner < 0;
  if (!weaponsOf(u).some((w) => weaponCanHit(w, t))) {
    finishOrder(world, u);
    return;
  }
  const team = teamOf(world, u.owner);
  if (u.owner >= 0 && !teamCanSee(world, team, t)) {
    // Lost sight of it: go to where it was last seen; give up there.
    u.targetId = 0;
    const ls = (u.fx.lastSeen as Pt | undefined) ?? (t.kind === 'structure' ? { x: t.x, y: t.y } : undefined);
    if (!ls) {
      finishOrder(world, u);
      return;
    }
    const r = approach(world, u, ls.x, ls.y, d2(u.x, u.y, ls.x, ls.y), SUB_PER_TILE, -t.id);
    if (r !== 'moving') finishOrder(world, u);
    return;
  }
  if (!isValidTarget(world, u.owner, t, forced)) {
    finishOrder(world, u);
    return;
  }
  u.fx.lastSeen = { x: t.x, y: t.y };
  if (forced) u.fx.forceTarget = true;
  if (!engage(world, u, t, true) && !isMoving(u)) faceToward(u, t.x, t.y);
}

function attackGroundTick(world: World, u: Unit, x: number, y: number): void {
  const w = weaponsOf(u).find((ww) => ww.targetsGround);
  if (!w) {
    finishOrder(world, u);
    return;
  }
  u.fx.groundTarget = { x, y };
  u.targetId = 0;
  if (pointInWeaponRange(world, u, w, x, y)) {
    if (isMoving(u)) stopMoving(world, u);
    faceToward(u, x, y);
    return;
  }
  if (!isMoving(u) && !u.deployed && world.tick - ((u.fx.chaseAt as number | undefined) ?? -1000) >= BEHAVIOR.chaseRepathTicks) {
    const g = moveGoal(world, u, x, y);
    issueMove(world, u, g.x, g.y);
    u.fx.chaseAt = world.tick;
  }
}

function guardTick(world: World, u: Unit, target: number): void {
  const g = getEntity(world, target);
  if (!g || g.hp <= 0 || g.owner < 0 || teamOf(world, g.owner) !== teamOf(world, u.owner) || (g.kind === 'unit' && world.units.get(g.id) !== g)) {
    finishOrder(world, u);
    return;
  }
  const isUnit = g.kind === 'unit';
  const gr = guardRadius(u) + (isUnit ? 0 : Math.max(g.w, g.h) * (SUB_PER_TILE >> 1));
  if (weaponsOf(u).length && u.stance !== 'hold_fire') {
    let t = currentTarget(world, u);
    const leash = gr + tiles(BEHAVIOR.leashExtraTiles);
    if (t && !inRangeOf(world, u, t) && dist2ToTarget(g.x, g.y, t) > leash * leash) t = null;
    if (!t) {
      const r = retaliationTarget(world, u);
      if (r && dist2ToTarget(g.x, g.y, r) <= leash * leash) t = r;
    }
    if (!t && due(world, u, BEHAVIOR.acquireTicks)) t = acquire(world, u, g.x, g.y, gr);
    if (t && engage(world, u, t, u.stance !== 'hold')) return;
    u.targetId = 0;
  }
  // Escort: stay close to a unit; stay within half the guard radius of a structure.
  const keep = isUnit ? tiles(BEHAVIOR.escortTiles) : gr >> 1;
  const dd = isUnit ? d2(u.x, u.y, g.x, g.y) : dist2ToRect(u.x, u.y, g);
  if (dd > keep * keep) {
    const last = (u.fx.chaseAt as number | undefined) ?? -1000;
    if (u.fx.resume || world.tick - last >= BEHAVIOR.chaseRepathTicks) {
      delete u.fx.resume;
      delete u.fx.chasing;
      const p = moveGoal(world, u, g.x, g.y);
      issueMove(world, u, p.x, p.y, { arriveRange: isUnit ? keep : 0 });
      u.fx.chaseAt = world.tick;
    }
  } else if (u.fx.chasing && isMoving(u)) stopMoving(world, u);
}

function unitTick(world: World, u: Unit, d: UnitDef): void {
  if (u.fx.taunt && tauntTick(world, u)) return;
  if (u.fx.pendingCast && pendingCastTick(world, u)) return;
  const o = u.order;
  if (!o) {
    idleTick(world, u, d);
    return;
  }
  switch (o.k) {
    case 'move': {
      if (o.attackMove) {
        if (advanceEngage(world, u, d.vision)) return;
      } else if (!o.force) fireOnTheMove(world, u);
      else u.targetId = 0;
      if (resumeMove(world, u, o.x, o.y, o.cap ?? 0)) return;
      if (!isMoving(u)) finishOrder(world, u);
      return;
    }
    case 'patrol': {
      if (advanceEngage(world, u, d.vision)) return;
      const bx = o.leg ? o.ax : o.bx;
      const by = o.leg ? o.ay : o.by;
      if (resumeMove(world, u, bx, by)) return;
      if (!isMoving(u)) {
        o.leg = o.leg ? 0 : 1;
        issueMove(world, u, o.leg ? o.ax : o.bx, o.leg ? o.ay : o.by);
      }
      return;
    }
    case 'attack':
      attackTick(world, u, o.target, !!o.force);
      return;
    case 'attack_ground':
      attackGroundTick(world, u, o.x, o.y);
      return;
    case 'guard':
      guardTick(world, u, o.target);
      return;
    case 'capture':
      captureTick(world, u, o.target);
      return;
    case 'enter':
      enterTick(world, u, o.target);
      return;
    case 'unload':
      if (!u.passengers.length) finishOrder(world, u);
      else if (!isMoving(u)) {
        unloadAll(world, u);
        finishOrder(world, u);
      }
      return;
    case 'claim':
      claimTick(world, u, o.target);
      return;
    case 'return_home':
      u.targetId = 0;
      if (!isMoving(u)) finishOrder(world, u);
      return;
    case 'repair':
      repairTick(world, u, o);
      return;
    case 'deploy':
      finishOrder(world, u);
      return;
    default:
      return;
  }
}

// ------------------------------------------------------------------------------------------ system
export function behavior(world: World): void {
  for (const u of world.units.values()) {
    if (u.hp <= 0 || u.isCommander || u.fx.scripted) continue;
    if (u.passengers.length) {
      for (const id of u.passengers) {
        const p = world.units.get(id);
        if (p) {
          p.x = u.x;
          p.y = u.y;
        }
      }
    }
    if (u.inside) {
      if (world.structures.has(u.inside)) garrisonTick(world, u);
      continue;
    }
    if (!canAct(u)) continue;
    const k = u.order?.k;
    if (k === 'harvest' || k === 'build') continue;
    const d = unitDef(u.def);
    if (isTethered(u)) {
      tetherTick(world, u);
      if (u.hp <= 0) continue;
    }
    unitTick(world, u, d);
  }
}

// ------------------------------------------------------------------------------------------ commands
/** Own, living, non-commander units that are on the map (not inside anything). */
function army(world: World, pid: number, ids: number[]): Unit[] {
  return ownedUnits(world, pid, ids ?? []).filter((u) => !u.isCommander && !u.inside);
}

function clampToMap(world: World, x: number, y: number): Pt {
  const mx = world.map.width * SUB_PER_TILE - 1;
  const my = world.map.height * SUB_PER_TILE - 1;
  return { x: Math.min(mx, Math.max(0, Math.trunc(Number(x) || 0))), y: Math.min(my, Math.max(0, Math.trunc(Number(y) || 0))) };
}

/**
 * Goals for a group move: units keep their layout relative to the group center. Formation moves keep the real
 * spacing (clamped to formationMaxTiles); plain moves pack the layout down so the group arrives as a blob.
 */
function groupGoals(units: Unit[], x: number, y: number, formation: boolean): Pt[] {
  if (units.length === 1) return [{ x, y }];
  let cx = 0;
  let cy = 0;
  for (const u of units) {
    cx += u.x;
    cy += u.y;
  }
  cx = Math.floor(cx / units.length);
  cy = Math.floor(cy / units.length);
  const offs = units.map((u) => ({ x: u.x - cx, y: u.y - cy, len: isqrt(d2(u.x, u.y, cx, cy)) }));
  let maxLen = 1;
  for (const o of offs) maxLen = Math.max(maxLen, o.len);
  const cap = formation ? tiles(BEHAVIOR.formationMaxTiles) : Math.max(SUB_PER_TILE, Math.round(isqrt(units.length) * BEHAVIOR.packTilesPerSqrt * SUB_PER_TILE));
  return offs.map((o) => {
    let ox = o.x;
    let oy = o.y;
    if (formation) {
      if (o.len > cap) {
        ox = Math.trunc((ox * cap) / o.len);
        oy = Math.trunc((oy * cap) / o.len);
      }
    } else if (maxLen > cap) {
      ox = Math.trunc((ox * cap) / maxLen);
      oy = Math.trunc((oy * cap) / maxLen);
    }
    return { x: x + ox, y: y + oy };
  });
}

defineCommand('move', (world, pid, cmd) => {
  const units = army(world, pid, cmd.units).filter((u) => !u.deployed);
  if (!units.length) return;
  const at = clampToMap(world, cmd.x, cmd.y);
  const formation = !!cmd.formation && units.length > 1;
  const goals = groupGoals(units, at.x, at.y, formation);
  let cap = 0;
  if (formation) {
    cap = units[0].speed;
    for (const u of units) cap = Math.min(cap, u.speed);
  }
  units.forEach((u, i) => {
    const g0 = clampToMap(world, goals[i].x, goals[i].y);
    const g = moveGoal(world, u, g0.x, g0.y);
    const o: Order = { k: 'move', x: g.x, y: g.y };
    if (cmd.attackMove) o.attackMove = true;
    if (cmd.force) o.force = true;
    if (cap) o.cap = cap;
    assign(world, u, o, !!cmd.queue);
  });
});

function attackAllowed(world: World, pid: number, t: Entity | undefined, force: boolean): t is Entity {
  if (!t || t.hp <= 0) return false;
  if (!force && t.owner >= 0 && !areEnemies(world, pid, t.owner)) return false;
  const team = teamOf(world, pid);
  // Visible now, or a structure the team remembers (attacking a fogged ghost, C&C style).
  return teamCanSee(world, team, t) || (t.kind === 'structure' && !!world.vision[team]?.ghosts.has(t.id));
}

defineCommand('attack', (world, pid, cmd) => {
  const t = getEntity(world, cmd.target);
  const force = !!cmd.force || (!!t && t.owner < 0);
  if (!attackAllowed(world, pid, t, force)) return;
  for (const u of army(world, pid, cmd.units)) {
    if (!weaponsOf(u).some((w) => weaponCanHit(w, t))) continue;
    const o: Order = { k: 'attack', target: t.id };
    if (force) o.force = true;
    assign(world, u, o, !!cmd.queue);
    if (u.order === o) u.fx.lastSeen = { x: t.x, y: t.y };
  }
});

defineCommand('attack_ground', (world, pid, cmd) => {
  const at = clampToMap(world, cmd.x, cmd.y);
  for (const u of army(world, pid, cmd.units)) {
    if (!weaponsOf(u).some((w) => w.targetsGround)) continue;
    assign(world, u, { k: 'attack_ground', x: at.x, y: at.y }, !!cmd.queue);
  }
});

defineCommand('stop', (world, pid, cmd) => {
  for (const u of army(world, pid, cmd.units)) clearOrders(world, u);
});

const STANCES = new Set(['aggressive', 'guard', 'hold', 'hold_fire']);
defineCommand('stance', (world, pid, cmd) => {
  if (!STANCES.has(cmd.stance)) return;
  for (const u of ownedUnits(world, pid, cmd.units ?? [])) {
    if (u.isCommander) continue;
    u.stance = cmd.stance;
    if (!u.order && (cmd.stance === 'hold' || cmd.stance === 'hold_fire')) {
      if (isMoving(u) && (u.fx.chasing || u.fx.returning)) stopMoving(world, u);
      delete u.fx.chasing;
      delete u.fx.returning;
      setAnchor(u, u.x, u.y);
    }
    if (cmd.stance === 'hold_fire' && !u.fx.forceTarget) u.targetId = 0;
  }
});

defineCommand('guard', (world, pid, cmd) => {
  const g = getEntity(world, cmd.target);
  if (!g || g.hp <= 0 || g.owner < 0 || teamOf(world, g.owner) !== teamOf(world, pid)) return;
  for (const u of army(world, pid, cmd.units)) {
    if (u.id === g.id) continue;
    assign(world, u, { k: 'guard', target: g.id }, !!cmd.queue);
  }
});

defineCommand('patrol', (world, pid, cmd) => {
  const at = clampToMap(world, cmd.x, cmd.y);
  for (const u of army(world, pid, cmd.units).filter((v) => !v.deployed)) {
    const g = moveGoal(world, u, at.x, at.y);
    assign(world, u, { k: 'patrol', ax: u.x, ay: u.y, bx: g.x, by: g.y, leg: 0 }, !!cmd.queue);
  }
});

defineCommand('capture', (world, pid, cmd) => {
  const s = world.structures.get(cmd.target);
  if (!s || !canCaptureStructure(world, pid, s)) return;
  for (const u of army(world, pid, cmd.units)) {
    if (!flagged(unitDef(u.def), 'canCapture')) continue;
    assign(world, u, { k: 'capture', target: s.id }, !!cmd.queue);
  }
});

defineCommand('enter', (world, pid, cmd) => {
  const host = getEntity(world, cmd.target);
  for (const u of army(world, pid, cmd.units)) {
    if (!canBoard(world, u, host)) continue;
    assign(world, u, { k: 'enter', target: host.id }, false);
  }
});

defineCommand('repair', (world, pid, cmd) => {
  const s = world.structures.get(cmd.target);
  if (!s) return;
  // Whole units ignore it (unless it is queued: they may be hurt by then).
  const units = army(world, pid, cmd.units).filter((u) => !u.deployed && mends(world, s, u) && (!!cmd.queue || u.hp < u.maxHp));
  if (!units.length) return;
  const goals = groupGoals(units, s.x, s.y, false);
  units.forEach((u, i) => {
    const at = clampToMap(world, goals[i].x, goals[i].y);
    const g = moveGoal(world, u, at.x, at.y);
    assign(world, u, { k: 'repair', target: s.id, x: g.x, y: g.y }, !!cmd.queue);
  });
});

defineCommand('unload', (world, pid, cmd) => {
  const at = clampToMap(world, cmd.x, cmd.y);
  const t = world.units.get(cmd.unit);
  if (t) {
    if (t.owner !== pid || t.hp <= 0 || !t.passengers.length || t.inside) return;
    const g = moveGoal(world, t, at.x, at.y);
    assign(world, t, { k: 'unload', x: g.x, y: g.y }, false);
    return;
  }
  // A garrisoned building: your units inside get out (and walk to the point if it isn't right there).
  const s = world.structures.get(cmd.unit);
  if (!s || !s.garrison.length) return;
  const out: Unit[] = [];
  let i = 1;
  for (const id of [...s.garrison]) {
    const g = world.units.get(id);
    if (!g || g.owner !== pid) continue;
    if (ejectFrom(world, g, s.x, s.y, i++)) out.push(g);
  }
  s.garrison = s.garrison.filter((id) => world.units.get(id)?.inside === s.id);
  const far = tiles(BEHAVIOR.interactTiles) + Math.max(s.w, s.h) * (SUB_PER_TILE >> 1);
  if (out.length && d2(at.x, at.y, s.x, s.y) > far * far) {
    const goals = groupGoals(out, at.x, at.y, false);
    out.forEach((g, j) => assign(world, g, { k: 'move', x: goals[j].x, y: goals[j].y }, false));
  }
});

defineCommand('deploy', (world, pid, cmd) => {
  for (const u of army(world, pid, cmd.units)) {
    if (!flagged(unitDef(u.def), 'deploys')) continue;
    clearOrders(world, u);
    u.deployed = !u.deployed;
    emit(world, { t: 'fx', id: u.deployed ? 'deploy' : 'undeploy', x: u.x, y: u.y, owner: u.owner });
  }
});

defineCommand('ability', (world, pid, cmd) => {
  const units = army(world, pid, cmd.units).filter((u) => abilityOf(u, cmd.ability));
  if (!units.length) return;
  const a0 = abilityOf(units[0], cmd.ability)!;
  if (a0.targeting === 'none' || a0.targeting === 'self') {
    for (const u of units) castAbility(world, u, abilityOf(u, cmd.ability)!);
    return;
  }
  // Targeted abilities smart-cast: the closest ready unit casts, walking into range first if needed.
  const tgt = cmd.target ? getEntity(world, cmd.target) : undefined;
  if ((a0.targeting === 'unit' || a0.targeting === 'structure') && (!tgt || tgt.kind !== (a0.targeting === 'unit' ? 'unit' : 'structure'))) return;
  const pt = tgt ? { x: tgt.x, y: tgt.y } : clampToMap(world, cmd.x ?? 0, cmd.y ?? 0);
  let caster: Unit | null = null;
  let best = Infinity;
  for (const u of units) {
    if (abilityCooldownLeft(world, u, cmd.ability) > 0 || !canAct(u)) continue;
    const dd = d2(u.x, u.y, pt.x, pt.y);
    if (dd < best) {
      best = dd;
      caster = u;
    }
  }
  if (!caster) return;
  const a = abilityOf(caster, cmd.ability)!;
  const r = (a.range ?? 0) * SUB_PER_TILE;
  if (!a.range || best <= r * r) {
    castAbility(world, caster, a, pt.x, pt.y, tgt ? tgt.id : 0);
    return;
  }
  if (caster.deployed) return;
  const g = moveGoal(world, caster, pt.x, pt.y);
  assign(world, caster, { k: 'move', x: g.x, y: g.y, force: true }, false);
  caster.fx.pendingCast = { id: a.id, x: pt.x, y: pt.y, target: tgt ? tgt.id : 0 } satisfies PendingCast;
});

defineCommand('claim', (world, pid, cmd) => {
  const pk = world.pickups.get(cmd.target);
  if (!pk) return;
  for (const u of army(world, pid, cmd.units)) {
    if (!canClaim(u, pk)) continue;
    assign(world, u, { k: 'claim', target: pk.id }, false);
  }
});
