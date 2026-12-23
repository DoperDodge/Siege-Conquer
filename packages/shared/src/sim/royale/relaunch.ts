// Core Relaunch (§13.8): from 10:00, $2,500 + 150 steel and a 20 s prep (the Core stays put and vulnerable,
// production halts, thrusters glow), then the Core lifts off and lands 10 s later on an explored, landable spot
// at least 30 tiles from every enemy Core, dealing 500 damage to anything under it. Cooldown 10:00 from the
// landing. Starfall's first Relaunch is free; the Iron Caravan can't Relaunch. Emergency Thrusters (relic) is a
// free Relaunch with a 5 s prep that ignores the clock and the cooldown (D-BR-16).
//
// While airborne the Core is `packed` (no footprint, can't be hit) with fx.flying: nobody else can see it and it
// gives no vision. The Build Area keeps its old center until touchdown; then Core Towers that no longer chain to
// the new position become Severed (§9.1), and the Core is wired to the nodes in reach of where it stands now. The
// landing spot can move until the pod starts down, 2.5 s before touchdown (the §4.4 descent); from then on whoever
// sees the spot sees it coming.
import { CORE_SIZE, POD_DESCENT_TICKS, RELAUNCH, RELIC_EFFECTS } from '../../data/constants';
import { TERRAIN } from '../../data/terrain';
import type { MaterialId } from '../../data/types';
import { SUB_PER_TILE, secToTicks } from '../../math/fixed';
import { moveClassOf, nearestPassable } from '../nav';
import { damageEntity } from '../damage';
import { forUnitsInRadius } from '../spatial';
import { type MilliCost, spend, toMilli } from '../resources';
import { defineCommand } from '../systems/apply';
import { relink } from '../systems/construction';
import { isLandable } from '../systems/matchflow';
import type { Player, Structure, World } from '../types';
import { tileExplored } from '../visibility';
import { areEnemies, coreOf, emit, markStructuresChanged, matchSec, occupy, removeStructure, setStructureState, vox } from '../world';

const SUB = SUB_PER_TILE;

export interface RelaunchOpts {
  /** No cost, no clock or cooldown check (Emergency Thrusters). */
  emergency?: boolean;
}

/** How long a stage lasts in all, in ticks: the prep (shorter with Emergency Thrusters), then the flight. */
export function relaunchStageTicks(stage: 'prep' | 'flight', emergency = false): number {
  if (stage === 'flight') return secToTicks(RELAUNCH.flightSec);
  return secToTicks(emergency ? RELIC_EFFECTS.emergencyThrusters.prepSec : RELAUNCH.prepSec);
}

/** The pod is on its way down (the last POD_DESCENT_TICKS of the flight): its landing spot can't move any more. */
export function relaunchDescending(r: { stage: 'prep' | 'flight'; untilTick: number }, tick: number): boolean {
  return r.stage === 'flight' && tick >= r.untilTick - POD_DESCENT_TICKS;
}

/** What a Relaunch takes out of the Bank: nothing with Emergency Thrusters, nor for Starfall's first one (§13.8). */
export function relaunchCost(p: Player, o: RelaunchOpts = {}): MilliCost {
  return o.emergency || (p.faction === 'starfall' && !p.fx.relaunched) ? { cash: 0, mats: {} } : toMilli(RELAUNCH.cost);
}

/** Why the rules don't let the player start a Relaunch right now, whatever is in the Bank, or null. */
export function relaunchClosed(world: World, p: Player, o: RelaunchOpts = {}): string | null {
  if (!p.alive || p.exile) return 'No Core';
  if (world.phase !== 'live') return 'Weapons free first';
  const core = coreOf(world, p.id);
  if (!core || core.state !== 'active' || core.hp <= 0) return 'No Core';
  if (p.relaunch) return 'Already relaunching';
  if (p.faction === 'iron_caravan') return 'The Caravan drives';
  if (o.emergency) return null;
  if (matchSec(world) < RELAUNCH.availableSec) return 'Available from 10:00';
  if (world.tick < p.relaunchReadyTick) return 'Cooling down';
  return null;
}

/** Why the player can't start a Relaunch right now, or null. */
export function relaunchBlocked(world: World, p: Player, o: RelaunchOpts = {}): string | null {
  const why = relaunchClosed(world, p, o);
  if (why) return why;
  const cost = relaunchCost(p, o);
  if (p.cash < cost.cash) return 'Insufficient funds';
  for (const [m, v] of Object.entries(cost.mats)) if (p.materials[m as MaterialId] < v) return 'Insufficient materials';
  return null;
}

/**
 * Can `p`'s Core land with its top-left at (tx, ty)? Every footprint tile explored by the team, landable as for
 * a drop (§4.2), and the Core's center ≥ 30 tiles from every enemy Core.
 */
export function relaunchSpotOk(world: World, p: Player, tx: number, ty: number): boolean {
  if (!isLandable(world, tx, ty)) return false;
  for (let y = ty; y < ty + CORE_SIZE; y++) for (let x = tx; x < tx + CORE_SIZE; x++) if (!tileExplored(world, p.team, y * world.map.width + x)) return false;
  const cx = (tx + CORE_SIZE / 2) * SUB;
  const cy = (ty + CORE_SIZE / 2) * SUB;
  const min = RELAUNCH.minDistFromEnemyCore * SUB;
  for (const q of world.players) {
    if (!q.alive || !areEnemies(world, p.id, q.id)) continue;
    const c = coreOf(world, q.id);
    if (!c) continue;
    const dx = c.x - cx;
    const dy = c.y - cy;
    if (dx * dx + dy * dy < min * min) return false;
  }
  return true;
}

/** Top-left tile of a Core centered on (x, y) sub-units. */
function topLeft(x: number, y: number): [number, number] {
  return [Math.floor(x / SUB) - CORE_SIZE / 2, Math.floor(y / SUB) - CORE_SIZE / 2];
}

/** Start a Relaunch toward the Core centered on (x, y) sub-units. Returns false (nothing spent) if not allowed. */
export function startRelaunch(world: World, p: Player, x: number, y: number, o: RelaunchOpts = {}): boolean {
  if (relaunchBlocked(world, p, o)) return false;
  const [tx, ty] = topLeft(x, y);
  if (!relaunchSpotOk(world, p, tx, ty)) return false;
  const core = coreOf(world, p.id)!;
  const cost = relaunchCost(p, o);
  spend(p, cost);
  p.relaunch = { stage: 'prep', untilTick: world.tick + relaunchStageTicks('prep', o.emergency), tx, ty, free: !cost.cash };
  if (o.emergency) p.relaunch.emergency = true;
  vox(world, p.id, 'Core relaunch initiated.');
  emit(world, { t: 'fx', id: 'thrusters', x: core.x, y: core.y, owner: p.id, r: core.w });
  return true;
}

function liftOff(world: World, p: Player, core: Structure): void {
  setStructureState(world, core, 'packed');
  core.fx.flying = true;
  core.targetId = 0;
  p.relaunch!.stage = 'flight';
  p.relaunch!.untilTick = world.tick + relaunchStageTicks('flight');
  emit(world, { t: 'fx', id: 'core_launch', x: core.x, y: core.y, owner: p.id, r: core.w });
  emit(world, { t: 'sound', id: 'core_launch', x: core.x, y: core.y, big: true });
  vox(world, p.id, 'Core launched.');
}

/** Nearest valid landing spot to (tx, ty), searching outward ring by ring (up to 32 tiles), else null. */
function nearestSpot(world: World, p: Player, tx: number, ty: number): [number, number] | null {
  for (let r = 0; r <= 32; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (relaunchSpotOk(world, p, tx + dx, ty + dy)) return [tx + dx, ty + dy];
      }
    }
  }
  return null;
}

/**
 * Where the Core comes down. The chosen spot may have been built on, or come within 30 tiles of an enemy Core, since
 * it was picked: then the nearest valid ground, else the spot it left.
 */
function landingSpot(world: World, p: Player, core: Structure): [number, number] {
  const r = p.relaunch!;
  if (relaunchSpotOk(world, p, r.tx, r.ty)) return [r.tx, r.ty];
  return nearestSpot(world, p, r.tx, r.ty) ?? [core.tx, core.ty];
}

/** The pod starts down: the spot is settled, and whoever sees it sees the pod coming (§4.4 landing animation). */
function descend(world: World, p: Player, core: Structure): void {
  const [tx, ty] = landingSpot(world, p, core);
  p.relaunch!.tx = tx;
  p.relaunch!.ty = ty;
  emit(world, { t: 'fx', id: 'core_fall', x: (tx + CORE_SIZE / 2) * SUB, y: (ty + CORE_SIZE / 2) * SUB, owner: p.id, r: CORE_SIZE });
}

/** Touchdown: plans under the footprint are scrapped, everything standing there takes 500 and is shoved out. */
function touchdown(world: World, p: Player, core: Structure): void {
  const W = world.map.width;
  const [tx, ty] = landingSpot(world, p, core);
  for (const s of [...world.structures.values()]) {
    if (s.state === 'plan' && s.tx < tx + CORE_SIZE && tx < s.tx + s.w && s.ty < ty + CORE_SIZE && ty < s.ty + s.h) removeStructure(world, s);
  }
  // Flatten trees and rubble in the footprint (§4.2).
  for (let y = ty; y < ty + CORE_SIZE; y++) {
    for (let x = tx; x < tx + CORE_SIZE; x++) {
      const i = y * W + x;
      if (TERRAIN[world.map.terrain[i]].clearable) {
        world.map.terrain[i] = 1; // dirt
        world.map.version++;
      }
    }
  }
  core.tx = tx;
  core.ty = ty;
  core.x = (tx + CORE_SIZE / 2) * SUB;
  core.y = (ty + CORE_SIZE / 2) * SUB;
  core.rallyX = core.x;
  core.rallyY = (ty + CORE_SIZE + 1) * SUB;
  delete core.fx.flying;
  setStructureState(world, core, 'active');
  // Ground units caught under the Core: 500 damage, then out of the footprint.
  const x0 = tx * SUB;
  const y0 = ty * SUB;
  const x1 = (tx + CORE_SIZE) * SUB;
  const y1 = (ty + CORE_SIZE) * SUB;
  const under: number[] = [];
  forUnitsInRadius(world, core.x, core.y, 3 * SUB, (u) => {
    if (u.inside || u.hp <= 0 || u.x < x0 || u.x >= x1 || u.y < y0 || u.y >= y1) return;
    if (moveClassOf(u) === 'air') return;
    under.push(u.id);
  });
  for (const id of under) {
    const u = world.units.get(id);
    if (!u) continue;
    damageEntity(world, u, RELAUNCH.impactDamage, { type: 'explosive', trueDamage: true, attackerOwner: p.id, environment: true });
    if (u.hp > 0) {
      const out = nearestPassable(world, u.x, u.y, moveClassOf(u), u.owner);
      if (out) {
        u.x = out.x;
        u.y = out.y;
      }
    }
  }
  occupy(world, core, true); // re-mark after units moved (nav dirty rect)
  relink(world, core);
  markStructuresChanged(world, p.id);
  p.relaunch = null;
  p.fx.relaunched = 1;
  p.relaunchReadyTick = world.tick + secToTicks(RELAUNCH.cooldownSec);
  emit(world, { t: 'fx', id: 'core_land', x: core.x, y: core.y, owner: p.id, r: core.w });
  emit(world, { t: 'sound', id: 'core_land', x: core.x, y: core.y, big: true });
  vox(world, p.id, 'Core landed.');
}

/** Per tick: prep → lift-off → descent → touchdown. A Core destroyed during the prep cancels it. */
export function relaunchTick(world: World): void {
  for (const p of world.players) {
    const r = p.relaunch;
    if (!r) continue;
    const core = coreOf(world, p.id);
    if (!p.alive || !core || core.hp <= 0) {
      p.relaunch = null;
      continue;
    }
    if (r.stage === 'flight' && world.tick === r.untilTick - POD_DESCENT_TICKS) descend(world, p, core);
    if (world.tick < r.untilTick) continue;
    if (r.stage === 'prep') liftOff(world, p, core);
    else touchdown(world, p, core);
  }
}

// RELAUNCH {x, y}: start (or, until its pod starts down, retarget) a Relaunch to the Core centered on (x, y).
defineCommand('relaunch', (world, pid, cmd) => {
  const p = world.players[pid];
  if (p.relaunch) {
    if (relaunchDescending(p.relaunch, world.tick)) return;
    const [tx, ty] = topLeft(cmd.x, cmd.y);
    if (relaunchSpotOk(world, p, tx, ty)) {
      p.relaunch.tx = tx;
      p.relaunch.ty = ty;
    }
    return;
  }
  if (!startRelaunch(world, p, cmd.x, cmd.y)) vox(world, pid, 'Unable to relaunch.', 2);
});
