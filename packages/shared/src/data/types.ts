// Data schemas (§23). All game content is data; code implements systems and trait hooks.
// Extensions beyond §23 are marked "EXT" and logged in docs/DECISIONS.md.

export type TileXY = { x: number; y: number };
export type Polygon = TileXY[];
export type Polyline = TileXY[];
export type ArmorClass = 'infantry' | 'light' | 'heavy' | 'air' | 'structure' | 'wall';
export type DamageType =
  | 'bullet'
  | 'explosive'
  | 'fire'
  | 'electric'
  | 'energy'
  | 'kinetic'
  | 'cryo'
  | 'acid'
  | 'flak';
export type MoveClass = 'foot' | 'wheeled' | 'tracked' | 'hover' | 'air' | 'burrowed';
export type MaterialId =
  | 'copper'
  | 'iron'
  | 'coal'
  | 'sand'
  | 'titanium'
  | 'latex'
  | 'water'
  | 'scrap'
  | 'aetherite'
  | 'rubber'
  | 'steel'
  | 'silicon'
  | 'circuits';
export type FactionId =
  | 'plunder'
  | 'fog_disciples'
  | 'iron_caravan'
  | 'brood'
  | 'voltwrights'
  | 'bulwark'
  | 'starfall'
  | 'cipher'
  | 'rimebound'
  | 'deepcore';

export interface Cost {
  cash?: number;
  materials?: Partial<Record<MaterialId, number>>;
}

export interface StatusApplication {
  status: StatusId;
  stacks?: number;
  durationTicks: number;
  /** EXT: effect magnitude (e.g. slow percent). */
  magnitude?: number;
}

/** EXT: more (or less) damage than usual against some targets; everything given must hold. */
export interface DamageBonus {
  /** Percent on top of the weapon's damage (−40: 40% less). */
  pct: number;
  vs?: ArmorClass;
  /** Up to this many tiles away. */
  within?: number;
  /** Where the target is as seen from the hull (COMBAT.bowDeg): before the bow or off one of the sides. */
  side?: 'ahead' | 'flank';
}

export interface WeaponDef {
  id: string;
  damageType: DamageType;
  /** Damage per shot. DPS = damage * 20 / cooldownTicks. */
  damage: number;
  cooldownTicks: number;
  range: number;
  minRange?: number;
  splashRadius?: number;
  targetsAir: boolean;
  targetsGround: boolean;
  projectile?: { speedTilesPerSec: number; arc?: boolean; interceptable?: boolean };
  chain?: { bounces: number; falloffPct: number };
  onHit?: StatusApplication[];
  /** EXT: charge time before firing (e.g. Railgun 4 s). */
  chargeTicks?: number;
  /** EXT: pierce in a line (Railgun). */
  pierce?: boolean;
  /** EXT: melee weapon (no projectile, range ≤ 1). */
  melee?: boolean;
  /** EXT: hits all enemy units in range at once, whichever it is after, and no buildings. */
  everybody?: boolean;
  bonus?: DamageBonus[];
}

export type AbilitySlot = 'Q' | 'E' | 'Z' | 'X' | 'C';

export interface AbilityDef {
  id: string;
  /** The key it is on; contraband has none. */
  hotkeySlot?: AbilitySlot;
  cooldownSec: number;
  /** EXT: it can be used so often in a row; each use is back `cooldownSec` after the one before it. */
  charges?: number;
  cost?: Cost;
  /** 'entity': a unit or a building. 'near': whatever it works on is nearest within `range`; there's nothing to aim. */
  targeting: 'none' | 'point' | 'unit' | 'structure' | 'entity' | 'self' | 'near';
  range?: number;
  /** EXT: takes so long, and the caster has to stay in range all the while; breaking off costs nothing. */
  channelSec?: number;
  params: Record<string, number | string | boolean>; // implemented in code by id
  /** EXT: display name / description for the UI. */
  name?: string;
  desc?: string;
  /** EXT: what it does in a few words, for whoever is aiming it; `{x}` stands for the parameter of that name. */
  brief?: string;
  /** EXT: hurts or hampers enemies: can't be used during the Grace Period, or on friends (§15). Everything else is for friends only. */
  hostile?: boolean;
  /** EXT: what it works on, any of these classes (data/classes.ts); without it, on whatever `targeting` says. */
  on?: string[];
  /** EXT: enemies who look on don't notice that it has been used. */
  quiet?: boolean;
  /** EXT: its picture on buttons, if not the one with the name of its id. */
  icon?: string;
}

/** EXT: what a unit turns into that sets itself up (§11.6 Deploy). It can't move then; the ability `deploy` is its button. */
export interface DeployDef {
  /** Seconds to set up and to pack up again. */
  setupSec: number;
  packSec: number;
  /** It makes a wall of itself, so many tiles long, across the way it looks: closed for enemies, who don't see past it. */
  wall?: number;
  /** Damage it takes is divided by 1 + this much percent. */
  armorPct?: number;
  /** Its weapons reach so many percent farther. */
  rangePct?: number;
  /** Guns it has only then, each with a target of its own, and where they stand, in tiles [ahead, to the right]. (They hit at once.) */
  guns?: { weapon: WeaponDef; at: readonly (readonly [number, number])[] };
}

export type ProducerKind = 'barracks' | 'war_factory' | 'airpad' | 'core' | 'guardian_bay';

export interface UnitDef {
  id: string;
  faction: FactionId | 'common';
  archetype: string;
  tier: 1 | 2 | 3;
  name: string;
  cost: Cost;
  buildTimeSec: number;
  supply: number;
  producedAt: ProducerKind;
  armor: ArmorClass;
  move: MoveClass;
  hp: number;
  speed: number;
  vision: number;
  detection?: number;
  stealth?: 'none' | 'stationary' | 'permanent' | 'burrow';
  weapons: WeaponDef[];
  abilities: AbilityDef[];
  transport?: { slots: number; accepts: ('infantry' | 'light')[] };
  flags?: string[]; // 'crushes', 'canCapture', 'harvester', 'guardian', 'tethered', ...
  sprite: { sheet: string; directions: 8 | 16; size: number };
  hotkey?: string;
  /** EXT: power upkeep (Guardians). */
  upkeepPU?: number;
  /** EXT: number of units produced per purchase (Broodling pairs). */
  count?: number;
  /** EXT: short role description for tooltips. */
  desc?: string;
  /** EXT: builder speed multiplier (Constructor Drone 0.5). */
  buildSpeed?: number;
  /** EXT: gold harvesting (Harvester). */
  harvest?: { capacity: number; ratePerSec: number };
  /** EXT: dollars for every enemy unit it kills, on top of the bounty. */
  killLoot?: number;
  /** EXT: a shield ahead of it takes `pct` percent off whatever comes from there: an arc this wide, in degrees. */
  frontShield?: { pct: number; arcDeg: number };
  deploy?: DeployDef;
  /** EXT: a power field around it, so many tiles wide, once it has stood still for so long (§15.5). */
  pylon?: { radius: number; afterSec: number };
  /** EXT: mends hurt units of this class (data/classes.ts) on its side. */
  mends?: { hpPerSec: number; on: string };
  /** EXT: 1% more damage for every so many PU/s that nobody on its owner's Main Grid needs, up to `maxPct`. */
  surplusBoost?: { perPU: number; maxPct: number };
  /** EXT: so much more damage for every other unit of its owner's within `radius` tiles whose weapon does this kind of
   *  damage and that has power in it, up to `maxPct`. Units of its own kind don't count. */
  fedBy?: { type: DamageType; radius: number; pct: number; maxPct: number };
  /** EXT: Pre-requisite structures beyond tier gating. */
  requires?: string[];
}

export type StructureCategory = 'command' | 'industry' | 'power' | 'defense' | 'special';

export interface StructureDef {
  id: string;
  faction: FactionId | 'common';
  category: StructureCategory;
  name: string;
  size: [number, number];
  cost: Cost;
  buildTimeSec: number;
  hp: number;
  powerUse?: number;
  powerGen?: number;
  storage?: Partial<Record<MaterialId, number>>;
  requires?: string[];
  unique?: boolean;
  minMatchTimeSec?: number;
  extractor?: { outputs: string[]; ratePerSec: number; terrain?: string };
  crafter?: {
    inputs: Partial<Record<MaterialId, number>>;
    outputs: Partial<Record<MaterialId, number>>;
    cycleSec: number;
  };
  turret?: WeaponDef;
  shield?: { radius: number; hp: number; regenPerSec: number };
  /** EXT: trades materials (§8.8): what it pays and asks, in percent of their value. */
  market?: { sellPct: number; buyPct: number; contraband?: boolean };
  /** EXT: mends its team's hurt units within `radius` tiles of its edge (Repair Depot, Airpad §9.2), at most `max` at once. */
  repair?: { pctPerSec: number; radius: number; max?: number; airOnly?: boolean };
  node?: { range: number; links: number };
  buildArea?: { radiusMult: number; minSpacing?: number }; // Core Tower: { radiusMult: 0.8, minSpacing: 6 }
  produces?: string[];
  garrison?: number;
  /** What it can do when told to. */
  ability?: AbilityDef;
  sprite: { sheet: string; rotations: 1 | 4 };
  hotkey?: string;
  /** EXT: sidebar tab (§18.3). */
  tab?: SidebarTab;
  /** EXT: tech tier gating (1 = none, 2 = Tech Lab, 3 = Advanced Lab). */
  tier?: 1 | 2 | 3;
  /** EXT: vision radius override (default 6). */
  vision?: number;
  /** EXT: detection radius. */
  detection?: number;
  /** EXT: armor class override ('wall' for walls). */
  armor?: ArmorClass;
  /** EXT: limit per player. */
  maxCount?: number;
  /** EXT: power input fuel / water consumption. */
  fuel?: { inputs: Partial<Record<MaterialId, number>>; perSec: number; alternatives?: boolean };
  /** EXT: battery capacity (PU). */
  batteryPU?: number;
  /** EXT: water storage capacity. */
  waterStorage?: number;
  /** EXT: blocks vehicles only (Tank Trap). */
  blocksVehiclesOnly?: boolean;
  /** EXT: gate (opens for owner/allies). */
  gate?: boolean;
  /** EXT: hidden from sidebar (Core, neutral sites). */
  hidden?: boolean;
  /** EXT: tooltip text. */
  desc?: string;
  /** EXT: placement terrain requirement ('water' for pumps, 'vent' for geothermal). */
  placeOn?: 'water' | 'vent' | 'aetherite' | 'any';
  /** EXT: misc flags ('noRotate', 'landmine', 'splashResist60', 'blocksVision', ...). */
  flags?: string[];
}

export type SidebarTab = 'CMD' | 'IND' | 'PWR' | 'DEF' | 'INF' | 'VEH' | 'AIR' | 'SPC';

/**
 * EXT: a trait's plain numbers. Everything that belongs to one of the classes in `of` (data/classes.ts: 'troops',
 * 'walls', 'role:core_tower'...) has these stats at so many percent of the common value ({ hp: 150, materials: 75 }).
 * `cash` and `materials` are the price; the other names are the stats sim/traits.ts modifyStat is asked for.
 */
export interface TraitMod {
  of: string[];
  pct: Record<string, number>;
}

export interface TraitDef {
  /** Code registers what is more than a number under this id (sim/traits.ts defineTrait); `params` are its numbers. */
  id: string;
  params: Record<string, number | string | boolean>;
  /** EXT: what is only numbers. */
  mods?: TraitMod[];
  /** EXT: name and one or two sentences for the lobby and the help. */
  name?: string;
  desc?: string;
}

export interface FactionDef {
  id: FactionId;
  name: string;
  tagline: string;
  palette: string[];
  difficulty: 1 | 2 | 3;
  commander: {
    tierNames: [string, string, string];
    statMods: Record<string, number>;
    signature: AbilityDef;
  };
  traits: TraitDef[];
  drawbacks: TraitDef[];
  uniqueStructures: string[];
  roster: string[];
  reskins: Record<string, string>;
  superweapon: string;
  /** EXT: one-line trait shown in the lobby, 3-line "how it plays". */
  headline?: string;
  howItPlays?: string[];
  ruleBent?: string;
  strength?: string;
  weakness?: string;
}

export type NeutralSiteType =
  | 'derrick'
  | 'comms_tower'
  | 'relic_site'
  | 'derelict_core'
  | 'aetherite_node'
  | 'magrail'
  | 'bank_vault'
  | 'dig_site'
  | 'spire'
  | 'fallen_star';

export interface MapDef {
  id: string;
  name: string;
  sizeClass: 'S' | 'M' | 'L' | 'XL';
  width: number;
  height: number;
  players: { recommended: [number, number]; max: number };
  biome: string;
  dayNight: boolean;
  hot?: boolean;
  cold?: boolean;
  windPU: [number, number];
  layout: {
    plateaus: Polygon[];
    ramps: Polyline[];
    water: Polygon[];
    rivers: Polyline[];
    roads: Polyline[];
    rails?: Polyline[];
    lava?: { path: Polyline; alternates: Polyline[] }[];
    forests: Polygon[];
    tallGrass: Polygon[];
    special: { type: string; area: Polygon }[];
  };
  resourceZones: { resource: string; area: Polygon; richness: number; patches: [number, number] }[];
  neutralSites: { type: NeutralSiteType; at: TileXY | TileXY[] }[];
  noDropZones: Polygon[];
  events: { id: string; params: Record<string, number | string> }[]; // tides, loot_train, eruption, ...
  staticOverride?: Partial<{
    startSec: number;
    phases: number;
    warnSec: number;
    shrinkSec: number;
    holdSec: number;
    finalRadius: number;
  }>;
  tiledOverrides?: string;
  /** EXT: base terrain fill and biome palette hint. */
  baseTerrain?: string;
  /** EXT: Worldscar uses special radii (veil 40, spacing 128). */
  isWorldscar?: boolean;
  /** EXT: short description for map picker. */
  desc?: string;
}

/** Status effects (§11.7). */
export type StatusId =
  | 'slow'
  | 'stun'
  | 'chill'
  | 'frozen'
  | 'burning'
  | 'emp'
  | 'drained'
  | 'overcharged'
  | 'revealed'
  | 'clouded'
  | 'haunted'
  | 'hacked'
  | 'corroded'
  | 'entrenched'
  | 'tether_lost'
  | 'glitched';

export interface RelicDef {
  id: string;
  name: string;
  desc: string;
  targeting: 'none' | 'point' | 'player';
}
