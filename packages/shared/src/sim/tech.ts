// Tech requirements (§9.2, §11.2): derive per-player tech flags from completed structures.
import { CORE_TIERS, SUPPLY_CAP, CORE_WATER_STORAGE, ECON } from '../data/constants';
import { structureDef, structureRole, unitDef } from '../data/registry';
import type { StructureDef, UnitDef } from '../data/types';
import { MILLI } from '../math/fixed';
import type { Player, World } from './types';

/** Recompute tech flags, supply cap and storage caps when structures changed. */
export function updateTech(world: World): void {
  if (!world.cache.techDirty && world.tick % 20 !== 0) return;
  world.cache.techDirty = false;
  for (const p of world.players) {
    const tech = new Set<string>();
    let depots = 0;
    let tanks = 0;
    for (const s of world.structures.values()) {
      if (s.owner !== p.id || s.state !== 'active') continue;
      tech.add(s.def);
      tech.add(structureRole(s.def));
      if (structureDef(s.def).storage && s.def !== 'core') depots++;
      if (structureDef(s.def).waterStorage) tanks++;
    }
    tech.add(`core_t${p.coreTier}`);
    if (p.coreTier >= 2) tech.add('core_t2');
    if (p.coreTier >= 3) tech.add('core_t3');
    if (tech.has('tech_lab')) tech.add('t2');
    if (tech.has('advanced_lab')) tech.add('t3');
    p.tech = tech;
    p.supplyCap = Math.floor((SUPPLY_CAP[p.coreTier] * world.settings.unitCapPct) / 100);
    p.storageCap = (CORE_TIERS[p.coreTier]!.storage + depots * ECON.depotStorage) * MILLI;
    p.waterCap = (CORE_WATER_STORAGE + tanks * ECON.waterTankStorage) * MILLI;
  }
}

/** Missing requirement reason (for UI tooltips), or null if all met. */
export function missingRequirement(world: World, p: Player, def: StructureDef | UnitDef, kind: 'unit' | 'structure'): string | null {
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
