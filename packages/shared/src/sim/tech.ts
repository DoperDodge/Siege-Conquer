// Tech requirements (§9.2, §11.2): derive per-player tech flags from completed structures.
import { SUPPLY_CAP } from '../data/constants';
import { structureDef, structureRole, unitDef } from '../data/registry';
import type { StructureDef, UnitDef } from '../data/types';
import { isFieldWork } from './placerules';
import type { Player, World } from './types';

/** Recompute tech flags and supply cap when structures changed (storage caps: economy, Main Grid only). */
export function updateTech(world: World): void {
  if (!world.cache.techDirty && world.tick % 20 !== 0) return;
  world.cache.techDirty = false;
  for (const p of world.players) {
    const tech = new Set<string>();
    for (const s of world.structures.values()) {
      if (s.owner !== p.id || s.state !== 'active') continue;
      tech.add(s.def);
      tech.add(structureRole(s.def));
    }
    tech.add(`core_t${p.coreTier}`);
    if (p.coreTier >= 2) tech.add('core_t2');
    if (p.coreTier >= 3) tech.add('core_t3');
    if (tech.has('tech_lab')) tech.add('t2');
    if (tech.has('advanced_lab')) tech.add('t3');
    p.tech = tech;
    p.supplyCap = Math.floor((SUPPLY_CAP[p.coreTier] * world.settings.unitCapPct) / 100);
  }
}

/** Missing requirement reason (for UI tooltips), or null if all met. */
export function missingRequirement(world: World, p: Player, def: StructureDef | UnitDef, kind: 'unit' | 'structure'): string | null {
  // Without a Core (an Exile, §13.5) there is no Build Area (§9.1) and nothing to make Constructor Drones: only field works.
  if (!p.coreId && (kind === 'unit' ? (def as UnitDef).producedAt === 'core' : !isFieldWork(def as StructureDef))) return `Requires ${prettyReq('core')}`;
  const tier = kind === 'unit' ? (def as UnitDef).tier : ((def as StructureDef).tier ?? 1);
  if (tier >= 2 && !p.tech.has('tech_lab')) return 'Requires Tech Lab';
  if (tier >= 3 && !p.tech.has('advanced_lab')) return 'Requires Advanced Lab';
  for (const r of def.requires ?? []) {
    if (!p.tech.has(r)) return `Requires ${prettyReq(r)}`;
  }
  if (kind === 'unit') {
    const u = def as UnitDef;
    const producer = { barracks: 'barracks', war_factory: 'war_factory', airpad: 'airpad', guardian_bay: 'guardian_bay', core: 'core' }[u.producedAt];
    if (producer !== 'core' && !p.tech.has(producer)) return `Requires ${prettyReq(producer)}`;
  } else {
    const s = def as StructureDef;
    if (s.minMatchTimeSec !== undefined) {
      const t = world.tick - world.touchdownTick;
      if (t < s.minMatchTimeSec * 20) {
        const m = Math.floor(s.minMatchTimeSec / 60);
        const sec = s.minMatchTimeSec % 60;
        return `Available at ${m}:${sec.toString().padStart(2, '0')}`;
      }
    }
  }
  return null;
}

function prettyReq(id: string): string {
  if (id === 'core_t2') return 'Core T2';
  if (id === 'core_t3') return 'Core T3';
  try {
    return structureDef(id).name;
  } catch {
    try {
      return unitDef(id).name;
    } catch {
      return id;
    }
  }
}
