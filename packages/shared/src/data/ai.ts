// AI bot tuning (§24). Every number the bots use lives here; the logic is in src/ai/.
// Ids in build orders and army mixes are COMMON ids: bots map them to their faction's reskin.
import type { FactionId } from './types';

export type BotLevel = 'easy' | 'normal' | 'hard' | 'brutal';

export interface BotLevelDef {
  /** Actions per minute (token bucket; one group order is one action, like a box-select + click). */
  apm: number;
  /** Seconds before the bot reacts to a new threat near its base. */
  reactionSec: number;
  /** Managers run every this many ticks (army/defense); economy/build/production run at half that rate. */
  thinkTicks: number;
  /** Army value ($ of unit costs) that launches the first attack wave; each later wave needs `waveStep` more. */
  firstWave: number;
  waveStep: number;
  maxWave: number;
  /** An attacking army falls back to the muster point below this % of its value at launch. */
  retreatPct: number;
  /** Production items queued per producer. */
  queueDepth: number;
  /** Structure plans outstanding at once (each is paid as it is built). */
  maxPlans: number;
  /** Micro: pull badly damaged units out of fights (focus fire comes with M4 micro, D-AI-10). */
  micro: boolean;
  /** Combines a player's Locator pings into one smaller circle instead of just taking the last one (§6.2). */
  narrowPings: boolean;
  /** Squads out for caches and Relics at the same time. */
  squads: number;
  /** The army waiting at home clears Relic Sites (§13.3). */
  raids: boolean;
}

export const BOT_LEVELS: Record<BotLevel, BotLevelDef> = {
  easy: { apm: 20, reactionSec: 2, thinkTicks: 30, firstWave: 2500, waveStep: 1000, maxWave: 8000, retreatPct: 25, queueDepth: 1, maxPlans: 1, micro: false, narrowPings: false, squads: 1, raids: false },
  normal: { apm: 60, reactionSec: 1, thinkTicks: 20, firstWave: 4000, waveStep: 1500, maxWave: 14000, retreatPct: 35, queueDepth: 2, maxPlans: 2, micro: false, narrowPings: true, squads: 1, raids: true },
  hard: { apm: 150, reactionSec: 0.3, thinkTicks: 10, firstWave: 5000, waveStep: 2000, maxWave: 18000, retreatPct: 40, queueDepth: 2, maxPlans: 3, micro: true, narrowPings: true, squads: 2, raids: true },
  // Brutal (§24 "optional, clearly labeled"): Hard's brain with more hands. Its +15% income lands with the
  // lobby label (D-AI-8).
  brutal: { apm: 300, reactionSec: 0.2, thinkTicks: 10, firstWave: 5000, waveStep: 2000, maxWave: 20000, retreatPct: 40, queueDepth: 3, maxPlans: 4, micro: true, narrowPings: true, squads: 2, raids: true },
};

export const AI = {
  /** Bots think on different ticks: player id × this offset. */
  staggerTicks: 3,
  /** Commander flight input is re-sent at most this often (continuous stick input, not counted as APM). */
  steerTicks: 5,
  /** APM bucket holds this many seconds of actions (burst), at least `minBurst`. */
  burstSec: 6,
  minBurst: 3,
  /** Empty tiles kept around every bot structure so units can always walk through the base. */
  marginTiles: 1,
  /** Tiles kept clear around the Core (drones, the commander and Harvesters gather there). */
  coreClearTiles: 2,
  /** Power headroom (PU) kept above current + planned demand. */
  powerHeadroom: 2,
  /** Planned generators are counted at this % of their nominal output (wind varies by map). */
  plannedGenPct: 70,
  /** Bot power nodes keep at least this spacing (tiles) and stop at `maxNodes`. */
  nodeSpacing: 6,
  maxNodes: 24,
  /** A node with at least this many links is treated as full when choosing a spot. */
  nodeFullLinks: 7,
  /** Placement search: candidate positions checked with the full validator per search. */
  placeChecks: 80,
  /** A structure step that finds no spot this many times in a row is skipped. */
  placeFailLimit: 6,
  /** Gold counts as "far" (worth a Core Tower toward it) when no buildable tile is this close to it. */
  goldReachTiles: 8,
  /** Muster point: tiles from the Core toward the map center (or the known enemy). */
  musterTiles: 11,
  /** Defensive structures go this many tiles out from the Core toward the front. */
  frontTiles: 9,
  /** Enemies within this many tiles of any own structure are a threat to the base. */
  defendTiles: 14,
  /** The base is calm again after this many seconds without a threat. */
  calmSec: 6,
  /** Harvesters wanted per Refinery, and the overall bot cap. */
  harvestersPerRefinery: 2,
  maxHarvesters: 4,
  /** Constructor drones the bot keeps. */
  drones: 2,
  /** Mechanical drills on copper/iron ore inside the Build Area. */
  maxDrills: 4,
  /** Minimum ore tiles a bot drill must cover (out of 4). */
  drillMinOre: 2,
  /** Scouting waypoint grid (tiles): for enemy bases, and finer for gold (a small vein hides between wide waypoints). */
  scoutGridTiles: 24,
  goldGridTiles: 16,
  /** Commander trip for gold: ends this long after enough of it near home is known (`homeGoldMinTiles`), or at `cmdrScoutSec`. */
  cmdrLingerSec: 10,
  cmdrScoutSec: 150,
  /** The next trip for gold (the home veins ran low) starts at least this long after the last one. */
  goldTripEverySec: 60,
  /** Before the grace period ends the commander looks for Grace Veils (enemy bases): it leaves this many map
   *  widths of flight before the end, and is back home when it ends. */
  veilTripMapSides: 2.2,
  /** A commander below this % of its HP stays home. */
  tripMinHpPct: 60,
  /** The opening Refineries wait this long for the scout to find gold before going up toward the map center; the
   *  structure after them goes up meanwhile once the scout has looked for `scoutPatienceSec`. */
  refineryWaitSec: 90,
  scoutPatienceSec: 20,
  /** Army value ($) kept home before the bot saves cash for its next opening structure in the live phase. */
  minDefenseValue: 1200,
  /** Commander counts as arrived within this many tiles of its target. */
  cmdrArriveTiles: 2,
  /** Exchange: top materials up to these stocks (whole units) whenever free cash is above `exchangeMinCash`. */
  stockTargets: { copper: 200, iron: 100 } as Record<string, number>,
  exchangeMinCash: 800,
  /** Seconds between placement retries for drills after a failed search. */
  drillRetrySec: 30,
  /** Attack regardless of wave size once supply is this % full. */
  maxedSupplyPct: 90,
  /** Late game: extra producers and turrets once cash floats above this. */
  floatCash: 2500,
  maxBarracks: 2,
  maxFactories: 2,
  turrets: 4,
  /** Re-issue an order to idle army units at most this often (seconds). */
  reorderSec: 2,
  /** Units within this many tiles of the muster point count as gathered. */
  gatherTiles: 8,
  /** An attacking wave turns on visible enemy units within this many tiles of it. */
  engageTiles: 20,
  /** A remembered base is forgotten when the wave gets this close and sees no structure there. */
  baseForgetTiles: 10,
  /** A gathered group at the muster point worth this much ($) joins an ongoing attack. */
  reinforceValue: 1500,
  /** Micro: a unit below this % HP walks back to the muster point. */
  pullBackPct: 25,
  /** Waves stop growing after this many attacks. */
  maxWaves: 12,
  /** Threat sensing runs every this many ticks, so the defend switch lands exactly `reactionSec` after a threat appears. */
  threatScanTicks: 1,
  /** Explored gold is re-read this often; in-area copper/iron ore this often (seconds). */
  goldRescanSec: 5,
  oreRescanSec: 10,
  /** Gold within this many tiles of the Core is the bot's own. A vein of at least `veinMinTiles` known tiles (tiles up
   *  to `veinGapTiles` apart belong together) ends the Refinery's wait; the commander looks on until it knows
   *  `homeGoldMinTiles` of them (one lone tile feeds a Harvester for 13 seconds). */
  homeGoldTiles: 48,
  veinGapTiles: 2,
  veinMinTiles: 6,
  homeGoldMinTiles: 12,
  /** With nothing to build and less cash ($) than this, the commander mines gold up to this many tiles from the Core. */
  cmdrGoldCash: 2500,
  cmdrGoldTiles: 20,
  /** Combustion generators only while the coal stock (units) is above this. */
  combustionMinCoal: 40,
  /** Drills stop being added once this much of their material (units) is stocked. */
  drillStop: { copper: 400, iron: 200 } as Record<string, number>,
  /** Drill placement searches this many tiles around the chosen ore tile. */
  drillSearchTiles: 6,
  /** Commander rest point: this many tiles short of the nearest plan (or below the Core). */
  cmdrStandOffTiles: 4,
  /** Commander stick: re-sent when an axis changes by at least this much (of ±1024), and at least every `steerResendSec`. */
  steerDeadband: 96,
  steerResendSec: 2,
  /** Placement radius around the Core: Build Area radius minus this inset, but at least `minPlaceTiles`. */
  placeInsetTiles: 1,
  minPlaceTiles: 4,
  /** A formation wave counts as arrived within this many tiles; a unit already heading within `onGoalTiles` of the goal keeps its order. */
  groupSlackTiles: 3,
  onGoalTiles: 6,
  /** A sweep point is reached within this many tiles; stale-sweep corners sit this many tiles in from the map edge. */
  sweepArriveTiles: 8,
  edgeMarginTiles: 8,
  /** A structure skipped after `placeFailLimit` failed searches is tried again after this long (seconds). */
  skipRetrySec: 60,
  /** Exchange buys come in lots of at least this many units (or the whole shortfall when smaller). */
  exchangeMinLot: 20,
  /** Without an Exchange, the commander mines the missing material; the stock it keeps for nodes/drills after the opening (units). */
  mineFloorCopper: 40,
  /** Opening structures in these roles keep their cash reserve even while the army is below `minDefenseValue`. */
  economyRoles: ['refinery', 'wind_turbine', 'combustion_generator', 'exchange', 'power_node', 'mechanical_drill', 'core_tower'] as readonly string[],
  /** Own plans that stay outside the Build Area this long (its Core Tower died) are cancelled (seconds). */
  stuckPlanSec: 5,
  /** Seconds between attempts to re-link own structures the Grid no longer reaches. */
  relinkRetrySec: 15,
  /** Seconds a rejected plan's tiles stay off-limits to the bot's placement search (then it may try again). */
  blockedForgetSec: 120,

  // ------------------------------------------------------------------------------ intel (§6, §13.6, §13.7)
  /** Looking for a base inside a ping circle: search cells this wide (tiles) count as searched for this long (seconds). */
  searchCellTiles: 8,
  searchMemorySec: 150,
  /** A Core known to within this many tiles is as good as seen. */
  exactTiles: 6,
  /** Whom to attack: the nearest located enemy, where the Most Wanted, a base with Battle Smoke within `smokeNearTiles`
   *  and the enemy already under attack count as this many tiles nearer. */
  wantedPullTiles: 30,
  smokePullTiles: 20,
  smokeNearTiles: 16,
  stickTiles: 20,
  /** Battle Smoke stays a lead to somebody's base for this long (seconds). */
  smokeMemorySec: 150,
  /** Third party (§13.7): a fight between others within `smokeTiles` of the muster point draws a wave of this % of the
   *  usual value; it heads there for at most `smokeChaseSec`. Smoke this close to own structures is the bot's own fight. */
  smokeTiles: 50,
  smokeWavePct: 60,
  smokeChaseSec: 40,
  smokeOwnTiles: 20,
  /** A wave goes for known structures within this many tiles before anything else. */
  raidTiles: 24,
  /** From this close (tiles) it shoots at the Core itself while the defenders it sees are worth less than `focusPct` % of it. */
  focusTiles: 14,
  focusPct: 50,
  /** Locator steps enter the opening this long (seconds) before the match clock allows them, so the cash is there. */
  timedStepLeadSec: 20,

  // ------------------------------------------------------------------------------ errands (§13.1 to §13.4)
  /** Only units above this % of their HP go. */
  errandHpPct: 50,
  /** A squad for a cache or Relic is worth `squadPct` % of the fighters at home ($, between `squadMin` and `squadMax`). */
  squadPct: 50,
  squadMin: 300,
  squadMax: 2500,
  /** It goes only if it can be there this long (seconds) after the landing, and gives up `errandMaxSec` after it. */
  squadLateSec: 20,
  errandMaxSec: 60,
  /** The attacking wave sends a few units for a cache or Relic this close to it (tiles). */
  waveDetourTiles: 16,
  /** Enemies this close (tiles) to the prize contest it; the squad backs off once they are worth more than this % of it. */
  errandGuardTiles: 9,
  errandFleePct: 130,
  /** What a known enemy turret in reach counts for ($). */
  turretWorth: 400,
  /** Squads wait this far (tiles) from where a cache comes down. */
  standOffTiles: 3,
  /** An errand given up is left alone for this long (seconds); shorter when only home needed the squad, or when the
   *  commander met enemies at a prize. */
  errandRetrySec: 45,
  recallSec: 12,
  /** Relic Sites within `siteTiles` of the Core are cleared by an army worth `siteValue` ($), during the grace period only
   *  if there is time to walk there and back and fight for `siteFightSec`. It gives up below `siteRetreatPct` % of its value
   *  or after `siteMaxSec`; a site without Sentinels is left alone for `siteEmptySec`. */
  siteTiles: 45,
  siteValue: 2000,
  siteFightSec: 30,
  siteRetreatPct: 40,
  siteMaxSec: 150,
  siteEmptySec: 240,
  siteGuardTiles: 9,
  siteApproachTiles: 7,
  /** A wave this close (%) to being big enough waits for the rest instead of clearing a site. */
  siteWaitPct: 75,
  /** Neutral sites worth an Engineer (weight × distance; the lowest first): the first one up to `captureTiles` from the
   *  Core, further ones up to `captureMoreTiles` (somebody else is nearer to the rest). */
  captureTiles: 130,
  captureMoreTiles: 60,
  captureWeight: { derrick: 1, bank_vault: 1, comms_tower: 1.6 } as Record<string, number>,
  captureNearTiles: 6,
  /** Somebody else holds the site, or the Engineer died on the way: look again after this long (seconds). */
  captureLostSec: 300,
  /** The commander fetches Core Vaults anywhere while their beacon is up and within `staleVaultTiles` of itself later on
   *  (somebody else may have it by then), caches and Relics only within `cmdrJobTiles` of the Core. It stops within
   *  `cmdrClaimTiles` of them (claims reach 1 tile) and turns back below `cmdrJobHpPct` % of its HP. */
  staleVaultTiles: 90,
  cmdrJobTiles: 45,
  cmdrClaimTiles: 0.8,
  cmdrJobHpPct: 50,
  vaultPullTiles: 200,
  /** It boosts only from this far (tiles): a boost carries it 16. */
  cmdrBoostTiles: 17,
} as const;

/** One step of an opening build order. Structure and unit steps mean "own at least n (plans/queued count)". */
export type BuildStep =
  | { s: string; n?: number; near?: 'gold' | 'core' | 'front' }
  | { u: string; n?: number }
  | { when: BuildCondition; then: BuildStep[] };

/** Branch conditions (§24 "enemy air seen → Flak"). */
export type BuildCondition = 'enemy_air_seen' | 'enemy_armor_seen' | 'no_copper_ore' | 'gold_far';

export const BUILD_ORDERS: Record<string, BuildStep[]> = {
  /** M1 standard opening, common units only. */
  standard: [
    { u: 'constructor_drone', n: 1 },
    // Income first: nobody can attack during the grace period, and each Refinery brings a free Harvester.
    { s: 'refinery', near: 'gold' },
    { s: 'refinery', n: 2, near: 'gold' },
    { s: 'barracks' },
    { u: 'rifleman', n: 3 },
    { s: 'wind_turbine' },
    // The Exchange turns floating cash into copper/iron: bots never stall on materials (D-AI-4).
    { s: 'exchange' },
    { s: 'war_factory' },
    { u: 'constructor_drone', n: 2 },
    { u: 'harvester', n: 2 },
    { s: 'spark', near: 'front' },
    // The Locator shows roughly where everyone is, every 2:30 (§6); it can't be built before 5:00.
    { s: 'comms_array' },
    { s: 'locator_array' },
    // Expand toward gold with a Core Tower when the vein is out of reach, then a second Refinery on it.
    { when: 'gold_far', then: [{ s: 'core_tower', near: 'gold' }] },
    { s: 'refinery', n: 2, near: 'gold' },
    { when: 'enemy_air_seen', then: [{ s: 'flak_array', n: 2, near: 'front' }] },
    { s: 'spark', n: 2, near: 'front' },
  ],
};

/** Opening per faction (all factions share the standard opening until their kits land in M4). */
export const FACTION_BUILD_ORDER: Partial<Record<FactionId, string>> = {};

/** Army composition weights per production category (common ids). */
export const ARMY_MIX: Record<'infantry' | 'vehicles', [string, number][]> = {
  infantry: [
    ['rifleman', 3],
    ['rocket_trooper', 2],
  ],
  vehicles: [
    ['battle_tank', 3],
    ['gun_buggy', 2],
  ],
};

/** Counter weights added when the bot has seen these enemy types (§24 "composition vs. scouted types"). */
export const ARMY_COUNTERS: { seen: 'air' | 'armor' | 'infantry'; add: [string, number][] }[] = [
  { seen: 'air', add: [['rocket_trooper', 4]] },
  { seen: 'armor', add: [['rocket_trooper', 2], ['battle_tank', 2]] },
  { seen: 'infantry', add: [['gun_buggy', 2]] },
];
