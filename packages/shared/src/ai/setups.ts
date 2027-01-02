// Units that set themselves up (§11.6): a Rampart Walker as a wall, a Bastion Colossus as a fortress, a Tesla Tank as a coil.
// That way they last about twice as long or shoot half as far again, but they can't go anywhere. So a bot does it where there is something worth it in their reach, not
// on the way to somewhere, and has them pack up as soon as there is nothing left to shoot at.
import { AI } from '../data/ai';
import { structureDef, unitDef } from '../data/registry';
import { dist2, TICK_RATE } from '../math/fixed';
import { staysPut } from '../sim/deploy';
import { weaponRangeSub } from '../sim/targeting';
import type { Player, Unit, World } from '../sim/types';
import { inReach, setUpReach, type Sight, strength, turretWorth } from './army';

/** What the bot knows of its enemies: the fighters in sight, their buildings, and the one of those the army shoots at (0 = none). */
export interface Around {
  fighters: readonly Sight[];
  structs: readonly { id: number; def: string; x: number; y: number }[];
  target: number;
}

/** Can it shoot at another unit from where it stands, set up if need be: with the reach it has then, and the guns that only come out then? */
export function reaches(world: World, u: Unit, f: Sight): boolean {
  const { weapons, deploy } = unitDef(u.def);
  const air = unitDef(f.def).move === 'air';
  const d2 = dist2(u.x, u.y, f.x, f.y);
  return [...weapons, ...(deploy?.guns ? [deploy.guns.weapon] : [])].some((w) => (air ? w.targetsAir : w.targetsGround) && d2 <= (weaponRangeSub(world, u, w) + setUpReach(u, w)) ** 2);
}

/**
 * Who should set up now, and who should pack up again. `busy` (unit → the tick it last had something to do there) is kept
 * by the bot from one time to the next.
 */
export function setUps(world: World, p: Player, units: readonly Unit[], around: Around, busy: Map<number, number>): { up: number[]; down: number[] } {
  const c = AI.setUp;
  const up: number[] = [];
  const down: number[] = [];
  for (const id of [...busy.keys()]) if (!world.units.has(id)) busy.delete(id);
  for (const u of units) {
    if (!unitDef(u.def).deploy) continue;
    if (u.order?.k === 'repair' || (u.order?.k === 'move' && !u.order.attackMove)) continue; // on its way to somewhere
    const troops = around.fighters.filter((f) => reaches(world, u, f));
    const near = around.structs.filter((k) => inReach(world, u, k));
    const guns = near.reduce((v, k) => v + turretWorth(k.def), 0);
    const long = u.order?.k === 'attack' && u.order.target === around.target && near.some((k) => k.id === around.target && structureDef(k.def).hp >= c.targetHp);
    if (staysPut(u)) {
      if (long || guns > 0 || troops.length) busy.set(u.id, world.tick);
      if (world.tick - (busy.get(u.id) ?? 0) >= c.calmSec * TICK_RATE) down.push(u.id);
    } else if (long || strength(world, p, troops) + guns >= c.min) {
      busy.set(u.id, world.tick);
      up.push(u.id);
    }
  }
  return { up, down };
}
