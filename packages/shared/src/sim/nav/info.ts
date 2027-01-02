// Per-unit-def movement facts (pure functions of data, cached by def id): collision radius and mass
// (§11.1 occupancy: 5 infantry per tile, vehicles 1 tile, large 2×2, air soft-separates), turn rate,
// crush abilities.
import { MOVEMENT } from '../../data/constants';
import { unitDef } from '../../data/registry';
import type { MoveClass } from '../../data/types';
import { SUB_PER_TILE, tilesToSub } from '../../math/fixed';

export interface MoveInfo {
  move: MoveClass;
  air: boolean;
  infantry: boolean;
  heavy: boolean;
  /** Ground vehicle (reserves its next tile, §21.6). */
  vehicle: boolean;
  large: boolean;
  /** Collision radius (sub-units). */
  radius: number;
  mass: number;
  turn: number;
  /** Crushes enemy infantry it drives over (§11.1: tracked heavy vehicles). */
  crushes: boolean;
  /** Crushes 1×1 walls (§11.1: T3 units). */
  crushesWalls: boolean;
}

const cache = new Map<string, MoveInfo>();

export function moveInfo(defId: string): MoveInfo {
  let mi = cache.get(defId);
  if (mi) return mi;
  const d = unitDef(defId);
  const air = d.move === 'air';
  const infantry = d.armor === 'infantry';
  const large = !air && (d.archetype === 't3' || d.sprite.size >= 32);
  const radiusTiles = air ? MOVEMENT.radiusTiles.air : infantry ? MOVEMENT.radiusTiles.infantry : large ? MOVEMENT.radiusTiles.large : MOVEMENT.radiusTiles.vehicle;
  const mass = air ? MOVEMENT.mass.air : infantry ? MOVEMENT.mass.infantry : large ? MOVEMENT.mass.large : d.armor === 'heavy' ? MOVEMENT.mass.heavy : MOVEMENT.mass.light;
  const flags = d.flags ?? [];
  mi = {
    move: d.move,
    air,
    infantry,
    heavy: d.armor === 'heavy',
    vehicle: !air && !infantry,
    large,
    radius: Math.max(1, Math.min(SUB_PER_TILE, tilesToSub(radiusTiles))),
    mass,
    turn: MOVEMENT.turnRate[d.move] ?? 64,
    crushes: !air && (flags.includes('crushes') || ((d.archetype === 'main' || d.archetype === 't3') && d.move === 'tracked')),
    crushesWalls: !air && flags.includes('crushesWalls'),
  };
  cache.set(defId, mi);
  return mi;
}
