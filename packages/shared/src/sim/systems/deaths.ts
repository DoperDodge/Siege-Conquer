import type { World } from '../types';

/**
 * System 8 (§21.3): deaths. Units/structures with hp ≤ 0 are removed; bounties (20% cost, §8.2),
 * veterancy XP split by damage share (§11.5), wrecks (§8.9), Rebuild Ghosts, commander death & loot pile,
 * Core destroyed → elimination (matchflow), kill feed events, stats.
 */
export function deaths(_world: World): void {
  // TODO(implement)
}
