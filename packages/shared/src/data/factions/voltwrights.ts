// VOLTWRIGHTS (§15.5): "The grid provides."

import { S, reskin } from '../structures';
import { U } from '../units';
import { weapon } from '../weapons';
import type { FactionContent } from './content';

export const VOLTWRIGHTS: FactionContent = {
  faction: 'voltwrights',
  units: [
    U({
      id: 'arc_trooper', faction: 'voltwrights', archetype: 'light_inf', tier: 1, name: 'Arc Trooper', hotkey: 'A',
      cost: { cash: 150 }, buildTimeSec: 8, supply: 1, producedAt: 'barracks',
      armor: 'infantry', move: 'foot', hp: 100, speed: 1.4, vision: 7,
      weapons: [weapon('arc_rifle', 'electric', 10, 5, { cooldownTicks: 20, chain: { bounces: 3, falloffPct: 25 } })],
      desc: 'Light infantry whose lightning jumps on to 3 more.',
    }),
    U({
      id: 'linesman', faction: 'voltwrights', archetype: 'special_inf', tier: 1, name: 'Linesman', hotkey: 'L',
      cost: { cash: 200 }, buildTimeSec: 17, supply: 2, producedAt: 'barracks',
      armor: 'infantry', move: 'foot', hp: 120, speed: 1.4, vision: 8,
      weapons: [],
      mends: { hpPerSec: 15, on: 'ground_vehicles' },
      abilities: [{
        id: 'field_node', hotkeySlot: 'Z', cooldownSec: 6, targeting: 'point', range: 2,
        params: { structure: 'power_node', count: 1 },
        name: 'Power Node', desc: 'Puts up a Power Node, anywhere on the map. You pay for the node.',
        brief: 'Carries your power on',
      }],
      desc: 'Puts up Power Nodes anywhere on the map. Mends hurt vehicles near it by itself, 15 HP a second.',
    }),
    U({
      id: 'coil_rover', faction: 'voltwrights', archetype: 'light_veh', tier: 1, name: 'Coil Rover', hotkey: 'C',
      cost: { cash: 500 }, buildTimeSec: 12, supply: 2, producedAt: 'war_factory',
      armor: 'light', move: 'wheeled', hp: 280, speed: 2.8, vision: 9,
      weapons: [weapon('rover_zap', 'electric', 16, 6)],
      pylon: { radius: 8, afterSec: 1 },
      desc: 'A power field on wheels: parked for a second, it feeds your vehicles, aircraft and Guardians within 8 tiles.',
    }),
    U({
      id: 'arclight', faction: 'voltwrights', archetype: 'aa_veh', tier: 1, name: 'Arclight', hotkey: 'A',
      cost: { cash: 700 }, buildTimeSec: 14, supply: 2, producedAt: 'war_factory',
      armor: 'light', move: 'wheeled', hp: 320, speed: 1.6, vision: 10,
      weapons: [weapon('arc_lamp', 'electric', 24, 9, { cooldownTicks: 20, air: true, ground: false, chain: { bounces: 2, falloffPct: 25 } })],
      fedBy: { type: 'electric', radius: 3, pct: 20, maxPct: 100 },
      desc: 'Anti-air: lightning that jumps on to 2 more aircraft. 20% stronger for every other electric unit within 3 tiles, 100% at most.',
    }),
    U({
      id: 'tesla_tank', faction: 'voltwrights', archetype: 'main', tier: 2, name: 'Tesla Tank', hotkey: 'T',
      cost: { cash: 1000 }, buildTimeSec: 20, supply: 3, producedAt: 'war_factory',
      armor: 'heavy', move: 'tracked', hp: 750, speed: 1.6, vision: 8,
      weapons: [weapon('tesla_cannon', 'electric', 35, 6, { cooldownTicks: 30, chain: { bounces: 2, falloffPct: 25 } })],
      deploy: { setupSec: 1, packSec: 1, rangePct: 50 },
      abilities: [{
        id: 'deploy', hotkeySlot: 'Z', cooldownSec: 0, targeting: 'self', params: {}, icon: 'ground_out',
        name: 'Ground Out', desc: 'Becomes a static coil: 50% more range, but it stays where it is.',
      }],
      desc: 'Its lightning jumps on to 2 more. Grounds itself for 50% more range: takes 1 s, and 1 s to pack up.',
    }),
    U({
      id: 'stormcrow', faction: 'voltwrights', archetype: 'heavy_air', tier: 2, name: 'Stormcrow', hotkey: 'S',
      cost: { cash: 1500 }, buildTimeSec: 26, supply: 4, producedAt: 'airpad',
      armor: 'air', move: 'air', hp: 600, speed: 1.6, vision: 10,
      weapons: [weapon('stormcloud', 'electric', 20, 3, { cooldownTicks: 20, everybody: true })],
      desc: 'A slow zeppelin. Its lightning hits all enemies on the ground within 3 tiles at once, but no buildings.',
    }),
    U({
      id: 'thunder_walker', faction: 'voltwrights', archetype: 't3', tier: 3, name: 'Thunder Walker', hotkey: 'W',
      cost: { cash: 3400 }, buildTimeSec: 45, supply: 8, producedAt: 'war_factory',
      armor: 'heavy', move: 'tracked', hp: 3200, speed: 1.0, vision: 10,
      weapons: [weapon('rail_cannon', 'kinetic', 110, 8, { cooldownTicks: 40, pierce: true })],
      surplusBoost: { perPU: 10, maxPct: 60 },
      flags: ['crushes', 'crushesWalls'],
      desc: 'Its rail cannon goes through everything in a line, and hits 1% harder for every 10 PU/s of power you have to spare (60% at most).',
    }),
  ],
  structures: [
    reskin('core_tower', {
      id: 'conductor_tower',
      faction: 'voltwrights',
      name: 'Conductor Tower',
      node: { range: 16, links: 12 },
      desc: 'A Core Tower that is a Large Node too: power and materials ride along. 20% more radius while your Main Grid has all the power it needs.',
    }),
    S({
      id: 'tesla_coil', faction: 'voltwrights', category: 'defense', name: 'Tesla Coil', size: [2, 2],
      cost: { materials: { copper: 60, rubber: 40 } }, buildTimeSec: 8, hp: 900, powerUse: 5,
      turret: weapon('tesla', 'electric', 50, 7, { cooldownTicks: 16, chain: { bounces: 3, falloffPct: 25 } }),
      tab: 'DEF', hotkey: 'C', desc: 'Lightning that jumps to 4 targets on the ground.',
    }),
    S({
      id: 'capacitor_bank', faction: 'voltwrights', category: 'power', name: 'Capacitor Bank', size: [3, 3],
      cost: { materials: { steel: 60, rubber: 60 } }, buildTimeSec: 10, hp: 900, batteryPU: 20_000,
      ability: {
        id: 'discharge',
        hotkeySlot: 'Z',
        name: 'Discharge',
        cooldownSec: 60,
        targeting: 'none',
        hostile: true,
        params: { radius: 8, sec: 5, minPU: 5000 },
        desc: 'Empties the bank into a pulse: enemy vehicles, aircraft and buildings within 8 tiles are out for 5 seconds. Takes 5,000 PU at least.',
        brief: 'EMP within {radius} tiles for {sec} s',
      },
      tier: 2, tab: 'PWR', hotkey: 'P', desc: 'Stores 20,000 PU, and can let them all go at once.',
    }),
  ],
  patch: {
    roster: ['arc_trooper', 'linesman', 'coil_rover', 'arclight', 'tesla_tank', 'stormcrow', 'thunder_walker'],
    traits: [
      {
        id: 'overcurrent',
        name: 'Overcurrent',
        desc: 'Generators give 50% more power, and Power Nodes reach 60% farther.',
        params: {},
        mods: [
          { of: ['generators'], pct: { powerGen: 150 } },
          { of: ['nodes'], pct: { nodeRange: 160 } },
        ],
      },
      {
        id: 'sell_surplus',
        name: 'Sell the Surplus',
        desc: 'Every 10 PU/s your Main Grid has left over pays $1 a second once your batteries are full, $15 at most.',
        params: { pu: 10, max: 15 },
      },
      {
        id: 'electric_army',
        name: 'Electric Army',
        desc: 'Vehicles and aircraft run on batteries: 120 seconds of driving or shooting, then half speed and half the rate of fire. Near your powered nodes, your Core and parked Coil Rovers they never run dry, and fill up in 10 seconds.',
        params: { sec: 120, fillSec: 10, lossPct: 50 },
      },
      {
        id: 'live_wires',
        name: 'Live Wires',
        desc: 'Enemies on the ground who cross a powered line between two of your nodes take 30 Electric damage.',
        params: { damage: 30, everySec: 1 },
      },
      {
        id: 'conductor_towers',
        name: 'Conductor Towers',
        desc: 'Your Core Towers are Large Nodes too, and claim 20% more ground while your Main Grid has all the power it needs.',
        params: { fedPct: 120 },
      },
    ],
    drawbacks: [
      {
        id: 'status_longer',
        name: 'Short Circuits',
        desc: 'An EMP lasts twice as long on everything of yours.',
        params: { id: 'emp', pct: 200 },
      },
      {
        id: 'brownouts',
        name: 'Brownouts',
        desc: 'When your Main Grid is short of power, your troops slow down as well.',
        params: {},
      },
    ],
  },
};
