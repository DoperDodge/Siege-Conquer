// The factions' own looks (§15 "Silhouettes"), looked up by def id. What isn't here looks like the common unit or building
// of its kind (units.ts, structures.ts).
import type { Builder, FactionLooks, InfStyle, Posts, UnitModel } from '../parts';
import type { UnitDef } from '../../data/types';
import { BULWARK_LOOKS } from './bulwark';
import { PLUNDER_LOOKS } from './plunder';
import { VOLTWRIGHT_LOOKS } from './voltwrights';

const LOOKS: readonly FactionLooks[] = [PLUNDER_LOOKS, BULWARK_LOOKS, VOLTWRIGHT_LOOKS];

function find<T>(id: string, of: (l: FactionLooks) => Record<string, T> | undefined): T | undefined {
  for (const l of LOOKS) {
    const own = of(l)?.[id];
    if (own) return own;
  }
  return undefined;
}

export const factionFigure = (id: string): Partial<InfStyle> | undefined => find(id, (l) => l.figures);
export const factionModel = (id: string): ((def: UnitDef) => UnitModel) | undefined => find(id, (l) => l.models);
export const factionBuilding = (id: string): Builder | undefined => find(id, (l) => l.buildings);
/** Where the infantry in this building stands (undefined: nobody can get into it). */
export const buildingPosts = (id: string): Posts | undefined => find(id, (l) => l.posts);
