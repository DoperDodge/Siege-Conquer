// Battle Smoke (§13.7): when ≥ 1,500 damage lands inside a 12×12-tile area within 8 s, everyone sees a smoke
// marker there (fuzzed ±5 tiles) for 20 s; one marker per area per 20 s. Damage samples are recorded by
// damageEntity (sim/damage.ts) and pruned here every tick group, toggle or not, so they never pile up.
//
// "Any 12×12 area" is checked on four 12-tile grids offset by half a cell (D-BR-9): any fight that fits in a 6×6
// square falls wholly inside one cell of one of them.
import { BATTLE_SMOKE } from '../../data/constants';
import { SUB_PER_TILE, secToTicks } from '../../math/fixed';
import { brExtrasEnabled } from '../settings';
import type { World } from '../types';

const SUB = SUB_PER_TILE;
const OFFSETS: [number, number][] = [
  [0, 0],
  [0.5, 0],
  [0, 0.5],
  [0.5, 0.5],
];

export function battleSmokeEnabled(world: World): boolean {
  return world.settings.battleSmoke && brExtrasEnabled(world.settings);
}

/** Drop samples older than the 8 s window (they arrive in tick order). */
function prune(world: World): void {
  const from = world.tick - secToTicks(BATTLE_SMOKE.windowSec);
  const s = world.damageSamples;
  let i = 0;
  while (i < s.length && s[i].tick <= from) i++;
  if (i > 0) s.splice(0, i);
}

interface Cell {
  sum: number;
  sx: number;
  sy: number;
}

/** Areas over the threshold right now: damage-weighted centers (sub-units). */
export function hotAreas(world: World): { x: number; y: number }[] {
  const cellSub = BATTLE_SMOKE.areaTiles * SUB;
  const cols = Math.ceil((world.map.width * SUB) / cellSub) + 1;
  const out: { x: number; y: number }[] = [];
  for (const [ox, oy] of OFFSETS) {
    const offX = Math.floor(ox * cellSub);
    const offY = Math.floor(oy * cellSub);
    const cells = new Map<number, Cell>();
    for (const d of world.damageSamples) {
      const cx = Math.floor((d.x + offX) / cellSub);
      const cy = Math.floor((d.y + offY) / cellSub);
      const key = cy * cols + cx;
      let c = cells.get(key);
      if (!c) cells.set(key, (c = { sum: 0, sx: 0, sy: 0 }));
      c.sum += d.amount;
      c.sx += d.x * d.amount;
      c.sy += d.y * d.amount;
    }
    const keys = [...cells.keys()].sort((a, b) => a - b);
    for (const k of keys) {
      const c = cells.get(k)!;
      if (c.sum >= BATTLE_SMOKE.damageThreshold) out.push({ x: Math.floor(c.sx / c.sum), y: Math.floor(c.sy / c.sum) });
    }
  }
  return out;
}

/** Expire markers, prune samples and raise new markers (checked every checkEveryTicks). */
export function battleSmokeTick(world: World): void {
  if (world.smokeMarkers.length) world.smokeMarkers = world.smokeMarkers.filter((m) => m.untilTick > world.tick);
  if (world.tick % BATTLE_SMOKE.checkEveryTicks !== 0) return;
  prune(world);
  if (!battleSmokeEnabled(world) || !world.damageSamples.length) return;
  const area = BATTLE_SMOKE.areaTiles * SUB;
  const fuzz = BATTLE_SMOKE.fuzzTiles * SUB;
  const rng = world.rng.misc;
  const maxX = world.map.width * SUB - 1;
  const maxY = world.map.height * SUB - 1;
  for (const a of hotAreas(world)) {
    // One marker per area per 20 s: skip fights within an area's width of a live marker's true center.
    let near = false;
    for (const m of world.smokeMarkers) {
      const dx = m.cx - a.x;
      const dy = m.cy - a.y;
      if (dx * dx + dy * dy < area * area) {
        near = true;
        break;
      }
    }
    if (near) continue;
    const x = Math.max(0, Math.min(maxX, a.x + rng.range(-fuzz, fuzz)));
    const y = Math.max(0, Math.min(maxY, a.y + rng.range(-fuzz, fuzz)));
    world.smokeMarkers.push({ x, y, cx: a.x, cy: a.y, untilTick: world.tick + secToTicks(BATTLE_SMOKE.markerSec) });
  }
}
