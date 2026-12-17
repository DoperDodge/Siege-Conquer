import type { World } from '../types';

/**
 * System 3 (§21.3): economy. Grids via union-find (adjacency + node links, §8.5), power balance → satisfaction
 * (§8.7), batteries, extraction (drills/pumps/tappers/salvagers → Bank on the Main Grid, Depots/buffers when
 * isolated, flush 50/s on reconnect), crafting (§8.6), Core stipend (§8.2), Derricks, gold vein regrowth
 * (§8.3), Harvester state machines (§8.3), water (§8.5), coolant/water boost, Exchange trades (§8.8).
 * Command handlers: exchange, link (if not in construction).
 */
export function economy(_world: World): void {
  // TODO(implement)
}
