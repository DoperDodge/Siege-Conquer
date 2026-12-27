// What a bot thinks troops and turrets are worth (§24 Army), all in $: it launches by the price of its army, and stays in
// a fight or leaves it by comparing the strength of both sides around it.
import { AI } from '../data/ai';
import { applyMatrix } from '../data/damage';
import { structureDef, unitDef } from '../data/registry';
import type { ArmorClass, UnitDef, WeaponDef } from '../data/types';
import { isqrt, SUB_PER_TILE, TICK_RATE } from '../math/fixed';
import { costFor } from '../sim/resources';
import { maxWeaponRangeSub } from '../sim/targeting';
import type { Player, Unit, World } from '../sim/types';

/** What the estimates need to know of a unit: a live one, or an enemy as it was last seen. */
export type Sight = Pick<Unit, 'id' | 'def' | 'owner' | 'x' | 'y' | 'hp' | 'maxHp'>;

/** Units that fight: no commanders, builders, Harvesters or Guardians. */
export function isArmyDef(d: UnitDef): boolean {
  return d.weapons.length > 0 && !d.buildSpeed && !d.flags?.includes('harvester') && !d.flags?.includes('guardian') && !d.flags?.includes('commander');
}

/** Guardians that fight (§10.3): they never leave their base. */
export function isGuardDef(d: UnitDef): boolean {
  return d.weapons.length > 0 && !!d.flags?.includes('guardian');
}

/** Price of one unit in milli-$. */
export function costOf(world: World, p: Player, defId: string): number {
  return costFor(world, p, 'unit', unitDef(defId)).cash;
}

/** Price ($) of a group. */
export function armyValue(world: World, p: Player, units: readonly Sight[]): number {
  let v = 0;
  for (const u of units) v += costOf(world, p, u.def);
  return Math.floor(v / 1000);
}

/** What a Guardian is worth in a fight ($): it has no price in cash, so from its DPS and HP, like a turret. */
export function guardWorth(defId: string): number {
  const d = unitDef(defId);
  let dps = 0;
  for (const w of d.weapons) dps += Math.floor((w.damage * TICK_RATE) / w.cooldownTicks);
  return AI.turretWorth * isqrt(dps * d.hp);
}

/** What a group is worth in a fight ($): its price, less for damage (a unit at a quarter of its HP counts half). */
export function strength(world: World, p: Player, units: readonly Sight[]): number {
  let v = 0;
  for (const u of units) {
    const full = isGuardDef(unitDef(u.def)) ? guardWorth(u.def) * 1000 : costOf(world, p, u.def);
    v += Math.floor((full * isqrt(Math.floor((u.hp * 10000) / u.maxHp))) / 100);
  }
  return Math.floor(v / 1000);
}

/**
 * What beating a group with `pct` % of its own strength costs a group (% of itself), by Lanchester's square law: a
 * force half as strong takes 14% with it, one 80% as strong 40%.
 */
export function fightLossPct(pct: number): number {
  return pct >= 100 ? 100 : 100 - isqrt(10_000 - pct * pct);
}

/** How far (tiles) a unit reaches things on the ground. */
export function groundRange(u: Sight): number {
  let r = 0;
  for (const w of unitDef(u.def).weapons) if (w.targetsGround) r = Math.max(r, w.range);
  return r;
}

/** How far (tiles) it reaches the other one: 0 if none of its weapons can hit it. */
export function rangeOn(u: Sight, foe: Sight): number {
  const air = unitDef(foe.def).move === 'air';
  let r = 0;
  for (const w of unitDef(u.def).weapons) if (air ? w.targetsAir : w.targetsGround) r = Math.max(r, w.range);
  return r;
}

/** Does one of its own units reach a building from where it stands? (The distance counts from the building's edge.) */
export function inReach(world: World, u: Unit, k: { def: string; x: number; y: number }): boolean {
  const half = (Math.max(...structureDef(k.def).size) * SUB_PER_TILE) / 2;
  const dx = Math.max(0, Math.abs(u.x - k.x) - half);
  const dy = Math.max(0, Math.abs(u.y - k.y) - half);
  return dx * dx + dy * dy <= maxWeaponRangeSub(world, u) ** 2;
}

/** Can it shoot at the other one at all? */
export function canHit(u: Sight, foe: Sight): boolean {
  return rangeOn(u, foe) > 0;
}

/** Damage per second of a group against ground targets of an armor class, everybody in range and firing. */
export function dpsOf(units: readonly Sight[], armor: ArmorClass): number {
  let v = 0;
  for (const u of units) for (const w of unitDef(u.def).weapons) if (w.targetsGround) v += Math.floor((applyMatrix(w.damage, w.damageType, armor) * TICK_RATE) / w.cooldownTicks);
  return v;
}

/** Hits (%) of one shot on a group: splash and chains reach several at once. */
function hitsPct(w: WeaponDef): number {
  let pct = 100 + Math.floor((w.splashRadius ?? 0) * AI.splashPct);
  let jump = 100;
  for (let i = 0; i < (w.chain?.bounces ?? 0); i++) {
    jump = Math.floor((jump * (100 - w.chain!.falloffPct)) / 100);
    pct += jump;
  }
  return pct;
}

/** Damage per second of a turret against a group of ground units (or aircraft). 0 = it can't hit them. */
export function turretDps(defId: string, air = false): number {
  const w = structureDef(defId).turret;
  if (!w || !(air ? w.targetsAir : w.targetsGround)) return 0;
  return Math.floor((w.damage * TICK_RATE * hitsPct(w)) / (w.cooldownTicks * 100));
}

/**
 * The same against this very group, by armor. Whoever outranges the turret takes it down unharmed (a Spark never
 * reaches the Battle Tanks that shoot at it), unless the group has to stand `within` its reach anyway.
 */
export function turretDpsOn(defId: string, units: readonly Sight[], within = false): number {
  const w = structureDef(defId).turret;
  if (!w) return 0;
  let all = 0;
  let v = 0;
  for (const u of units) {
    const d = unitDef(u.def);
    all += u.maxHp;
    const dps = turretDps(defId, d.move === 'air');
    if (dps && (within || groundRange(u) <= w.range)) v += u.maxHp * applyMatrix(dps, w.damageType, d.armor);
  }
  return all ? Math.floor(v / all) : 0;
}

/** What a turret is worth on the same scale, from its DPS (against a group, if one is given) and HP. 0 = it can't hurt them. */
export function turretWorth(defId: string, air = false, units?: readonly Sight[]): number {
  return AI.turretWorth * isqrt((units ? turretDpsOn(defId, units) : turretDps(defId, air)) * structureDef(defId).hp);
}
