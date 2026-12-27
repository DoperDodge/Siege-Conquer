// The classes of things a faction's traits speak of (§15): "all troops −15% HP", "walls and turrets +50% HP". Used by
// the `mods` in the trait data (data/types.ts TraitMod) and by the code of traits that are more than a number.

import { structureDef, structureRole, unitDef, unitRole } from './registry';
import type { StructureDef, UnitDef } from './types';

/** What a building of §10.2 does when it is powered, or null: walls, mines, industry... */
export type DefenseRole = 'turret' | 'shield' | 'pd' | 'mender';

export function defenseRole(d: StructureDef): DefenseRole | null {
  if (d.turret) return 'turret';
  if (d.shield) return 'shield';
  if (d.flags?.includes('pointDefense')) return 'pd';
  if (d.id === 'mender' || d.flags?.includes('mender')) return 'mender';
  return null;
}

/** §11 "the offensive army, bought with cash and produced C&C-style from factories". */
const ARMY_FACTORIES = new Set(['barracks', 'war_factory', 'airpad']);
/** What a factory makes that is no army, and units that come from elsewhere (mercenaries, summons, the map's own). */
const NOT_TROOPS = ['harvester', 'merc', 'summon', 'neutral', 'guardian', 'commander'];

/** A faction's troops: whatever its Barracks, War Factory and Airpad make, except Harvesters. */
export function isTroop(d: UnitDef): boolean {
  return ARMY_FACTORIES.has(d.producedAt) && !NOT_TROOPS.some((f) => d.flags?.includes(f));
}

/** Does it get something done at a pace that can be driven up (§15.5 Overcharge): fire, make, dig, burn, mend or build? */
function isPaced(kind: 'unit' | 'structure', def: UnitDef | StructureDef): boolean {
  if (kind === 'structure') {
    const s = def as StructureDef;
    return !!(defenseRole(s) || s.produces?.length || s.powerGen || s.extractor || s.crafter || s.repair || s.flags?.includes('massDriver') || structureRole(s.id) === 'derrick');
  }
  const u = def as UnitDef;
  const does = (flag: string) => !!u.flags?.includes(flag);
  return !does('commander') && !!(u.weapons.length || u.harvest || u.buildSpeed || u.mends || does('repairer') || does('aegis'));
}

/** What a player lives on (§15.1): Harvesters, Refineries, drills, Depots and Exchanges, by role. */
const ECONOMY = new Set(['harvester', 'refinery', 'mechanical_drill', 'pneumatic_drill', 'laser_drill', 'aether_extractor', 'depot', 'exchange']);

/**
 * Does this unit or building belong to class `cls`?
 * Units: 'units' (all), 'troops', 'ground_troops', 'infantry', 'vehicles', 'aircraft' (the last three among the troops); 'ground_units'
 * and, without the infantry, 'ground_vehicles' are whatever is on the ground, Harvesters, Guardians and the map's own too.
 * Buildings: 'structures' (all), 'walls', 'turrets' (everything of §10.2), 'generators' (not the Core), 'nodes' (whatever has links to give).
 * Both: 'economy', 'paced' (gets something done at a pace, commanders left out), 'role:<common id>' (that thing or a faction's
 * version of it), 'id:<id>'.
 */
export function inClass(kind: 'unit' | 'structure', def: UnitDef | StructureDef, cls: string): boolean {
  if (cls.startsWith('id:')) return def.id === cls.slice(3);
  const role = () => (kind === 'unit' ? unitRole(def.id) : structureRole(def.id));
  if (cls.startsWith('role:')) return role() === cls.slice(5);
  if (cls === 'economy') return ECONOMY.has(role());
  if (cls === 'paced') return isPaced(kind, def);
  if (kind === 'structure') {
    const s = def as StructureDef;
    switch (cls) {
      case 'structures':
        return true;
      case 'walls':
        return !!s.flags?.includes('wall');
      case 'turrets':
        return defenseRole(s) !== null;
      case 'generators':
        return !!s.powerGen && role() !== 'core';
      case 'nodes':
        return !!s.node;
      default:
        return false;
    }
  }
  const u = def as UnitDef;
  if (cls === 'units') return true;
  if (cls === 'ground_units') return u.move !== 'air';
  if (cls === 'ground_vehicles') return u.move !== 'air' && u.armor !== 'infantry';
  if (!isTroop(u)) return false;
  switch (cls) {
    case 'troops':
      return true;
    case 'ground_troops':
      return u.move !== 'air';
    case 'infantry':
      return u.armor === 'infantry';
    case 'vehicles':
      return u.producedAt === 'war_factory';
    case 'aircraft':
      return u.move === 'air';
    default:
      return false;
  }
}

/** The same for a unit or building on the map. */
export function entityIs(e: { kind: 'unit' | 'structure'; def: string }, cls: string): boolean {
  return e.kind === 'unit' ? inClass('unit', unitDef(e.def), cls) : inClass('structure', structureDef(e.def), cls);
}
