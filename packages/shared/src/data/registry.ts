// Content registry: merges common data with faction modules and answers lookups.
// Faction modules call registerFaction(...) at import time (see data/factions/all.ts).

import type { FactionDef, FactionId, StructureDef, UnitDef, MapDef, WeaponDef } from './types';
import { COMMON_STRUCTURES } from './structures';
import { COMMON_UNITS, COMMANDER_DEFS } from './units';
import { FACTIONS } from './factions';

const unitMap = new Map<string, UnitDef>();
const structureMap = new Map<string, StructureDef>();
/** Every weapon by id, made when first asked for. */
let weaponMap: Map<string, WeaponDef> | null = null;
const mapDefs = new Map<string, MapDef>();

for (const u of COMMON_UNITS) unitMap.set(u.id, u);
for (const u of COMMANDER_DEFS) unitMap.set(u.id, u);
for (const s of COMMON_STRUCTURES) structureMap.set(s.id, s);

export interface FactionContent {
  faction: FactionId;
  units?: UnitDef[];
  structures?: StructureDef[];
  /** Fields merged into FACTIONS[faction] (traits, drawbacks, roster...). */
  patch?: Partial<FactionDef>;
}

export function registerFaction(c: FactionContent): void {
  for (const u of c.units ?? []) unitMap.set(u.id, u);
  for (const s of c.structures ?? []) structureMap.set(s.id, s);
  if (c.patch) Object.assign(FACTIONS[c.faction], c.patch);
  weaponMap = null;
}

export function registerMap(def: MapDef): void {
  mapDefs.set(def.id, def);
}

export function unitDef(id: string): UnitDef {
  const d = unitMap.get(id);
  if (!d) throw new Error(`Unknown unit def: ${id}`);
  return d;
}

export function structureDef(id: string): StructureDef {
  const d = structureMap.get(id);
  if (!d) throw new Error(`Unknown structure def: ${id}`);
  return d;
}

export function hasUnitDef(id: string): boolean {
  return unitMap.has(id);
}
export function hasStructureDef(id: string): boolean {
  return structureMap.has(id);
}

export function allUnitDefs(): UnitDef[] {
  return [...unitMap.values()];
}
export function allStructureDefs(): StructureDef[] {
  return [...structureMap.values()];
}

/** The weapon of a unit or a turret by its id, if there is one. */
export function weaponById(id: string): WeaponDef | undefined {
  if (!weaponMap) {
    weaponMap = new Map();
    for (const u of unitMap.values()) for (const w of u.weapons) if (!weaponMap.has(w.id)) weaponMap.set(w.id, w);
    for (const { turret: w } of structureMap.values()) if (w && !weaponMap.has(w.id)) weaponMap.set(w.id, w);
  }
  return weaponMap.get(id);
}

export function hasMapDef(id: string): boolean {
  return mapDefs.has(id);
}
export function mapDef(id: string): MapDef {
  const d = mapDefs.get(id);
  if (!d) throw new Error(`Unknown map: ${id}`);
  return d;
}
export function allMapDefs(): MapDef[] {
  return [...mapDefs.values()];
}

export function factionDef(id: FactionId): FactionDef {
  return FACTIONS[id];
}

/** Common units every faction can build (§11.3). */
export const COMMON_ROSTER = ['engineer', 'scout_bike', 'harvester', 'skylifter', 'constructor_drone'];
/** Generic archetype roster used until a faction's own roster is registered (D-010). */
export const GENERIC_ROSTER = ['rifleman', 'rocket_trooper', 'gun_buggy', 'battle_tank', 'artillery_truck', 'strike_jet', 'gunship', 'titan_walker'];
export const GUARDIAN_ROSTER = ['spark_drone', 'warden_mech', 'repair_drone', 'lancer_sentinel', 'aegis_drone'];

/** All producible unit ids for a faction (common + faction roster or generic + guardians), with reskins applied. */
export function rosterFor(faction: FactionId): string[] {
  const f = FACTIONS[faction];
  const own = f.roster.length > 0 ? f.roster : GENERIC_ROSTER;
  // A reskin whose def isn't written yet falls back to the common unit (D-016), like factionUnitId.
  const common = COMMON_ROSTER.map((id) => factionUnitId(faction, id)).filter((id) => unitMap.has(id));
  const out = [...common, ...own, ...GUARDIAN_ROSTER];
  // Faction-specific exclusions (e.g. Deepcore: no aircraft; Bulwark: no combat aircraft) are applied by traits.
  const excluded = new Set<string>((f.drawbacks.find((d) => d.id === 'roster_exclude')?.params.ids as string | undefined)?.split(',') ?? []);
  return out.filter((id) => !excluded.has(id));
}

/** All buildable structure ids for a faction (common non-hidden + uniques, with reskins applied). */
export function structuresFor(faction: FactionId): string[] {
  const f = FACTIONS[faction];
  const replaced = new Set(Object.keys(f.reskins));
  const out: string[] = [];
  for (const s of COMMON_STRUCTURES) {
    if (s.hidden) continue;
    // A reskin whose def isn't written yet falls back to the common structure (D-016), like factionStructureId.
    if (replaced.has(s.id) && structureMap.has(f.reskins[s.id])) {
      out.push(f.reskins[s.id]);
      continue;
    }
    out.push(s.id);
  }
  for (const id of f.uniqueStructures) if (structureMap.has(id) && !out.includes(id)) out.push(id);
  const excluded = new Set<string>((f.drawbacks.find((d) => d.id === 'structure_exclude')?.params.ids as string | undefined)?.split(',') ?? []);
  return out.filter((id) => !excluded.has(id));
}

/** Resolve a common structure id to the faction's reskin (e.g. Plunder exchange → black_market). */
export function factionStructureId(faction: FactionId, commonId: string): string {
  const r = FACTIONS[faction].reskins[commonId];
  return r && structureMap.has(r) ? r : commonId;
}

/** Resolve a common unit id to the faction's reskin (e.g. harvester → the faction's harvester). */
export function factionUnitId(faction: FactionId, commonId: string): string {
  const r = FACTIONS[faction].reskins[commonId];
  return r && unitMap.has(r) ? r : commonId;
}

/** Which common role a (possibly reskinned) structure plays: e.g. 'spawning_pit' → 'barracks'. */
export function structureRole(id: string): string {
  const d = structureMap.get(id);
  return (d?.flags?.find((f) => f.startsWith('role:'))?.slice(5)) ?? id;
}

export function unitRole(id: string): string {
  const d = unitMap.get(id);
  return (d?.flags?.find((f) => f.startsWith('role:'))?.slice(5)) ?? id;
}
