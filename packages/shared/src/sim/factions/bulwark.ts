// BULWARK (§15.6).
import { entityIs } from '../../data/classes';
import { secToTicks } from '../../math/fixed';
import { defineAbility } from '../abilities';
import { castWorks } from '../fieldworks';
import { applyStatus, removeStatus } from '../status';
import { defineTrait } from '../traits';

/**
 * Entrench: troops on the ground that haven't moved for a while dig in (+30% armor, +1 range: damage.ts, targeting.ts).
 * On a wall or in a Keep they do so too, in a transport they don't. The status is renewed every tick, so it goes by
 * itself with whoever is no longer Bulwark's.
 */
defineTrait('entrench', {
  tick(world, p, q) {
    const wait = secToTicks(q.sec as number);
    for (const u of world.units.values()) {
      if (u.owner !== p.id || u.hp <= 0 || !entityIs(u, 'ground_troops')) continue;
      if (world.tick - u.lastMovedTick >= wait && !world.units.has(u.inside)) applyStatus(world, u, 'entrenched', 1, 1);
      else removeStatus(u, 'entrenched');
    }
  },
});

// What a Sapper or the ship puts up in the field.
for (const id of ['field_wall', 'field_traps', 'field_mine', 'raise_rampart']) defineAbility(id, castWorks);
