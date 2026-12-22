// Veterancy (§11.5). Used by combat (damage/range bonus), targeting (range) and deaths (XP awards).
// XP is the cash value (milli) of what a unit helps kill, split by damage share over the victim's last 10 s.
// Ranks need 1× / 2× / 4× the unit's own value (Veteran / Elite / Heroic).
import { COMBAT, MATERIAL_VALUE } from '../data/constants';
import { unitDef } from '../data/registry';
import type { Cost, MaterialId } from '../data/types';
import { MILLI, secToTicks } from '../math/fixed';
import type { Unit, World } from './types';
import { emit, unitMaxHp } from './world';

/** Value of a cost in milli-$: cash + materials at base value (Guardians are materials-only, §10.3). */
export function costValueMilli(c: Cost): number {
  let v = (c.cash ?? 0) * MILLI;
  if (c.materials) {
    for (const [m, n] of Object.entries(c.materials)) v += Math.round((n ?? 0) * (MATERIAL_VALUE[m as MaterialId] ?? 0) * MILLI);
  }
  return v;
}

const unitValues = new Map<string, number>();
/** A unit def's value (milli-$), cached. */
export function unitValueMilli(defId: string): number {
  let v = unitValues.get(defId);
  if (v === undefined) {
    v = costValueMilli(unitDef(defId).cost);
    unitValues.set(defId, v);
  }
  return v;
}

/** Damage multiplier percent from rank: 100 / 110 / 120 / 130. */
export function rankDamagePct(u: Unit): number {
  return 100 + COMBAT.veterancy[u.rank].dmg;
}

/** Extra weapon range in tiles from rank (Heroic +1). */
export function rankRangeBonus(u: Unit): number {
  return COMBAT.veterancy[u.rank].range;
}

/** Max HP of a unit at its rank (+10/20/30%). */
export function rankedMaxHp(world: World, u: Unit): number {
  const base = unitMaxHp(world, u.def, u.owner);
  return Math.floor((base * (100 + COMBAT.veterancy[u.rank].hp)) / 100);
}

/** Award XP to `u` (milli-$) and promote it; promotion raises max HP and heals the difference. */
export function awardXp(world: World, u: Unit, xpMilli: number): void {
  if (xpMilli <= 0 || u.hp <= 0 || u.rank >= 3) return;
  const own = unitValueMilli(u.def);
  if (own <= 0) return; // commanders, neutrals and free summons don't rank up
  u.xp += xpMilli;
  let promoted = false;
  while (u.rank < 3 && u.xp >= own * COMBAT.veterancy[u.rank + 1].xpMult) {
    u.rank = (u.rank + 1) as Unit['rank'];
    promoted = true;
  }
  if (!promoted) return;
  const max = rankedMaxHp(world, u);
  u.hp = Math.min(max, u.hp + Math.max(0, max - u.maxHp));
  u.maxHp = max;
  emit(world, { t: 'fx', id: 'promote', x: u.x, y: u.y, owner: u.owner, r: u.rank });
}

/** Neither hit nor firing for a few seconds (§11.5). */
export function outOfCombat(world: World, u: Unit): boolean {
  const quiet = secToTicks(COMBAT.outOfCombatSec);
  return world.tick - u.lastDamagedTick >= quiet && world.tick - u.lastFiredTick >= quiet;
}

/** Out-of-combat self-repair for Elite (1%/s) and Heroic (2%/s) units. Called once per tick by deaths. */
export function veterancySelfRepair(world: World): void {
  for (const u of world.units.values()) {
    if (u.rank < 2 || u.hp <= 0 || u.hp >= u.maxHp) continue;
    if (!outOfCombat(world, u)) continue;
    // regen %/s of max HP, exact over time via a milli-HP accumulator.
    const acc = (u.fx.vetAcc ?? 0) + Math.floor((u.maxHp * COMBAT.veterancy[u.rank].regen * MILLI) / 100 / 20);
    const add = Math.floor(acc / MILLI);
    u.fx.vetAcc = acc - add * MILLI;
    if (add > 0) u.hp = Math.min(u.maxHp, u.hp + add);
  }
}
