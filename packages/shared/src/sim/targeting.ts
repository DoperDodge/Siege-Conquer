// Targeting API (§11.4, §11.6, §10.2). OWNER: combat track. Used by combat (unit weapons, turrets),
// behavior (auto-acquisition, chase), commander (auto-shoot) and the AI. Pure queries: no state changes.
//
// Contract (M1c/M1d):
// - `u.targetId` is a unit's current weapon target. Behavior sets it for ordinary units, commander.ts for
//   the commander, combat for turrets (`s.targetId`). Combat only FIRES; it never moves units.
// - `u.fx.groundTarget = { x, y }` (sub-units) is a force-fire point (attack_ground order / commander manual
//   fire); combat fires at it when `u.targetId === 0`.
// - A target is valid when it exists, hp > 0, is damageable, is an enemy of the attacker's owner (or `force`),
//   PvP is allowed (grace), and the attacker's team can see it (canSee / teamCanSee).
// STUB: signatures fixed; the combat track implements the bodies.
import type { WeaponDef } from '../data/types';
import type { Entity, Structure, Unit, World } from './types';

export type TargetPriority = 'nearest' | 'strongest' | 'weakest' | 'infantry' | 'vehicles' | 'air';

/** Weapons of a unit (data) or a turret structure (its `turret` weapon), empty if unarmed. */
export function weaponsOf(_e: Entity): WeaponDef[] {
  return [];
}

/** The unit's main weapon (first in data), if any. */
export function primaryWeapon(_e: Entity): WeaponDef | undefined {
  return undefined;
}

/** Can this weapon damage this target at all (air/ground flags, damage matrix ≠ 0, burrowed, inside)? */
export function weaponCanHit(_w: WeaponDef, _target: Entity): boolean {
  return false;
}

/** Is `target` a legal target for `attackerOwner` right now (alive, damageable, enemy or forced, PvP allowed, visible)? */
export function isValidTarget(_world: World, _attackerOwner: number, _target: Entity, _force?: boolean): boolean {
  return false;
}

/** Effective max range of a weapon for this attacker in sub-units (veterancy +1, entrench, high ground, garrison). */
export function weaponRangeSub(_world: World, _attacker: Entity, _w: WeaponDef): number {
  return 0;
}

/** Distance (sub-units) from the attacker's center to the target (closest footprint point for structures). */
export function distToTarget(_attacker: Entity, _target: Entity): number {
  return 0;
}

/** Is the target within [minRange, range] of this weapon? */
export function inWeaponRange(_world: World, _attacker: Entity, _w: WeaponDef, _target: Entity): boolean {
  return false;
}

/** Best weapon of the attacker for this target (in range or not), or undefined if none can hit it. */
export function weaponFor(_attacker: Entity, _target: Entity): WeaponDef | undefined {
  return undefined;
}

/**
 * Find the best valid enemy target within `radiusSub` of (x, y) that at least one of the attacker's weapons can
 * hit, by priority (ties → nearest, then lowest id). Units and structures; structures rank below armed units.
 */
export function findTarget(_world: World, _attacker: Unit | Structure, _x: number, _y: number, _radiusSub: number, _priority: TargetPriority = 'nearest'): Entity | null {
  return null;
}
