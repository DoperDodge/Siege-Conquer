// PLUNDER (§15.1).
import { inClass } from '../../data/classes';
import { structureDef, unitDef } from '../../data/registry';
import { MILLI } from '../../math/fixed';
import { addCash } from '../resources';
import { defineTrait } from '../traits';
import type { Entity, Player, World } from '../types';

/** Golden Hoard: more of everything that comes in (crafting is a conversion, refunds are no income: sim/traits.ts). */
defineTrait('golden_hoard', { income: (_world, _p, q, amount) => (amount * (q.incomePct as number)) / 100 });

/** Takes up to this much out of someone's cash for `thief`; it counts as income, so the hoard makes more of it. */
export function steal(world: World, thief: Player, victim: Player, milli: number): number {
  const loot = Math.min(milli, victim.cash);
  victim.cash -= loot;
  return addCash(world, thief, loot, 'theft');
}

const isA = (cls: string, e: Entity) => (e.kind === 'unit' ? inClass('unit', unitDef(e.def), cls) : inClass('structure', structureDef(e.def), cls));

/** Plunder Rights: what feeds an enemy is hit harder, and a share of the damage comes out of that player's cash. */
defineTrait('plunder_rights', {
  damage: (_world, _p, q, target, amount) => (isA(q.target as string, target) ? (amount * (q.damagePct as number)) / 100 : amount),
  dealt: (world, p, q, target, dealt) => {
    const victim = world.players[target.owner];
    if (victim && isA(q.target as string, target)) steal(world, p, victim, Math.floor((dealt * MILLI * (q.stealPct as number)) / 100));
  },
});

/** Wanted: there's a price on everything that flies their flag. */
defineTrait('wanted', { bounty: (_world, _p, q, milli) => (milli * (q.bountyPct as number)) / 100 });
