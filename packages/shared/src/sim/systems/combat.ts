import type { World } from '../types';

/**
 * System 7 (§21.3): combat. Unit weapons & turrets fire at targets (range, min range, air/ground flags,
 * cooldowns, charge, power satisfaction × fire rate, coolant), projectiles (travel, arcs, interception by
 * Point Defense), splash, chains, pierce, status effects tick (burning, chill/frozen, slow, stun, EMP,
 * corroded...), shields. Uses sim/damage.ts for every hit.
 */
export function combat(_world: World): void {
  // TODO(implement)
}
