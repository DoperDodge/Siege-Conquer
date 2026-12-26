// Exposure (§13.1, lobby toggle, off by default): at S 30:00 · M 45:00 · L 60:00 · XL 75:00 · Worldscar 90:00 every
// surviving core is revealed to everyone with an exact, permanent marker (vision/query.ts reads world.exposure).
// VOX warns 60 s ahead. Superweapon cooldowns halve from then on (superweapons read world.exposure, M4/M5).
import { EXPOSURE_SEC, EXPOSURE_WARN_SEC, EXPOSURE_WORLDSCAR_SEC } from '../../data/constants';
import type { MapDef } from '../../data/types';
import { secToTicks } from '../../math/fixed';
import type { World } from '../types';
import { emit, voxAll } from '../world';

/** Match time (s) at which Exposure hits on a map (when the lobby has it on). */
export function exposureAtSec(def: MapDef): number {
  return def.isWorldscar ? EXPOSURE_WORLDSCAR_SEC : EXPOSURE_SEC[def.sizeClass];
}

/** Match time (s) at which Exposure hits on this map. */
export function exposureSec(world: World): number {
  return exposureAtSec(world.mapDef);
}

export function exposureTick(world: World): void {
  if (!world.settings.exposure || world.exposure) return;
  const t = world.tick - world.touchdownTick;
  const at = secToTicks(exposureSec(world));
  if (t === at - secToTicks(EXPOSURE_WARN_SEC)) {
    voxAll(world, 'Exposure in sixty seconds.');
    for (const p of world.players) emit(world, { t: 'alert', to: p.id, kind: 'exposure', x: 0, y: 0 });
  }
  if (t < at) return;
  world.exposure = true;
  voxAll(world, 'Exposure. All cores revealed.');
  emit(world, { t: 'banner', to: -1, text: 'EXPOSURE', sub: 'ALL CORES REVEALED' });
  emit(world, { t: 'fx', id: 'exposure', x: 0, y: 0 });
}
