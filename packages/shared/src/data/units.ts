// Common units (§11.3), Guardians (§10.3), archetype baselines (§11.2) and the commander (§7).
// Faction rosters live in data/factions/*.ts and are merged by the registry.

import type { AbilityDef, UnitDef } from './types';
import { weapon } from './weapons';
import { COMMANDER, COMMANDER_TIERS } from './constants';

/** A flare up to `range` tiles away. */
const flare = (hotkeySlot: 'E' | 'Z', cooldownSec: number, range: number, radius: number, durationSec: number): AbilityDef => ({
  id: 'flare', hotkeySlot, cooldownSec, targeting: 'point', range, params: { radius, durationSec },
  name: 'Flare', desc: `Lights up radius ${radius} for ${durationSec} s, and whoever hides there.`, brief: 'Reveals radius {radius} for {durationSec}s',
});

/** A unit with the usual sprite for its kind, common to all unless it says whose it is. */
export const U = (d: Omit<UnitDef, 'faction' | 'sprite' | 'abilities'> & Partial<Pick<UnitDef, 'faction' | 'sprite' | 'abilities'>>): UnitDef => ({
  faction: 'common',
  abilities: [],
  sprite: {
    sheet: d.id,
    directions: d.armor === 'infantry' ? 8 : 16,
    size: d.archetype === 't3' ? 32 : d.armor === 'infantry' ? 12 : d.armor === 'air' || ['main', 'artillery', 'aa_veh'].includes(d.archetype) ? 20 : 16,
  },
  ...d,
});

/** Archetype baselines (§11.2), used by faction unit definitions as a starting point. */
export const ARCHETYPES = {
  light_inf: { armor: 'infantry', hp: 100, speed: 1.4, range: 5, dps: 10, vision: 7, cost: 100, build: 8, supply: 1, move: 'foot' },
  at_inf: { armor: 'infantry', hp: 110, speed: 1.2, range: 6, dps: 22, vision: 7, cost: 250, build: 12, supply: 1, move: 'foot' },
  special_inf: { armor: 'infantry', hp: 120, speed: 1.4, range: 5, dps: 15, vision: 8, cost: 500, build: 17, supply: 2, move: 'foot' },
  light_veh: { armor: 'light', hp: 280, speed: 2.8, range: 6, dps: 16, vision: 9, cost: 450, build: 12, supply: 2, move: 'wheeled' },
  main: { armor: 'heavy', hp: 750, speed: 1.6, range: 6, dps: 35, vision: 8, cost: 900, build: 20, supply: 3, move: 'tracked' },
  artillery: { armor: 'light', hp: 320, speed: 1.1, range: 16, dps: 40, vision: 7, cost: 1100, build: 22, supply: 3, move: 'wheeled', minRange: 4 },
  light_air: { armor: 'air', hp: 250, speed: 3.5, range: 6, dps: 20, vision: 10, cost: 1000, build: 18, supply: 3, move: 'air' },
  heavy_air: { armor: 'air', hp: 600, speed: 2.4, range: 7, dps: 45, vision: 10, cost: 1600, build: 26, supply: 4, move: 'air' },
  t3: { armor: 'heavy', hp: 3200, speed: 1.0, range: 8, dps: 110, vision: 10, cost: 3200, build: 45, supply: 8, move: 'tracked' },
  /** Not in the plan's table: anti-air that keeps up with an army (D-FAC-42). */
  aa_veh: { armor: 'light', hp: 500, speed: 1.6, range: 8, dps: 18, vision: 9, cost: 600, build: 14, supply: 2, move: 'tracked' },
} as const;
export type ArchetypeId = keyof typeof ARCHETYPES;

export const COMMON_UNITS: UnitDef[] = [
  // ------------------------------------------------------------- Common units (§11.3)
  U({ id: 'engineer', archetype: 'special_inf', tier: 1, name: 'Engineer', cost: { cash: 400 }, buildTimeSec: 15, supply: 2, producedAt: 'barracks', armor: 'infantry', move: 'foot', hp: 120, speed: 1.4, vision: 8, weapons: [], flags: ['canCapture', 'repairsBridges', 'defusesMines'], hotkey: 'E', desc: 'Captures neutral sites and enemy structures below 50% HP (consumed). Defuses mines.' }),
  U({ id: 'scout_bike', archetype: 'light_veh', tier: 1, name: 'Scout Bike', cost: { cash: 300 }, buildTimeSec: 10, supply: 2, producedAt: 'war_factory', armor: 'light', move: 'wheeled', hp: 220, speed: 3.2, vision: 12, weapons: [weapon('bike_mg', 'bullet', 10, 5, { air: false })], abilities: [flare('Z', 40, 20, 8, 6)], hotkey: 'S', desc: 'Fast scout with a Flare.' }),
  U({ id: 'harvester', archetype: 'main', tier: 1, name: 'Harvester', cost: { cash: 1400 }, buildTimeSec: 20, supply: 0, producedAt: 'war_factory', armor: 'heavy', move: 'tracked', hp: 1000, speed: 1.4, vision: 6, weapons: [], flags: ['harvester'], harvest: { capacity: 600, ratePerSec: 30 }, hotkey: 'H', requires: ['refinery'], desc: 'Mines gold and returns it to the nearest Refinery. Max 8.' }),
  U({ id: 'skylifter', archetype: 'light_air', tier: 1, name: 'Skylifter', cost: { cash: 900 }, buildTimeSec: 15, supply: 3, producedAt: 'airpad', armor: 'air', move: 'air', hp: 400, speed: 3.0, vision: 10, weapons: [], transport: { slots: 8, accepts: ['infantry', 'light'] }, hotkey: 'L', desc: 'Carries 8 infantry or 1 light vehicle.' }),
  U({ id: 'constructor_drone', archetype: 'light_air', tier: 1, name: 'Constructor Drone', cost: { cash: 250 }, buildTimeSec: 8, supply: 0, producedAt: 'core', armor: 'air', move: 'air', hp: 150, speed: 3.5, vision: 6, weapons: [], buildSpeed: 0.5, flags: ['builder'], hotkey: 'D', desc: 'Builds plans at 0.5×. Cap 4/6/8 by Core tier.' }),

  // ------------------------------------------------------------- Generic archetype roster (D-010): used by factions whose roster is not implemented yet.
  U({ id: 'rifleman', archetype: 'light_inf', tier: 1, name: 'Rifleman', cost: { cash: 100 }, buildTimeSec: 8, supply: 1, producedAt: 'barracks', armor: 'infantry', move: 'foot', hp: 100, speed: 1.4, vision: 7, weapons: [weapon('rifle', 'bullet', 10, 5, { cooldownTicks: 10 })], hotkey: 'R', flags: ['generic'], desc: 'Cheap light infantry.' }),
  U({ id: 'rocket_trooper', archetype: 'at_inf', tier: 1, name: 'Rocket Trooper', cost: { cash: 250 }, buildTimeSec: 12, supply: 1, producedAt: 'barracks', armor: 'infantry', move: 'foot', hp: 110, speed: 1.2, vision: 7, weapons: [weapon('rocket', 'explosive', 22, 6, { cooldownTicks: 30, air: true, projectile: { speedTilesPerSec: 12, interceptable: true } })], hotkey: 'T', flags: ['generic'], desc: 'Anti-tank infantry, hits air.' }),
  U({ id: 'gun_buggy', archetype: 'light_veh', tier: 1, name: 'Gun Buggy', cost: { cash: 450 }, buildTimeSec: 12, supply: 2, producedAt: 'war_factory', armor: 'light', move: 'wheeled', hp: 280, speed: 2.8, vision: 9, weapons: [weapon('buggy_mg', 'bullet', 16, 6, { cooldownTicks: 6 })], hotkey: 'B', flags: ['generic'], desc: 'Fast raider.' }),
  U({ id: 'battle_tank', archetype: 'main', tier: 1, name: 'Battle Tank', cost: { cash: 900 }, buildTimeSec: 20, supply: 3, producedAt: 'war_factory', armor: 'heavy', move: 'tracked', hp: 750, speed: 1.6, vision: 8, weapons: [weapon('cannon', 'explosive', 35, 6, { cooldownTicks: 30, projectile: { speedTilesPerSec: 16 } })], hotkey: 'K', flags: ['generic', 'crushes'], desc: 'Main battle tank.' }),
  U({ id: 'artillery_truck', archetype: 'artillery', tier: 2, name: 'Artillery', cost: { cash: 1100 }, buildTimeSec: 22, supply: 3, producedAt: 'war_factory', armor: 'light', move: 'wheeled', hp: 320, speed: 1.1, vision: 7, weapons: [weapon('howitzer', 'kinetic', 40, 16, { cooldownTicks: 60, minRange: 4, splash: 1.5, projectile: { speedTilesPerSec: 10, arc: true, interceptable: true } })], hotkey: 'A', flags: ['generic'], desc: 'Long-range splash.' }),
  U({ id: 'strike_jet', archetype: 'light_air', tier: 2, name: 'Strike Jet', cost: { cash: 1000 }, buildTimeSec: 18, supply: 3, producedAt: 'airpad', armor: 'air', move: 'air', hp: 250, speed: 3.5, vision: 10, weapons: [weapon('jet_missiles', 'explosive', 20, 6, { cooldownTicks: 20, air: true })], hotkey: 'J', flags: ['generic'], desc: 'Fast multirole aircraft.' }),
  U({ id: 'gunship', archetype: 'heavy_air', tier: 2, name: 'Gunship', cost: { cash: 1600 }, buildTimeSec: 26, supply: 4, producedAt: 'airpad', armor: 'air', move: 'air', hp: 600, speed: 2.4, vision: 10, weapons: [weapon('gunship_cannon', 'explosive', 45, 7, { cooldownTicks: 20 })], hotkey: 'G', flags: ['generic'], desc: 'Heavy ground-attack aircraft.' }),
  U({ id: 'titan_walker', archetype: 't3', tier: 3, name: 'Titan Walker', cost: { cash: 3200 }, buildTimeSec: 45, supply: 8, producedAt: 'war_factory', armor: 'heavy', move: 'tracked', hp: 3200, speed: 1.0, vision: 10, weapons: [weapon('titan_cannon', 'explosive', 110, 8, { cooldownTicks: 20, splash: 1, air: false })], hotkey: 'W', flags: ['generic', 'crushes', 'crushesWalls'], desc: 'T3 super unit.' }),

  // ------------------------------------------------------------- Guardians (§10.3), materials only, 0 supply, tethered
  U({ id: 'spark_drone', archetype: 'light_air', tier: 1, name: 'Spark Drone', cost: { materials: { copper: 20, rubber: 10 } }, buildTimeSec: 6, supply: 0, producedAt: 'guardian_bay', armor: 'air', move: 'air', hp: 120, speed: 3.5, vision: 7, weapons: [weapon('drone_zap', 'electric', 14, 4, { cooldownTicks: 10 })], flags: ['guardian', 'tethered'], upkeepPU: 0.5, hotkey: 'S' }),
  U({ id: 'warden_mech', archetype: 'main', tier: 1, name: 'Warden Mech', cost: { materials: { iron: 40, rubber: 20 } }, buildTimeSec: 10, supply: 0, producedAt: 'guardian_bay', armor: 'heavy', move: 'tracked', hp: 900, speed: 1.2, vision: 7, weapons: [weapon('shock_fist', 'electric', 25, 1, { cooldownTicks: 10, melee: true })], abilities: [{ id: 'taunt', hotkeySlot: 'Z', cooldownSec: 20, targeting: 'none', params: { radius: 4, durationSec: 3 }, name: 'Taunt' }], flags: ['guardian', 'tethered'], upkeepPU: 1, hotkey: 'W' }),
  U({ id: 'repair_drone', archetype: 'light_air', tier: 1, name: 'Repair Drone', cost: { materials: { copper: 20, silicon: 20 } }, buildTimeSec: 6, supply: 0, producedAt: 'guardian_bay', armor: 'air', move: 'air', hp: 150, speed: 3.0, vision: 7, weapons: [], flags: ['guardian', 'tethered', 'repairer'], upkeepPU: 0.5, hotkey: 'R', desc: 'Repairs structures 25 HP/s and rebuilds Rebuild Ghosts.' }),
  U({ id: 'lancer_sentinel', archetype: 'main', tier: 2, name: 'Lancer Sentinel', cost: { materials: { steel: 40, silicon: 30 } }, buildTimeSec: 12, supply: 0, producedAt: 'guardian_bay', armor: 'heavy', move: 'tracked', hp: 450, speed: 1.0, vision: 9, weapons: [weapon('lance', 'energy', 45, 8, { cooldownTicks: 40, perShot: 90 })], flags: ['guardian', 'tethered'], upkeepPU: 1.5, hotkey: 'L' }),
  U({ id: 'aegis_drone', archetype: 'light_air', tier: 2, name: 'Aegis Drone', cost: { materials: { titanium: 30, circuits: 20 } }, buildTimeSec: 12, supply: 0, producedAt: 'guardian_bay', armor: 'air', move: 'air', hp: 300, speed: 3.0, vision: 7, weapons: [], flags: ['guardian', 'tethered', 'aegis'], upkeepPU: 2, hotkey: 'A', desc: 'Radius-3 shield (400 HP) over allies.' }),

  // ------------------------------------------------------------- Neutral units (Relic Site sentinels, mercs, train guns)
  U({ id: 'sentinel', archetype: 'main', tier: 1, name: 'Sentinel', cost: {}, buildTimeSec: 0, supply: 0, producedAt: 'core', armor: 'heavy', move: 'tracked', hp: 500, speed: 0.8, vision: 8, weapons: [weapon('sentinel_beam', 'energy', 20, 6, { cooldownTicks: 10, air: true })], flags: ['neutral', 'dormant'] }),
  U({ id: 'merc_rifle', archetype: 'light_inf', tier: 1, name: 'Mercenary', cost: { cash: 100 }, buildTimeSec: 0, supply: 0, producedAt: 'barracks', armor: 'infantry', move: 'foot', hp: 100, speed: 1.4, vision: 7, weapons: [weapon('merc_rifle', 'bullet', 12, 5, { cooldownTicks: 10 })], flags: ['merc'] }),
  U({ id: 'merc_jeep', archetype: 'light_veh', tier: 1, name: 'Merc Gun Jeep', cost: { cash: 400 }, buildTimeSec: 0, supply: 0, producedAt: 'war_factory', armor: 'light', move: 'wheeled', hp: 300, speed: 2.8, vision: 9, weapons: [weapon('jeep_mg', 'bullet', 18, 6, { cooldownTicks: 6, air: true })], flags: ['merc'] }),
  U({ id: 'broodling_tmp', archetype: 'light_inf', tier: 1, name: 'Broodling', cost: { cash: 65 }, buildTimeSec: 0, supply: 0, producedAt: 'barracks', armor: 'infantry', move: 'foot', hp: 70, speed: 1.8, vision: 6, weapons: [weapon('bite', 'acid', 10, 1, { cooldownTicks: 10, melee: true })], flags: ['summon'] }),
];

/** Commander unit definition at a tier (§7.1). Faction stat mods are applied by the registry. */
export function commanderDef(tier: 1 | 2 | 3): UnitDef {
  const t = COMMANDER_TIERS[tier]!;
  return {
    id: `commander_t${tier}`,
    faction: 'common',
    archetype: 'commander',
    tier,
    name: 'Commander',
    cost: {},
    buildTimeSec: 0,
    supply: 0,
    producedAt: 'core',
    armor: 'air',
    move: 'air',
    hp: t.hp,
    speed: t.speed,
    vision: t.vision,
    detection: t.detection || undefined,
    weapons: [weapon(`blaster_t${tier}`, 'bullet', t.dps, t.range, { cooldownTicks: 6, air: true })],
    abilities: [],
    flags: ['commander', 'builder'],
    buildSpeed: t.buildSpeed,
    sprite: { sheet: 'commander', directions: 16, size: t.sizePx },
  };
}

export const COMMANDER_DEFS = [commanderDef(1), commanderDef(2), commanderDef(3)];

/** What every commander has on E (§7.2). On Q it has its faction's signature. */
export const COMMANDER_FLARE = flare('E', COMMANDER.flareCooldownSec, COMMANDER.flareRange, COMMANDER.flareRadius, COMMANDER.flareSec);
