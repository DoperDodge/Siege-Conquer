// The 10 factions (§15). This file holds faction metadata; traits/rosters/superweapons are filled in by
// per-faction modules (M4/M5). Until a faction's roster exists, it uses the generic archetype roster (D-010).

import type { AbilityDef, FactionDef, FactionId } from '../types';

const sig = (id: string, name: string, cooldownSec: number, targeting: AbilityDef['targeting'], desc: string, params: AbilityDef['params'] = {}, range?: number, more: Partial<AbilityDef> = {}) => ({
  id,
  hotkeySlot: 'Q' as const,
  cooldownSec,
  targeting,
  params,
  name,
  desc,
  range,
  ...more,
});

export const FACTIONS: Record<FactionId, FactionDef> = {
  plunder: {
    id: 'plunder', name: 'Plunder', tagline: "Everything's for sale. Especially yours.", palette: ['#f9c22b', '#ae2334', '#2e222f'], difficulty: 1,
    commander: { tierNames: ['Skiff', 'Corsair', 'Galleon'], statMods: { speed: 1.1, hp: 0.9 }, signature: sig('smash_and_grab', 'Smash & Grab', 45, 'near', 'Stay over an enemy Refinery, Exchange, Depot, Core or Harvester for 3 s to steal $300 / $600 / $1,000 (by tier).', { cashT1: 300, cashT2: 600, cashT3: 1000 }, 1.5, { channelSec: 3, hostile: true, on: ['role:refinery', 'role:exchange', 'role:depot', 'role:core', 'role:harvester'] }) },
    traits: [], drawbacks: [], uniqueStructures: ['black_market'], roster: [], reskins: { exchange: 'black_market', core_tower: 'claim_flag' }, superweapon: 'gilded_broadside',
    headline: '×1.75 cash and materials from every income source', ruleBent: 'Economy', strength: 'Snowballing, raids, theft', weakness: 'Fragile, pays double bounties, easy to find',
    howItPlays: ['Snowball an economy faster than anyone.', 'Raid enemy Harvesters and Refineries to steal cash.', 'Everyone wants to kill you: every kill on you pays double.'],
  },
  fog_disciples: {
    id: 'fog_disciples', name: 'Fog Disciples', tagline: 'What you cannot see, you cannot fight.', palette: ['#c7a3e8', '#625565', '#30e1b9'], difficulty: 3,
    commander: { tierNames: ['Wisp', 'Shade', 'Haar'], statMods: {}, signature: sig('fog_bank', 'Fog Bank', 30, 'point', 'Drop a fog cloud (radius 5, 20 s) within 12 tiles; counts as Disciple shroud.', { radius: 5, durationSec: 20 }, 12) },
    traits: [], drawbacks: [], uniqueStructures: ['mist_pylon', 'vapor_engine'], roster: [], reskins: {}, superweapon: 'great_shroud',
    headline: 'Structures wrap themselves in permanent shroud; anchors link into a Fog Net', ruleBent: 'Fog of war', strength: 'Unscoutable bases, invisible armies', weakness: 'Weak structures; flares, sweeps and fire',
    howItPlays: ['Your base is invisible: no ghosts, no terrain memory for enemies.', 'Link anchors into bridges and triangles of mist that count as territory.', 'Ambush from the fog; fear Flares, Sweeps and fire.'],
  },
  iron_caravan: {
    id: 'iron_caravan', name: 'Iron Caravan', tagline: 'Home is wherever we stop.', palette: ['#cd683d', '#e6d6b8', '#0eaf9b'], difficulty: 2,
    commander: { tierNames: ['Kite', 'Dust Hawk', 'Sky Barge'], statMods: {}, signature: sig('tow_line', 'Tow Line', 2, 'unit', 'Tow a packed Wagon or friendly vehicle (Q again to release).') },
    traits: [], drawbacks: [], uniqueStructures: ['caravanserai'], roster: [], reskins: {}, superweapon: 'exodus_engine',
    headline: 'Rolling Core: pack up and drive your whole base', ruleBent: 'Static bases', strength: 'Mobile base, dodges Locators, free field repairs', weakness: 'Weak static defense',
    howItPlays: ['Pack your Core and structures into Wagons and move.', 'Locator pings on you are a minute stale.', 'Roll a battered outpost away and redeploy it at full HP.'],
  },
  brood: {
    id: 'brood', name: 'The Brood', tagline: 'We are many. We are hungry.', palette: ['#91db69', '#6b3e75', '#e6e2d3'], difficulty: 2,
    commander: { tierNames: ['Drone Mother', 'Brood Matriarch', 'Hive Leviathan'], statMods: {}, signature: sig('spawn_brood', 'Spawn Brood', 30, 'none', 'Spawn 4 Broodlings (20 s) at the commander.', { count: 4, lifetimeSec: 20 }) },
    traits: [], drawbacks: [], uniqueStructures: ['creep_tumor', 'digester', 'spore_pod'], roster: [], reskins: { barracks: 'spawning_pit', war_factory: 'beast_den', airpad: 'roost', harvester: 'gold_grub' }, superweapon: 'brood_bloom',
    headline: 'No electricity: Biomass from corpses; creep is your Build Area', ruleBent: 'Power', strength: 'Numbers, fights that feed themselves', weakness: 'Fragile; creep reveals them; fire',
    howItPlays: ['Spread creep instead of building towers.', 'Every death on your creep feeds you Biomass.', 'Swarm with cheap units; fear fire and splash.'],
  },
  voltwrights: {
    id: 'voltwrights', name: 'Voltwrights', tagline: 'The grid provides.', palette: ['#30e1b9', '#cd683d', '#323353'], difficulty: 2,
    commander: { tierNames: ['Spark', 'Dynamo', 'Thunderbird'], statMods: {}, signature: sig('overcharge', 'Overcharge', 30, 'entity', 'A unit or building of yours or an ally\'s gets twice as much done for 8 s: fire, production, output, repairs.', { durationSec: 8, pct: 100 }, 10, { on: ['paced'], brief: 'Twice as fast for {durationSec} s' }) },
    traits: [], drawbacks: [], uniqueStructures: ['tesla_coil', 'capacitor_bank'], roster: [], reskins: { core_tower: 'conductor_tower' }, superweapon: 'thunderhead_array',
    headline: 'Generators +50%; unused power becomes cash', ruleBent: 'Power → cash', strength: 'Power economy, brutal at home', weakness: 'Weak when stretched off the Grid',
    howItPlays: ['Overbuild power and sell the surplus for cash.', 'Power lines electrocute enemies that cross them.', 'Your army runs on charge: fight inside your fields.'],
  },
  bulwark: {
    id: 'bulwark', name: 'Bulwark', tagline: 'Let them break upon us.', palette: ['#7f708a', '#4d65b4', '#b33831'], difficulty: 1,
    commander: { tierNames: ['Mason', 'Castellan', 'Citadel'], statMods: { speed: 0.85, hp: 1.25 }, signature: sig('raise_rampart', 'Raise Rampart', 20, 'point', 'Puts up 5 Copper Walls in a row, anywhere on the map. You pay for the walls.', { structure: 'copper_wall', count: 5 }, 8, { brief: '{count} Copper Walls in a row' }) },
    traits: [], drawbacks: [], uniqueStructures: ['gatehouse', 'keep'], roster: [], reskins: { copper_wall: 'bastion_copper_wall', large_copper_wall: 'bastion_large_copper_wall', steel_wall: 'bastion_steel_wall', large_steel_wall: 'bastion_large_steel_wall', titanium_wall: 'bastion_titanium_wall', rubber_bumper: 'bastion_rubber_bumper', core_tower: 'keep_tower' }, superweapon: 'aegis_dome',
    headline: 'Walls and turrets +50% HP, −25% materials', ruleBent: 'Defense', strength: 'Walls, entrenchment, turtling', weakness: 'Slow, no combat aircraft',
    howItPlays: ['Wall in, entrench, and creep forward.', 'Your walls block vision; your towers garrison infantry.', 'Fear air and long-range artillery.'],
  },
  starfall: {
    id: 'starfall', name: 'Starfall Corps', tagline: 'Death from above. Delivery included.', palette: ['#ffffff', '#fb6b1d', '#2e222f'], difficulty: 2,
    commander: { tierNames: ['Lancet', 'Falcon', 'Orbital Carrier'], statMods: {}, signature: sig('beacon_drop', 'Beacon Drop', 10, 'none', 'Plant a drop beacon here (max 3): extends Orbital Delivery 8 tiles.') },
    traits: [], drawbacks: [], uniqueStructures: ['orbital_uplink'], roster: [], reskins: {}, superweapon: 'kinetic_lance',
    headline: 'Drop structures and troops from orbit anywhere you can see', ruleBent: 'Deployment', strength: 'Drop structures and troops anywhere in vision', weakness: 'Needs vision + Uplink; pricey',
    howItPlays: ['Orbital-drop structures instead of building them.', 'Pod troops straight to the front line.', 'Protect your Orbital Uplink at all costs.'],
  },
  cipher: {
    id: 'cipher', name: 'Cipher Collective', tagline: 'We already know where you are.', palette: ['#1ebc73', '#2e222f', '#f04f78'], difficulty: 3,
    commander: { tierNames: ['Packet', 'Daemon', 'Oracle'], statMods: {}, signature: sig('spoof', 'Spoof', 25, 'none', 'A hologram copy of your commander (15 s) that enemies target.', { durationSec: 15 }) },
    traits: [], drawbacks: [], uniqueStructures: ['data_spire', 'decoy_core'], roster: [], reskins: { locator_array: 'data_spire' }, superweapon: 'blackout_protocol',
    headline: 'Data Spire: Locator every 1:30 at half error; decoy cores', ruleBent: 'Information', strength: 'Fast exact pings, decoy cores, hacking', weakness: 'Fragile frontline',
    howItPlays: ['Find everyone first with the Data Spire.', 'Plant Decoy Cores to waste enemy attacks.', 'Hack turrets, vehicles and Core Towers.'],
  },
  rimebound: {
    id: 'rimebound', name: 'Rimebound', tagline: 'The cold always wins.', palette: ['#c7dcd0', '#4d9be6', '#323353'], difficulty: 2,
    commander: { tierNames: ['Frostling', 'Glacier Hawk', 'Winter Ark'], statMods: {}, signature: sig('flash_freeze', 'Flash Freeze', 25, 'point', 'Freeze water (radius 4) into thick ice, or root enemies in radius 2 for 1.5 s.', { waterRadius: 4, rootRadius: 2, rootSec: 1.5 }, 10) },
    traits: [], drawbacks: [], uniqueStructures: ['cryo_pylon', 'cryo_generator'], roster: [], reskins: {}, superweapon: 'absolute_zero',
    headline: 'Permafrost slows enemies; freeze water into ice bridges', ruleBent: 'Terrain', strength: 'Ice bridges, slowing everything', weakness: 'Hot maps, fire',
    howItPlays: ['Freeze rivers and seas into new paths.', 'Your permafrost turns enemy advances into syrup.', 'Fear fire and hot maps.'],
  },
  deepcore: {
    id: 'deepcore', name: 'Deepcore Syndicate', tagline: 'The surface is for targets.', palette: ['#e6904e', '#2e222f', '#fbff86'], difficulty: 2,
    commander: { tierNames: ['Borehawk', 'Excavator', 'Mother Lode'], statMods: {}, signature: sig('seismic_ping', 'Seismic Ping', 30, 'none', 'Reveal ore, burrowed units and enemy tunnels in radius 15 for 5 s.', { radius: 15, durationSec: 5 }) },
    traits: [], drawbacks: [], uniqueStructures: ['tunnel_entrance', 'bore_rig'], roster: [], reskins: {}, superweapon: 'seismic_detonator',
    headline: 'Tunnel network; drills work on any ground', ruleBent: 'Movement', strength: 'Tunnels, drill-anywhere economy', weakness: 'No aircraft at all',
    howItPlays: ['Dig tunnels and move armies across the map in seconds.', 'Drill anywhere for Deep Ore.', 'Fear air: you have none.'],
  },
};

export const FACTION_IDS = Object.keys(FACTIONS) as FactionId[];
