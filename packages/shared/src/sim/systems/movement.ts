import type { World } from '../types';

/**
 * System 6 (§21.3): movement & collision. Follow paths with terrain speed multipliers (§12.6), local
 * steering (separation), infantry sub-cell slots (5 per tile), vehicles reserve next tile, stuck detection
 * → repath, air units soft-separate and ignore terrain, crush (§11.1), Grace Veil push-out (§5.1).
 */
export function movement(_world: World): void {
  // TODO(implement)
}
