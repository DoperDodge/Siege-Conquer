// What buildings can do when told to (`StructureDef.ability`): data plus a handler registered by the ability's id, as
// with units (abilities.ts).
import { structureDef } from '../data/registry';
import type { AbilityDef } from '../data/types';
import { secToTicks } from '../math/fixed';
import { canAct } from './status';
import { defineCommand } from './systems/apply';
import type { Structure, World } from './types';
import { emit, weaponsHot } from './world';

/** Does it; true if there was anything to be done (its cooldown then starts). */
export type StructureAbilityHandler = (world: World, s: Structure, a: AbilityDef) => boolean;

const handlers = new Map<string, StructureAbilityHandler>();

export function defineStructureAbility(id: string, h: StructureAbilityHandler): void {
  handlers.set(id, h);
}

defineCommand('struct_ability', (world, pid, cmd) => {
  const s = world.structures.get(cmd.id);
  const a = s && structureDef(s.def).ability;
  if (!a || s.owner !== pid || s.state !== 'active' || !canAct(s)) return;
  if ((a.hostile && !weaponsHot(world)) || world.tick < (s.fx.abilityReady ?? 0)) return;
  if (!handlers.get(a.id)?.(world, s, a)) return;
  s.fx.abilityReady = world.tick + secToTicks(a.cooldownSec);
  const r = a.params.radius;
  emit(world, { t: 'fx', id: a.id, x: s.x, y: s.y, owner: pid, ...(typeof r === 'number' ? { r } : {}) });
});
