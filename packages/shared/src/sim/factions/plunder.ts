// PLUNDER (§15.1).
import { entityIs } from '../../data/classes';
import { MILLI, SUB_PER_TILE, secToTicks } from '../../math/fixed';
import { abilitySuits, defineAbility } from '../abilities';
import { canDrag, drag } from '../nav/drag';
import { addCash } from '../resources';
import { forUnitsInRadius } from '../spatial';
import { applyStatus } from '../status';
import { dist2ToTarget, isValidTarget } from '../targeting';
import { defineTrait } from '../traits';
import type { Entity, Player, Unit, World } from '../types';
import { emit, getEntity, removeUnit, vox } from '../world';

/** Golden Hoard: more of everything that comes in (crafting is a conversion, refunds are no income: sim/traits.ts). */
defineTrait('golden_hoard', { income: (_world, _p, q, amount) => (amount * (q.incomePct as number)) / 100 });

/** Takes up to this much out of someone's cash for `thief`; it counts as income, so the hoard makes more of it. */
export function steal(world: World, thief: Player, victim: Player, milli: number): number {
  const loot = Math.min(milli, victim.cash);
  victim.cash -= loot;
  return addCash(world, thief, loot, 'theft');
}

/** A theft the owner learns about at once, and where. */
function rob(world: World, thief: Player, e: Entity, milli: number): void {
  steal(world, thief, world.players[e.owner], milli);
  vox(world, e.owner, 'Cash stolen.');
  emit(world, { t: 'alert', to: e.owner, kind: 'theft', x: e.x, y: e.y });
}

/** Smash & Grab (the commander's Q): some of the owner's cash, more with every tier. */
defineAbility('smash_and_grab', ({ world, caster, ability, target }) => {
  const p = world.players[caster.owner];
  rob(world, p, getEntity(world, target)!, (ability.params[`cashT${p.coreTier}`] as number) * MILLI);
  return true;
});

/** Plunder Rights: what feeds an enemy is hit harder, and a share of the damage comes out of that player's cash. */
defineTrait('plunder_rights', {
  damage: (_world, _p, q, target, amount) => (entityIs(target, q.target as string) ? (amount * (q.damagePct as number)) / 100 : amount),
  dealt: (world, p, q, target, dealt) => {
    const victim = world.players[target.owner];
    if (victim && entityIs(target, q.target as string)) steal(world, p, victim, Math.floor((dealt * MILLI * (q.stealPct as number)) / 100));
  },
});

/** Wanted: there's a price on everything that flies their flag. */
defineTrait('wanted', { bounty: (_world, _p, q, milli) => (milli * (q.bountyPct as number)) / 100 });

/** A hook on a rope, seen by everybody around. */
const hook = (world: World, by: Unit, u: Unit) => emit(world, { t: 'fx', id: 'hook', x: by.x, y: by.y, x2: u.x, y2: u.y, owner: by.owner });

/** Harpoon (Scrapjack): a vehicle comes closer and gets away slowly. The big ones and what is dug in are only slowed. */
defineAbility('harpoon', ({ world, caster, ability, target }) => {
  const q = ability.params as Record<string, number>;
  const u = world.units.get(target)!;
  hook(world, caster, u);
  applyStatus(world, u, 'slow', 1, secToTicks(q.slowSec), q.slowPct, caster.id);
  if (canDrag(u)) drag(u, caster, q.dragTiles, q.dragTilesPerSec);
  return true;
});

/** Heist (Cutthroat): gets in and away with some of the owner's cash, and isn't seen again. */
defineAbility('heist', ({ world, caster, ability, target }) => {
  const q = ability.params as Record<string, number>;
  const s = world.structures.get(target)!;
  const share = Math.floor((world.players[s.owner].cash * q.cashPct) / 100);
  rob(world, world.players[caster.owner], s, Math.min(share, q.maxCash * MILLI));
  removeUnit(world, caster);
  return true;
});

/** Grapple (Kraken): the enemies nearest to the spot come alongside, if the hooks reach them and can move them. */
defineAbility('grapple', ({ world, caster, ability, x, y }) => {
  const q = ability.params as Record<string, number>;
  const near: { u: Unit; d2: number }[] = [];
  forUnitsInRadius(world, x, y, q.radius * SUB_PER_TILE, (u, d2) => {
    if (dist2ToTarget(caster.x, caster.y, u) > (ability.range! * SUB_PER_TILE) ** 2) return;
    if (abilitySuits(world, caster.owner, ability, u) && canDrag(u) && isValidTarget(world, caster.owner, u)) near.push({ u, d2 });
  });
  near.sort((a, b) => a.d2 - b.d2 || a.u.id - b.u.id);
  for (const { u } of near.slice(0, q.targets)) {
    hook(world, caster, u);
    drag(u, caster, ability.range!, q.dragTilesPerSec, q.stopTiles);
  }
  if (!near.length) vox(world, caster.owner, 'Invalid target.', 2);
  return near.length > 0;
});
