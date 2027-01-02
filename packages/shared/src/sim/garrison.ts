// Infantry in buildings (§11.9): on walls, in towers, Keeps and ruins. They look and fire out of them, and whoever is in a
// building that is nobody's decides whose side it is on.

import { structureDef } from '../data/registry';
import type { Entity, Structure, Unit, World } from './types';

/** The building a unit mans. Undefined for one that stands outside or rides in a transport. */
export function postOf(world: World, u: Unit): Structure | undefined {
  const s = u.inside ? world.structures.get(u.inside) : undefined;
  return s && structureDef(s.def).garrison ? s : undefined;
}

/** On whose side a thing is: its owner's, or that of whoever is in a building that is nobody's (−1 = nobody's). */
export function holderOf(world: World, e: Entity): number {
  if (e.owner >= 0 || e.kind === 'unit') return e.owner;
  return world.units.get(e.garrison[0])?.owner ?? -1;
}
