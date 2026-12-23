// PLUNDER (§15.1): "Everything's for sale. Especially yours."

import { reskin } from '../structures';
import type { FactionContent } from './content';

export const PLUNDER: FactionContent = {
  faction: 'plunder',
  structures: [
    reskin('exchange', {
      id: 'black_market',
      faction: 'plunder',
      name: 'Black Market',
      market: { sellPct: 85, buyPct: 120 },
      desc: 'Sell materials at 85%, buy at 120%.',
    }),
    reskin('core_tower', {
      id: 'claim_flag',
      faction: 'plunder',
      name: 'Claim Flag',
      cost: { cash: 250, materials: { copper: 30 } },
      buildTimeSec: 10,
      hp: 2400,
      desc: 'A Core Tower at half the price, up twice as fast, with 40% less HP.',
    }),
  ],
  patch: {
    traits: [
      {
        id: 'golden_hoard',
        name: 'Golden Hoard',
        desc: 'Cash and materials from every source ×1.75.',
        params: { incomePct: 175 },
      },
      {
        id: 'plunder_rights',
        name: 'Plunder Rights',
        desc: '+20% damage to Harvesters, Refineries, drills, Depots and Exchanges, and 10% of it comes out of their owner\'s cash into yours.',
        params: { target: 'economy', damagePct: 120, stealPct: 10 },
      },
      {
        id: 'claim_flags',
        name: 'Claim Flags',
        desc: 'Your Core Towers cost half, are up twice as fast and have 40% less HP.',
        params: {},
      },
    ],
    drawbacks: [
      {
        id: 'wanted',
        name: 'Wanted',
        desc: 'Enemies earn twice the bounty for your units and buildings.',
        params: { bountyPct: 200 },
      },
      {
        id: 'glittering_hoard',
        name: 'Glittering Hoard',
        desc: 'Enemy Locators find you with half the error.',
        params: {},
        mods: [{ of: ['role:core'], pct: { locatorErrorPct: 50 } }],
      },
      {
        id: 'glass_cannons',
        name: 'Glass Cannons',
        desc: 'Your troops have 15% less HP.',
        params: {},
        mods: [{ of: ['troops'], pct: { hp: 85 } }],
      },
    ],
  },
};
