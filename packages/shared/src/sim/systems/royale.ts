import { cachesTick } from '../royale/caches';
import { exileTick } from '../royale/exile';
import { exposureTick } from '../royale/exposure';
import { locatorTick } from '../royale/locator';
import { medalsTick } from '../royale/medals';
import { relaunchTick } from '../royale/relaunch';
import { relicsTick } from '../royale/relics';
import { battleSmokeTick } from '../royale/smoke';
import { surgeTick } from '../royale/surge';
import '../royale/spectate'; // registers the `spectate` command
import { statsTick } from '../royale/stats';
import { voteTick } from '../royale/vote';
import { mostWantedTick } from '../royale/wanted';
import type { World } from '../types';

/**
 * System 9 (§21.3): battle royale systems (§13): Locator pulses (§6), Orbital Caches and the vote on where they land,
 * surges, Relic Sites and running relic effects, Core Relaunch, Exile Protocol and salvage of derelicts, Most Wanted, Battle Smoke, Exposure, medals
 * and the post-match stats (graphs and conquest timelapse). Runs during grace and weapons free.
 * (Superweapon charging: M4.)
 */
export function royale(world: World): void {
  locatorTick(world);
  cachesTick(world, voteTick(world));
  surgeTick(world);
  relicsTick(world);
  relaunchTick(world);
  exileTick(world);
  mostWantedTick(world);
  battleSmokeTick(world);
  exposureTick(world);
  medalsTick(world);
  statsTick(world);
}
