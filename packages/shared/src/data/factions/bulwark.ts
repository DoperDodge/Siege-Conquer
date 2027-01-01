// BULWARK (§15.6): "Let them break upon us."

import type { StructureDef } from '../types';
import { COMMON_STRUCTURES, S, reskin } from '../structures';
import { U } from '../units';
import { weapon } from '../weapons';
import type { FactionContent } from './content';

/** A wall of §10.1 the way Bulwark builds it: enemies can't see past it, and the Large ones have room on top. */
function bastion(common: string): StructureDef {
  const d = COMMON_STRUCTURES.find((s) => s.id === common)!;
  const men = d.flags!.includes('largeWall') ? 2 : 0;
  const desc = [d.desc, 'Enemies on the ground can\'t see past it.', men && `${men} infantry can stand on it: +1 range, half damage.`];
  return reskin(common, {
    id: `bastion_${common}`,
    faction: 'bulwark',
    name: d.name,
    flags: [...d.flags!, 'blocksVision'],
    desc: desc.filter(Boolean).join(' '),
    ...(men && { garrison: men }),
  });
}

export const BULWARK: FactionContent = {
  faction: 'bulwark',
  units: [
    U({
      id: 'shieldwall', faction: 'bulwark', archetype: 'light_inf', tier: 1, name: 'Shieldwall Trooper', hotkey: 'S',
      cost: { cash: 140 }, buildTimeSec: 8, supply: 1, producedAt: 'barracks',
      armor: 'infantry', move: 'foot', hp: 100, speed: 1.4, vision: 7,
      weapons: [weapon('carbine', 'bullet', 10, 5)],
      frontShield: { pct: 60, arcDeg: 120 },
      desc: 'Light infantry with a shield: 60% less damage from the front. Shells that fall on it get past.',
    }),
    U({
      id: 'mortar_team', faction: 'bulwark', archetype: 'special_inf', tier: 1, name: 'Mortar Team', hotkey: 'M',
      cost: { cash: 300 }, buildTimeSec: 17, supply: 2, producedAt: 'barracks',
      armor: 'infantry', move: 'foot', hp: 120, speed: 1.4, vision: 8,
      weapons: [weapon('field_mortar', 'explosive', 10, 12, { cooldownTicks: 60, minRange: 3, splash: 1, projectile: { speedTilesPerSec: 8, arc: true, interceptable: true } })],
      desc: 'Lobs shells over walls, further than it can see: something else has to spot for it. Can\'t hit what is closer than 3 tiles.',
    }),
    U({
      id: 'sapper', faction: 'bulwark', archetype: 'special_inf', tier: 2, name: 'Sapper', hotkey: 'P',
      cost: { cash: 450 }, buildTimeSec: 17, supply: 2, producedAt: 'barracks',
      armor: 'infantry', move: 'foot', hp: 120, speed: 1.4, vision: 8,
      weapons: [weapon('demolition_charge', 'explosive', 15, 5, { cooldownTicks: 60, projectile: { speedTilesPerSec: 8, arc: true }, bonus: [{ pct: 200, vs: 'wall' }] })],
      abilities: [
        {
          id: 'field_wall', hotkeySlot: 'Z', cooldownSec: 6, targeting: 'point', range: 2,
          params: { structure: 'copper_wall', count: 3 },
          name: 'Field Wall', desc: 'Puts up 3 Copper Walls in a row, anywhere on the map. You pay for the walls.',
          brief: '{count} Copper Walls in a row',
        },
        {
          id: 'field_traps', hotkeySlot: 'X', cooldownSec: 6, targeting: 'point', range: 2,
          params: { structure: 'tank_trap', count: 3 },
          name: 'Tank Traps', desc: 'Puts up 3 Tank Traps in a row, anywhere on the map: they stop vehicles, not infantry. You pay for the traps.',
          brief: '{count} Tank Traps in a row',
        },
        {
          id: 'field_mine', hotkeySlot: 'C', cooldownSec: 30, charges: 2, targeting: 'point', range: 2,
          params: { structure: 'landmine', count: 1 },
          name: 'Landmine', desc: 'Buries a mine that is live a second later. It carries 2 and has a new one every 30 s. You pay for the mines.',
          brief: 'Live after a second', quiet: true,
        },
      ],
      desc: 'Walls, traps and mines wherever you need them. Its charges do three times the damage to walls and gates.',
    }),
    U({
      id: 'rook', faction: 'bulwark', archetype: 'aa_veh', tier: 1, name: 'Rook', hotkey: 'K',
      cost: { cash: 600 }, buildTimeSec: 14, supply: 2, producedAt: 'war_factory',
      armor: 'light', move: 'tracked', hp: 500, speed: 1.6, vision: 9,
      weapons: [weapon('rook_flak', 'flak', 18, 8, { cooldownTicks: 10, air: true, ground: false, splash: 1, projectile: { speedTilesPerSec: 20 } })],
      desc: 'Anti-air that keeps up with your army. Its flak bursts among aircraft; it can\'t hit anything on the ground.',
    }),
    U({
      id: 'rampart_walker', faction: 'bulwark', archetype: 'main', tier: 2, name: 'Rampart Walker', hotkey: 'R',
      cost: { cash: 1100 }, buildTimeSec: 20, supply: 3, producedAt: 'war_factory',
      armor: 'heavy', move: 'tracked', hp: 750, speed: 1.6, vision: 8,
      weapons: [weapon('rampart_gun', 'explosive', 35, 6, { cooldownTicks: 30, projectile: { speedTilesPerSec: 16 } })],
      deploy: { setupSec: 1, packSec: 2, wall: 3 },
      abilities: [{
        id: 'deploy', hotkeySlot: 'Z', cooldownSec: 0, targeting: 'self', params: {},
        name: 'Deploy', desc: 'Becomes a wall 3 tiles long, across the way it looks. Enemies on the ground can neither pass nor see past it.',
      }],
      desc: 'Deploys into a wall 3 tiles long that enemies on the ground can\'t pass or see past, and keeps firing. Takes 1 s, 2 s to pack up.',
    }),
    U({
      id: 'siege_crawler', faction: 'bulwark', archetype: 'artillery', tier: 2, name: 'Siege Crawler', hotkey: 'C',
      cost: { cash: 1300 }, buildTimeSec: 22, supply: 3, producedAt: 'war_factory',
      armor: 'light', move: 'tracked', hp: 320, speed: 1.1, vision: 7,
      weapons: [weapon('siege_gun', 'kinetic', 40, 20, { cooldownTicks: 60, minRange: 4, splash: 1.5, projectile: { speedTilesPerSec: 10, arc: true, interceptable: true } })],
      desc: 'Slow artillery that outranges nearly every turret. Needs something else to spot for it.',
    }),
    U({
      id: 'bastion_colossus', faction: 'bulwark', archetype: 't3', tier: 3, name: 'Bastion Colossus', hotkey: 'B',
      cost: { cash: 3800 }, buildTimeSec: 45, supply: 8, producedAt: 'war_factory',
      armor: 'heavy', move: 'tracked', hp: 3200, speed: 1.0, vision: 10,
      weapons: [weapon('bastion_cannon', 'explosive', 110, 8, { cooldownTicks: 20, splash: 1 })],
      deploy: {
        setupSec: 2.5, packSec: 5, armorPct: 100,
        guns: { weapon: weapon('bastion_gun', 'bullet', 15, 7, { air: true }), at: [[0.75, -0.75], [0.75, 0.75], [-0.75, -0.75], [-0.75, 0.75]] },
      },
      abilities: [{
        id: 'deploy', hotkeySlot: 'Z', cooldownSec: 0, targeting: 'self', params: {},
        name: 'Deploy', desc: 'Becomes a fortress: 4 more guns and twice the armor, but it stays where it is.',
      }],
      flags: ['crushes', 'crushesWalls'],
      desc: 'Rolls over infantry and small walls. Deploys into a fortress: 4 more guns and twice the armor. Takes 2.5 s, 5 s to pack up.',
    }),
    U({
      id: 'gyro_observer', faction: 'bulwark', archetype: 'scout_air', tier: 1, name: 'Gyro Observer', hotkey: 'G',
      cost: { cash: 400 }, buildTimeSec: 12, supply: 2, producedAt: 'airpad',
      armor: 'air', move: 'air', hp: 200, speed: 3.5, vision: 12,
      weapons: [],
      desc: 'Unarmed scout. Sees over walls and cliffs, and spots for your artillery.',
    }),
  ],
  structures: [
    // Tank Traps and Gates stay the common ones: nobody hides behind those.
    ...['copper_wall', 'large_copper_wall', 'steel_wall', 'large_steel_wall', 'titanium_wall', 'rubber_bumper'].map(bastion),
    reskin('core_tower', {
      id: 'keep_tower',
      faction: 'bulwark',
      name: 'Keep Tower',
      hp: 8000,
      garrison: 4,
      flags: ['blocksVision'],
      desc: 'A Core Tower with twice the HP. Hides what is behind it, and 4 infantry fire out of it: +1 range, half damage.',
    }),
    S({
      id: 'gatehouse', faction: 'bulwark', category: 'defense', name: 'Gatehouse', size: [3, 1],
      cost: { materials: { steel: 30 } }, buildTimeSec: 5, hp: 2400, armor: 'wall', tier: 2, gate: true,
      tab: 'DEF', hotkey: 'U', sprite: { sheet: 'gatehouse', rotations: 4 }, flags: ['wall', 'blocksVision'],
      desc: 'A wide gate that opens for your units only. Enemies on the ground can\'t see past it.',
    }),
    S({
      id: 'keep', faction: 'bulwark', category: 'defense', name: 'Keep', size: [3, 3],
      cost: { cash: 1200, materials: { steel: 80 } }, buildTimeSec: 25, hp: 6000, tier: 2, garrison: 10,
      tab: 'DEF', hotkey: 'C',
      desc: 'A fortress for 10 infantry: +1 range, half damage. Fire hurts them twice as much.',
    }),
  ],
  patch: {
    roster: ['shieldwall', 'mortar_team', 'sapper', 'rook', 'rampart_walker', 'siege_crawler', 'bastion_colossus', 'gyro_observer'],
    traits: [
      {
        id: 'fortify',
        name: 'Fortify',
        desc: 'Walls and turrets have 50% more HP and cost 25% fewer materials. Everything you repair mends 50% faster.',
        params: {},
        mods: [
          { of: ['walls', 'turrets'], pct: { hp: 150, materials: 75 } },
          { of: ['units', 'structures'], pct: { repairPct: 150 } },
        ],
      },
      {
        id: 'entrench',
        name: 'Entrench',
        desc: 'Troops on the ground that stay still for 3 s are Entrenched: +30% armor, +1 range. Moving breaks it.',
        params: { sec: 3 },
      },
      {
        id: 'bastion_walls',
        name: 'Bastion Walls',
        desc: 'Enemies on the ground can\'t see past your walls, and infantry can stand on the Large ones.',
        params: {},
      },
      {
        id: 'keep_towers',
        name: 'Keep Towers',
        desc: 'Your Core Towers have twice the HP, block the view like your walls, and 4 infantry can fire out of them.',
        params: {},
      },
    ],
    drawbacks: [
      {
        id: 'heavy_boots',
        name: 'Heavy Boots',
        desc: 'Your troops are 20% slower and cost 10% more.',
        params: {},
        mods: [{ of: ['troops'], pct: { speed: 80, cash: 110 } }],
      },
      {
        id: 'roster_exclude',
        name: 'No Combat Aircraft',
        desc: 'Nothing you fly carries a gun.',
        params: { ids: 'strike_jet,gunship' },
      },
    ],
  },
};
