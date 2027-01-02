// Common structures (§9.2 command, §9.4 industry, §9.5 power, §10.1 walls, §10.2 turrets, §16 neutrals).
// Faction-unique structures live in data/factions/*.ts and are merged into STRUCTURES by the registry.

import type { StructureDef } from './types';
import { weapon } from './weapons';

export const S = (d: Omit<StructureDef, 'faction' | 'sprite'> & Partial<Pick<StructureDef, 'faction' | 'sprite'>>): StructureDef => ({
  faction: 'common',
  sprite: { sheet: d.id, rotations: 1 },
  ...d,
});

/** A faction's own version of a common building: like that one but for `changes`, and it counts as one (role:<common id>). */
export function reskin(common: string, changes: Partial<StructureDef> & Pick<StructureDef, 'id' | 'faction' | 'name'>): StructureDef {
  const d = COMMON_STRUCTURES.find((s) => s.id === common)!;
  return { ...d, sprite: { ...d.sprite, sheet: changes.id }, ...changes, flags: [...(changes.flags ?? d.flags ?? []), `role:${common}`] };
}

export const COMMON_STRUCTURES: StructureDef[] = [
  // ------------------------------------------------------------------ Command (§9.2)
  S({ id: 'core', category: 'command', name: 'Core', size: [4, 4], cost: {}, buildTimeSec: 0, hp: 8000, powerGen: 10, hidden: true, vision: 12, tab: 'CMD', desc: 'HQ: storage, stipend, power, commander respawn, Constructor Drones.', produces: ['drones'], storage: {} }),
  S({ id: 'barracks', category: 'command', name: 'Barracks', size: [2, 3], cost: { cash: 500, materials: { copper: 40 } }, buildTimeSec: 15, hp: 1200, powerUse: 2, produces: ['infantry'], tab: 'CMD', hotkey: 'B', desc: 'Trains infantry.' }),
  S({ id: 'refinery', category: 'command', name: 'Refinery', size: [3, 3], cost: { cash: 1800, materials: { copper: 60 } }, buildTimeSec: 25, hp: 2000, powerUse: 3, tab: 'CMD', hotkey: 'R', desc: 'Harvester dock. Gold is worth +15% here. Comes with 1 free Harvester.' }),
  S({ id: 'war_factory', category: 'command', name: 'War Factory', size: [3, 4], cost: { cash: 2000, materials: { copper: 100, iron: 60 } }, buildTimeSec: 30, hp: 2500, powerUse: 6, requires: ['refinery'], produces: ['vehicles'], tab: 'CMD', hotkey: 'W', sprite: { sheet: 'war_factory', rotations: 4 }, desc: 'Builds vehicles.' }),
  S({ id: 'comms_array', category: 'command', name: 'Comms Array', size: [2, 2], cost: { cash: 1000, materials: { copper: 50 } }, buildTimeSec: 20, hp: 1000, powerUse: 2, requires: ['barracks'], vision: 14, tab: 'CMD', hotkey: 'C', desc: 'Radar/minimap, vision 14. Upgrades: Sweep, Detection Suite.' }),
  S({ id: 'airpad', category: 'command', name: 'Airpad', size: [3, 3], cost: { cash: 1500, materials: { iron: 60, copper: 40 } }, buildTimeSec: 25, hp: 1600, powerUse: 5, requires: ['comms_array'], produces: ['aircraft'], repair: { pctPerSec: 3, radius: 4, max: 4, airOnly: true }, tab: 'CMD', hotkey: 'A', desc: 'Builds aircraft. Send hurt aircraft here: repairs 4 at a time, 3% HP/s.' }),
  S({ id: 'guardian_bay', category: 'command', name: 'Guardian Bay', size: [3, 3], cost: { cash: 800, materials: { copper: 80, iron: 40 } }, buildTimeSec: 20, hp: 1500, powerUse: 4, requires: ['barracks'], produces: ['guardians'], tab: 'DEF', hotkey: 'G', desc: 'Builds Guardians from materials.' }),
  S({ id: 'repair_depot', category: 'command', name: 'Repair Depot', size: [3, 3], cost: { cash: 1200, materials: { iron: 60 } }, buildTimeSec: 20, hp: 1500, powerUse: 4, requires: ['war_factory'], repair: { pctPerSec: 3, radius: 4 }, tab: 'CMD', hotkey: 'P', desc: 'Send hurt units here: 3% HP/s within 4 tiles for 25% of their price, once out of combat.' }),
  S({ id: 'exchange', category: 'command', name: 'Exchange', size: [2, 2], cost: { cash: 800, materials: { copper: 30 } }, buildTimeSec: 15, hp: 900, powerUse: 1, market: { sellPct: 60, buyPct: 150 }, tab: 'CMD', hotkey: 'X', desc: 'Sell materials at 60%, buy at 150%.' }),
  S({ id: 'core_tower', category: 'command', name: 'Core Tower', size: [2, 2], cost: { cash: 500, materials: { copper: 60 } }, buildTimeSec: 20, hp: 4000, buildArea: { radiusMult: 0.8, minSpacing: 6 }, tab: 'CMD', hotkey: 'T', desc: 'Extends your Build Area by 0.8× the Core radius. Chain them outward.' }),
  S({ id: 'outpost_beacon', category: 'command', name: 'Outpost Beacon', size: [2, 2], cost: { cash: 1200, materials: { copper: 60 } }, buildTimeSec: 25, hp: 1200, powerUse: 2, requires: ['comms_array'], tab: 'CMD', hotkey: 'O', desc: 'Commander respawn point and rally point.' }),
  S({ id: 'sensor_tower', category: 'command', name: 'Sensor Tower', size: [2, 2], cost: { cash: 600, materials: { copper: 30, silicon: 20 } }, buildTimeSec: 15, hp: 800, powerUse: 2, requires: ['comms_array'], vision: 10, detection: 10, tab: 'CMD', hotkey: 'S', desc: 'Detects stealthed and burrowed units within 10 tiles.' }),
  S({ id: 'locator_array', category: 'command', name: 'Locator Array', size: [3, 3], cost: { cash: 2000, materials: { copper: 120, iron: 40 } }, buildTimeSec: 40, hp: 1800, powerUse: 8, requires: ['comms_array'], minMatchTimeSec: 300, unique: true, tab: 'CMD', hotkey: 'L', desc: 'Pings every enemy core with an inaccurate circle every 2:30.' }),
  S({ id: 'signal_jammer', category: 'command', name: 'Signal Jammer', size: [2, 2], cost: { cash: 1500, materials: { rubber: 40, copper: 40 } }, buildTimeSec: 25, hp: 1000, powerUse: 6, requires: ['comms_array'], tab: 'CMD', hotkey: 'J', desc: 'Enemy pings on your core: error ×1.5 and 25% chance to miss.' }),
  S({ id: 'tech_lab', category: 'command', name: 'Tech Lab', size: [3, 3], cost: { cash: 2500, materials: { steel: 100, silicon: 60 } }, buildTimeSec: 40, hp: 1800, powerUse: 6, requires: ['war_factory', 'comms_array'], tab: 'CMD', hotkey: 'H', desc: 'Unlocks T2.' }),
  S({ id: 'advanced_lab', category: 'command', name: 'Advanced Lab', size: [3, 3], cost: { cash: 4000, materials: { steel: 150, circuits: 120, titanium: 60 } }, buildTimeSec: 60, hp: 2200, powerUse: 10, requires: ['core_t2'], tab: 'CMD', hotkey: 'V', tier: 2, desc: 'Unlocks T3.' }),
  S({ id: 'superweapon', category: 'special', name: 'Superweapon', size: [4, 4], cost: { cash: 6000, materials: { steel: 300, circuits: 200, aetherite: 150 } }, buildTimeSec: 90, hp: 5000, powerUse: 25, requires: ['advanced_lab', 'core_t3'], unique: true, tab: 'SPC', hotkey: 'U', tier: 3, desc: 'Faction superweapon (§13.9).' }),

  // ------------------------------------------------------------------ Industry: extractors (§9.4)
  S({ id: 'mechanical_drill', category: 'industry', name: 'Mechanical Drill', size: [2, 2], cost: { materials: { copper: 15 } }, buildTimeSec: 5, hp: 300, extractor: { outputs: ['copper', 'iron', 'coal', 'sand', 'gold'], ratePerSec: 0.4 }, tab: 'IND', hotkey: 'D', desc: '0.4/s × ore tiles ÷ 4.' }),
  S({ id: 'pneumatic_drill', category: 'industry', name: 'Pneumatic Drill', size: [2, 2], cost: { materials: { copper: 20, steel: 10 } }, buildTimeSec: 6, hp: 400, tier: 2, extractor: { outputs: ['copper', 'iron', 'coal', 'sand', 'gold', 'titanium'], ratePerSec: 0.7 }, tab: 'IND', hotkey: 'N', desc: '0.7/s × ore tiles ÷ 4; mines titanium.' }),
  S({ id: 'laser_drill', category: 'industry', name: 'Laser Drill', size: [3, 3], cost: { materials: { steel: 40, silicon: 20, titanium: 10 } }, buildTimeSec: 10, hp: 600, powerUse: 3, tier: 2, extractor: { outputs: ['copper', 'iron', 'coal', 'sand', 'gold', 'titanium'], ratePerSec: 1.6 }, tab: 'IND', hotkey: 'Z', desc: '1.6/s × ore tiles ÷ 9; all ores.' }),
  S({ id: 'aether_extractor', category: 'industry', name: 'Aether Extractor', size: [3, 3], cost: { materials: { steel: 80, circuits: 40 } }, buildTimeSec: 20, hp: 800, powerUse: 8, tier: 3, placeOn: 'aetherite', extractor: { outputs: ['aetherite'], ratePerSec: 0.1 }, tab: 'IND', hotkey: 'E', desc: '0.1 aetherite/s on Aetherite nodes.' }),
  S({ id: 'mechanical_pump', category: 'industry', name: 'Mechanical Pump', size: [1, 1], cost: { materials: { copper: 10 } }, buildTimeSec: 3, hp: 150, placeOn: 'water', extractor: { outputs: ['water'], ratePerSec: 4 }, tab: 'IND', hotkey: 'M', desc: '4 water/s on a water tile.' }),
  S({ id: 'rotary_pump', category: 'industry', name: 'Rotary Pump', size: [2, 2], cost: { materials: { copper: 30, steel: 20 } }, buildTimeSec: 6, hp: 300, powerUse: 1, tier: 2, placeOn: 'water', extractor: { outputs: ['water'], ratePerSec: 4 }, tab: 'IND', hotkey: 'Y', desc: '4 water/s per water tile covered (max 16/s).' }),
  S({ id: 'water_extractor', category: 'industry', name: 'Water Extractor', size: [2, 2], cost: { materials: { copper: 30, steel: 20 } }, buildTimeSec: 8, hp: 300, powerUse: 5, extractor: { outputs: ['water'], ratePerSec: 2 }, tab: 'IND', hotkey: 'Q', desc: '2 water/s anywhere.' }),
  S({ id: 'latex_tapper', category: 'industry', name: 'Latex Tapper', size: [2, 2], cost: { materials: { copper: 20 } }, buildTimeSec: 5, hp: 250, extractor: { outputs: ['latex'], ratePerSec: 0.2 }, tab: 'IND', hotkey: 'L', desc: '0.2 latex/s per adjacent rubber tree (max 4).' }),
  S({ id: 'salvager', category: 'industry', name: 'Salvager', size: [2, 2], cost: { materials: { copper: 25 } }, buildTimeSec: 5, hp: 300, powerUse: 1, tab: 'IND', hotkey: 'V', desc: 'Auto-collects wrecks within 6 tiles as scrap.' }),
  // Crafters (§8.6)
  S({ id: 'vulcanizer', category: 'industry', name: 'Vulcanizer', size: [2, 2], cost: { materials: { copper: 30 } }, buildTimeSec: 6, hp: 400, powerUse: 1, crafter: { inputs: { latex: 2, coal: 1 }, outputs: { rubber: 1 }, cycleSec: 2 }, tab: 'IND', hotkey: 'U', desc: '2 latex + 1 coal → 1 rubber / 2 s.' }),
  S({ id: 'foundry', category: 'industry', name: 'Foundry', size: [2, 2], cost: { materials: { copper: 40, iron: 20 } }, buildTimeSec: 8, hp: 500, powerUse: 3, crafter: { inputs: { iron: 2, coal: 1 }, outputs: { steel: 1 }, cycleSec: 2 }, tab: 'IND', hotkey: 'F', desc: '2 iron + 1 coal → 1 steel / 2 s.' }),
  S({ id: 'silicon_smelter', category: 'industry', name: 'Silicon Smelter', size: [2, 2], cost: { materials: { copper: 40, iron: 20 } }, buildTimeSec: 8, hp: 500, powerUse: 4, crafter: { inputs: { sand: 2, coal: 1 }, outputs: { silicon: 1 }, cycleSec: 2 }, tab: 'IND', hotkey: 'I', desc: '2 sand + 1 coal → 1 silicon / 2 s.' }),
  S({ id: 'circuit_fab', category: 'industry', name: 'Circuit Fab', size: [3, 3], cost: { materials: { steel: 60, silicon: 40 } }, buildTimeSec: 15, hp: 700, powerUse: 6, tier: 2, crafter: { inputs: { copper: 1, silicon: 1, rubber: 1 }, outputs: { circuits: 1 }, cycleSec: 3 }, tab: 'IND', hotkey: 'K', desc: '1 Cu + 1 Si + 1 rubber → 1 circuit / 3 s.' }),
  S({ id: 'recycler', category: 'industry', name: 'Recycler', size: [2, 2], cost: { materials: { copper: 30, iron: 10 } }, buildTimeSec: 6, hp: 400, powerUse: 2, crafter: { inputs: { scrap: 4 }, outputs: {}, cycleSec: 2 }, tab: 'IND', hotkey: 'O', desc: '4 scrap → 1 random raw (Cu 40%, Fe 30%, sand 20%, Ti 10%) / 2 s.' }),
  // Logistics & storage
  S({ id: 'power_node', category: 'industry', name: 'Power Node', size: [1, 1], cost: { materials: { copper: 3 } }, buildTimeSec: 1, hp: 120, node: { range: 7, links: 8 }, tab: 'PWR', hotkey: 'N', desc: 'Links structures into your Grid. Range 7, 8 links.' }),
  S({ id: 'large_node', category: 'industry', name: 'Large Node', size: [2, 2], cost: { materials: { steel: 10, rubber: 10 } }, buildTimeSec: 3, hp: 400, tier: 2, node: { range: 16, links: 12 }, tab: 'PWR', hotkey: 'M', desc: 'Range 16, 12 links.' }),
  S({ id: 'depot', category: 'industry', name: 'Depot', size: [2, 2], cost: { materials: { copper: 40 } }, buildTimeSec: 6, hp: 600, storage: { copper: 300 }, tab: 'IND', hotkey: 'S', desc: '+300 storage per material.' }),
  S({ id: 'water_tank', category: 'industry', name: 'Water Tank', size: [2, 2], cost: { materials: { copper: 30 } }, buildTimeSec: 5, hp: 400, waterStorage: 1000, tab: 'IND', hotkey: 'W', desc: '+1,000 water.' }),
  S({ id: 'mass_driver', category: 'industry', name: 'Mass Driver', size: [3, 3], cost: { materials: { steel: 80, silicon: 40, titanium: 20 } }, buildTimeSec: 15, hp: 900, powerUse: 5, tier: 2, tab: 'IND', hotkey: 'R', flags: ['massDriver'], desc: 'An outpost off your Grid sends its materials home: 40 every 2 s, from driver to driver, up to 60 tiles. Flak and Point Defense shoot the bundles down and keep half.' }),

  // ------------------------------------------------------------------ Power (§9.5)
  S({ id: 'combustion_generator', category: 'power', name: 'Combustion Generator', size: [1, 1], cost: { materials: { copper: 20 } }, buildTimeSec: 3, hp: 200, powerGen: 6, fuel: { inputs: { coal: 1, latex: 1, scrap: 1 }, perSec: 0.5, alternatives: true }, tab: 'PWR', hotkey: 'C', desc: 'Burns 0.5/s coal, latex or scrap → 6 PU/s.' }),
  S({ id: 'wind_turbine', category: 'power', name: 'Wind Turbine', size: [2, 2], cost: { materials: { copper: 30, iron: 10 } }, buildTimeSec: 5, hp: 300, powerGen: 6, tab: 'PWR', hotkey: 'W', desc: '3–9 PU/s depending on map wind.' }),
  S({ id: 'solar_panel', category: 'power', name: 'Solar Panel', size: [1, 1], cost: { materials: { copper: 10, silicon: 5 } }, buildTimeSec: 2, hp: 100, powerGen: 1.5, tab: 'PWR', hotkey: 'S', desc: '1.5 PU/s (×0.2 at night).' }),
  S({ id: 'steam_turbine', category: 'power', name: 'Steam Turbine', size: [2, 2], cost: { materials: { copper: 40, steel: 30 } }, buildTimeSec: 8, hp: 500, powerGen: 30, tier: 2, fuel: { inputs: { coal: 0.5, water: 3 }, perSec: 1 }, tab: 'PWR', hotkey: 'T', desc: '0.5 coal/s + 3 water/s → 30 PU/s.' }),
  S({ id: 'large_solar', category: 'power', name: 'Large Solar', size: [3, 3], cost: { materials: { silicon: 40, titanium: 20 } }, buildTimeSec: 8, hp: 400, powerGen: 14, tier: 2, tab: 'PWR', hotkey: 'L', desc: '14 PU/s (×0.2 at night).' }),
  S({ id: 'geothermal_tap', category: 'power', name: 'Geothermal Tap', size: [3, 3], cost: { materials: { copper: 60, steel: 40 } }, buildTimeSec: 10, hp: 800, powerGen: 40, placeOn: 'vent', tab: 'PWR', hotkey: 'G', desc: '40 PU/s on a vent.' }),
  S({ id: 'battery', category: 'power', name: 'Battery', size: [1, 1], cost: { materials: { copper: 10, rubber: 10 } }, buildTimeSec: 2, hp: 150, batteryPU: 1000, tab: 'PWR', hotkey: 'B', desc: 'Stores 1,000 PU.' }),
  S({ id: 'large_battery', category: 'power', name: 'Large Battery', size: [3, 3], cost: { materials: { steel: 40, rubber: 40, silicon: 20 } }, buildTimeSec: 8, hp: 600, batteryPU: 15000, tier: 2, tab: 'PWR', hotkey: 'K', desc: 'Stores 15,000 PU.' }),

  // ------------------------------------------------------------------ Walls & obstacles (§10.1)
  S({ id: 'copper_wall', category: 'defense', name: 'Copper Wall', size: [1, 1], cost: { materials: { copper: 6 } }, buildTimeSec: 1, hp: 350, armor: 'wall', tab: 'DEF', hotkey: 'W', flags: ['wall'] }),
  S({ id: 'large_copper_wall', category: 'defense', name: 'Large Copper Wall', size: [2, 2], cost: { materials: { copper: 24 } }, buildTimeSec: 3, hp: 1400, armor: 'wall', tab: 'DEF', hotkey: 'E', flags: ['wall', 'largeWall'] }),
  S({ id: 'steel_wall', category: 'defense', name: 'Steel Wall', size: [1, 1], cost: { materials: { steel: 6 } }, buildTimeSec: 1, hp: 800, armor: 'wall', tier: 2, tab: 'DEF', hotkey: 'S', flags: ['wall'] }),
  S({ id: 'large_steel_wall', category: 'defense', name: 'Large Steel Wall', size: [2, 2], cost: { materials: { steel: 24 } }, buildTimeSec: 3, hp: 3200, armor: 'wall', tier: 2, tab: 'DEF', hotkey: 'D', flags: ['wall', 'largeWall'] }),
  S({ id: 'titanium_wall', category: 'defense', name: 'Titanium Wall', size: [1, 1], cost: { materials: { titanium: 6 } }, buildTimeSec: 1, hp: 1000, armor: 'wall', tier: 2, tab: 'DEF', hotkey: 'T', flags: ['wall'] }),
  S({ id: 'rubber_bumper', category: 'defense', name: 'Rubber Bumper', size: [1, 1], cost: { materials: { rubber: 6 } }, buildTimeSec: 1, hp: 500, armor: 'wall', tab: 'DEF', hotkey: 'R', flags: ['wall', 'splashResist60'], desc: 'Takes 60% less splash damage.' }),
  S({ id: 'tank_trap', category: 'defense', name: 'Tank Trap', size: [1, 1], cost: { materials: { iron: 4 } }, buildTimeSec: 1, hp: 400, armor: 'wall', blocksVehiclesOnly: true, tab: 'DEF', hotkey: 'K', flags: ['wall'], desc: 'Blocks vehicles; infantry walk through.' }),
  S({ id: 'gate', category: 'defense', name: 'Gate', size: [2, 1], cost: { materials: { steel: 12 } }, buildTimeSec: 3, hp: 1200, armor: 'wall', tier: 2, gate: true, tab: 'DEF', hotkey: 'G', sprite: { sheet: 'gate', rotations: 4 }, flags: ['wall'], desc: 'Opens for your units only.' }),
  S({ id: 'energy_barrier', category: 'defense', name: 'Energy Barrier Emitter', size: [1, 1], cost: { materials: { steel: 20, circuits: 10 } }, buildTimeSec: 4, hp: 600, powerUse: 4, tier: 2, tab: 'DEF', hotkey: 'B', flags: ['barrier'], desc: 'Two in a line, up to 6 tiles apart, hold a beam that stops enemy ground units and shots. Artillery and aircraft pass over it. 8 PU/s per pair.' }),
  S({ id: 'landmine', category: 'defense', name: 'Landmine', size: [1, 1], cost: { materials: { iron: 10, coal: 5 } }, buildTimeSec: 1, hp: 50, tab: 'DEF', hotkey: 'M', maxCount: 30, flags: ['landmine', 'fieldWork'], desc: '300 explosive damage; invisible to enemies unless detected.' }),

  // ------------------------------------------------------------------ Turrets (§10.2)
  S({ id: 'spark', category: 'defense', name: 'Spark', size: [1, 1], cost: { materials: { copper: 35 } }, buildTimeSec: 3, hp: 300, powerUse: 1, turret: weapon('spark_zap', 'electric', 18, 5, { cooldownTicks: 10 }), tab: 'DEF', hotkey: 'P', desc: 'Cheap anti-infantry.' }),
  S({ id: 'arc_coil', category: 'defense', name: 'Arc Coil', size: [2, 2], cost: { materials: { copper: 80, rubber: 30 } }, buildTimeSec: 6, hp: 800, powerUse: 3, turret: weapon('arc', 'electric', 30, 6, { cooldownTicks: 16, chain: { bounces: 2, falloffPct: 25 } }), tab: 'DEF', hotkey: 'A', desc: 'Chains to 3 targets.' }),
  S({ id: 'flak_array', category: 'defense', name: 'Flak Array', size: [2, 2], cost: { materials: { iron: 60, copper: 40 } }, buildTimeSec: 6, hp: 900, powerUse: 3, turret: weapon('flak', 'flak', 40, 10, { cooldownTicks: 10, air: true, ground: false, splash: 1, projectile: { speedTilesPerSec: 20 } }), tab: 'DEF', hotkey: 'F', desc: 'Air only, 1-tile splash. Also shoots Mass Driver bundles down: half their load is yours.' }),
  S({ id: 'pulse_laser', category: 'defense', name: 'Pulse Laser', size: [2, 2], cost: { materials: { steel: 60, silicon: 40 } }, buildTimeSec: 8, hp: 1000, powerUse: 6, tier: 2, turret: weapon('pulse', 'energy', 45, 9, { cooldownTicks: 12, air: true }), tab: 'DEF', hotkey: 'L' }),
  S({ id: 'plasma_mortar', category: 'defense', name: 'Plasma Mortar', size: [3, 3], cost: { materials: { steel: 100, silicon: 60 } }, buildTimeSec: 10, hp: 1400, powerUse: 8, tier: 2, turret: weapon('mortar', 'kinetic', 60, 16, { cooldownTicks: 60, perShot: 180, minRange: 5, splash: 2, projectile: { speedTilesPerSec: 10, arc: true, interceptable: true } }), tab: 'DEF', hotkey: 'O' }),
  S({ id: 'point_defense', category: 'defense', name: 'Point Defense', size: [2, 2], cost: { materials: { steel: 40, circuits: 20 } }, buildTimeSec: 8, hp: 800, powerUse: 4, tier: 2, tab: 'DEF', hotkey: 'I', flags: ['pointDefense'], desc: 'Shoots down missiles, shells, bombs and Mass Driver bundles (half their load is yours); 25% vs drop pods. Range 6.' }),
  S({ id: 'shield_projector', category: 'defense', name: 'Shield Projector', size: [3, 3], cost: { materials: { titanium: 80, circuits: 40 } }, buildTimeSec: 12, hp: 1500, powerUse: 10, tier: 2, shield: { radius: 7, hp: 2500, regenPerSec: 50 }, tab: 'DEF', hotkey: 'H', desc: 'A bubble that takes enemy fire for everything within 7 tiles. 2,500 HP, +50 a second; once broken it is back after 12 s.' }),
  S({ id: 'railgun', category: 'defense', name: 'Railgun', size: [3, 3], cost: { materials: { titanium: 150, circuits: 80 } }, buildTimeSec: 15, hp: 1800, powerUse: 20, tier: 3, turret: weapon('rail', 'kinetic', 225, 20, { cooldownTicks: 80, perShot: 900, chargeTicks: 80, pierce: true }), tab: 'DEF', hotkey: 'R' }),
  S({ id: 'mender', category: 'defense', name: 'Mender', size: [1, 1], cost: { materials: { copper: 10, silicon: 5 } }, buildTimeSec: 2, hp: 200, powerUse: 1, tab: 'DEF', hotkey: 'N', desc: 'Heals structures within 6 tiles by 8% max HP every 3 s. Several Menders don\'t add up.' }),

  // ------------------------------------------------------------------ Neutral sites (§13.1, §16.0) — owner −1 until captured
  S({ id: 'derrick', category: 'special', name: 'Derrick', size: [2, 2], cost: {}, buildTimeSec: 0, hp: 2000, hidden: true, desc: 'Capture with an Engineer: $6/s.' }),
  S({ id: 'comms_tower', category: 'special', name: 'Comms Tower', size: [2, 2], cost: {}, buildTimeSec: 0, hp: 2000, hidden: true, vision: 20, desc: 'Capture with an Engineer: permanent vision radius 20.' }),
  S({ id: 'relic_site', category: 'special', name: 'Relic Site', size: [3, 3], cost: {}, buildTimeSec: 0, hp: 99999, hidden: true, desc: 'Clear the Sentinels to take the Relic. Re-arms every 8 min.' }),
  S({ id: 'derelict_core', category: 'special', name: 'Derelict Core', size: [4, 4], cost: {}, buildTimeSec: 0, hp: 99999, hidden: true, desc: 'Exile reboot site. Salvage (20 s) → 300 steel + 100 circuits.' }),
  S({ id: 'bank_vault', category: 'special', name: 'Bank Vault', size: [3, 3], cost: {}, buildTimeSec: 0, hp: 3000, hidden: true, desc: 'Crack by Engineer capture or 3,000 damage → $3,000.' }),
  S({ id: 'dig_site', category: 'special', name: 'Buried Ruins', size: [2, 2], cost: {}, buildTimeSec: 0, hp: 99999, hidden: true, desc: 'Excavate 20 s for loot.' }),
  S({ id: 'magrail_station', category: 'special', name: 'Mag-Rail Station', size: [3, 3], cost: {}, buildTimeSec: 0, hp: 4000, hidden: true, desc: 'Capture both ends of a line to travel.' }),
  S({ id: 'ancient_spire', category: 'special', name: 'Ancient Spire', size: [4, 4], cost: {}, buildTimeSec: 0, hp: 99999, hidden: true, desc: 'Owner Locator pulses every 1:30 and sees caches early.' }),
  S({ id: 'fallen_star', category: 'special', name: 'Fallen Star', size: [4, 4], cost: {}, buildTimeSec: 0, hp: 99999, hidden: true, desc: 'Relic every 5 min while held; +25% Aetherite extraction.' }),
];

/** Neutral site type → structure id. */
export const NEUTRAL_SITE_STRUCTURE: Record<string, string> = {
  derrick: 'derrick',
  comms_tower: 'comms_tower',
  relic_site: 'relic_site',
  derelict_core: 'derelict_core',
  bank_vault: 'bank_vault',
  dig_site: 'dig_site',
  magrail: 'magrail_station',
  spire: 'ancient_spire',
  fallen_star: 'fallen_star',
};

/** Comms Array upgrades (§9.2) and Locator upgrades (§6.4). `short` labels the button, `brief` is one line for small screens, `desc` the tooltip. */
export const UPGRADES = {
  sweep: { id: 'sweep', name: 'Sweep', short: 'SWEEP', brief: 'Reveal any explored spot for 8 s', desc: 'Active ability: reveal radius 10 at any explored point for 8 s (stealth and burrow too). 60 s cooldown.', on: 'comms_array', cost: { cash: 1000, materials: { silicon: 30 } }, tier: 2, radius: 10, durationSec: 8, cooldownSec: 60 },
  detection_suite: { id: 'detection_suite', name: 'Detection Suite', short: 'DETECT', brief: 'Sees stealth within 8 tiles', desc: 'The Comms Array detects stealthed and burrowed units within 8 tiles.', on: 'comms_array', cost: { cash: 800 }, tier: 2, detection: 8 },
  phased_array: { id: 'phased_array', name: 'Phased Array', short: 'PHASED', brief: 'Locator pings: error ×0.7', desc: 'Your Locator pings come back sharper: their error radius is ×0.7.', on: 'locator_array', cost: { cash: 1500, materials: { silicon: 40 } }, tier: 2 },
  deep_scan: { id: 'deep_scan', name: 'Deep Scan', short: 'DEEP SCAN', brief: 'Pings show army size', desc: 'Each ping also shows the army size near that Core (Small / Medium / Large / Huge).', on: 'locator_array', cost: { cash: 2000, materials: { circuits: 40 } }, tier: 3 },
} as const;
export type UpgradeId = keyof typeof UPGRADES;
