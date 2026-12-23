// Registry rules (D-016): every faction's buildable lists only name defs that exist.
import { describe, expect, it } from 'vitest';
import '../../index';
import { madeUp } from '../../sim/__tests__/helpers';
import { FACTION_IDS } from '../factions';
import { factionUnitId, hasStructureDef, hasUnitDef, ownRoster, rosterFor, structureRole, structuresFor, unitRole } from '../registry';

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

  it('names the unit a faction has instead of a generic one: the same archetype of its own roster', () => {
    const own = madeUp('t_own', { roster: ['merc_rifle', 'merc_jeep', 'titan_walker'] });
    expect(['rifleman', 'gun_buggy', 'titan_walker'].map((id) => factionUnitId(own, id))).toEqual(['merc_rifle', 'merc_jeep', 'titan_walker']);
    // It has no tank: the id stays, and it can't build that.
    expect(factionUnitId(own, 'battle_tank')).toBe('battle_tank');
    expect(ownRoster(own)).not.toContain('battle_tank');
    // Not an army unit, and a faction without a roster of its own yet.
    expect(factionUnitId(own, 'engineer')).toBe('engineer');
    expect(factionUnitId('deepcore', 'rifleman')).toBe('rifleman');
  });
});
