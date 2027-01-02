// Unit repairs (§9.2): a Repair Depot mends the hurt units around it, an Airpad up to 4 aircraft, for a quarter of a
// unit's price per full repair. Nobody is mended in the middle of a fight: a unit has to be out of combat, the same
// rule as a veteran's self-repair (§11.5). Structures do heal under fire, but a big one no faster than a War Factory.
import { BUILD, HEAL_HP_COUNTED, UNIT_REPAIR } from '../data/constants';
import { structureDef, unitDef } from '../data/registry';
import type { MaterialId } from '../data/types';
import { MILLI, SUB_PER_TILE, secToTicks } from '../math/fixed';
import { satisfactionOf } from './grid';
import { costFor, hasAll, LACK_VOX, spend } from './resources';
import { forUnitsInRadius } from './spatial';
import { canAct, workPct } from './status';
import { dist2ToRect } from './targeting';
import { modifyStat } from './traits';
import type { Entity, Structure, Unit, World } from './types';
import { outOfCombat } from './veterancy';
import { teamOf, vox } from './world';

/** The HP that percentage healing of a structure counts with. */
export function healBase(s: Structure): number {
  return Math.min(s.maxHp, HEAL_HP_COUNTED);
}

/** How fast things of this player's making mend `e`, in % of what is usual (§15.6 Fortify). */
export function repairPct(world: World, by: number, e: Entity): number {
  return modifyStat(world, world.players[by], e.kind, e.kind === 'unit' ? unitDef(e.def) : structureDef(e.def), 'repairPct', 100);
}

/** Does this structure mend units like `u` (its own team's, the right kind)? */
export function mends(world: World, s: Structure, u: Unit): boolean {
  const r = structureDef(s.def).repair;
  if (!r || s.state !== 'active' || s.derelict || s.owner < 0 || u.owner < 0 || teamOf(world, s.owner) !== teamOf(world, u.owner)) return false;
  return !r.airOnly || unitDef(u.def).move === 'air';
}

/** Is the unit close enough to be mended there? */
export function inMendRange(s: Structure, u: Unit): boolean {
  const r = (structureDef(s.def).repair?.radius ?? 0) * SUB_PER_TILE;
  return dist2ToRect(u.x, u.y, s) <= r * r;
}

/** One repair step of `pct` % of the unit's HP, paid by its owner pro rata. False when they can't pay. */
function mend(world: World, u: Unit, pct: number): boolean {
  const p = world.players[u.owner];
  const heal = Math.min(u.maxHp - u.hp, Math.max(1, Math.floor((u.maxHp * pct) / 100)));
  const full = costFor(world, p, 'unit', unitDef(u.def));
  const share = (v: number): number => Math.floor((v * heal * UNIT_REPAIR.costPct) / (u.maxHp * 100));
  const mats: Partial<Record<MaterialId, number>> = {};
  for (const [k, v] of Object.entries(full.mats)) mats[k as MaterialId] = share(v as number);
  const c = { cash: share(full.cash), mats };
  if (!hasAll(p, c)) {
    vox(world, p.id, c.cash > p.cash ? LACK_VOX.funds : LACK_VOX.materials, BUILD.brokeVoxCooldownSec);
    return false;
  }
  spend(p, c);
  u.hp += heal;
  return true;
}

/** Mend everybody around the structure once a second (slower on low power, §8.7). Called by combat every tick. */
export function mendTick(world: World, s: Structure): void {
  const r = structureDef(s.def).repair;
  if (!r || s.owner < 0 || s.derelict) return;
  const sat = satisfactionOf(world, s);
  if (sat <= 0 || !canAct(s)) return;
  if (s.cooldown > 0) s.cooldown -= Math.floor(sat / MILLI);
  if (s.cooldown > 0) return;
  const step = secToTicks(UNIT_REPAIR.everySec);
  s.cooldown += step * MILLI;
  // A circle that covers the reach around every side; inMendRange has the last word.
  const reach = (r.radius + Math.max(s.w, s.h)) * SUB_PER_TILE;
  const hurt: Unit[] = [];
  forUnitsInRadius(world, s.x, s.y, reach, (u) => {
    if (u.hp <= 0 || u.hp >= u.maxHp || u.inside || !mends(world, s, u) || !inMendRange(s, u)) return;
    // Two Depots side by side don't mend a unit twice as fast.
    if ((u.fx.mendUntil ?? 0) > world.tick || !outOfCombat(world, u)) return;
    hurt.push(u);
  });
  hurt.sort((a, b) => a.id - b.id);
  let n = 0;
  for (const u of hurt) {
    if (r.max && n >= r.max) break;
    if (!mend(world, u, (r.pctPerSec * UNIT_REPAIR.everySec * repairPct(world, s.owner, u) * workPct(s)) / 10_000)) continue;
    u.fx.mendUntil = world.tick + step;
    delete u.fx.mendBy;
    n++;
  }
}
