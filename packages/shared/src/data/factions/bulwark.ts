// BULWARK (§15.6): "Let them break upon us."

import type { StructureDef } from '../types';
import { COMMON_STRUCTURES, S, reskin } from '../structures';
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
