// Registry rules (D-016): every faction's buildable lists only name defs that exist.
import { describe, expect, it } from 'vitest';
import '../../index';
import { FACTION_IDS } from '../factions';
import { hasStructureDef, hasUnitDef, rosterFor, structureRole, structuresFor, unitRole } from '../registry';

describe('faction registry', () => {
  it.each(FACTION_IDS)('%s: every buildable structure and producible unit has a def', (f) => {
    for (const id of structuresFor(f)) expect(hasStructureDef(id), id).toBe(true);
    for (const id of rosterFor(f)) expect(hasUnitDef(id), id).toBe(true);
  });

  it.each(FACTION_IDS)('%s: the common roles stay buildable when a reskin is not written yet', (f) => {
    const roles = new Set(structuresFor(f).map(structureRole));
    for (const r of ['barracks', 'war_factory', 'refinery', 'exchange', 'power_node', 'wind_turbine']) expect(roles.has(r), r).toBe(true);
    const units = new Set(rosterFor(f).map(unitRole));
    for (const r of ['harvester', 'constructor_drone', 'engineer']) expect(units.has(r), r).toBe(true);
  });
});
