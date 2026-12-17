// Pickups: wrecks (§8.9), loot piles (§7.3) and their collection. OWNER: deaths track.
// Used by deaths (spawning), economy (Salvagers), commander (hover-to-collect, §8.9 "commanders hover 2 s").
// STUB: signatures fixed; the deaths track implements the bodies.
import type { MaterialId } from '../data/types';
import type { Pickup, World } from './types';

/** Spawn a wreck holding materials (milli) at (x, y) for `ticks`. Returns the pickup (or null if empty). */
export function spawnWreck(_world: World, _x: number, _y: number, _mats: Partial<Record<MaterialId, number>>, _ticks: number, _from: number): Pickup | null {
  return null;
}

/** Spawn a loot pile (commander cargo, §7.3) with cash (milli) and materials (milli). */
export function spawnLoot(_world: World, _x: number, _y: number, _cash: number, _mats: Partial<Record<MaterialId, number>>, _from: number): Pickup | null {
  return null;
}

/** Give a pickup's contents to player `pid` (Bank, clamped to storage; cash as 'salvage') and remove it. */
export function grantPickup(_world: World, _pk: Pickup, _pid: number): void {}

/** Expire old pickups and run Salvagers (wrecks within 6 tiles → scrap). Called from deaths() each tick. */
export function pickupsTick(_world: World): void {}
