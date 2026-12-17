// Veterancy (§11.5). OWNER: deaths track. Used by combat (damage/range bonus) and deaths (XP awards).
// STUB: signatures fixed; the deaths track implements the bodies.
import type { Unit, World } from './types';

/** Damage multiplier percent from rank: 100 / 110 / 120 / 130. */
export function rankDamagePct(_u: Unit): number {
  return 100;
}

/** Extra weapon range in tiles from rank (Heroic +1). */
export function rankRangeBonus(_u: Unit): number {
  return 0;
}

/** Award XP to `u` (cash-value units, milli) and promote it (HP bonus applied on promotion). */
export function awardXp(_world: World, _u: Unit, _xpMilli: number): void {}

/** Out-of-combat self-repair for Elite / Heroic units (called once per tick by deaths). */
export function veterancySelfRepair(_world: World): void {}
