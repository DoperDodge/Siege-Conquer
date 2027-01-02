import type { ArmorClass, DamageType } from './types';

/** Damage matrix (§11.4) as integer percentages: damage type × armor class. */
export const DAMAGE_MATRIX: Record<DamageType, Record<ArmorClass, number>> = {
  bullet: { infantry: 100, light: 60, heavy: 25, air: 50, structure: 25, wall: 15 },
  explosive: { infantry: 40, light: 100, heavy: 120, air: 60, structure: 80, wall: 60 },
  fire: { infantry: 140, light: 60, heavy: 30, air: 0, structure: 80, wall: 30 },
  electric: { infantry: 120, light: 100, heavy: 60, air: 80, structure: 50, wall: 20 },
  energy: { infantry: 60, light: 100, heavy: 110, air: 100, structure: 70, wall: 60 },
  kinetic: { infantry: 80, light: 80, heavy: 70, air: 0, structure: 120, wall: 100 },
  cryo: { infantry: 80, light: 80, heavy: 60, air: 80, structure: 40, wall: 30 },
  acid: { infantry: 100, light: 80, heavy: 60, air: 40, structure: 100, wall: 80 },
  flak: { infantry: 20, light: 20, heavy: 10, air: 150, structure: 10, wall: 0 },
};

export const DAMAGE_TYPES = Object.keys(DAMAGE_MATRIX) as DamageType[];
export const ARMOR_CLASSES: ArmorClass[] = ['infantry', 'light', 'heavy', 'air', 'structure', 'wall'];

/** Damage after the matrix (integer). Returns 0 when the multiplier is 0, otherwise ≥ 1. */
export function applyMatrix(damage: number, type: DamageType, armor: ArmorClass): number {
  const pct = DAMAGE_MATRIX[type][armor];
  if (pct === 0) return 0;
  return Math.max(1, Math.floor((damage * pct) / 100));
}
