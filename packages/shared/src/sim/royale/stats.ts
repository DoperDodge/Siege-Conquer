// Post-match stats sampling (§3.3, §13.1): every 10 s each living player's [tick, cash, material value, army value]
// (milli-$) for the income and army graphs, and their map control (Build Area tiles, ‰ of the map) for the
// scoreboard and the conquest timelapse.
import { STATS } from '../../data/constants';
import { secToTicks } from '../../math/fixed';
import type { World } from '../types';
import { worths } from './wanted';

/** Build Area size in ‰ of the map's tiles. */
export function territoryPermille(world: World, pid: number): number {
  const mask = world.players[pid].buildable;
  if (!mask) return 0;
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) n++;
  return Math.floor((n * 1000) / mask.length);
}

export function statsTick(world: World): void {
  const every = secToTicks(STATS.sampleSec);
  if ((world.tick - world.touchdownTick) % every !== 0) return;
  const w = worths(world);
  for (const p of world.players) {
    if (!p.alive) continue;
    p.stats.history.push([world.tick, p.cash, w[p.id].materials, w[p.id].army]);
    p.stats.territory.push(territoryPermille(world, p.id));
  }
}
