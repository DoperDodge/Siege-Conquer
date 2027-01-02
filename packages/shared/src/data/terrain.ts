import type { MoveClass } from './types';

/**
 * Terrain types (§12.6). The numeric id is what TileMap.terrain stores (Uint8Array).
 * Speed multipliers are integer percents; 0 = impassable for that movement class.
 */
export enum T {
  Grass = 0,
  Dirt = 1,
  Road = 2,
  Sand = 3,
  DarkSand = 4,
  Snow = 5,
  Mud = 6,
  ShallowWater = 7,
  DeepWater = 8,
  ThinIce = 9,
  ThickIce = 10,
  Forest = 11,
  TallGrass = 12,
  Rubble = 13,
  Cliff = 14,
  Ramp = 15,
  Lava = 16,
  Vent = 17,
  Rail = 18,
  RailCrossing = 19,
  RubberTree = 20,
  Ash = 21,
  Basalt = 22,
  SaltFlat = 23,
  Metal = 24, // industrial floor plates (Scrapyard), behaves like road
  Ruins = 25, // garrisonable ruin floor / building husk (blocks like rubble but blocks LOS)
  Scorch = 26, // landing scorch decal ground
  Count = 27,
}

export interface TerrainDef {
  id: T;
  name: string;
  /** Speed percent per movement class (Air always 100). 0 = impassable. */
  speed: Record<Exclude<MoveClass, 'air' | 'burrowed'>, number>;
  buildable: boolean;
  /** Pumps may be placed here. */
  water?: boolean;
  deepWater?: boolean;
  landable: boolean;
  blocksLOS?: boolean;
  /** Infantry stealth in tall grass. */
  tallGrass?: boolean;
  /** Lava damages hover units 10% HP/s. */
  lava?: boolean;
  /** Thin ice cracks under Heavy units. */
  thinIce?: boolean;
  /** Sand drills can extract sand anywhere on it. */
  sandy?: boolean;
  cold?: boolean;
  /** Elevation edge. */
  cliff?: boolean;
  ramp?: boolean;
  vent?: boolean;
  rail?: boolean;
  /** Commander / drones can clear (trees). */
  clearable?: boolean;
  /** Placeholder palette color (index into master palette). */
  color: number;
}

const s = (foot: number, wheeled: number, tracked: number, hover: number) => ({ foot, wheeled, tracked, hover });

// Colors reference indices in assets/palettes/master.ts (Resurrect-64 based).
export const TERRAIN: TerrainDef[] = [
  { id: T.Grass, name: 'Grass', speed: s(100, 100, 100, 100), buildable: true, landable: true, color: 30 },
  { id: T.Dirt, name: 'Dirt', speed: s(100, 100, 100, 100), buildable: true, landable: true, color: 21 },
  { id: T.Road, name: 'Road', speed: s(110, 125, 115, 110), buildable: true, landable: true, color: 2 },
  { id: T.Sand, name: 'Sand', speed: s(90, 80, 90, 100), buildable: true, landable: true, sandy: true, color: 23 },
  { id: T.DarkSand, name: 'Dark sand', speed: s(90, 80, 90, 100), buildable: true, landable: true, sandy: true, color: 22 },
  { id: T.Snow, name: 'Snow', speed: s(90, 85, 90, 100), buildable: true, landable: true, cold: true, color: 8 },
  { id: T.Mud, name: 'Mud', speed: s(65, 50, 70, 100), buildable: false, landable: false, color: 24 },
  { id: T.ShallowWater, name: 'Shallow water', speed: s(60, 40, 50, 100), buildable: false, water: true, landable: false, color: 47 },
  { id: T.DeepWater, name: 'Deep water', speed: s(0, 0, 0, 100), buildable: false, water: true, deepWater: true, landable: false, color: 46 },
  { id: T.ThinIce, name: 'Thin ice', speed: s(90, 90, 90, 100), buildable: false, landable: false, thinIce: true, cold: true, color: 48 },
  { id: T.ThickIce, name: 'Thick ice', speed: s(90, 90, 90, 100), buildable: false, landable: false, cold: true, color: 44 },
  { id: T.Forest, name: 'Forest', speed: s(70, 0, 0, 0), buildable: false, landable: true, blocksLOS: true, clearable: true, color: 29 },
  { id: T.TallGrass, name: 'Tall grass', speed: s(90, 100, 100, 100), buildable: true, landable: true, tallGrass: true, color: 32 },
  { id: T.Rubble, name: 'Rubble', speed: s(80, 60, 80, 100), buildable: false, landable: false, color: 36 },
  { id: T.Cliff, name: 'Cliff', speed: s(0, 0, 0, 0), buildable: false, landable: false, cliff: true, blocksLOS: true, color: 1 },
  { id: T.Ramp, name: 'Ramp', speed: s(90, 90, 90, 90), buildable: false, landable: false, ramp: true, color: 4 },
  { id: T.Lava, name: 'Lava', speed: s(0, 0, 0, 100), buildable: false, landable: false, lava: true, color: 16 },
  { id: T.Vent, name: 'Vent', speed: s(100, 100, 100, 100), buildable: false, landable: false, vent: true, color: 11 },
  { id: T.Rail, name: 'Rail track', speed: s(100, 0, 0, 100), buildable: false, landable: false, rail: true, color: 5 },
  { id: T.RailCrossing, name: 'Level crossing', speed: s(100, 100, 100, 100), buildable: false, landable: false, rail: true, color: 3 },
  { id: T.RubberTree, name: 'Rubber tree', speed: s(70, 0, 0, 0), buildable: false, landable: true, blocksLOS: true, clearable: true, color: 31 },
  { id: T.Ash, name: 'Ash', speed: s(100, 100, 100, 100), buildable: true, landable: true, color: 35 },
  { id: T.Basalt, name: 'Basalt', speed: s(100, 100, 100, 100), buildable: true, landable: true, color: 34 },
  { id: T.SaltFlat, name: 'Salt flat', speed: s(100, 100, 100, 100), buildable: true, landable: true, color: 38 },
  { id: T.Metal, name: 'Metal plates', speed: s(110, 125, 115, 110), buildable: true, landable: true, color: 6 },
  { id: T.Ruins, name: 'Ruins', speed: s(0, 0, 0, 0), buildable: false, landable: false, blocksLOS: true, color: 5 },
  { id: T.Scorch, name: 'Scorched ground', speed: s(100, 100, 100, 100), buildable: true, landable: true, color: 0 },
];

export function terrainSpeedPct(t: number, move: MoveClass): number {
  if (move === 'air') return 100;
  if (move === 'burrowed') {
    const d = TERRAIN[t];
    return d.water || d.lava || d.cliff ? 0 : 100;
  }
  return TERRAIN[t].speed[move];
}

/** Ore overlay types stored in TileMap.ore (Uint8Array). */
export enum Ore {
  None = 0,
  Copper = 1,
  Iron = 2,
  Coal = 3,
  Titanium = 4,
  Gold = 5,
  Scrap = 6,
  Aetherite = 7,
}

export const ORE_MATERIAL = ['', 'copper', 'iron', 'coal', 'titanium', 'gold', 'scrap', 'aetherite'] as const;
export const ORE_COLOR = [0, 13, 37, 0, 41, 18, 5, 53];
export const ORE_NAMES = ['None', 'Copper ore', 'Iron ore', 'Coal', 'Titanium ore', 'Gold vein', 'Scrap heap', 'Aetherite'];
