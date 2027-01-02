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
//   breach          no way to a target (or to where it was sent) without breaking something: see ../breach.ts
//   leash {x,y}      where an attack-move / patrol engagement started
//   approach         id of the thing an approach move was issued for (stopping short of it = unreachable)
//   lastSeen {x,y}   last seen position of an attack order's target
//   tries            times a repair order had to push toward its Depot again
//   pendingCast      an ability waiting until the unit is in range
//   mending          the unit a Linesman is after to mend it, unmended: the last one it couldn't get to
//   fetch            the pickup a collector (§15.1 Magpie) is after, unfetched: the last one it couldn't get to
//   taunt {by,until} set by the Warden's Taunt (abilities.ts)
//   deploying        setting itself up or packing up: see ../deploy.ts
//   scripted         a script (tutorial, map event, test) drives this unit: behavior leaves it alone
import { BEHAVIOR, CACHES, COMBAT, COMMANDER, GUARDIAN, MOVEMENT, NEUTRAL_SITES, VAULT } from '../../data/constants';
import { entityIs } from '../../data/classes';
import { structureDef, structureRole, unitDef } from '../../data/registry';
import type { AbilityDef, UnitDef } from '../../data/types';
import { isqrt, MILLI, secToTicks, SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { angleDiff, atan2Int, turnToward } from '../../math/trig';
import { abilityCooldownLeft, abilitySuits, castAbility } from '../abilities';
import { breach, breachOf } from '../breach';
import { deploy, deployTick, staysPut } from '../deploy';
import { pylons } from '../fields';
import { holderOf, postOf } from '../garrison';
import { ensureGrids, mainSatisfaction } from '../grid';
import { currentGoal, goalWasUnreachable, isMoving, issueMove, moveClassOf, nearestPassable, setSpeedCap, stopMoving } from '../nav';
import { claimContested, grantPickup, isChannelPickup, ownVault } from '../pickups';
import { inMendRange, mends, repairPct } from '../repair';
import { addCash } from '../resources';
import { forUnitsInRadius } from '../spatial';
import { applyStatus, canAct, hasStatus, removeStatus, workPct } from '../status';
import { behindBarrier, dist2ToRect, dist2ToTarget, findTarget, fromEdge, inRangeOf, isAirborne, isValidTarget, maxWeaponRangeSub, pointInWeaponRange, weaponCanHit, weaponsOf } from '../targeting';
import type { Entity, Order, Pickup, PickupKind, Structure, Unit, World } from '../types';
import { teamCanSee, tileVisible } from '../visibility';
import { areEnemies, emit, getEntity, markStructuresChanged, pvpAllowed, removeUnit, teamOf, vox, weaponsHot } from '../world';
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
  }
  const fx = u.fx;
  const pk = world.pickups.get(o?.k === 'claim' ? o.target : (fx.fetch ?? 0));
  if (pk?.claim?.by === u.id) pk.claim = null;
  u.targetId = 0;
  delete fx.forceTarget;
  delete fx.groundTarget;
  delete fx.resume;
  delete fx.standBy;
  delete fx.chasing;
  delete fx.chaseAt;
  delete fx.breach;
  delete fx.leash;
  delete fx.approach;
  delete fx.lastSeen;
  delete fx.pendingCast;
  delete fx.fetch;
  delete fx.unfetched;
  delete fx.mending;
  delete fx.unmended;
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
    case 'deploy':
      u.queue.length = 0;
      deploy(world, u, true);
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
/** What holds Guardians: a building's footprint, or the point a pylon stands on, and how far from it they can go. */
interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  r: number;
}

/** The powered structures of each player and the parked pylons on their side (§15.5 Coil Rover), cached for the tick. */
function poweredRects(world: World, pid: number): Rect[] {
  let c = world.cache.tetherRects as { tick: number; by: Map<number, Rect[]> } | undefined;
  if (!c || c.tick !== world.tick) world.cache.tetherRects = c = { tick: world.tick, by: new Map() };
  let l = c.by.get(pid);
  if (l) return l;
  l = [];
  for (const g of ensureGrids(world).grids.values()) {
    if (g.owner !== pid || g.satisfaction <= 0 || (g.gen <= 0 && g.stored <= 0)) continue;
    for (const s of g.members) if (canAct(s)) l.push({ x0: s.tx * SUB_PER_TILE, y0: s.ty * SUB_PER_TILE, x1: (s.tx + s.w) * SUB_PER_TILE, y1: (s.ty + s.h) * SUB_PER_TILE, r: tiles(GUARDIAN.tetherRange) });
  }
  for (const f of pylons(world, teamOf(world, pid))) l.push({ x0: f.x, y0: f.y, x1: f.x, y1: f.y, r: f.r });
  c.by.set(pid, l);
  return l;
}

function rectD2(r: Rect, x: number, y: number): { d2: number; px: number; py: number } {
  const px = x < r.x0 ? r.x0 : x > r.x1 ? r.x1 : x;
  const py = y < r.y0 ? r.y0 : y > r.y1 ? r.y1 : y;
  return { d2: d2(x, y, px, py), px, py };
}

function inTether(world: World, pid: number, x: number, y: number): boolean {
  return poweredRects(world, pid).some((rc) => rectD2(rc, x, y).d2 <= rc.r * rc.r);
}

/** Clamp a destination to the tether: the point just inside the edge, toward (x, y), of the closest thing that holds it. */
function clampToTether(world: World, pid: number, x: number, y: number): Pt | null {
  const rects = poweredRects(world, pid);
  if (!rects.length) return null;
  let best: { d2: number; px: number; py: number; r: number } | null = null;
  for (const rc of rects) {
    const c = rectD2(rc, x, y);
    if (c.d2 <= rc.r * rc.r) return { x, y };
    if (!best || c.d2 < best.d2) best = { ...c, r: rc.r };
  }
  const b = best!;
  const len = isqrt(b.d2);
  const k = b.r - tiles(BEHAVIOR.tetherSlackTiles);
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
/** Has it a weapon for this kind of target at all? */
const canHit = (u: Unit, t: Entity): boolean => weaponsOf(u).some((w) => weaponCanHit(w, t));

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

/**
 * The unit's current target if still valid, else clears it. While it breaks through a wall that is what it wants to get
 * at behind it, or whatever it can shoot from here meanwhile.
 */
function currentTarget(world: World, u: Unit): Entity | null {
  if (!u.targetId) return null;
  const b = breachOf(u);
  const breaking = b?.at === u.targetId;
  const t = getEntity(world, breaking ? b.to : u.targetId);
  if (t && isValidTarget(world, u.owner, t, !!u.fx.forceTarget)) {
    const nearer = breaking && due(world, u, BEHAVIOR.acquireTicks) ? acquire(world, u, u.x, u.y, maxWeaponRangeSub(world, u), (e) => inRangeOf(world, u, e)) : null;
    return nearer ?? t;
  }
  if (breaking && b.to) delete u.fx.breach;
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
  const by = getEntity(world, rec.attacker);
  // Whoever shoots out of a building is answered there.
  const a = by?.kind === 'unit' ? (postOf(world, by) ?? by) : by;
  return a && isValidTarget(world, u.owner, a) && hittable(world, u, a) ? a : null;
}

/** Turn to what one fights: usually the front, but the nearer side of a ship with its guns along them (§15.1 Broadside). */
function faceToward(u: Unit, x: number, y: number): void {
  if ((x === u.x && y === u.y) || u.deployed) return;
  const to = atan2Int(y - u.y, x - u.x);
  if (weaponsOf(u)[0]?.bonus?.some((b) => b.side === 'flank')) {
    const side = angleDiff(to, u.facing) < 0 ? -256 : 256;
    u.facing = turnToward(u.facing, to + side, BEHAVIOR.sideTurn);
  } else u.facing = turnToward(u.facing, to, MOVEMENT.turnRate[moveClassOf(u)] ?? 64);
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
 * Fight `target`: stop and face it once in range, otherwise chase it (if allowed), breaking through where there is no
 * way. Returns false if it can neither shoot nor chase. Interrupting a move marks the order for `resume`.
 */
function engage(world: World, u: Unit, target: Entity, chase: boolean): boolean {
  if (u.deployed) chase = false;
  if (inRangeOf(world, u, target)) delete u.fx.breach;
  else if (chase) target = breach(world, u, target.id, target.x, target.y, true) ?? target;
  return fight(world, u, target, chase);
}

function fight(world: World, u: Unit, t: Entity, chase: boolean): boolean {
  u.targetId = t.id;
  // (What it has to break may still be out of sight.)
  if (inRangeOf(world, u, t) && (breachOf(u)?.at !== t.id || isValidTarget(world, u.owner, t))) {
    if (isMoving(u)) {
      stopMoving(world, u);
      u.fx.resume = true;
    }
    delete u.fx.chasing;
    delete u.fx.approach;
    faceToward(u, t.x, t.y);
    return true;
  }
  if (!chase) return false;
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
  delete u.fx.standBy;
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
    if (!d.mends) return;
    const a = anchorOf(u);
    if (u.stance === 'hold') lookAfter(world, u, u, tiles(BEHAVIOR.mendTiles));
    else if (!lookAfter(world, u, a, guardRadius(u))) returnToAnchor(world, u, a);
    return;
  }
  delete u.fx.resume;
  const anchor = anchorOf(u);
  const stance = u.deployed && u.stance !== 'hold_fire' ? 'hold' : u.owner < 0 ? 'guard' : u.stance;
  const collects = stance !== 'hold' && flagged(d, 'collector');
  if (collects && fetchTick(world, u, anchor)) return;
  let t = currentTarget(world, u);
  if (stance === 'hold_fire') {
    if (t && !u.fx.forceTarget) u.targetId = 0;
    if (collects) returnToAnchor(world, u, anchor);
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
  const acc = ((u.fx.healAcc as number | undefined) ?? 0) + Math.floor((BEHAVIOR.repairDroneHpPerSec * repairPct(world, u.owner, s) * mainSatisfaction(world, u.owner) * workPct(u)) / 200_000);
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
function guarded(world: World, s: Structure): boolean {
  let g = false;
  forUnitsInRadius(world, s.x, s.y, tiles(BEHAVIOR.captureGuardTiles), (u) => {
    if (!g && u.owner < 0 && u.hp > 0 && unitDef(u.def).weapons.length) g = true;
  });
  return g;
}

/** Can player `pid`'s Engineers capture this structure right now? */
export function canCaptureStructure(world: World, pid: number, s: Structure): boolean {
  if (s.hp <= 0 || s.state !== 'active' || BEHAVIOR.captureNever.includes(structureRole(s.def))) return false;
  const holder = holderOf(world, s);
  if (holder >= 0 && areEnemies(world, pid, holder)) return pvpAllowed(world, pid, holder) && s.hp * 100 < s.maxHp * BEHAVIOR.captureBelowPct;
  return s.owner < 0 && !s.site?.cracked && !guarded(world, s);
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
  const holder = holderOf(world, host);
  return holder < 0 || teamOf(world, holder) === teamOf(world, u.owner);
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
  u.lastMovedTick = world.tick;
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
/** Is this something `u` can mend (§15.5 Linesman): of the right kind and on its side? */
export function canMend(world: World, u: Unit, t: Unit): boolean {
  const m = unitDef(u.def).mends;
  return !!m && t !== u && u.owner >= 0 && t.owner >= 0 && teamOf(world, t.owner) === teamOf(world, u.owner) && entityIs(t, m.on);
}

/** Is it hurt, and can somebody get at it? */
const hurt = (t: Unit) => t.hp > 0 && t.hp < t.maxHp && !t.inside;

/** Is somebody else mending it already, another unit or a Depot? Two aren't faster than one. */
const taken = (world: World, u: Unit, t: Unit) => (t.fx.mendUntil ?? 0) > world.tick && t.fx.mendBy !== u.id;

/** Look after the hurt within `r` of `post`: go there and mend one after the other until it is whole. False = there's nothing to do. */
function lookAfter(world: World, u: Unit, post: Pt, r: number): boolean {
  const was = u.fx.mending as number | undefined;
  const fits = (t: Unit | undefined): t is Unit =>
    !!t && hurt(t) && canMend(world, u, t) && !taken(world, u, t) && t.id !== u.fx.unmended && d2(post.x, post.y, t.x, t.y) <= r * r;
  let t = world.units.get(was ?? 0);
  if (!fits(t)) t = undefined;
  if (!t && due(world, u, BEHAVIOR.acquireTicks)) {
    let bd = Infinity;
    for (const c of world.units.values()) {
      const dd = d2(u.x, u.y, c.x, c.y);
      if (dd >= bd || !fits(c)) continue;
      t = c;
      bd = dd;
    }
  }
  if (t?.id !== was) {
    if (isMoving(u)) stopMoving(world, u);
    delete u.fx.approach;
    delete u.fx.returning;
    if (t) u.fx.mending = t.id;
    else delete u.fx.mending;
  }
  if (!t) return false;
  const got = mend(world, u, t);
  if (!got) u.fx.unmended = t.id;
  else if (u.stance === 'aggressive') setAnchor(u, u.x, u.y); // from one to the next
  return got;
}

/** Go to `t` and mend it, unless somebody else is at it. False = there's no way to get to it. */
function mend(world: World, u: Unit, t: Unit): boolean {
  const got = approach(world, u, t.x, t.y, d2(u.x, u.y, t.x, t.y), tiles(BEHAVIOR.mendTiles), t.id);
  if (got !== 'there' || taken(world, u, t)) return got !== 'failed';
  const acc = ((u.fx.healAcc as number | undefined) ?? 0) + (unitDef(u.def).mends!.hpPerSec * MILLI * repairPct(world, u.owner, t) * workPct(u)) / (10_000 * TICK_RATE);
  const hp = Math.floor(acc / MILLI);
  u.fx.healAcc = acc - hp * MILLI;
  t.hp = Math.min(t.maxHp, t.hp + hp);
  t.fx.mendBy = u.id;
  t.fx.mendUntil = world.tick + 2;
  u.buildTarget = t.id;
  return true;
}

/** Go to the slot by the Depot and stay until whole, shooting at what comes into range. Or mend somebody else until it is whole. */
function repairTick(world: World, u: Unit, o: Extract<Order, { k: 'repair' }>): void {
  const t = world.units.get(o.target);
  if (t) {
    if (!hurt(t) || !canMend(world, u, t) || !mend(world, u, t)) finishOrder(world, u);
    return;
  }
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
  const base = pk.kind === 'vault' ? VAULT.claimSec : isChannelPickup(pk.kind) ? CACHES.claimSec : COMMANDER.wreckHoverSec;
  return flagged(unitDef(u.def), 'fastClaim') ? base / 2 : base;
}

/** Orbital Caches and ground Relics: any unit. Core Vaults: Harvesters too. Collectors (§15.1 Magpie): everything. */
export function canClaim(u: Unit, pk: Pickup): boolean {
  if (u.owner < 0 || ownVault(pk, u.owner)) return false;
  if (pk.kind === 'cache' || pk.kind === 'relic') return true;
  const d = unitDef(u.def);
  return flagged(d, 'collector') || (pk.kind === 'vault' && flagged(d, 'harvester'));
}

/**
 * A tick on top of a pickup: its timer runs, and in the end it is taken (true). Caches, Relics and Vaults are channels:
 * damage starts them over, an enemy next to them holds them up. Wrecks and cash drops are for whoever is first (§8.9).
 */
function claimStep(world: World, u: Unit, pk: Pickup): boolean {
  if (pk.landTick > world.tick) return false;
  const c = pk.claim;
  if (c && c.by !== u.id) {
    // Someone else is at it: wait (allies) or contest it (enemies).
    const other = world.units.get(c.by);
    const slack = tiles(CACHES.claimRange) + (SUB_PER_TILE >> 1);
    if (other && other.hp > 0 && d2(other.x, other.y, pk.x, pk.y) <= slack * slack) return false;
  }
  if (!c || c.by !== u.id) pk.claim = { by: u.id, progress: 0, total: secToTicks(claimSecFor(u, pk)) };
  const cl = pk.claim!;
  if (isChannelPickup(pk.kind)) {
    if (u.lastDamagedTick >= world.tick - 1) {
      cl.progress = 0;
      return false;
    }
    if (claimContested(world, pk, u.owner)) return false;
  }
  if (++cl.progress < cl.total) return false;
  grantPickup(world, pk, u.owner);
  return true;
}

function claimTick(world: World, u: Unit, target: number): void {
  const pk = world.pickups.get(target);
  if (!pk || !canClaim(u, pk)) {
    finishOrder(world, u);
    return;
  }
  const r = approach(world, u, pk.x, pk.y, d2(u.x, u.y, pk.x, pk.y), tiles(CACHES.claimRange), pk.id);
  if (r === 'failed' || (r === 'there' && claimStep(world, u, pk))) finishOrder(world, u);
}

// ------------------------------------------------------------------------------------------ fetching (§15.1 Magpie)
/** What a collector brings in by itself (never a Relic: which ones to hold is the player's business). */
const FETCHED: ReadonlySet<PickupKind> = new Set<PickupKind>(['cache', 'vault', 'loot', 'coins', 'wreck']);

/** Is this lying within reach of a collector's post, where its side sees it (or everybody does)? */
function fetchable(world: World, u: Unit, pk: Pickup | undefined, post: Pt): pk is Pickup {
  if (!pk || !FETCHED.has(pk.kind) || pk.landTick > world.tick || pk.id === u.fx.unfetched || !canClaim(u, pk)) return false;
  const r = tiles(BEHAVIOR.collectTiles);
  if (d2(post.x, post.y, pk.x, pk.y) > r * r) return false;
  const tile = Math.floor(pk.y / SUB_PER_TILE) * world.map.width + Math.floor(pk.x / SUB_PER_TILE);
  return pk.beaconUntil > world.tick || tileVisible(world, teamOf(world, u.owner), tile);
}

/** The nearest thing to fetch, unless another of the player's collectors is after it and no farther away. */
function findFetch(world: World, u: Unit, post: Pt): Pickup | undefined {
  let after: Map<number, number> | undefined;
  let best: Pickup | undefined;
  let bd = Infinity;
  for (const pk of world.pickups.values()) {
    const dd = d2(u.x, u.y, pk.x, pk.y);
    if (dd >= bd || !fetchable(world, u, pk, post)) continue;
    if (!after) {
      after = new Map(); // each find somebody else is after → how far that one still has to go
      for (const v of world.units.values()) {
        const f = v.owner === u.owner && v !== u && world.pickups.get(v.fx.fetch);
        if (f) after.set(f.id, d2(v.x, v.y, f.x, f.y));
      }
    }
    if ((after.get(pk.id) ?? Infinity) <= dd) continue;
    best = pk;
    bd = dd;
  }
  return best;
}

/** A collector's errands around its post. Returns true while it is on one (it shoots on the way like on any move). */
function fetchTick(world: World, u: Unit, post: Pt): boolean {
  const was = u.fx.fetch as number | undefined;
  let pk = was ? world.pickups.get(was) : undefined;
  if (!fetchable(world, u, pk, post)) pk = undefined;
  // On its way it looks again: something may have dropped nearer to it, or somebody else be nearer to this one.
  if ((!pk || isMoving(u)) && due(world, u, BEHAVIOR.acquireTicks)) pk = findFetch(world, u, post);
  if (pk?.id !== was) {
    if (isMoving(u)) stopMoving(world, u);
    delete u.fx.approach;
    delete u.fx.returning;
    if (pk) u.fx.fetch = pk.id;
    else delete u.fx.fetch;
  }
  if (!pk) return false;
  const r = approach(world, u, pk.x, pk.y, d2(u.x, u.y, pk.x, pk.y), tiles(CACHES.claimRange), pk.id);
  if (r === 'moving' || (r === 'there' && !claimStep(world, u, pk))) {
    fireOnTheMove(world, u);
    return true;
  }
  if (r === 'failed') u.fx.unfetched = pk.id;
  else if (u.stance === 'aggressive') setAnchor(u, u.x, u.y); // from one find to the next
  return false;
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
  /** Where the unit was when it was told to. */
  from: Pt;
}

/** What a player may aim an ability at: what it is for, as far as their team sees or remembers it. */
function abilityAllowed(world: World, pid: number, a: AbilityDef, t: Entity | undefined): t is Entity {
  return !!t && abilitySuits(world, pid, a, t) && known(world, pid, t);
}

/** Walk into range of a targeted ability, then cast it. Returns true while it owns the unit this tick. */
function pendingCastTick(world: World, u: Unit): boolean {
  const pc = u.fx.pendingCast as PendingCast;
  const a = abilityOf(u, pc.id);
  const t = pc.target ? getEntity(world, pc.target) : undefined;
  if (!a || abilityCooldownLeft(world, u, a) > 0 || (pc.target && !abilityAllowed(world, u.owner, a, t))) {
    finishOrder(world, u);
    return true;
  }
  const r = (a.range ?? 0) * SUB_PER_TILE;
  if ((t ? dist2ToTarget(u.x, u.y, t) : d2(u.x, u.y, pc.x, pc.y)) <= r * r) {
    castAbility(world, u, a, pc.x, pc.y, pc.target, pc.from);
    finishOrder(world, u);
    return true;
  }
  if (!isMoving(u)) {
    finishOrder(world, u); // couldn't get in range
    return true;
  }
  if (t && due(world, u, BEHAVIOR.chaseRepathTicks)) {
    const at = nearSide(u, t);
    issueMove(world, u, at.x, at.y);
  }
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

/** How far a unit on its way looks for a fight. */
function lookout(world: World, u: Unit, vision: number): number {
  return Math.max(maxWeaponRangeSub(world, u), tiles(vision));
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
  if (!t && ((u.fx.resume && !u.fx.standBy) || due(world, u, BEHAVIOR.acquireTicks))) t = acquire(world, u, u.x, u.y, lookout(world, u, vision));
  if (!t) return false;
  delete u.fx.standBy;
  if (!leash) u.fx.leash = { x: u.x, y: u.y };
  return engage(world, u, t, true);
}

/** Is somebody of its side near by at something within `r` of it that it can't hit itself, shooting or on the way there? */
function othersFight(world: World, u: Unit, r: number): boolean {
  let found = false;
  forUnitsInRadius(world, u.x, u.y, tiles(BEHAVIOR.standByTiles), (v) => {
    if (found || !v.targetId || v.isCommander || teamOf(world, v.owner) !== teamOf(world, u.owner)) return;
    const t = getEntity(world, v.targetId);
    found = !!t && !canHit(u, t) && dist2ToTarget(u.x, u.y, t) <= r * r && (isMoving(v) || inRangeOf(world, v, t));
  });
  return found;
}

/**
 * On the way with others (D-BEHAV-18): a unit that has nothing to shoot at stops where it would have for a target of its
 * own as long as others fight something there that it can't hit: anti-air behind the tanks, tanks with the anti-air.
 */
function standBy(world: World, u: Unit, vision: number): boolean {
  if (due(world, u, BEHAVIOR.acquireTicks)) {
    if (othersFight(world, u, lookout(world, u, vision))) u.fx.standBy = true;
    else delete u.fx.standBy;
  }
  if (!u.fx.standBy) return false;
  if (isMoving(u)) stopMoving(world, u);
  u.fx.resume = true;
  return true;
}

/** An attack-move to where there is no way breaks through. True while that keeps the unit busy. */
function breakThrough(world: World, u: Unit, x: number, y: number): boolean {
  if (!weaponsOf(u).some((w) => w.targetsGround)) return false;
  const s = breach(world, u, 0, x, y);
  return s === null || (!!s && fight(world, u, s, true));
}

/** Plain move: shoot targets of opportunity in range without stopping. */
function fireOnTheMove(world: World, u: Unit): void {
  if (u.stance === 'hold_fire' || !weaponsOf(u).length) return;
  let t = currentTarget(world, u);
  if (t && !inRangeOf(world, u, t)) t = null;
  if (!t && due(world, u, BEHAVIOR.acquireTicks)) t = acquire(world, u, u.x, u.y, maxWeaponRangeSub(world, u), (e) => inRangeOf(world, u, e));
  u.targetId = t ? t.id : 0;
}

/** Does it go along with an attack on `t` that it can't hit: what shoots at aircraft only, and whoever mends? */
function goesAlong(u: Unit, t: Entity): boolean {
  const d = unitDef(u.def);
  return !isAirborne(t) && (d.weapons.length > 0 || !!d.mends);
}

/** The nearest of its owner's who attack `t` by order, or are going to, and can hit it. */
function attackerOf(world: World, u: Unit, t: Entity): Unit | undefined {
  const meant = (o: Order | null) => o?.k === 'attack' && o.target === t.id;
  let best: Unit | undefined;
  let bd = Infinity;
  for (const v of world.units.values()) {
    if (v.owner !== u.owner || !canHit(v, t) || !(meant(v.order) || v.queue.some(meant))) continue;
    const dd = d2(u.x, u.y, v.x, v.y);
    if (dd >= bd) continue;
    best = v;
    bd = dd;
  }
  return best;
}

/**
 * Along with those who attack `t` (D-BEHAV-18): by the side of the nearest, shooting at whatever it can and mending what is
 * hurt. Done when they are.
 */
function goAlong(world: World, u: Unit, t: Entity): void {
  fireOnTheMove(world, u);
  if (unitDef(u.def).mends && lookAfter(world, u, u, guardRadius(u))) return;
  if (!due(world, u, BEHAVIOR.chaseRepathTicks)) return;
  const lead = attackerOf(world, u, t);
  if (lead) escort(world, u, lead);
  else finishOrder(world, u);
}

function attackTick(world: World, u: Unit, target: number, force: boolean): void {
  const t = getEntity(world, target);
  if (!t || t.hp <= 0 || (t.kind === 'unit' && world.units.get(t.id) !== t) || (t.kind === 'structure' && world.structures.get(t.id) !== t)) {
    finishOrder(world, u);
    return;
  }
  const forced = force || t.owner < 0;
  if (!canHit(u, t)) {
    if (goesAlong(u, t)) goAlong(world, u, t);
    else finishOrder(world, u);
    return;
  }
  const team = teamOf(world, u.owner);
  if (u.owner >= 0 && !teamCanSee(world, team, t)) {
    // Lost sight of it: go to where it was last seen, if it can; give up there.
    u.targetId = 0;
    const ls = (u.fx.lastSeen as Pt | undefined) ?? (t.kind === 'structure' ? { x: t.x, y: t.y } : undefined);
    if (!ls || u.deployed) {
      finishOrder(world, u);
      return;
    }
    const s = breach(world, u, t.id, ls.x, ls.y);
    if (s) fight(world, u, s, true);
    else if (s === undefined && approach(world, u, ls.x, ls.y, d2(u.x, u.y, ls.x, ls.y), SUB_PER_TILE, -t.id) !== 'moving') finishOrder(world, u);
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

/** Stay by the side of a unit, or within half the guard radius of a building. */
function escort(world: World, u: Unit, g: Entity, gr = 0): void {
  const isUnit = g.kind === 'unit';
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

function guardTick(world: World, u: Unit, target: number): void {
  const g = getEntity(world, target);
  if (!g || g.hp <= 0 || g.owner < 0 || teamOf(world, g.owner) !== teamOf(world, u.owner) || (g.kind === 'unit' && world.units.get(g.id) !== g)) {
    finishOrder(world, u);
    return;
  }
  const gr = guardRadius(u) + (g.kind === 'unit' ? 0 : Math.max(g.w, g.h) * (SUB_PER_TILE >> 1));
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
  if (unitDef(u.def).mends && lookAfter(world, u, g, gr)) {
    u.fx.resume = true;
    return;
  }
  escort(world, u, g, gr);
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
        if (advanceEngage(world, u, d.vision) || breakThrough(world, u, o.x, o.y)) return;
        if (d.mends && lookAfter(world, u, u, guardRadius(u))) {
          u.fx.resume = true;
          return;
        }
        if (standBy(world, u, d.vision)) return;
      } else if (!o.force) fireOnTheMove(world, u);
      else u.targetId = 0;
      if (resumeMove(world, u, o.x, o.y, o.cap ?? 0)) return;
      if (!isMoving(u)) finishOrder(world, u);
      return;
    }
    case 'patrol': {
      if (advanceEngage(world, u, d.vision) || standBy(world, u, d.vision)) return;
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
    if (u.fx.deploying) deployTick(world, u);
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
  const units = army(world, pid, cmd.units).filter((u) => !staysPut(u));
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

/** Visible now, or a structure the team remembers (attacking a fogged ghost, C&C style). */
function known(world: World, pid: number, t: Entity): boolean {
  const team = teamOf(world, pid);
  return teamCanSee(world, team, t) || (t.kind === 'structure' && !!world.vision[team]?.ghosts.has(t.id));
}

function attackAllowed(world: World, pid: number, t: Entity | undefined, force: boolean): t is Entity {
  if (!t || t.hp <= 0) return false;
  if (!force && t.owner >= 0 && !areEnemies(world, pid, t.owner)) return false;
  return known(world, pid, t);
}

defineCommand('attack', (world, pid, cmd) => {
  const t = getEntity(world, cmd.target);
  const force = !!cmd.force || (!!t && t.owner < 0);
  if (!attackAllowed(world, pid, t, force)) return;
  const units = army(world, pid, cmd.units);
  if (!units.some((u) => canHit(u, t))) return;
  for (const u of units) {
    if (!canHit(u, t) && !goesAlong(u, t)) continue;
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
    // Whatever it went for by itself (a chase, the way back, a find): it stops, and this is its post now.
    if (!u.order && (cmd.stance === 'hold' || cmd.stance === 'hold_fire')) clearOrders(world, u);
    if (cmd.stance === 'hold_fire' && !u.fx.forceTarget) u.targetId = 0;
  }
});

defineCommand('guard', (world, pid, cmd) => {
  const g = getEntity(world, cmd.target);
  if (!g || g.hp <= 0 || g.owner < 0 || teamOf(world, g.owner) !== teamOf(world, pid)) return;
  for (const u of army(world, pid, cmd.units)) {
    if (u.id === g.id || staysPut(u)) continue;
    assign(world, u, { k: 'guard', target: g.id }, !!cmd.queue);
  }
});

defineCommand('patrol', (world, pid, cmd) => {
  const at = clampToMap(world, cmd.x, cmd.y);
  for (const u of army(world, pid, cmd.units).filter((v) => !staysPut(v))) {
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
  const units = army(world, pid, cmd.units);
  if (host?.kind === 'structure') {
    man(world, teamOf(world, pid), host, units);
    return;
  }
  for (const u of units) if (canBoard(world, u, host)) assign(world, u, { k: 'enter', target: host.id }, false);
});

/**
 * A group sent into a building: whoever is nearest gets in, those it has no room for man the ones in sight near by, the
 * closest first, and the others come along.
 */
function man(world: World, team: number, host: Structure, units: Unit[]): void {
  const holder = holderOf(world, host);
  if (!structureDef(host.def).garrison || (holder >= 0 && teamOf(world, holder) !== team)) return;
  const coming = new Map<number, number>();
  for (const u of world.units.values()) {
    if (u.order?.k === 'enter' && !units.includes(u)) coming.set(u.order.target, (coming.get(u.order.target) ?? 0) + 1);
  }
  const far = tiles(BEHAVIOR.postTiles);
  const posts: { s: Structure; d: number }[] = [];
  for (const s of world.structures.values()) {
    const d = structureDef(s.def).garrison ? dist2ToRect(host.x, host.y, s) : far * far;
    if (d < far * far && teamCanSee(world, team, s)) posts.push({ s, d });
  }
  posts.sort((a, b) => a.d - b.d || a.s.id - b.s.id);
  let rest = units.filter((u) => !staysPut(u));
  for (const { s } of posts) {
    const room = (structureDef(s.def).garrison ?? 0) - s.garrison.length - (coming.get(s.id) ?? 0);
    if (room <= 0) continue;
    const next = rest
      .filter((u) => canBoard(world, u, s))
      .sort((a, b) => dist2ToRect(a.x, a.y, s) - dist2ToRect(b.x, b.y, s) || a.id - b.id)
      .slice(0, room);
    for (const u of next) assign(world, u, { k: 'enter', target: s.id }, false);
    rest = rest.filter((u) => !next.includes(u));
  }
  if (!rest.length) return;
  const goals = groupGoals(rest, host.x, host.y, false);
  rest.forEach((u, i) => {
    const at = clampToMap(world, goals[i].x, goals[i].y);
    const g = moveGoal(world, u, at.x, at.y);
    assign(world, u, { k: 'move', x: g.x, y: g.y }, false);
  });
}

defineCommand('repair', (world, pid, cmd) => {
  const t = world.units.get(cmd.target);
  if (t) {
    // Whoever can mend it goes there and does.
    for (const u of army(world, pid, cmd.units)) {
      if (canMend(world, u, t) && (!!cmd.queue || t.hp < t.maxHp)) assign(world, u, { k: 'repair', target: t.id, x: t.x, y: t.y }, !!cmd.queue);
    }
    return;
  }
  const s = world.structures.get(cmd.target);
  if (!s) return;
  // Whole units ignore it (unless it is queued: they may be hurt by then).
  const units = army(world, pid, cmd.units).filter((u) => !staysPut(u) && mends(world, s, u) && (!!cmd.queue || u.hp < u.maxHp));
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

/** One order for the whole group: set up, unless all of them are; then pack up. */
function deployAll(world: World, units: Unit[], queue: boolean): void {
  const able = units.filter((u) => unitDef(u.def).deploy);
  const up = able.some((u) => !staysPut(u));
  for (const u of able) {
    if (staysPut(u) === up || !canAct(u)) continue;
    if (up && queue) assign(world, u, { k: 'deploy' }, true);
    else {
      clearOrders(world, u);
      deploy(world, u, up);
    }
  }
}
defineCommand('deploy', (world, pid, cmd) => deployAll(world, army(world, pid, cmd.units), !!cmd.queue));

defineCommand('ability', (world, pid, cmd) => {
  const units = army(world, pid, cmd.units).filter((u) => abilityOf(u, cmd.ability));
  if (!units.length) return;
  if (cmd.ability === 'deploy') return deployAll(world, units, false);
  const a0 = abilityOf(units[0], cmd.ability)!;
  if (a0.targeting === 'none' || a0.targeting === 'self') {
    for (const u of units) castAbility(world, u, abilityOf(u, cmd.ability)!);
    return;
  }
  if (a0.hostile && !weaponsHot(world)) return;
  // Targeted abilities smart-cast: the closest ready unit casts, walking into range first if needed. Whoever isn't on the
  // way to another spot already comes first.
  const tgt = a0.targeting !== 'point' ? getEntity(world, cmd.target ?? 0) : undefined;
  if (a0.targeting !== 'point' && !abilityAllowed(world, pid, a0, tgt)) {
    vox(world, pid, 'Invalid target.', 2);
    return;
  }
  const pt = clampToMap(world, cmd.x ?? 0, cmd.y ?? 0);
  let caster: Unit | null = null;
  let best = Infinity;
  for (const u of units) {
    if (abilityCooldownLeft(world, u, abilityOf(u, cmd.ability)!) > 0 || !canAct(u)) continue;
    const dd = tgt ? dist2ToTarget(u.x, u.y, tgt) : d2(u.x, u.y, pt.x, pt.y);
    const busy = !!u.fx.pendingCast;
    if (!caster || (busy === !!caster.fx.pendingCast ? dd < best : !busy)) {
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
  const to = tgt ? nearSide(caster, tgt) : pt;
  const g = moveGoal(world, caster, to.x, to.y);
  assign(world, caster, { k: 'move', x: g.x, y: g.y, force: true }, false);
  caster.fx.pendingCast = { id: a.id, x: pt.x, y: pt.y, target: tgt ? tgt.id : 0, from: { x: caster.x, y: caster.y } } satisfies PendingCast;
});

defineCommand('claim', (world, pid, cmd) => {
  const pk = world.pickups.get(cmd.target);
  if (!pk) return;
  for (const u of army(world, pid, cmd.units)) {
    if (!canClaim(u, pk)) continue;
    assign(world, u, { k: 'claim', target: pk.id }, false);
  }
});
