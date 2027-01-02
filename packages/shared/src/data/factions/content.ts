// What each faction has of its own: units, buildings, traits (§15). One file per faction; the registry merges them
// with the common content when it is loaded, whichever way it is imported.

import type { FactionDef, FactionId, StructureDef, UnitDef } from '../types';
import { BROOD } from './brood';
import { BULWARK } from './bulwark';
import { FOG_DISCIPLES } from './fog_disciples';
import { PLUNDER } from './plunder';
import { VOLTWRIGHTS } from './voltwrights';

export interface FactionContent {
  faction: FactionId;
  units?: UnitDef[];
  structures?: StructureDef[];
  /** Fields merged into FACTIONS[faction] (traits, drawbacks, roster...). */
  patch?: Partial<FactionDef>;
}

export const FACTION_CONTENT: FactionContent[] = [PLUNDER, FOG_DISCIPLES, BROOD, BULWARK, VOLTWRIGHTS];
