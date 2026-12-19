import { cachesTick } from '../royale/caches';
import { exposureTick } from '../royale/exposure';
import { locatorTick } from '../royale/locator';
import { battleSmokeTick } from '../royale/smoke';
import { statsTick } from '../royale/stats';
import { mostWantedTick } from '../royale/wanted';
import type { World } from '../types';

/**
 * System 9 (§21.3): battle royale systems (§13): Locator pulses (§6), Orbital Caches, Most Wanted, Battle Smoke,
 * Exposure and the post-match stats sampling. Runs during grace and weapons free.
 * (Relics, Exile Protocol, Core Relaunch, Relic Sites, superweapon charging: M3b / M4.)
 */
export function royale(world: World): void {
  locatorTick(world);
  cachesTick(world);
  mostWantedTick(world);
  battleSmokeTick(world);
  exposureTick(world);
  statsTick(world);
}
