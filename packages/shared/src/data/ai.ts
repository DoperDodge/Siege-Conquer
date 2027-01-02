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
  /** Army value ($ of unit costs) that launches the first attack wave; each later wave needs `waveStep` more, up to
   *  `maxWave`. For `AI.waveSupply` supply; a higher supply cap raises them all alike. */
  firstWave: number;
  waveStep: number;
  maxWave: number;
  /** An attacking army falls back to the muster point below this % of its value at launch. */
  retreatPct: number;
  /** Production items queued per producer. */
  queueDepth: number;
  /** Structure plans outstanding at once (each is paid as it is built). */
  maxPlans: number;
  /** % of its income put aside for the growth list once the opening stands. */
  growthPct: number;
  /** It also pays for a step out of what is left in the bank, if this much cash ($) remains. */
  cushion: number;
  /** Micro: pull badly damaged units out of fights (focus fire comes with M4 micro, D-AI-10). */
  micro: boolean;
  /** Combines a player's Locator pings into one smaller circle instead of just taking the last one (§6.2). */
  narrowPings: boolean;
  /** Squads out for caches and Relics at the same time. */
  squads: number;
  /** The army waiting at home clears Relic Sites (§13.3). */
  raids: boolean;
  /** Guardians it keeps at home once it has a Guardian Bay (§10.3): common ids and how many of each. */
  guards: Record<string, number>;
  /** Seconds into the drop phase (30 s) when it locks its landing spot, somewhere from the first to the second. */
  dropSec: readonly [number, number];
}

export const BOT_LEVELS: Record<BotLevel, BotLevelDef> = {
  easy: { apm: 20, reactionSec: 2, thinkTicks: 30, firstWave: 2500, waveStep: 1000, maxWave: 8000, retreatPct: 25, queueDepth: 1, maxPlans: 1, growthPct: 10, cushion: 4000, micro: false, narrowPings: false, squads: 1, raids: false, guards: { warden_mech: 1, spark_drone: 2 }, dropSec: [15, 28] },
  normal: { apm: 60, reactionSec: 1, thinkTicks: 20, firstWave: 4000, waveStep: 1500, maxWave: 14000, retreatPct: 35, queueDepth: 2, maxPlans: 2, growthPct: 25, cushion: 500, micro: false, narrowPings: true, squads: 1, raids: true, guards: { warden_mech: 4, spark_drone: 4, lancer_sentinel: 4 }, dropSec: [8, 22] },
  hard: { apm: 150, reactionSec: 0.3, thinkTicks: 10, firstWave: 5000, waveStep: 2000, maxWave: 18000, retreatPct: 40, queueDepth: 2, maxPlans: 3, growthPct: 30, cushion: 500, micro: true, narrowPings: true, squads: 2, raids: true, guards: { warden_mech: 6, spark_drone: 6, lancer_sentinel: 6 }, dropSec: [4, 14] },
  // Brutal (§24 "optional, clearly labeled"): Hard's brain with more hands. Its +15% income lands with the
  // lobby label (D-AI-8).
  brutal: { apm: 300, reactionSec: 0.2, thinkTicks: 10, firstWave: 5000, waveStep: 2000, maxWave: 20000, retreatPct: 40, queueDepth: 3, maxPlans: 4, growthPct: 30, cushion: 500, micro: true, narrowPings: true, squads: 2, raids: true, guards: { warden_mech: 6, spark_drone: 6, lancer_sentinel: 6 }, dropSec: [3, 10] },
};

type Pair = readonly [number, number];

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
  /** Generators of a kind stand side by side, in blocks of at most so many by so many: a lane around each of them would eat up the base. */
  generatorBlock: [5, 2] as readonly [number, number],
  /** Power headroom (PU) kept above current + planned demand. */
  powerHeadroom: 2,
  /** Planned generators are counted at this % of their nominal output (wind varies by map). */
  plannedGenPct: 70,
  /** Bot power nodes keep at least this spacing (tiles) from nodes with links to give, and stop at `maxNodes`. */
  nodeSpacing: 6,
  maxNodes: 24,
  /** Placement search: candidate positions checked with the full validator per search. */
  placeChecks: 80,
  /** A structure step that finds no spot this many times in a row is skipped. */
  placeFailLimit: 6,
  /** Gold counts as "far" (worth a Core Tower toward it) when no buildable tile is this close to it. */
  goldReachTiles: 8,
  /** How much farther from the gold (tiles) a Refinery may stand to have power at once; beyond that a node comes first. */
  goldDetourTiles: 2,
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
  /** A scout that didn't come back is replaced after this long (seconds). */
  scoutRetrySec: 120,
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
  /** Re-issue an order to idle army units at most this often (seconds). */
  reorderSec: 2,
  /** Units within this many tiles of the muster point count as gathered. */
  gatherTiles: 10,
  /** An attacking wave turns on visible enemy units within this many tiles of it. */
  engageTiles: 20,
  /** A remembered base is forgotten when the wave gets this close and sees no structure there. */
  baseForgetTiles: 10,
  /** Without any ping, a wave that knows this many buildings of the base it is in looks for the Core among them. */
  huntBuildings: 4,
  /** Units built during an attack follow it as one group: at most `reserveTiles` tiles out, and once they are worth
   *  `reinforceValue` ($) and `reservePct` % of the wave; further out only as a wave of their own. They count as part
   *  of the wave from `joinTiles` tiles on. */
  reinforceValue: 1500,
  reservePct: 30,
  reserveTiles: 60,
  joinTiles: 14,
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
  /** A wave goes into an enemy base as one: this far (tiles) from the Core, if that is known to within `stageFixTiles`, it
   *  waits until `togetherPct` % of it and of the reserves on their way are there, but at most `stageWaitSec`. Later
   *  reserves gather at the same place. */
  stageTiles: 36,
  stageFixTiles: 12,
  stageWaitSec: 40,
  /** From this close to a known Core (tiles) a wave goes for it whatever else is there, if it falls before the defenders
   *  within `focusTiles` and the turrets have shot down `racePct` % of the wave, and costs at most `raceEdgePct` % of it
   *  more than beating them first would. Else it fights defenders worth `focusPct` % of it or more. Against fewer than
   *  that, those nearest to them, worth `detailPct` % of them, take them on, while the rest silences the turrets one by
   *  one, then takes the Core. */
  siegeTiles: 30,
  focusTiles: 14,
  focusPct: 40,
  detailPct: 200,
  racePct: 60,
  raceEdgePct: 15,
  /** Units within `siegeStepTiles` of having it in range get the Core or turret as their target, the others move in. The
   *  turret they are at counts for `siegeStickPct` % when the next one is picked. */
  siegeStepTiles: 2,
  siegeStickPct: 150,
  /** Troops this close to a Core's middle (tiles) have it in range. */
  raceReachTiles: 7,
  /** Turrets hit the wave from this many tiles beyond their range (it is a crowd, not a point). */
  turretSlackTiles: 4,
  /** Splash hits a crowd: this much more damage (%) for every tile of its radius. */
  splashPct: 100,

  // ------------------------------------------------------------------------------ fights (§24 Army)
  /** Both sides of a fight are what stands within this many tiles of a group. It gives up when it is worth less than
   *  `fleePct` % of the enemies there (in sight, or turrets it knows of), if those are worth at least `fightMin` ($). */
  fightTiles: 18,
  fleePct: 65,
  fightMin: 800,
  /** After using a Relic (or trying to) it leaves the next one alone for this long (seconds). */
  relicRetrySec: 5,
  /** Relics (ai/relics.ts). Where there are two numbers, the second is enough while both slots are taken. */
  relics: {
    /** $ an Orbital Strike has to cost the enemy, and what bringing a Core down with it counts for. */
    strikeMin: [1500, 800],
    coreKill: 100_000,
    /** Cloak Field: raiders worth this much ($) and at least this % of the defenders; on the Core if they are this close. */
    cloakMin: [2500, 1200],
    cloakPct: 90,
    cloakCoreTiles: 18,
    /** Chrono Battery: the Grid is below this % of the power it needs. */
    lowPowerPct: 75,
    /** Nanite Cloud: $ to mend, or the Core below this % of its HP with raiders about. */
    healMin: [1200, 500],
    corePct: 55,
    /** Mercenary Contract: raiders worth at least this % of the defenders. */
    mercPct: 60,
    /** Summoned units appear at the commander: near the base, or near someone of the wave. */
    homeTiles: 24,
    waveTiles: 12,
    /** Gold Seeder: tiles from a Refinery (nearest, farthest) and from the Core, and open tiles needed in 5×5 around. */
    seedTiles: [5, 10],
    seedCoreTiles: 7,
    seedRoom: 23,
  } as { strikeMin: Pair; coreKill: number; cloakMin: Pair; cloakPct: number; cloakCoreTiles: number; lowPowerPct: number; healMin: Pair; corePct: number; mercPct: number; homeTiles: number; waveTiles: number; seedTiles: Pair; seedCoreTiles: number; seedRoom: number },
  /** Enemy fighters out of sight are taken to be where they were last seen for this long (seconds), Guardians for
   *  longer: they never leave their base. */
  sightMemorySec: 15,
  guardMemorySec: 300,
  /** Anti-air that hits nothing else (the Rook, the Arclight): worth `pct` % of the strongest enemy's aircraft, as far as the
   *  bot has seen them within `memorySec` and hasn't seen them fall; beyond a pair no more than the rest of its army. */
  antiAir: { pct: 40, memorySec: 300, pair: 2 },
  /** Overcharge (§15.5) goes to a Harvester at the gold with room for this much more, else to a factory at work. */
  overchargeRoom: 300,
  /** The ship waits this much (tiles) closer to the nearest gold than it reaches: a vein is a few tiles deep. */
  overchargeSlack: 3,
  /** Whoever mends the others (a Linesman): one for `per` of those it can mend. */
  mender: { per: 4 },
  /** The next wave against whoever beat the last one is worth at least this % of what did it, for this long (seconds). */
  grudgePct: 125,
  grudgeSec: 300,
  /** After a victory a wave goes on if it is still worth this % of a new one, else it goes home first. */
  goOnPct: 60,
  /** In an enemy base (`raidTiles`) with the upper hand (at least this % of the enemies around it), losses on the way
   *  there are no reason to turn back. */
  upperHandPct: 100,
  /** Supply cap the wave sizes of the levels are meant for (Core T1). */
  waveSupply: 60,
  /** Counter-attack: an enemy that lost fighters worth `counterMin` ($) before the bot's eyes has little left at home. What
   *  it sees fall fades from memory over `counterSec`. The bot then needs only `counterPct` % of the turrets it knows of
   *  there and of what can be rebuilt (at its own income) by the time it arrives, at `marchPct` % of 1 s per tile. */
  counterMin: 3000,
  counterSec: 75,
  counterPct: 130,
  marchPct: 93,
  /** Such an enemy counts as this many tiles nearer than it is when the bot picks whom to attack. */
  weakPullTiles: 40,
  /** An army big enough to leave waits up to `launchWaitSec` for the rest, until `togetherPct` % of it is there. */
  togetherPct: 75,
  launchWaitSec: 75,
  /** Bots retreat less and less as a match runs past its expected length (minutes, by map size, §13.1): from the
   *  first number on, and not at all after the second. */
  patienceMin: { S: [20, 30], M: [30, 45], L: [45, 60], XL: [60, 80] } as Record<string, readonly [number, number]>,
  /** Enemies worth up to this % of an army don't change its plans, whoever can hit them: a wave goes on, and raiders (a
   *  scout, say) are met by those nearest to them who can, worth `detailPct` % of them. */
  fewPct: 25,
  /** Raiders at home are left to the guard there while it is worth this % of them, its turrets included. Otherwise the
   *  wave comes home, unless it is in an enemy base or more than `recallTiles` away. */
  guardPct: 120,
  recallTiles: 70,
  /** Raiders worth more than the defenders (below `standPct` % of them) are met this close to the Core (tiles). */
  standPct: 60,
  standTiles: 6,
  /** Units that can set themselves up (§11.6) do it with enemies worth `min` ($) in their reach, or in front of a target
   *  of `targetHp` or more. They pack up when there has been nothing in their reach for `calmSec`, or when they are sent
   *  away: then they don't do it again for `recallSec`. */
  setUp: { min: 400, targetHp: 2000, calmSec: 2, recallSec: 10 },
  /** An Exile's commander (§13.5) keeps this far (tiles) out of the reach of anti-air it knows of, and settles on the
   *  Derelict Core within `arriveTiles` of its middle. One with guns around it counts as this much farther (seconds). */
  exile: { clearTiles: 2, arriveTiles: 1.5, guardedSec: 30 },
  /** Core Relaunch out of a lost base (§13.8): raiders within `tiles` of the Core, worth `oddsPct` % of the troops within
   *  `guardTiles` of it and its turrets, and as much as the whole army. The defenders leave ahead of the Core if it can
   *  take `holdPct` % of what the raiders do to it until it lifts off. */
  escape: { tiles: 14, oddsPct: 250, guardTiles: 30, holdPct: 200 },
  /** Structures the base has lost touch with are sold when enemy fighters come this close (tiles). */
  sellTiles: 14,
  /** Where a base belongs (ai/spots.ts): the drop (§4.1) and a Relaunch. Places are looked at in steps of `stepTiles`.
   *  Each gold tile within `tiles` of the Core has its `worth`, up to as many as are `enough`; the rings overlap, so near
   *  gold counts in all of them. Copper and iron count inside the Build Area. Up to `roomSlackPct` % of the ground there
   *  may be unbuildable. */
  spots: {
    stepTiles: 2,
    gold: [
      { tiles: 9, enough: 16, worth: 6 },
      { tiles: 14, enough: 32, worth: 8 },
      { tiles: 26, enough: 64, worth: 2 },
    ],
    copper: { enough: 30, worth: 2 },
    iron: { enough: 20, worth: 2 },
    roomSlackPct: 50,
    /** Drop: the places worth at least `choicePct` % of the best one that are `apartTiles` from each other. */
    choicePct: 45,
    apartTiles: 24,
    /** In a squad: this far (tiles, from and to) from a teammate's pin. */
    mateTiles: [18, 40],
    /** Relaunch: this much farther from an enemy Core than the rules want, this far from the raiders and from a spot that
     *  was refused (tiles), and worth at least this much. */
    enemyMarginTiles: 4,
    fleeTiles: 30,
    refusedTiles: 12,
    minWorth: 60,
    /** What a landing spot keeps of its worth (%) on a road between enemy bases, or next to enemy troops; all of it from
     *  `tiles` on. The Core goes elsewhere when troops turn up within `awayTiles` of where it is going to land. */
    roads: { tiles: 14, leastPct: 40 },
    troops: { tiles: 24, leastPct: 10 },
    awayTiles: 16,
  },
  /** Units at home below this % of their HP go to a Repair Depot first, while there is this much cash ($). */
  mendPct: 75,
  mendCash: 300,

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
  /** What a turret or Guardian counts for among troops ($ per √(DPS × HP)): a Spark about three Riflemen. */
  turretWorth: 4,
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
  /** Overcharge Surges: a squad like one for a cache goes to the Derrick within `surgeTiles` of home if it can be there with
   *  `surgeLeastSec` (seconds) to go. Its Engineer waits this far (tiles) from it until the way is free. */
  surgeTiles: 60,
  surgeLeastSec: 30,
  surgeWaitTiles: 8,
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

/** Branch conditions (§24 "enemy air seen → Flak"); `own_aircraft`: its army mix has aircraft that are worth it;
 *  `vehicles_wait`: none of the vehicles in its mix can be built yet, all of them need a lab. */
export type BuildCondition = 'enemy_air_seen' | 'enemy_armor_seen' | 'no_copper_ore' | 'gold_far' | 'own_aircraft' | 'vehicles_wait';

export const BUILD_ORDERS: Record<string, BuildStep[]> = {
  /** M1 standard opening, common units only. */
  standard: [
    { u: 'constructor_drone', n: 1 },
    // Income first: nobody can attack during the grace period, and each Refinery brings a free Harvester. A Core Tower
    // carries the Build Area to the gold when it is out of reach: a Refinery far from it earns half as much.
    { when: 'gold_far', then: [{ s: 'core_tower', near: 'gold' }] },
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
    // Home defence out of materials, while the cash goes into the army (§10.3).
    { s: 'guardian_bay' },
    { s: 'locator_array' },
    { when: 'enemy_air_seen', then: [{ s: 'flak_array', n: 2, near: 'front' }] },
    { s: 'spark', n: 2, near: 'front' },
  ],
};

/** What a bot buys after its opening: "own at least n" (`when` something is true), or the next Core tier (§9.3). */
export type GrowthStep = { s: string; n?: number; near?: 'gold' | 'core' | 'front'; when?: BuildCondition } | { core: 2 | 3 };

/** In order, each as soon as the cash for it is free: more hands first (up to the 2.5× production speed of §9.6), then
 *  tech. Under attack only producers and turrets count. Core T3 waits for bots that mine Aetherite, which nobody sells. */
export const GROWTH: GrowthStep[] = [
  // A second War Factory is no use to those whose first one has nothing to build yet (D-AI-34).
  { s: 'barracks', n: 2, when: 'vehicles_wait' },
  { s: 'tech_lab', when: 'vehicles_wait' },
  { s: 'war_factory', n: 2 },
  { s: 'barracks', n: 2 },
  { s: 'spark', n: 4, near: 'front' },
  { s: 'flak_array', n: 2, near: 'front', when: 'enemy_air_seen' },
  { s: 'repair_depot', near: 'front' },
  { s: 'tech_lab' },
  { core: 2 },
  { s: 'airpad', when: 'own_aircraft' },
  { s: 'war_factory', n: 3 },
  // The big ones of tier 3 are what ends matches: they get through turrets that eat everything smaller.
  { s: 'advanced_lab' },
  { s: 'plasma_mortar', n: 1, near: 'front' },
  { s: 'barracks', n: 3 },
  { s: 'airpad', n: 2, when: 'own_aircraft' },
  { s: 'war_factory', n: 4 },
  { s: 'pulse_laser', n: 2, near: 'front' },
  { s: 'plasma_mortar', n: 2, near: 'front' },
  { s: 'barracks', n: 4 },
  { s: 'spark', n: 8, near: 'front' },
];

/** Opening per faction (all factions share the standard opening until their kits land in M4). */
export const FACTION_BUILD_ORDER: Partial<Record<FactionId, string>> = {};

export type ArmyCategory = 'infantry' | 'vehicles' | 'aircraft';

/** Army composition weights per production category; what the bot can't build yet doesn't count, and 0 means only as
 *  long as there is nothing else. `airUpTo`: aircraft only while no enemy's troops are harder on them than this (damage a
 *  second for $1,000). */
export type ArmyMix = Record<ArmyCategory, [string, number][]> & { airUpTo?: number };

/** The mix of the generic roster (common ids), for every faction without one of its own. */
export const ARMY_MIX: ArmyMix = {
  infantry: [
    ['rifleman', 3],
    ['rocket_trooper', 2],
  ],
  vehicles: [
    ['battle_tank', 3],
    ['gun_buggy', 2],
    // T2: outranges every T1 turret, so a siege doesn't cost an army.
    ['artillery_truck', 1],
    ['titan_walker', 1],
  ],
  // T2: over the walls, and out of reach of mortars and artillery.
  aircraft: [['gunship', 1]],
};

/** Factions with an army of their own (§15): their units, in their mix. The counters below are for the generic roster. */
export const FACTION_MIX: Partial<Record<FactionId, ArmyMix>> = {
  // Broadsides carry it, with Krakens in front as soon as there are any. Magpies fetch things, they don't fight.
  plunder: {
    infantry: [['deckhand', 1]],
    vehicles: [
      ['broadside', 3],
      ['kraken', 1],
      ['scrapjack', 0],
    ],
    aircraft: [],
  },
  // On foot until there is a Tech Lab, shields before the mortars; then Walkers, and Crawlers that outrange any turret.
  bulwark: {
    infantry: [
      ['shieldwall', 2],
      ['mortar_team', 1],
    ],
    vehicles: [
      ['rampart_walker', 3],
      ['siege_crawler', 1],
      ['bastion_colossus', 1],
    ],
    aircraft: [],
  },
  // Arc Troopers until there is a Tech Lab, then Tesla Tanks that ground out in front of the enemy; what beats a fortress
  // is the Thunder Walker. Coil Rovers are poor fighters. Zeppelins win against whoever can't shoot them down (Plunder);
  // the rest would only answer with cheap anti-air.
  voltwrights: {
    infantry: [['arc_trooper', 1]],
    vehicles: [
      ['tesla_tank', 3],
      ['thunder_walker', 1],
    ],
    aircraft: [['stormcrow', 1]],
    airUpTo: 10,
  },
};

/** Close to the supply cap, worth per supply counts: from `fromPct` % of the cap on, no more units worth less than
 *  `minValue` ($ per supply), and infantry takes at most `infantryPct` % of the cap. */
export const DENSE_ARMY = { fromPct: 60, minValue: 220, infantryPct: 35 };

/** Counter weights added when the bot has seen these enemy types (§24 "composition vs. scouted types"). */
export const ARMY_COUNTERS: { seen: 'air' | 'armor' | 'infantry'; add: [string, number][] }[] = [
  { seen: 'air', add: [['rocket_trooper', 4]] },
  { seen: 'armor', add: [['rocket_trooper', 2], ['battle_tank', 2]] },
  { seen: 'infantry', add: [['gun_buggy', 2]] },
];
