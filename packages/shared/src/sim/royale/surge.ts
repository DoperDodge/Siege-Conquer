// Overcharge Surges (docs/IDEAS.md #1, D-BR-32): every few minutes one Derrick pays several times as much for a while.
// Everybody is told which one shortly before, so that it gets fought over. It pays its owner, whoever that is by then.
import { SURGE } from '../../data/constants';
import { structureRole } from '../../data/registry';
import { secToTicks } from '../../math/fixed';
import { brExtrasEnabled, type LobbySettings } from '../settings';
import type { Structure, World } from '../types';
import { emit, voxAll } from '../world';

/** Surges are on in this lobby (the setting, and only in modes with the battle-royale extras). */
export function surgesOn(settings: LobbySettings): boolean {
  return settings.surges && brExtrasEnabled(settings);
}

/** Does this Derrick pay more right now? */
export function surging(world: World, s: Structure): boolean {
  const g = world.surge;
  return !!g && g.site === s.id && world.tick >= g.from && world.tick < g.until;
}

/** Announce one: a Derrick at random, but never the last one again while there are others. */
function announce(world: World): void {
  const wells = [...world.structures.values()].filter((s) => structureRole(s.def) === 'derrick' && s.state === 'active');
  const others = wells.filter((s) => s.id !== world.timers.surgeLast);
  if (!wells.length) return;
  const s = world.rng.events.pick(others.length ? others : wells);
  const from = world.tick + secToTicks(SURGE.warnSec);
  world.surge = { site: s.id, from, until: from + secToTicks(SURGE.lastSec) };
  world.timers.surgeLast = s.id;
  voxAll(world, 'Power surge detected.');
  for (const p of world.players) emit(world, { t: 'alert', to: p.id, kind: 'surge', x: s.x, y: s.y });
}

export function surgeTick(world: World): void {
  if (!surgesOn(world.settings)) return;
  if (world.surge && world.tick >= world.surge.until) world.surge = null;
  const next = (world.timers.surgeNext ??= world.graceEndTick + secToTicks(SURGE.firstSec));
  if (world.tick < next) return;
  world.timers.surgeNext = next + secToTicks(SURGE.everySec);
  announce(world);
}
