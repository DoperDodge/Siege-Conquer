// Targeting API (§11.4, §11.6, §10.2). Used by combat (unit weapons, turrets), behavior (auto-acquisition,
// chase), commander (auto-shoot) and the AI. Pure queries: no state changes.
//
// Contract (docs/M1-CONTRACT.md):
// - `u.targetId` is a unit's current weapon target. Behavior sets it for ordinary units, commander.ts for
//   the commander, combat for turrets (`s.targetId`). Combat only FIRES; it never moves units.
// - `u.fx.groundTarget = { x, y }` (sub-units) is a force-fire point (attack_ground order / commander manual
//   fire); combat fires at it when `u.targetId === 0`.
// - A target is valid when it exists, hp > 0, is damageable, is an enemy of the attacker's owner (or `force`),
//   PvP is allowed (grace), and the attacker's team can see it.
import { COMBAT } from '../data/constants';
import { DAMAGE_MATRIX } from '../data/damage';
import { structureDef, unitDef } from '../data/registry';
import type { WeaponDef } from '../data/types';
import { SUB_PER_TILE } from '../math/fixed';
import { beamCrossing, beams } from './beams';
import { armorOf, isDamageable } from './damage';
import { holderOf, postOf } from './garrison';
import { forUnitsInRadius } from './spatial';
import { hasStatus } from './status';
import { modifyStat } from './traits';
import type { Entity, Structure, Unit, World } from './types';
import { rankRangeBonus } from './veterancy';
import { teamCanSee } from './visibility';
import { areEnemies, pvpAllowed } from './world';

export type TargetPriority = 'nearest' | 'strongest' | 'weakest' | 'infantry' | 'vehicles' | 'air';

const NO_WEAPONS: WeaponDef[] = [];
const turretWeapons = new Map<string, WeaponDef[]>();

/** Weapons of a unit (data) or a turret structure (its `turret` weapon), empty if unarmed. */
export function weaponsOf(e: Entity): WeaponDef[] {
  if (e.kind === 'unit') return unitDef(e.def).weapons;
  let w = turretWeapons.get(e.def);
  if (!w) {
    const t = structureDef(e.def).turret;
    w = t ? [t] : NO_WEAPONS;
    turretWeapons.set(e.def, w);
  }
  return w;
}

/** The unit's main weapon (first in data), if any. */
export function primaryWeapon(e: Entity): WeaponDef | undefined {
  return weaponsOf(e)[0];
}

/** Is the entity an aircraft right now (air movement class, not burrowed)? */
export function isAirborne(e: Entity): boolean {
  return e.kind === 'unit' && unitDef(e.def).move === 'air' && !e.burrowed;
}

/** Can this weapon damage this target at all (air/ground flags, damage matrix ≠ 0, burrowed, inside)? */
export function weaponCanHit(w: WeaponDef, target: Entity): boolean {
  if (target.kind === 'unit') {
    if (target.inside) return false;
    if (isAirborne(target) ? !w.targetsAir : !w.targetsGround) return false;
  } else if (!w.targetsGround) return false;
  return DAMAGE_MATRIX[w.damageType][armorOf(target)] !== 0;
}

/** Does the entity still exist in the world (not a stale reference)? */
function exists(world: World, e: Entity): boolean {
  return e.kind === 'unit' ? world.units.get(e.id) === e : world.structures.get(e.id) === e;
}

/** Is `target` a legal target for `attackerOwner` right now (alive, damageable, enemy or forced, PvP allowed, visible)? */
export function isValidTarget(world: World, attackerOwner: number, target: Entity, force?: boolean): boolean {
  if (!mayAttack(world, attackerOwner, target, force)) return false;
  return attackerOwner < 0 || teamCanSee(world, world.players[attackerOwner].team, target);
}

/** The same without having it in sight. */
export function mayAttack(world: World, attackerOwner: number, target: Entity, force?: boolean): boolean {
  if (target.hp <= 0 || !isDamageable(target) || !exists(world, target)) return false;
  const owner = holderOf(world, target);
  if (!force) {
    // Auto-targeting only picks what is on a hostile player's side; empty neutral sites/derelicts need an explicit order.
    if (owner < 0 || !areEnemies(world, attackerOwner, owner)) return false;
  } else if (target.owner === attackerOwner && target.kind === 'structure' && target.state !== 'active') return false;
  return pvpAllowed(world, attackerOwner, owner);
}

/** Effective max range of a weapon for this attacker in sub-units (veterancy +1, entrench +1, garrison +1). */
export function weaponRangeSub(world: World, attacker: Entity, w: WeaponDef): number {
  let tiles = w.range;
  if (attacker.kind === 'unit') {
    tiles += rankRangeBonus(attacker);
    if (postOf(world, attacker)) tiles += 1;
    if (attacker.owner >= 0) tiles = modifyStat(world, world.players[attacker.owner], 'unit', unitDef(attacker.def), 'range', tiles);
  } else if (attacker.owner >= 0) {
    tiles = modifyStat(world, world.players[attacker.owner], 'structure', structureDef(attacker.def), 'range', tiles);
  }
  if (attacker.statuses.length && hasStatus(attacker, 'entrenched')) tiles += 1;
  return Math.round(tiles * SUB_PER_TILE);
}

/** Squared distance from (x, y) to the target (closest footprint point for structures). */
export function dist2ToTarget(x: number, y: number, target: Entity): number {
  if (target.kind === 'unit') {
    const dx = target.x - x;
    const dy = target.y - y;
    return dx * dx + dy * dy;
  }
  return dist2ToRect(x, y, target);
}

/** Squared distance from a point to a structure's footprint (0 inside). */
export function dist2ToRect(x: number, y: number, s: Structure): number {
  const minX = s.tx * SUB_PER_TILE;
  const minY = s.ty * SUB_PER_TILE;
  const maxX = (s.tx + s.w) * SUB_PER_TILE;
  const maxY = (s.ty + s.h) * SUB_PER_TILE;
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0;
  return dx * dx + dy * dy;
}

/** The building an attacker shoots from: a turret itself, or the one a garrisoned unit is in. */
function platformOf(world: World, attacker: Entity): Structure | undefined {
  return attacker.kind === 'structure' ? attacker : postOf(world, attacker);
}

/** Position an attacker shoots from (garrisoned units fire from their building). */
export function firePos(world: World, attacker: Entity): { x: number; y: number } {
  const p = platformOf(world, attacker) ?? attacker;
  return { x: p.x, y: p.y };
}

/** Squared gap between two footprints (0 if they touch). */
function gap2(a: Structure, b: Structure): number {
  const dx = Math.max(0, b.tx - a.tx - a.w, a.tx - b.tx - b.w) * SUB_PER_TILE;
  const dy = Math.max(0, b.ty - a.ty - a.h, a.ty - b.ty - b.h) * SUB_PER_TILE;
  return dx * dx + dy * dy;
}

/**
 * Squared distance between an attacker and its target, the same both ways: a building counts from the edge of its
 * footprint whether it shoots or is shot at (D-COMBAT-13).
 */
function apart2(world: World, attacker: Entity, target: Entity): number {
  const from = platformOf(world, attacker);
  if (!from) return dist2ToTarget(attacker.x, attacker.y, target);
  return target.kind === 'unit' ? dist2ToRect(target.x, target.y, from) : gap2(from, target);
}

/** How far around its center to look for targets within `radiusSub` of a building's edge (its corners included). */
export function fromEdge(s: Structure, radiusSub: number): number {
  return radiusSub + ((Math.max(s.w, s.h) * SUB_PER_TILE * 3) >> 2);
}

function tileOf(world: World, x: number, y: number): number {
  const W = world.map.width;
  const tx = Math.min(W - 1, Math.max(0, Math.floor(x / SUB_PER_TILE)));
  const ty = Math.min(world.map.height - 1, Math.max(0, Math.floor(y / SUB_PER_TILE)));
  return ty * W + tx;
}

/** High ground (§12.3): +1 range for an attacker on high ground against a target on low ground. */
export function highGroundBonusSub(world: World, ax: number, ay: number, target: Entity): number {
  const e = world.map.elevation;
  if (!e[tileOf(world, ax, ay)]) return 0;
  if (target.kind === 'unit' && isAirborne(target)) return 0;
  return e[tileOf(world, target.x, target.y)] ? 0 : COMBAT.highGroundRangeBonus * SUB_PER_TILE;
}

/** Does this shot pass over Energy Barriers (§10.1)? Shells in an arc do, and whatever flies or is aimed at the sky. */
export function overBarriers(attacker: Entity, w: WeaponDef, target: Entity | null): boolean {
  return !!w.projectile?.arc || isAirborne(attacker) || (!!target && isAirborne(target));
}

/** Does the beam of an enemy Energy Barrier keep this weapon from hitting the target from here? */
export function behindBarrier(world: World, attacker: Entity, w: WeaponDef, target: Entity): boolean {
  if (!beams(world).length || overBarriers(attacker, w, target)) return false;
  const p = firePos(world, attacker);
  return beamCrossing(world, attacker.owner, p.x, p.y, target.x, target.y) !== null;
}

/** Is the target within [minRange, range] of this weapon, with no Energy Barrier in between? */
export function inWeaponRange(world: World, attacker: Entity, w: WeaponDef, target: Entity): boolean {
  const p = firePos(world, attacker);
  const d2 = apart2(world, attacker, target);
  const r = weaponRangeSub(world, attacker, w) + highGroundBonusSub(world, p.x, p.y, target) + reachPad(attacker, w);
  if (d2 > r * r) return false;
  if (w.minRange) {
    const m = w.minRange * SUB_PER_TILE;
    if (d2 < m * m) return false;
  }
  return !behindBarrier(world, attacker, w, target);
}

/** Can one of its weapons hit `target` from where the attacker is? */
export function inRangeOf(world: World, attacker: Entity, target: Entity): boolean {
  for (const w of weaponsOf(attacker)) if (weaponCanHit(w, target) && inWeaponRange(world, attacker, w, target)) return true;
  return false;
}

/** Is a ground point within [minRange, range] of this weapon? */
export function pointInWeaponRange(world: World, attacker: Entity, w: WeaponDef, x: number, y: number): boolean {
  const from = platformOf(world, attacker);
  const dx = x - attacker.x;
  const dy = y - attacker.y;
  const d2 = from ? dist2ToRect(x, y, from) : dx * dx + dy * dy;
  const r = weaponRangeSub(world, attacker, w) + reachPad(attacker, w);
  if (d2 > r * r) return false;
  if (w.minRange) {
    const m = w.minRange * SUB_PER_TILE;
    if (d2 < m * m) return false;
  }
  return true;
}

/** Melee weapons reach from the unit's edge: half a tile of padding (D-COMBAT-2). */
function reachPad(attacker: Entity, w: WeaponDef): number {
  return w.melee && attacker.kind === 'unit' ? SUB_PER_TILE >> 1 : 0;
}

/** Best weapon of the attacker for this target (in range or not), or undefined if none can hit it. */
export function weaponFor(attacker: Entity, target: Entity): WeaponDef | undefined {
  for (const w of weaponsOf(attacker)) if (weaponCanHit(w, target)) return w;
  return undefined;
}

/** Longest weapon range of an entity against any target, in sub-units (0 if unarmed). */
export function maxWeaponRangeSub(world: World, attacker: Entity): number {
  let r = 0;
  for (const w of weaponsOf(attacker)) r = Math.max(r, weaponRangeSub(world, attacker, w) + reachPad(attacker, w));
  return r;
}

// ------------------------------------------------------------------------------------------ acquisition
/** Base rank: armed units 0, unarmed units 1, turrets/defenses and manned buildings 2, other structures 3 (lower = preferred). */
function baseRank(e: Entity): number {
  if (e.kind === 'unit') return unitDef(e.def).weapons.length ? 0 : 1;
  const d = structureDef(e.def);
  return d.turret || e.garrison.length || d.flags?.includes('pointDefense') ? 2 : 3;
}

function prefers(priority: TargetPriority, e: Entity): boolean {
  if (e.kind !== 'unit') return false;
  const armor = unitDef(e.def).armor;
  if (priority === 'infantry') return armor === 'infantry';
  if (priority === 'vehicles') return armor === 'light' || armor === 'heavy';
  if (priority === 'air') return isAirborne(e);
  return false;
}

/** Things auto-acquisition never picks (they need an explicit attack order): walls, unless somebody stands on them. */
function autoIgnored(s: Structure): boolean {
  return !s.garrison.length && !!structureDef(s.def).flags?.includes('wall');
}

/**
 * Find the best valid enemy target within `radiusSub` of (x, y) that at least one of the attacker's weapons can
 * hit, by priority (ties → nearest, then lowest id). Units and structures; structures rank below armed units.
 * `filter` (optional) rejects candidates, e.g. targets inside a weapon's minimum range.
 */
export function findTarget(world: World, attacker: Unit | Structure, x: number, y: number, radiusSub: number, priority: TargetPriority = 'nearest', filter?: (e: Entity) => boolean): Entity | null {
  const weapons = weaponsOf(attacker);
  if (!weapons.length || radiusSub <= 0) return null;
  let air = false;
  let ground = false;
  for (const w of weapons) {
    if (w.targetsAir) air = true;
    if (w.targetsGround) ground = true;
  }
  const owner = attacker.owner;
  const r2 = radiusSub * radiusSub;
  let best: Entity | null = null;
  let bRank = 0;
  let bMetric = 0;
  let bD2 = 0;
  const consider = (e: Entity, d2: number) => {
    const rank = (priority === 'infantry' || priority === 'vehicles' || priority === 'air') && !prefers(priority, e) ? 10 + baseRank(e) : baseRank(e);
    const metric = priority === 'strongest' ? -e.maxHp : priority === 'weakest' ? e.hp : 0;
    if (best) {
      if (rank !== bRank) {
        if (rank > bRank) return;
      } else if (metric !== bMetric) {
        if (metric > bMetric) return;
      } else if (d2 !== bD2) {
        if (d2 > bD2) return;
      } else if (e.id > best.id) return;
    }
    if (!weaponFor(attacker, e) || !isValidTarget(world, owner, e) || (filter && !filter(e))) return;
    best = e;
    bRank = rank;
    bMetric = metric;
    bD2 = d2;
  };
  forUnitsInRadius(world, x, y, radiusSub, (u, d2) => {
    if (u.owner === owner || u.owner < 0 || u.hp <= 0 || u.inside) return;
    if (isAirborne(u) ? !air : !ground) return;
    consider(u, d2);
  });
  if (ground) {
    const W = world.map.width;
    const H = world.map.height;
    const tx0 = Math.max(0, Math.floor((x - radiusSub) / SUB_PER_TILE));
    const ty0 = Math.max(0, Math.floor((y - radiusSub) / SUB_PER_TILE));
    const tx1 = Math.min(W - 1, Math.floor((x + radiusSub) / SUB_PER_TILE));
    const ty1 = Math.min(H - 1, Math.floor((y + radiusSub) / SUB_PER_TILE));
    const occ = world.occ;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const i = ty * W + tx;
        const id = occ[i];
        // Footprints are rectangles: visit each structure once, at the top-left tile of its clipped footprint.
        if (!id || (tx > tx0 && occ[i - 1] === id) || (ty > ty0 && occ[i - W] === id)) continue;
        const s = world.structures.get(id);
        if (!s || s.owner === owner || (s.owner < 0 && !s.garrison.length) || s.hp <= 0 || autoIgnored(s)) continue;
        const d2 = dist2ToRect(x, y, s);
        if (d2 <= r2) consider(s, d2);
      }
    }
  }
  return best;
}
