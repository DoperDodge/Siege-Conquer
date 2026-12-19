// Core Relaunch (§13.8): from 10:00, $2,500 + 150 steel and a 20 s prep (the Core stays put and vulnerable,
// production halts, thrusters glow), then the Core lifts off and lands 10 s later on an explored, landable spot
// at least 30 tiles from every enemy Core, dealing 500 damage to anything under it. Cooldown 10:00 from the
// landing. Starfall's first Relaunch is free; the Iron Caravan can't Relaunch. Emergency Thrusters (relic) is a
// free Relaunch with a 5 s prep that ignores the clock and the cooldown (D-BR-16).
//
// While airborne the Core is `packed` (no footprint, can't be hit) with fx.flying: nobody else can see it and it
// gives no vision. The Build Area keeps its old center until touchdown; then Core Towers that no longer chain to
// the new position become Severed (§9.1).
import { CORE_SIZE, RELAUNCH, RELIC_EFFECTS } from '../../data/constants';
import { TERRAIN } from '../../data/terrain';
import { MILLI, SUB_PER_TILE, secToTicks } from '../../math/fixed';
import { moveClassOf, nearestPassable } from '../nav';
import { damageEntity } from '../damage';
import { forUnitsInRadius } from '../spatial';
import { defineCommand } from '../systems/apply';
import { isLandable } from '../systems/matchflow';
import type { Player, Structure, World } from '../types';
import { tileExplored } from '../visibility';
import { areEnemies, coreOf, emit, markStructuresChanged, matchSec, occupy, removeStructure, setStructureState, vox } from '../world';

const SUB = SUB_PER_TILE;

export interface RelaunchOpts {
  /** No cost, no clock or cooldown check (Emergency Thrusters). */
  emergency?: boolean;
}

/** Relaunch costs nothing: Emergency Thrusters, or Starfall's first one (§13.8). */
function isFree(p: Player, o: RelaunchOpts): boolean {
  return !!o.emergency || (p.faction === 'starfall' && !p.fx.relaunched);
}

/** Why the player can't start a Relaunch right now, or null. */
export function relaunchBlocked(world: World, p: Player, o: RelaunchOpts = {}): string | null {
  if (!p.alive || p.exile) return 'No Core';
  if (world.phase !== 'live') return 'Weapons free first';
  const core = coreOf(world, p.id);
  if (!core || core.state !== 'active' || core.hp <= 0) return 'No Core';
  if (p.relaunch) return 'Already relaunching';
  if (p.faction === 'iron_caravan') return 'The Caravan drives';
  if (!o.emergency) {
    if (matchSec(world) < RELAUNCH.availableSec) return 'Available from 10:00';
    if (world.tick < p.relaunchReadyTick) return 'Cooling down';
    if (!isFree(p, o)) {
      if (p.cash < RELAUNCH.cost.cash * MILLI) return 'Insufficient funds';
      if (p.materials.steel < RELAUNCH.cost.materials.steel * MILLI) return 'Insufficient materials';
    }
  }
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
  const free = isFree(p, o);
  if (!free) {
    p.cash -= RELAUNCH.cost.cash * MILLI;
    p.materials.steel -= RELAUNCH.cost.materials.steel * MILLI;
  }
  const prepSec = o.emergency ? RELIC_EFFECTS.emergencyThrusters.prepSec : RELAUNCH.prepSec;
  p.relaunch = { stage: 'prep', untilTick: world.tick + secToTicks(prepSec), tx, ty, free };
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
  p.relaunch!.untilTick = world.tick + secToTicks(RELAUNCH.flightSec);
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

/** Touchdown: plans under the footprint are scrapped, everything standing there takes 500 and is shoved out. */
function touchdown(world: World, p: Player, core: Structure): void {
  const r = p.relaunch!;
  const W = world.map.width;
  // The chosen spot may have been built on or come within 30 tiles of an enemy since: land next to it instead.
  let spot: [number, number] | null = relaunchSpotOk(world, p, r.tx, r.ty) ? [r.tx, r.ty] : nearestSpot(world, p, r.tx, r.ty);
  if (!spot) spot = [core.tx, core.ty];
  const [tx, ty] = spot;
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
  markStructuresChanged(world, p.id);
  p.relaunch = null;
  p.fx.relaunched = 1;
  p.relaunchReadyTick = world.tick + secToTicks(RELAUNCH.cooldownSec);
  emit(world, { t: 'fx', id: 'core_land', x: core.x, y: core.y, owner: p.id, r: core.w });
  emit(world, { t: 'sound', id: 'core_land', x: core.x, y: core.y, big: true });
  vox(world, p.id, 'Core landed.');
}

/** Per tick: prep → lift-off → touchdown. A Core destroyed during the prep cancels it. */
export function relaunchTick(world: World): void {
  for (const p of world.players) {
    const r = p.relaunch;
    if (!r) continue;
    const core = coreOf(world, p.id);
    if (!p.alive || !core || core.hp <= 0) {
      p.relaunch = null;
      continue;
    }
    if (world.tick < r.untilTick) continue;
    if (r.stage === 'prep') liftOff(world, p, core);
    else touchdown(world, p, core);
  }
}

// RELAUNCH {x, y}: start (or, while one is under way, retarget) a Relaunch to the Core centered on (x, y).
defineCommand('relaunch', (world, pid, cmd) => {
  const p = world.players[pid];
  if (p.relaunch) {
    const [tx, ty] = topLeft(cmd.x, cmd.y);
    if (relaunchSpotOk(world, p, tx, ty)) {
      p.relaunch.tx = tx;
      p.relaunch.ty = ty;
    }
    return;
  }
  if (!startRelaunch(world, p, cmd.x, cmd.y)) vox(world, pid, 'Unable to relaunch.', 2);
});
