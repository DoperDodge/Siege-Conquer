// Balance constants (§0–§14). Every number here is a starting value for playtesting, not sacred.
// Systems must read numbers from here (or other data files), never hard-code them.

import type { MaterialId } from './types';

export type SizeClass = 'S' | 'M' | 'L' | 'XL';

// ---------------------------------------------------------------- Match flow (§3)
export const DROP_PHASE_SEC = 30;
export const DROP_RESOLVE_SEC = 4; // −0:04 → 0:00 landing animation
/** §4.4: pods hit the ground 2.5 s into the landing (±0.3 s per player, §3.1), cores unfold until touchdown. */
export const POD_DESCENT_TICKS = 50;
export const POD_STAGGER_TICKS = 6;
export const LANDING_ANIM_SEC = 4;
export const GRACE_DEFAULT_SEC = 300;
export const GRACE_MIN_SEC = 180;
export const GRACE_MAX_SEC = 600;
export const GRACE_WARN_BEFORE_SEC = 30; // 4:30 VOX + veil flicker
export const LOCATOR_UNLOCK_SEC = 300;
export const LOCATOR_INTERVAL_DEFAULT_SEC = 150;
export const LOCATOR_FIRST_PULSE_SEC = 30;

/** Exile Protocol cutoff (§3.1 / §13.5). */
export const EXILE_CUTOFF_SEC: Record<SizeClass, number> = { S: 1800, M: 1800, L: 2700, XL: 3600 };
/** Exposure times (§3.1). Worldscar overrides to 90:00, The Continent 75:00. */
export const EXPOSURE_SEC: Record<SizeClass, number> = { S: 1800, M: 2700, L: 3600, XL: 4500 };
export const EXPOSURE_WORLDSCAR_SEC = 5400;
export const EXPOSURE_WARN_SEC = 60;

// ---------------------------------------------------------------- Drop (§4)
export const DROP_EDGE_MARGIN = 10;
export const DROP_NEUTRAL_EXCLUSION = 12;
export const DROP_ENEMY_SPACING: Record<SizeClass, number> = { S: 40, M: 56, L: 72, XL: 96 };
export const DROP_ENEMY_SPACING_WORLDSCAR = 128;
export const DROP_TEAMMATE_SPACING = 16;
export const CORE_SIZE = 4;

// ---------------------------------------------------------------- Grace / Build Area radius (§5, §9.1)
export const CORE_RADIUS: Record<SizeClass, number> = { S: 18, M: 24, L: 30, XL: 36 };
export const CORE_RADIUS_WORLDSCAR = 40;
export const CORE_RADIUS_TIER_MULT = [1, 1, 1.1, 1.2]; // index by tier
export const CORE_TOWER_RADIUS_MULT = 0.8;
export const CORE_TOWER_MIN_SPACING = 6;
export const NO_BUILD_NEAR_ENEMY_CORE = 12;

// ---------------------------------------------------------------- Locator (§6)
export const LOCATOR = {
  baseError: 10,
  errorPerTile: 0.08,
  baseClamp: [10, 48] as [number, number],
  modClamp: [6, 64] as [number, number],
  phaseScannerError: 2,
  pauseBelowSatisfaction: 0.5,
  pingBrightSec: 30,
  jammerRadius: 30,
  jammerErrorMult: 1.5,
  jammerSkipPct: 25,
  phasedArrayMult: 0.7,
  dataSpireMult: 0.5,
  dataSpireIntervalSec: 90,
  dataSpireBuildFromSec: 240,
  deepScanRadius: 40,
  armyBuckets: [
    { max: 10, label: 'Small' },
    { max: 30, label: 'Medium' },
    { max: 70, label: 'Large' },
    { max: Infinity, label: 'Huge' },
  ],
  /** Pings on these factions show where their Core was this many seconds ago (§6.3, Iron Caravan). */
  stalePingSec: { iron_caravan: 60 } as Partial<Record<string, number>>,
  /** Core positions are sampled this often for stale pings (D-BR-2). */
  trailSampleSec: 5,
  /** Intel (cache roll, §13.2): pings the 2 nearest enemy cores at E ×0.5. */
  intelTargets: 2,
  intelErrorMult: 0.5,
};

// ---------------------------------------------------------------- Commander (§7)
export const COMMANDER_TIERS = [
  null,
  { hp: 400, speed: 4.0, buildSpeed: 1.0, buildRange: 10, mine: ['copper', 'iron', 'coal', 'sand', 'gold'], cargo: 30, goldCargo: 50, dps: 18, range: 6, vision: 10, detection: 0, payload: false, sizePx: 16 },
  { hp: 700, speed: 4.5, buildSpeed: 1.5, buildRange: 12, mine: ['copper', 'iron', 'coal', 'sand', 'gold', 'titanium'], cargo: 60, goldCargo: 100, dps: 32, range: 7, vision: 11, detection: 4, payload: false, sizePx: 20 },
  { hp: 1100, speed: 5.0, buildSpeed: 2.0, buildRange: 14, mine: ['copper', 'iron', 'coal', 'sand', 'gold', 'titanium', 'aetherite'], cargo: 100, goldCargo: 200, dps: 55, range: 8, vision: 12, detection: 6, payload: true, sizePx: 24 },
] as const;
export const COMMANDER = {
  boostMult: 1.6,
  boostSec: 2.5,
  boostCooldownSec: 12,
  flareRange: 20,
  flareRadius: 8,
  flareSec: 6,
  flareCooldownSec: 25,
  assistIdleSec: 3,
  assistRadius: 20,
  mineRange: 3,
  mineRatePerSec: 1,
  mineGoldRatePerSec: 5,
  depositRange: 6,
  repairPctPerSec: 2,
  repairCostFrac: 0.25,
  respawnBaseSec: 10,
  respawnPerDeathSec: 5,
  respawnMaxSec: 40,
  killBounty: [0, 400, 800, 1200],
  payloadSpeedMult: 0.75,
  wreckHoverSec: 2,
};

// ---------------------------------------------------------------- Build beam (§7.4)
export const BUILD = {
  droneSpeed: 0.5,
  maxStackSpeed: 3.0,
  minHpFrac: 0.1,
  brokeVoxCooldownSec: 20,
  sellSec: 2,
  sellCashRefund: 0.5,
  sellMaterialRefund: 0.75,
};

// ---------------------------------------------------------------- Economy (§8)
export const STARTING_RESOURCES = {
  low: { cash: 1500, copper: 200, iron: 50, coal: 40, sand: 20 },
  normal: { cash: 2500, copper: 300, iron: 100, coal: 80, sand: 50 },
  high: { cash: 5000, copper: 500, iron: 200, coal: 150, sand: 100 },
  rich: { cash: 10000, copper: 1000, iron: 400, coal: 300, sand: 200 },
} as const;
export type StartingResources = keyof typeof STARTING_RESOURCES;

export const CORE_TIERS = [
  null,
  { hp: 8000, stipend: 3, power: 10, supply: 60, storage: 1500, guardianCap: 12, droneCap: 4 },
  { hp: 12000, stipend: 4, power: 15, supply: 120, storage: 4000, guardianCap: 20, droneCap: 6, upgradeCost: { cash: 3000, materials: { copper: 400, steel: 200, silicon: 100 } }, upgradeSec: 60, requires: 'tech_lab' },
  { hp: 16000, stipend: 5, power: 20, supply: 180, storage: 10000, guardianCap: 30, droneCap: 8, upgradeCost: { cash: 6000, materials: { steel: 600, circuits: 300, aetherite: 100 } }, upgradeSec: 90, requires: 'advanced_lab' },
] as const;
export const CORE_UPGRADING_DAMAGE_MULT = 1.25;
export const CORE_WATER_STORAGE = 500;

export const ECON = {
  refineryGoldValue: 1.15,
  coreGoldValue: 1.0,
  killBountyFrac: 0.2,
  structureKillFrac: 0.2,
  structureWreckMaterialFrac: 0.3,
  eliminationCashFrac: 0.2,
  derrickPerSec: 6,
  goldTileAmountSM: 400,
  goldTileAmountLXL: 600,
  veinHeartRegrow: 20,
  veinHeartRegrowSec: 10,
  harvesterCapacity: 600,
  harvesterRatePerSec: 30,
  harvesterCap: 8,
  isolatedBuffer: 50,
  flushRatePerSec: 50,
  waterBoostMult: 1.5,
  waterBoostUse: 1,
  coolantUse: 0.5,
  coolantFireRateMult: 1.3,
  idleTurretPowerFrac: 0.2,
  lowPowerVoxSec: 3,
  depotStorage: 300,
  waterTankStorage: 1000,
  vehicleWreckScrapDiv: 20,
  vehicleWreckSec: 60,
  structureWreckSec: 90,
  rebuildGhostSec: 180,
};

/** Mass Driver (§8.5.7, §9.4). */
export const MASS_DRIVER = {
  /** Tiles, middle to middle. */
  range: 60,
  /** Items in a bundle, one bundle every `everySec` (× power satisfaction). */
  bundle: 40,
  everySec: 2,
  bundleHp: 50,
  // EXT (D-ECON-11): numbers the plan leaves open.
  speedTilesPerSec: 10,
  /** Percent of its load that goes to whoever shoots a bundle down. */
  piracyPct: 50,
  /** "Supply bundle lost." at most this often. */
  alertSec: 15,
};

/** Material base values in $ (§8.4). Water is not tradable (null). Aetherite sell-only. */
export const MATERIAL_VALUE: Record<MaterialId, number | null> = {
  copper: 1,
  iron: 1.5,
  coal: 1,
  sand: 0.5,
  titanium: 4,
  latex: 1.5,
  water: null,
  scrap: 0.5,
  aetherite: 25,
  rubber: 4,
  steel: 5,
  silicon: 4,
  circuits: 12,
};
export const MATERIALS: MaterialId[] = [
  'copper', 'iron', 'coal', 'sand', 'titanium', 'latex', 'water', 'scrap', 'aetherite', 'rubber', 'steel', 'silicon', 'circuits',
];
export const RAW_MATERIALS: MaterialId[] = ['copper', 'iron', 'coal', 'sand', 'titanium', 'latex', 'scrap', 'aetherite'];
export const MATERIAL_SHORT: Record<MaterialId, string> = {
  copper: 'Cu', iron: 'Fe', coal: 'C', sand: 'Sa', titanium: 'Ti', latex: 'Lx', water: 'H2O', scrap: 'Sc', aetherite: 'Ae', rubber: 'Rb', steel: 'St', silicon: 'Si', circuits: 'Ci',
};

// ---------------------------------------------------------------- Production (§9.6)
export const PRODUCTION = {
  maxQueue: 15,
  extraFactoryBonus: 0.5,
  maxSpeedMult: 2.5,
};

// ---------------------------------------------------------------- Healing structures (§7.2, §10.2)
/** Healing by percentages (the commander's beam, repair mode, Menders) counts at most this much of a structure's max HP.
 *  Uncapped, a Core with its 8,000 to 16,000 HP and no price heals faster than a whole army can shoot. */
export const HEAL_HP_COUNTED = 2500;

// ---------------------------------------------------------------- Unit repairs (§9.2)
/** Repair Depots and Airpads work once every `everySec`; a full repair costs `costPct` % of the unit's price. */
export const UNIT_REPAIR = { everySec: 1, costPct: 25 };

// ---------------------------------------------------------------- Defenses (§10.1, §10.2)
export const DEFENSES = {
  /** Shield Projector draws +20 PU/s while absorbing; 12 s reboot when broken. */
  shieldAbsorbExtraPU: 20,
  shieldRebootSec: 12,
  /** Ticks after the last absorbed hit that still count as "absorbing" for power. */
  shieldAbsorbHoldTicks: 20,
  menderRadius: 6,
  menderHealPct: 8,
  menderIntervalSec: 3,
  landmineDamage: 300,
  landmineMax: 30,
  pointDefenseRange: 6,
  pointDefenseDropPodPct: 25,
  energyBarrierMaxGap: 6,
  energyBarrierPairPU: 8,
  energyBarrierMinSatPct: 50,
  /** EXT (D-BUILD-15): a beam rises this long after its emitters are ready. */
  energyBarrierRaiseSec: 1,
  coolantFireRatePct: 130,
  // EXT (D-COMBAT-*): numbers the plan leaves open.
  /** Point Defense shoots down one projectile per this many ticks (× power satisfaction). */
  pointDefenseCooldownTicks: 10,
  /** Coolant draws 0.5 water/s from the Grid while the turret is engaged (milli per tick). */
  coolantWaterPerTick: 25,
};

// ---------------------------------------------------------------- Guardians (§10.3)
export const GUARDIAN = {
  tetherRange: 10,
  tetherLostSpeedMult: 0.5,
  tetherLostHpPctPerSec: 5,
  guardRadius: 8,
  killPayFrac: 0.2,
};

// ---------------------------------------------------------------- Unit behavior (§11.6) — EXT numbers (D-BEHAV-*)
export const BEHAVIOR = {
  /** Units without a target look for one this often (staggered by unit id). */
  acquireTicks: 5,
  /** Who stops for what others fight (D-BEHAV-18): whoever is this near to them. */
  standByTiles: 8,
  /** A chase re-issues its move at most this often (also the re-path cadence for escorts and approaches). */
  chaseRepathTicks: 10,
  /**
   * Whoever has no way to an enemy breaks through what is in between. It looks for the best place once it is this near to
   * where it wants to get, or can't get any nearer, and reckons with this much more way per 100 HP to shoot down. It joins
   * others of its side that have begun within so many tiles, and looks at most this often whether there is a way by now.
   */
  breachLookTiles: 40,
  breachTilesPer100Hp: 2,
  breachJoinTiles: 8,
  breachRetryTicks: 40,
  /** Guard stance, attack-move and patrol give up a chase this far (tiles) past their guard radius / start. */
  leashExtraTiles: 4,
  /** Guard stance: walk back to the post when pushed or lured farther than this (tiles). */
  anchorSlackTiles: 1.5,
  /** Guard order on a unit (escort): stay within this many tiles of it. */
  escortTiles: 2,
  /** Formation moves keep offsets up to this radius from the group center (tiles). */
  formationMaxTiles: 6,
  /** Plain group moves pack the group's layout into about this many tiles per √units. */
  packTilesPerSqrt: 0.6,
  /** Units interact with a structure (capture, garrison) within this many tiles of its footprint. */
  interactTiles: 1.5,
  /** A group sent into a building also mans those within this many tiles of its middle once it is full. */
  postTiles: 10,
  /** Units board a transport within this many tiles of it. */
  boardTiles: 1.5,
  /** Hurt units that found no room by a Repair Depot push in again this often, this many times. */
  repairRetryTicks: 40,
  repairTries: 5,
  /** Waypoint queue length cap per unit. */
  maxQueue: 16,
  /** Repair Drone (§10.3): beam range, heal rate, search radius around its post (tiles). */
  repairDroneRangeTiles: 3,
  repairDroneHpPerSec: 25,
  repairDroneScanTiles: 12,
  /** Units that mend others (§15.5 Linesman) do it from this near (tiles, between their middles). */
  mendTiles: 2,
  /** Units that fetch what lies about (§15.1 Magpie): how far from their post (tiles). */
  collectTiles: 10,
  /** Units with their guns along the sides turn one of them to the enemy this fast (angle units per tick, 1024 = 360°). */
  sideTurn: 6,
  /** Armed neutral units within this many tiles of a site block an Engineer capture ("clear any guards first", §13.1). */
  captureGuardTiles: 8,
  /** Never captured: Cores, Locators, Superweapons (§11.3), and sites that are taken another way (relic, derelict Core, dig). */
  captureNever: ['core', 'locator_array', 'superweapon', 'relic_site', 'derelict_core', 'dig_site'] as readonly string[],
  /** An enemy's building can be captured below this much of its HP (§11.3). */
  captureBelowPct: 50,
  /** Capture channel by structure (Ancient Spire 20 s, §16); every other capture is instant (C&C). */
  captureSec: { ancient_spire: 20 } as Record<string, number>,
  /** Guardians re-check their tether this often; clamped move orders stop this far inside its edge (tiles). */
  tetherCheckTicks: 5,
  tetherSlackTiles: 0.5,
};

// ---------------------------------------------------------------- Combat (§11)
export const COMBAT = {
  infantryPerTile: 5,
  crushDodgePct: 50,
  guardStanceRadius: 8,
  vetXpWindowSec: 10,
  veterancy: [
    { rank: 'rookie', xpMult: 0, dmg: 0, hp: 0, regen: 0, range: 0 },
    { rank: 'veteran', xpMult: 1, dmg: 10, hp: 10, regen: 0, range: 0 },
    { rank: 'elite', xpMult: 2, dmg: 20, hp: 20, regen: 1, range: 0 },
    { rank: 'heroic', xpMult: 4, dmg: 30, hp: 30, regen: 2, range: 1 },
  ],
  burningPctPerSec: 2,
  burningSec: 5,
  chillStacksToFreeze: 3,
  frozenSec: 1.5,
  corrodePctPerStack: 15,
  entrenchArmorPct: 30,
  highGroundRangeBonus: 1,
  /** Up to this far off the bow a target is ahead of a unit, as far off the stern behind it; else on its flank. */
  bowDeg: 45,
  stealthProximityTiles: 1.5,
  stealthRevealAfterFireSec: 2,
  garrisonDamageTaken: 0.5,
  fireVsGarrisonMult: 2,
  transportOverkillShare: 0.5,
  unitSelfDestructSec: 10,
  // EXT (D-COMBAT-*): numbers the plan leaves open.
  /** Chill: −15% speed per stack until it freezes. */
  chillSlowPctPerStack: 15,
  /** Slow without an explicit magnitude. */
  slowDefaultPct: 30,
  corrodeMaxStacks: 4,
  /** Arc chains jump to the next enemy within this many tiles. */
  chainRangeTiles: 3,
  /** Splash damage at the edge of the radius, percent of the center. */
  splashEdgePct: 50,
  /** Turrets re-scan for a better target this often (staggered by id). */
  turretScanTicks: 5,
  /** Landmines trigger on hostile ground units within this radius (sub-units = tiles × 4096). */
  landmineTriggerTiles: 0.75,
  landmineSplashTiles: 1,
  /** Railgun pierce: entities within this many tiles of the beam line are hit. */
  pierceHalfWidthTiles: 0.6,
  /** Aegis Drone bubble: radius, HP, regen/s, reboot after breaking. */
  aegisRadius: 3,
  aegisHp: 400,
  aegisRegenPerSec: 20,
  aegisRebootSec: 12,
  /** Garrisoned units inside a destroyed building take this % of their max HP (§11.9). */
  garrisonEjectDamagePct: 25,
  /** Veterancy self-repair needs this long without damage or firing (§11.5 "out of combat"). */
  outOfCombatSec: 5,
};

// ---------------------------------------------------------------- Fog (§12)
export const VISION = {
  infantry: 7,
  lightVehicle: 9,
  heavyVehicle: 8,
  aircraft: 10,
  structure: 6,
  core: 12,
  commsArray: 14,
  sensorTower: 10,
  forestInsideVision: 2,
  tallGrassStealthBeyond: 2,
  nightVisionPenalty: 2,
  nightVisionMin: 3,
  updateEveryTicks: 2,
  lowGroundSeeIntoHighTiles: 1,
  /** 'stationary' stealth kicks in after this long without moving (§11.8). */
  stationaryStealthSec: 1,
  /** Structures under construction (and packed ones) see this far (D-VIS-4). */
  constructionVision: 2,
  /** Turrets see their weapon range + this (§12.2). */
  turretVisionBonus: 1,
  /** Clouded status: vision −50% (§11.7). */
  cloudedVisionPct: 50,
};
export const DAY_NIGHT = { daySec: 480, nightSec: 240, solarNightMult: 0.2 };

// ---------------------------------------------------------------- BR systems (§13)
export const CACHES = {
  firstWaveSec: 360,
  announceSec: 45,
  intervalSec: { S: 240, M: 240, L: 210, XL: 180 } as Record<SizeClass, number>,
  perWave: { S: 1, M: 2, L: 2, XL: 3 } as Record<SizeClass, number>,
  perWaveWorldscar: 4,
  minDistFromCore: 25,
  impactDamage: 300,
  claimRange: 1,
  claimSec: 4,
  rolls: [
    { kind: 'cash', weight: 35 },
    { kind: 'materials', weight: 25 },
    { kind: 'relic', weight: 15 },
    { kind: 'reinforcements', weight: 15 },
    { kind: 'intel', weight: 10 },
  ],
  cashMin: 1500,
  cashMax: 4000,
  /** Cash and crates scale linearly from the first wave to this match time, then stay at max (D-BR-4). */
  scaleEndSec: 1800,
  /** Material crate at the first wave (≈ $1,500 at base value), scaled like cash up to ×cashMax/cashMin (D-BR-4). */
  materialCrate: { steel: 100, silicon: 75, circuits: 40, titanium: 50 } as Partial<Record<MaterialId, number>>,
  /** Reinforcements: this many units of rank 1 (Veteran) from the T2 roster (T1 without a Tech Lab). */
  reinforcements: 3,
  reinforcementRank: 1,
  /** Lobby setting Orbital Caches (§14.2): interval % and extra caches per wave (D-BR-3). */
  frequency: {
    low: { intervalPct: 150, extra: 0 },
    normal: { intervalPct: 100, extra: 0 },
    high: { intervalPct: 75, extra: 1 },
  } as Record<'low' | 'normal' | 'high', { intervalPct: number; extra: number }>,
  /** Landing spot search (D-BR-5): valid candidates per cache, tiles kept clear of the map edge, spacing in a wave. */
  spotCandidates: 12,
  spotTries: 96,
  edgeMargin: 4,
  waveSpacing: 20,
  impactRadius: 1.5,
  starfallBonus: 1.25,
  starfallEarlySec: 30,
  /** Afterlife Vote (EXT, docs/IDEAS.md #2, D-BR-34): opens this long before a wave is announced, on this many zones. */
  vote: { sec: 40, zones: 3 },
};
export const RELICS_MAX_HELD = 2;
/** Relic Sites (§13.3): ~1,500 HP of Sentinels (3 × 500) on posts this far from the site's center; re-arm 8 min after clearing. */
export const RELIC_SITE = { sentinelHp: 1500, rearmSec: 480, sentinelDef: 'sentinel', postTiles: 3 };
/** Relic effects (§13.3, D-BR-14). */
export const RELIC_EFFECTS = {
  orbitalStrike: { damage: 1500, radius: 3 },
  cloakField: { radius: 10, sec: 90 },
  chronoBattery: { sec: 60 },
  naniteCloud: { healPct: 30, sec: 10 },
  signalScrambler: { sec: 300 },
  goldSeeder: { tiles: 16 },
  mercenaryContract: { units: [['merc_rifle', 4], ['merc_jeep', 2]] as [string, number][], sec: 180 },
  emergencyThrusters: { prepSec: 5 },
};
export const VAULT = { cashFrac: 0.5, materialFrac: 0.5, beaconSec: 30, claimSec: 5 };
/** Derelict structures (§13.4): a commander within `rangeTiles` of the footprint salvages one in 4 s for 30% of its materials.
 * The same reach holds at a Derelict Core, for an Exile's reboot and for its salvage (D-BR-17, D-BR-18). */
export const DERELICT = { salvageSec: 4, salvageFrac: 0.3, rangeTiles: 1 };
/** Exile Protocol (§13.5): available before `cutoffSec` by map class. */
export const EXILE = {
  durationSec: 90,
  channelSec: 10,
  rebootCash: 1500,
  materialFrac: 0.3,
  salvageSec: 20,
  salvageReward: { steel: 300, circuits: 100 } as Partial<Record<MaterialId, number>>,
  cutoffSec: { S: 1800, M: 1800, L: 2700, XL: 3600 } as Record<SizeClass, number>,
};
/**
 * Overcharge Surges (EXT, docs/IDEAS.md #1, D-BR-32): the first one is announced this long after Weapons Free, starts
 * `warnSec` later and lasts `lastSec`; meanwhile that Derrick pays `payMult` times as much ($2,700 in all, about what a
 * cache holds). With the usual 5:00 of grace they fall between the cache waves of Small and Medium maps.
 */
export const SURGE = { firstSec: 180, everySec: 240, warnSec: 30, lastSec: 90, payMult: 5 };
export const MOST_WANTED = { startSec: 720, intervalSec: 480, minAlive: 4, revealSec: 15, bountyMult: 1.5, bountyDurationSec: 180 };
export const BATTLE_SMOKE = { damageThreshold: 1500, areaTiles: 12, windowSec: 8, fuzzTiles: 5, markerSec: 20, checkEveryTicks: 10 };
/** Post-match stats sampling (§3.3): income/army history and map control every 10 s; a territory frame for the
 * conquest timelapse (§13.1) every 30 s, on cells of up to 1/128 of the map's longer side (D-BR-20). */
export const STATS = { sampleSec: 10, timelapseSec: 30, timelapseMaxCells: 128 };
/** Spectating (§13.10): a player who falls keeps their own view this long, to see the base go (EXT, D-BR-28). */
export const SPECTATE = { holdSec: 5 };
export const RELAUNCH = { availableSec: 600, cost: { cash: 2500, materials: { steel: 150 } }, prepSec: 20, flightSec: 10, minDistFromEnemyCore: 30, impactDamage: 500, cooldownSec: 600 };
export const SUPERWEAPON = { firstChargeSec: 480, rechargeSec: 420, launchWarnSec: 5, detectPingError: 16 };

// ---------------------------------------------------------------- Neutral sites (§16.0)
export const NEUTRAL_SITES = {
  derrickPerSec: 6,
  commsTowerVision: 20,
  bankVaultCash: 3000,
  bankVaultCrackDamage: 3000,
};

// ---------------------------------------------------------------- Supply (§11.10)
export const SUPPLY_CAP = [0, 60, 120, 180];

// ---------------------------------------------------------------- Movement & terrain hazards (§11.1, §12.6, §5.1)
export const MOVEMENT = {
  /** Thin ice: a Heavy ground unit staying on the same Thin Ice tile this long falls in (§12.6). */
  thinIceSec: 2,
  /** Lava: hover units take this % of max HP per second (§12.6). */
  lavaHoverPctPerSec: 10,
  /** Grace Veil push-out speed for intruders, tiles/s (§5.1 "gently pushed out"). */
  veilPushTilesPerSec: 4,
  /** A flier keeps to its way around a Grace Veil until it hasn't touched one for `veilSlideTicks`, and as long as the
   *  way it wants to go meets the veil within `veilLookTiles` (the edge is made of tiles: one free step means little). */
  veilSlideTicks: 10,
  veilLookTiles: 1.5,
  /** Turn rates in angle units (1024 = full turn) per tick, per movement class. */
  turnRate: { foot: 256, wheeled: 40, tracked: 28, hover: 40, air: 48, burrowed: 64 } as Record<string, number>,
  /** Vehicles turn in place when the heading error exceeds this (angle units). */
  turnInPlaceAbove: 128,
  /** Collision radii in tiles by size (infantry fits 5 per tile at sub-cell spots, §11.1). */
  radiusTiles: { infantry: 0.16, vehicle: 0.42, large: 0.85, air: 0.4 },
  /** Push mass for separation (heavier units shove lighter ones). */
  mass: { infantry: 1, light: 3, heavy: 6, large: 12, air: 1 },
  /** Max separation push per tick, tiles. */
  separationMaxTiles: 0.15,
  /** Air units soft-separate at this fraction of the overlap per tick. */
  airSeparationPct: 25,
  /** Ticks without progress before a unit repaths (stuck detection, §21.6). */
  stuckRepathTicks: 20,
  /** Repath attempts without progress before giving up near the goal. */
  maxRepaths: 6,
  /** Vehicles wait this many ticks for a reserved tile, then push through (§21.6). */
  reserveWaitTicks: 10,
  /** What driving through a parked vehicle costs in a path search, in tiles of open ground: a group finds its way
   *  around those that stand and shoot already. Infantry squeeze past more easily. Nobody shoves aside one that has
   *  dug in: any way around is better that isn't longer than this. */
  parkedCostTiles: { vehicle: 12, infantry: 3, dugIn: 40 },
  /** A unit looks for another way as soon as it is this close to where the one it is on has been closed. */
  closedLookTiles: 8,
  /** A vehicle looks for a way around when somebody has parked within the next `detourLookTiles` of its path, or keeps
   *  it waiting for `detourAfterTicks`. At most once per `detourEveryTicks`. */
  detourLookTiles: 3,
  detourAfterTicks: 3,
  detourEveryTicks: 20,
};
