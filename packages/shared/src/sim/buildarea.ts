// Build Area & placement API (owned by the construction agent). §9.1.
import type { World } from './types';

export interface PlacementResult {
  ok: boolean;
  reason?: string;
  /** Per-footprint-tile status for the placement preview: 0 = ok (white), 1 = blocked (red), 2 = valid but not on a Grid (yellow). */
  tiles?: number[];
}

/** Is a tile inside the player's linked Build Area (and not Severed)? */
export function inBuildArea(_world: World, _pid: number, _tx: number, _ty: number): boolean {
  return true;
}

/** Validate placing a structure plan (§9.1 rules, costs not included). */
export function validatePlacement(_world: World, _pid: number, _def: string, _tx: number, _ty: number, _rot: number): PlacementResult {
  return { ok: true };
}

/** Build radius (tiles) of the player's Core right now. */
export function coreBuildRadius(_world: World, _pid: number): number {
  return 18;
}
