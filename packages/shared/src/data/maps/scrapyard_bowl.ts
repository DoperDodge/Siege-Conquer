import type { MapDef } from '../types';
import { circle, rect } from './helpers';

/**
 * §16.1 Scrapyard Bowl — Small · 96×96 · 2–4 players. Industrial junkyard inside a crater bowl.
 * Signature: The Compactor (central 12×12 pit) slams every 3:00 (10 s warning), 2,000 damage inside,
 * then spits ~150 scrap + $500.
 */
export const SCRAPYARD_BOWL: MapDef = {
  id: 'scrapyard_bowl',
  name: 'Scrapyard Bowl',
  sizeClass: 'S',
  width: 96,
  height: 96,
  players: { recommended: [2, 4], max: 4 },
  biome: 'junkyard',
  dayNight: false,
  windPU: [3, 6],
  baseTerrain: 'dirt',
  desc: 'A crater full of junk. The Compactor at the center holds the richest gold — and crushes everything every 3:00.',
  layout: {
    // Crater rim: cliffs around the edge (thin band of high ground the size of the map border).
    plateaus: [],
    ramps: [],
    water: [circle(22, 72, 3), circle(73, 23, 3)],
    rivers: [],
    roads: [
      // The ====== ring around the compactor (rail/road square from the ASCII sketch).
      [{ x: 30, y: 30 }, { x: 65, y: 30 }, { x: 65, y: 65 }, { x: 30, y: 65 }, { x: 30, y: 30 }],
      [{ x: 47, y: 8 }, { x: 47, y: 30 }],
      [{ x: 47, y: 65 }, { x: 47, y: 88 }],
      [{ x: 8, y: 47 }, { x: 30, y: 47 }],
      [{ x: 65, y: 47 }, { x: 88, y: 47 }],
    ],
    forests: [],
    tallGrass: [rect(12, 12, 8, 6), rect(76, 78, 8, 6)],
    special: [
      // Crater rim cliffs (the ^ border).
      { type: 'cliff', area: rect(0, 0, 96, 4) },
      { type: 'cliff', area: rect(0, 92, 96, 4) },
      { type: 'cliff', area: rect(0, 0, 4, 96) },
      { type: 'cliff', area: rect(92, 0, 4, 96) },
      // Metal plates around the compactor pit.
      { type: 'metal', area: rect(36, 36, 24, 24) },
      // Ruined scrap walls (## in the sketch) — rubble clusters.
      { type: 'rubble', area: rect(24, 18, 4, 3) },
      { type: 'rubble', area: rect(68, 18, 4, 3) },
      { type: 'rubble', area: rect(24, 75, 4, 3) },
      { type: 'rubble', area: rect(68, 75, 4, 3) },
      { type: 'rubble', area: rect(18, 34, 3, 4) },
      { type: 'rubble', area: rect(75, 58, 3, 4) },
    ],
  },
  resourceZones: [
    // Copper-rich everywhere.
    { resource: 'copper', area: rect(6, 6, 30, 30), richness: 1.4, patches: [2, 3] },
    { resource: 'copper', area: rect(60, 6, 30, 30), richness: 1.4, patches: [2, 3] },
    { resource: 'copper', area: rect(6, 60, 30, 30), richness: 1.4, patches: [2, 3] },
    { resource: 'copper', area: rect(60, 60, 30, 30), richness: 1.4, patches: [2, 3] },
    { resource: 'iron', area: rect(8, 8, 80, 80), richness: 0.9, patches: [4, 5] },
    { resource: 'coal', area: rect(8, 8, 80, 80), richness: 0.9, patches: [4, 5] },
    { resource: 'sand', area: rect(8, 8, 80, 80), richness: 0.8, patches: [3, 4] },
    // Gold: $$ in the corners of the sketch + the richest vein in the compactor pit.
    { resource: 'gold', area: rect(8, 8, 14, 14), richness: 1, patches: [1, 1] },
    { resource: 'gold', area: rect(74, 8, 14, 14), richness: 1, patches: [1, 1] },
    { resource: 'gold', area: rect(8, 74, 14, 14), richness: 1, patches: [1, 1] },
    { resource: 'gold', area: rect(74, 74, 14, 14), richness: 1, patches: [1, 1] },
    { resource: 'gold', area: rect(8, 40, 10, 16), richness: 0.7, patches: [1, 1] },
    { resource: 'gold', area: rect(78, 40, 10, 16), richness: 0.7, patches: [1, 1] },
    { resource: 'gold', area: rect(42, 42, 12, 12), richness: 1.5, patches: [1, 1] },
    // Scrap heaps everywhere (Salvagers shine).
    { resource: 'scrap', area: rect(8, 8, 80, 80), richness: 0.5, patches: [8, 10] },
    // Only 4 rubber trees.
    { resource: 'rubber_tree', area: rect(14, 64, 6, 6), richness: 0.1, patches: [1, 1] },
    { resource: 'rubber_tree', area: rect(76, 26, 6, 6), richness: 0.1, patches: [1, 1] },
  ],
  neutralSites: [
    { type: 'derrick', at: [{ x: 10, y: 47 }, { x: 84, y: 47 }] },
    { type: 'relic_site', at: { x: 46, y: 7 } },
    { type: 'derelict_core', at: { x: 46, y: 86 } },
    { type: 'aetherite_node', at: [{ x: 46, y: 46 }, { x: 52, y: 8 }] },
  ],
  noDropZones: [rect(34, 34, 28, 28)],
  events: [{ id: 'compactor', params: { x: 42, y: 42, size: 12, intervalSec: 180, warnSec: 10, damage: 2000, scrap: 150, cash: 500 } }],
};
