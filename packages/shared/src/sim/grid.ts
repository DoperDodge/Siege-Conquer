// Grid & power API (owned by the economy agent). §8.5, §8.7.
import type { Structure, World } from './types';

/** Satisfaction of the structure's Grid in ppm (0..1_000_000). Unpowered consumers → 0; no demand → 1e6. */
export function satisfactionOf(_world: World, _s: Structure): number {
  return 1_000_000;
}

/** Main Grid satisfaction (ppm) for a player. */
export function mainSatisfaction(_world: World, _pid: number): number {
  return 1_000_000;
}

/** Is the structure connected to its owner's Main Grid (the Grid containing the Core)? */
export function onMainGrid(_world: World, _s: Structure): boolean {
  return true;
}

/** Is a point within tether range of a powered structure of the player (Guardians, §10.3)? */
export function inPowerTether(_world: World, _pid: number, _x: number, _y: number, _rangeTiles: number): boolean {
  return true;
}
