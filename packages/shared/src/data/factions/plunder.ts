// PLUNDER (§15.1): "Everything's for sale. Especially yours."

import { reskin } from '../structures';
import { U } from '../units';
import { weapon } from '../weapons';
import type { FactionContent } from './content';

export const PLUNDER: FactionContent = {
  faction: 'plunder',
  units: [
    U({
      id: 'deckhand', faction: 'plunder', archetype: 'light_inf', tier: 1, name: 'Deckhand', hotkey: 'D',
      cost: { cash: 90 }, buildTimeSec: 8, supply: 1, producedAt: 'barracks',
      armor: 'infantry', move: 'foot', hp: 100, speed: 1.4, vision: 7,
      weapons: [weapon('scattergun', 'bullet', 10, 4, { cooldownTicks: 16, bonus: [{ pct: 50, vs: 'infantry', within: 2 }] })],
      killLoot: 10,
      desc: 'Light infantry. +50% damage to infantry within 2 tiles, $10 for every unit killed.',
    }),
    U({
      id: 'scrapjack', faction: 'plunder', archetype: 'light_veh', tier: 1, name: 'Scrapjack', hotkey: 'J',
      cost: { cash: 450 }, buildTimeSec: 12, supply: 2, producedAt: 'war_factory',
      armor: 'light', move: 'wheeled', hp: 280, speed: 2.9, vision: 9,
      weapons: [weapon('junk_cannon', 'kinetic', 16, 6, { cooldownTicks: 20, projectile: { speedTilesPerSec: 14 } })],
      abilities: [{
        id: 'harpoon', hotkeySlot: 'Z', cooldownSec: 15, targeting: 'unit', on: ['ground_vehicles'], range: 6, hostile: true,
        params: { slowPct: 50, slowSec: 6, dragTiles: 2, dragTilesPerSec: 4 },
        name: 'Harpoon', desc: 'Drags a vehicle or Harvester 2 tiles closer and halves its speed for 6 s.',
        brief: 'Pulls it {dragTiles} tiles, -{slowPct}% speed for {slowSec}s',
      }],
      desc: 'Fast raider that harpoons vehicles.',
    }),
    U({
      id: 'cutthroat', faction: 'plunder', archetype: 'special_inf', tier: 2, name: 'Cutthroat', hotkey: 'C',
      cost: { cash: 600 }, buildTimeSec: 17, supply: 2, producedAt: 'barracks',
      armor: 'infantry', move: 'foot', hp: 120, speed: 1.4, vision: 8, stealth: 'stationary',
      weapons: [weapon('flintlock', 'bullet', 15, 5, { cooldownTicks: 20 })],
      abilities: [{
        id: 'heist', hotkeySlot: 'Z', cooldownSec: 0, targeting: 'structure', on: ['role:refinery', 'role:exchange', 'role:core'], range: 1.5, hostile: true,
        params: { cashPct: 25, maxCash: 4000 },
        name: 'Heist', desc: 'Enters an enemy Refinery, Exchange or Core and takes 25% of its owner\'s cash, up to $4,000. It doesn\'t come back.',
        brief: 'Takes {cashPct}% of their cash, ${maxCash} at most',
      }],
      desc: 'Thief, unseen while it stands still.',
    }),
    U({
      id: 'broadside', faction: 'plunder', archetype: 'main', tier: 2, name: 'Broadside', hotkey: 'B',
      cost: { cash: 1000 }, buildTimeSec: 20, supply: 3, producedAt: 'war_factory',
      armor: 'heavy', move: 'hover', hp: 750, speed: 1.6, vision: 8,
      weapons: [weapon('side_cannons', 'explosive', 35, 6, { cooldownTicks: 40, projectile: { speedTilesPerSec: 16 }, bonus: [{ pct: 60, side: 'flank' }, { pct: -40, side: 'ahead' }] })],
      desc: 'Hovering gun deck, crosses water. +60% damage to what is on its flanks, −40% to what is ahead.',
    }),
    U({
      id: 'magpie', faction: 'plunder', archetype: 'light_air', tier: 2, name: 'Magpie', hotkey: 'M',
      cost: { cash: 900 }, buildTimeSec: 18, supply: 3, producedAt: 'airpad',
      armor: 'air', move: 'air', hp: 250, speed: 3.5, vision: 10,
      weapons: [weapon('popgun', 'bullet', 8, 5, { air: true })],
      flags: ['collector', 'fastClaim'],
      desc: 'Fetches caches, Vaults, cash drops and wrecks within 10 tiles by itself, twice as fast as others. Weak gun.',
    }),
    U({
      id: 'kraken', faction: 'plunder', archetype: 't3', tier: 3, name: 'Kraken', hotkey: 'K',
      cost: { cash: 3400 }, buildTimeSec: 45, supply: 8, producedAt: 'war_factory',
      armor: 'heavy', move: 'hover', hp: 3200, speed: 1.0, vision: 10,
      weapons: [weapon('deck_guns', 'explosive', 110, 8, { cooldownTicks: 20, splash: 1 })],
      abilities: [{
        id: 'grapple', hotkeySlot: 'Z', cooldownSec: 20, targeting: 'point', on: ['ground_units'], range: 8, hostile: true,
        params: { radius: 3, targets: 3, dragTilesPerSec: 8, stopTiles: 2 },
        name: 'Grapple', desc: 'Pulls up to 3 enemies around the spot right up to it.',
        brief: 'Pulls up to {targets} of them in',
      }],
      transport: { slots: 6, accepts: ['infantry'] },
      flags: ['crushes', 'crushesWalls'],
      desc: 'Hovering dreadnought, crosses water, carries 6 infantry.',
    }),
  ],
  structures: [
    reskin('exchange', {
      id: 'black_market',
      faction: 'plunder',
      name: 'Black Market',
      market: { sellPct: 85, buyPct: 120, contraband: true },
      desc: 'Sell materials at 85%, buy at 120%. Deals in contraband and pays for Relics.',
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
    roster: ['deckhand', 'scrapjack', 'cutthroat', 'broadside', 'magpie', 'kraken'],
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
