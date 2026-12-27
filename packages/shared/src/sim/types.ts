// Simulation world model (§21.3 ECS-lite). All numbers are integers:
//  - positions in sub-units (1 tile = 4096), angles 0..1023
//  - cash and materials in milli-units (1/1000), power in milli-PU
//  - HP in whole points, time in ticks (20/s)
// Entities live in id-ordered Maps (insertion order = id order, ids never reused), so iteration is deterministic.

import type { MedalId } from '../data/medals';
import type { FactionId, MapDef, MaterialId, StatusId } from '../data/types';
import type { Rng } from '../math/prng';
import type { LobbySettings } from './settings';

export const NEUTRAL = -1;

export type Phase = 'drop' | 'landing' | 'grace' | 'live' | 'ended';

// ------------------------------------------------------------------------------------------ Map
export interface TileMap {
  width: number;
  height: number;
  /** Terrain type per tile (data/terrain.ts T). */
  terrain: Uint8Array;
  /** 0 = low ground, 1 = high ground (§12.3). */
  elevation: Uint8Array;
  /** Ore overlay per tile (data/terrain.ts Ore). */
  ore: Uint8Array;
  /** Remaining ore per tile in milli-units (gold veins deplete; other ores are infinite → -1). */
  oreAmount: Int32Array;
  /** Gold vein cap per tile (milli) for regrowth. */
  oreCap: Int32Array;
  /** 1 = indestructible Vein Heart tile. */
  veinHeart: Uint8Array;
  /** Bumped whenever terrain changes (craters, ice, burned forest...) for cache invalidation. */
  version: number;
  /** Fire ticks remaining per tile (Wildfire, burning creep). */
  burning: Uint16Array;
  /** Temporary terrain overrides: tile → { terrain, untilTick } (ice bridges, craters, fissures). */
  tempTerrain: Map<number, { base: number; untilTick: number }>;
}

// ------------------------------------------------------------------------------------------ Players
export type QueueCategory = 'infantry' | 'vehicles' | 'aircraft' | 'guardians' | 'drones';
export const QUEUE_CATEGORIES: QueueCategory[] = ['infantry', 'vehicles', 'aircraft', 'guardians', 'drones'];

export interface QueueItem {
  def: string;
  /** Progress in ticks of base build time completed ×1000 (so speed multipliers stay integral). */
  progress: number;
  /** Total required (buildTimeSec × 20 × 1000). */
  total: number;
  /** Cash/materials already paid (milli) for refunds. */
  paidCash: number;
  paidMat: Partial<Record<MaterialId, number>>;
  /** Another faction's unit, made by a captured factory (production.ts capturedUnits). */
  foreign?: boolean;
}

export interface ProductionQueue {
  items: QueueItem[];
  /** Guardian Bay "Maintain N" per guardian def. */
  maintain?: Record<string, number>;
  paused?: boolean;
}

export interface Ping {
  /** Target player id (or decoy owner for Cipher decoys). */
  target: number;
  /** Ping circle center/radius in sub-units. */
  x: number;
  y: number;
  r: number;
  tick: number;
  /** Deep Scan army bucket label, if any. */
  army?: string;
  /** Reverse ping (Cipher Intercept) or exact reveal (Most Wanted). */
  kind?: 'locator' | 'intercept' | 'intel' | 'exact' | 'superweapon';
}

export interface RebuildGhost {
  def: string;
  tx: number;
  ty: number;
  rot: number;
  untilTick: number;
}

export interface PlayerStats {
  kills: number;
  unitsLost: number;
  structuresKilled: number;
  structuresLost: number;
  damageDealt: number;
  damageTaken: number;
  cashEarned: number; // milli
  materialsEarned: number; // milli (sum)
  commands: number; // for APM
  /** Sampled every 10 s: [tick, cash, materialValue, armyValue]. */
  history: number[][];
  mvpUnit?: { def: string; kills: number };
  /** Ticks at which enemy Cores fell to this player. */
  coreKills: number[];
  /** Medals in the order they were earned (data/medals.ts). */
  medals: { id: MedalId; tick: number }[];
  dropX?: number;
  dropY?: number;
  /** Territory size samples for the conquest timelapse. */
  territory: number[];
}

export interface CommanderInput {
  /** Fly vector, each component −1024..1024 (normalized on apply). */
  fx: number;
  fy: number;
  boost: boolean;
  /** Priority target entity id (0 = none). */
  priority: number;
  /** Ore tile index to mine (−1 = none). */
  mineTile: number;
  /** Manual fire point (phone long-press), sub-units, or null. */
  fireX: number | null;
  fireY: number | null;
  /** Assist mode toggle. */
  assist: boolean;
}

export interface Player {
  id: number;
  team: number;
  name: string;
  faction: FactionId;
  color: number;
  isBot: boolean;
  botLevel: 'easy' | 'normal' | 'hard' | 'brutal';
  connected: boolean;
  /** Tick the connection was lost (−1 = connected). */
  disconnectedTick: number;
  abandoned: boolean;
  /** Caretaker AI running for this disconnected player (§22.4). */
  caretaker: boolean;
  alive: boolean;
  eliminatedTick: number;
  placement: number;

  /** Cash in milli-dollars. */
  cash: number;
  /** Bank materials in milli-units (Main Grid storage). Water included. */
  materials: Record<MaterialId, number>;
  /** Storage capacity per material (milli), recomputed when storage structures change. */
  storageCap: number;
  /** Water capacity (milli). */
  waterCap: number;
  /** Orders buy the materials they lack at the player's Exchange (D-ECON-13). */
  autoBuy: boolean;

  coreId: number;
  coreTier: 1 | 2 | 3;
  /** Core upgrade in progress. */
  coreUpgrade: { toTier: 2 | 3; progress: number; total: number; paidCash: number; paidMat: Partial<Record<MaterialId, number>> } | null;

  commanderId: number;
  commanderDeaths: number;
  /** Tick at which the commander respawns (−1 = alive). */
  commanderRespawnTick: number;
  /** Structure id chosen as respawn point (0 = Core). */
  respawnAt: number;
  cmdr: CommanderInput;

  supplyUsed: number;
  supplyCap: number;
  harvesters: number;

  queues: Record<QueueCategory, ProductionQueue>;
  /** Primary factory per category (structure id, 0 = auto). */
  primary: Record<QueueCategory, number>;
  /** Tech flags derived from completed structures each tick (e.g. 'barracks', 'tech_lab', 'core_t2'). */
  tech: Set<string>;
  /** Purchased upgrades (sweep, detection_suite, phased_array, deep_scan, faction techs). */
  upgrades: Set<string>;
  /** Cooldown ticks for upgrade abilities (sweep). */
  abilityReady: Record<string, number>;

  relics: string[];
  /** What the ship has in its hold from a Black Market (data/contraband.ts), at most CONTRABAND_MAX_HELD pieces. */
  contraband: string[];
  pings: Ping[];
  locatorNextTick: number;
  locatorOfflineUntil: number;
  phaseScannerArmed: boolean;

  /** Build Area bitset (1 byte per tile, 1 = buildable). Rebuilt on change (§21.6). */
  buildable: Uint8Array | null;
  /** Severed ground (1 = was buildable but chain cut). */
  severed: Uint8Array | null;
  buildAreaDirty: boolean;

  rebuildGhosts: RebuildGhost[];
  controlGroups: number[][];
  cameraX: number;
  cameraY: number;
  /** Out of the match (§13.10): the player picked to watch, −1 = whoever comes first, null = nothing picked yet. */
  watch: number | null;

  dropPick: { x: number; y: number; lockTick: number } | null;
  /** Where the drop resolution put this player's Core (top-left tile, §4.3) and the tick its pod hits the ground (§4.4). */
  dropLand: { tx: number; ty: number; impactTick: number } | null;
  dropRerouted: boolean;

  lastVoxTick: Record<string, number>;
  /** Core Relaunch under way (§13.8): prep, then flight; tx/ty = landing top-left tile. */
  relaunch: { stage: 'prep' | 'flight'; untilTick: number; tx: number; ty: number; free: boolean; emergency?: boolean } | null;
  relaunchReadyTick: number;
  /**
   * Exile (§13.5): the Core is gone and the commander has until `untilTick` to reboot at a Derelict Core.
   * channel = tick the current channel started (−1 = none) at siteId; by = who destroyed the Core; x/y = the ruins;
   * mats = the Bank's materials just before the Core fell (30% come back on reboot).
   */
  exile: { untilTick: number; channel: number; siteId: number; by: number; x: number; y: number; mats: Partial<Record<MaterialId, number>> } | null;
  exileUsed: boolean;
  /** Most Wanted (§13.6): +50% bounty on this player's units and structures until this tick. */
  mostWantedUntil: number;
  /** Exact Core reveal to everyone until this tick (Most Wanted's 15 s, §13.6). */
  coreRevealUntil: number;
  superweapon: { id: number; readyTick: number; charge: number } | null;

  stats: PlayerStats;
  /** Faction-specific state bag (traits keep their own data here). */
  fx: Record<string, any>;
}

// ------------------------------------------------------------------------------------------ Orders & units
export type Stance = 'aggressive' | 'guard' | 'hold' | 'hold_fire';

export type Order =
  | { k: 'move'; x: number; y: number; attackMove?: boolean; force?: boolean; /** Formation speed cap (sub/tick). */ cap?: number }
  | { k: 'attack'; target: number; force?: boolean }
  | { k: 'attack_ground'; x: number; y: number }
  | { k: 'guard'; target: number }
  | { k: 'patrol'; ax: number; ay: number; bx: number; by: number; leg: 0 | 1 }
  | { k: 'capture'; target: number }
  | { k: 'harvest'; tile: number }
  | { k: 'enter'; target: number }
  | { k: 'unload'; x: number; y: number }
  | { k: 'build'; target: number }
  /** To a slot (x, y) by a Repair Depot or Airpad, and stay until whole. */
  | { k: 'repair'; target: number; x: number; y: number }
  | { k: 'claim'; target: number }
  | { k: 'deploy' }
  | { k: 'return_home' };

export interface StatusInstance {
  id: StatusId;
  stacks: number;
  untilTick: number;
  magnitude: number;
  source: number;
}

export interface DamageRecord {
  attacker: number;
  owner: number;
  amount: number;
  tick: number;
}

export interface Unit {
  id: number;
  kind: 'unit';
  def: string;
  owner: number;
  x: number;
  y: number;
  /** Velocity last tick (sub/tick) for interpolation and steering. */
  vx: number;
  vy: number;
  facing: number;
  turretFacing: number;
  hp: number;
  maxHp: number;
  /** Base speed in sub-units/tick (before terrain/status modifiers). */
  speed: number;

  order: Order | null;
  queue: Order[];
  stance: Stance;

  /** Current path as tile indices (y*w+x), consumed from pathI. */
  path: number[] | null;
  pathI: number;
  /** Goal the current path was computed for (sub-units). */
  goalX: number;
  goalY: number;
  /** A path request is pending in the time-sliced queue. */
  pathPending: boolean;
  stuckTicks: number;
  /** Infantry sub-cell slot 0..4 (center + 4 corners). */
  subcell: number;

  targetId: number;
  cooldowns: number[];
  chargeTicks: number;
  lastFiredTick: number;
  lastDamagedTick: number;
  lastMovedTick: number;
  /** Idle-since tick for entrench / assist. */
  idleSinceTick: number;

  xp: number;
  rank: 0 | 1 | 2 | 3;
  damageLog: DamageRecord[];
  statuses: StatusInstance[];

  /** Gold carried (milli) for Harvesters/commanders; materials cargo for commanders. */
  gold: number;
  cargo: Partial<Record<MaterialId, number>>;
  /** Entity id this unit is inside (transport/garrison/tunnel), 0 = none. */
  inside: number;
  /** Units carried. */
  passengers: number[];

  burrowed: boolean;
  deployed: boolean;
  /** Ability id → tick when ready again. */
  abilityReady: Record<string, number>;
  /** Summons/holograms expire. 0 = never. */
  expiresTick: number;
  /** Kill count for MVP. */
  kills: number;
  /** Faction/ability scratch state. */
  fx: Record<string, any>;

  // Commander-only
  isCommander: boolean;
  boostUntil: number;
  boostReadyTick: number;
  /** Idle ticks with no fly input (assist mode). */
  noInputTicks: number;
  /** Structure plan being built (builders). */
  buildTarget: number;
  /** Tile being mined (commander). */
  mineTile: number;
}

// ------------------------------------------------------------------------------------------ Structures
export type StructureState = 'plan' | 'building' | 'active' | 'selling' | 'packed';

export interface Structure {
  id: number;
  kind: 'structure';
  def: string;
  owner: number;
  /** Top-left tile and footprint (rotated footprint already applied). */
  tx: number;
  ty: number;
  w: number;
  h: number;
  rot: number;
  /** Center in sub-units. */
  x: number;
  y: number;
  state: StructureState;
  /** Construction progress in ppm (0..1_000_000). */
  progress: number;
  /** Cash (milli) and materials (milli) spent so far, for refunds and wrecks. */
  spentCash: number;
  spentMat: Partial<Record<MaterialId, number>>;
  hp: number;
  maxHp: number;

  /** Grid id (economy system). 0 = unassigned. */
  gridId: number;
  /** Power node links (structure ids). */
  links: number[];
  /** Satisfaction of its grid in ppm (0..1_000_000), cached by economy. */
  satisfaction: number;

  // Config toggles (§18.7)
  on: boolean;
  priority: 0 | 1 | 2;
  coolant: boolean;
  waterBoost: boolean;
  targeting: 'nearest' | 'strongest' | 'weakest' | 'infantry' | 'vehicles' | 'air';
  rallyX: number;
  rallyY: number;
  rallyTarget: number;
  repairing: boolean;

  // Runtime
  craftTicks: number;
  /** Fractional extraction accumulator (milli). */
  acc: number;
  /** Local storage for isolated grids (milli). */
  buffer: Partial<Record<MaterialId, number>>;
  targetId: number;
  cooldown: number;
  chargeTicks: number;
  shieldHp: number;
  shieldRebootTick: number;
  batteryStored: number;
  garrison: number[];
  lastDamagedTick: number;
  damageLog: DamageRecord[];
  statuses: StatusInstance[];

  /** Core Tower link state (§9.1). */
  linked: boolean;
  /** Capture in progress by an Engineer (neutral or enemy). */
  capture: { by: number; owner: number; progress: number; total: number } | null;
  /** Neutral site data (derricks, relic sites, vaults...). */
  site: { type: string; armedTick?: number; cracked?: boolean; used?: boolean } | null;
  /** Derelict (eliminated owner's structure, now neutral). */
  derelict: boolean;
  /** Captured from another player: the faction that built it. Its factories go on making that faction's T1 troops (§11.3). */
  origin?: FactionId;
  /** Upgrades applied to this structure (phased_array, etc.). */
  upgrades: string[];
  fx: Record<string, any>;
}

// ------------------------------------------------------------------------------------------ Projectiles, pickups
export interface Projectile {
  id: number;
  owner: number;
  src: number;
  weapon: string;
  x: number;
  y: number;
  /** Start position (for arcs) and target point. */
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  target: number;
  /** Speed sub-units per tick. */
  speed: number;
  damage: number;
  damageType: string;
  splash: number; // sub-units
  arc: boolean;
  interceptable: boolean;
  hp: number;
  /** Ticks until impact (computed at spawn). */
  ttl: number;
  totalTicks: number;
  /** Bonus/flags from the shooter (vet, faction). */
  mult: number;
  onHit?: string;
  /** Weapon lookup key ('u:<unitDef>:<index>' / 's:<structureDef>:0'); `weapon` is the display id. */
  wkey?: string;
  /** Force-fired (splash also hits allies). */
  forced?: boolean;
  /** Fired from or at an aircraft: Energy Barriers don't stop it (§10.1). Arcing shells pass over them anyway. */
  high?: boolean;
  /** A Mass Driver's bundle (§8.5.7): what the driver `target` catches. It does no damage. */
  cargo?: { mat: CargoId; milli: number };
}

/** What a Mass Driver sends. */
export type CargoId = MaterialId | 'gold';

/** 'relic': a Relic waiting on the ground (a cache relic nobody had room for, a cleared Relic Site, D-BR-6). */
export type PickupKind = 'wreck' | 'loot' | 'cache' | 'vault' | 'coins' | 'derelict_salvage' | 'relic';

export interface Pickup {
  id: number;
  kind: PickupKind;
  x: number;
  y: number;
  cash: number; // milli
  materials: Partial<Record<MaterialId, number>>; // milli
  relic?: string;
  /** Cache contents roll (resolved on claim). */
  roll?: string;
  /** Visible to everyone (cache beacon, vault beacon). */
  beaconUntil: number;
  /** Cache landing tick (announced before). */
  landTick: number;
  expiresTick: number;
  /** Claim channel progress. */
  claim: { by: number; progress: number; total: number } | null;
  /** Who destroyed the Core a Vault fell out of (−1 = nobody). */
  by?: number;
  /** Owner who created it (vault victim, wreck owner) for flavor/kill-feed. */
  from: number;
}

// ------------------------------------------------------------------------------------------ Events (§21.5)
export type SimEvent =
  | { t: 'vox'; to: number; line: string; args?: string[] }
  /** `own`: only its owner's side notices it, because it happens to something hidden (a mine, §10.1). */
  | { t: 'sound'; id: string; x: number; y: number; big?: boolean; owner?: number; own?: boolean }
  | { t: 'fx'; id: string; x: number; y: number; x2?: number; y2?: number; owner?: number; r?: number; own?: boolean }
  | { t: 'kill'; killer: number; victim: number; what: string; big?: boolean }
  | { t: 'alert'; to: number; kind: string; x: number; y: number }
  | { t: 'banner'; to: number; text: string; sub?: string }
  | { t: 'eliminated'; player: number; by: number; placement: number }
  /** A medal (data/medals.ts). `open`: everybody hears about it, else only the player's own team. */
  | { t: 'medal'; player: number; id: MedalId; open?: boolean }
  /** The Afterlife Vote: it opens (zone −1), or this zone was chosen, with so many votes. */
  | { t: 'vote'; zone: number; votes: number }
  | { t: 'chat'; from: number; text: string; team: boolean }
  /** Map ping from a player to their team (§18). */
  | { t: 'ping'; from: number; x: number; y: number }
  /** Connection state change (§22.4): everyone sees LINK LOST / Caretaker / Abandoned. */
  | { t: 'presence'; player: number; state: 'online' | 'offline' | 'caretaker' | 'abandoned' };

// ------------------------------------------------------------------------------------------ Vision
/** A temporary vision source (sim/visibility.ts addRevealer). Positions in sub-units, radius in tiles. */
export interface VisionRevealer {
  id: number;
  x: number;
  y: number;
  r: number;
  detect: boolean;
  untilTick: number;
}

/** A LOS-blocking smoke cloud (§12.3, sim/visibility.ts addSmoke). Positions in sub-units, radius in tiles. */
export interface SmokeCloud {
  id: number;
  x: number;
  y: number;
  r: number;
  untilTick: number;
}

export interface TeamVision {
  team: number;
  /** How many sources see each tile. */
  visCount: Uint16Array;
  /** Explored bitset (1 byte per tile). */
  explored: Uint8Array;
  /** Detection coverage count per tile. */
  detect: Uint16Array;
  /** Last-known ghosts of enemy structures: structure id → snapshot. */
  ghosts: Map<number, { def: string; owner: number; tx: number; ty: number; hp: number; maxHp: number; state: StructureState; tick: number; w?: number; h?: number; rot?: number }>;
  /** Temporary vision sources (flares, sweeps, cache columns) added by addRevealer (§11.8). */
  revealers?: VisionRevealer[];
}

// ------------------------------------------------------------------------------------------ World
export interface World {
  tick: number;
  seed: number;
  phase: Phase;
  /** Tick at which cores touched down (match clock 0:00). */
  touchdownTick: number;
  /** Tick the drop phase started. */
  dropStartTick: number;
  graceEndTick: number;
  endedTick: number;
  winnerTeam: number;

  map: TileMap;
  mapDef: MapDef;
  settings: LobbySettings;

  players: Player[];
  /** Number of teams (FFA: one per player). */
  teamCount: number;
  vision: TeamVision[];

  nextId: number;
  units: Map<number, Unit>;
  structures: Map<number, Structure>;
  projectiles: Projectile[];
  pickups: Map<number, Pickup>;

  /** Structure id occupying each tile (0 = none). Plans do not occupy. */
  occ: Int32Array;

  /** Per-subsystem PRNG streams (§21.3). */
  rng: Record<string, Rng>;

  /** Events emitted this tick (cleared at start of each tick). */
  events: SimEvent[];

  /** Commands queued for the next tick: [playerId, command]. */
  pending: [number, import('./commands').Command][];

  /** Subsystem-owned caches (pathfinding, grids, spatial hash...). Not part of checksum. */
  cache: Record<string, any>;

  /** Global timers for BR systems (§13). */
  timers: Record<string, number>;

  /** Day/night: true at night. */
  night: boolean;
  /** Weather/event state per map event id. */
  mapEvents: Record<string, any>;

  /** Recent big damage samples for Battle Smoke (§13.7). */
  damageSamples: { x: number; y: number; amount: number; tick: number }[];
  /** Battle Smoke markers (§13.7): x, y fuzzed (what players see), cx, cy the fight's true center. */
  smokeMarkers: { x: number; y: number; cx: number; cy: number; untilTick: number }[];
  exposure: boolean;
  /** The Overcharge Surge announced or under way (royale/surge.ts): a Derrick, and from which tick until which. */
  surge: { site: number; from: number; until: number } | null;
  /** The Afterlife Vote under way (royale/vote.ts): when it closes, the landing zones, and which one each player wants. */
  vote: { until: number; spots: { x: number; y: number }[]; by: Record<number, number> } | null;
  /**
   * Conquest timelapse (§3.3, §13.1): at touchdown, every 30 s and at the end, who holds each cell of a coarse
   * grid (`cell`×`cell` tiles, `w`×`h` cells, at most 128 a side). A frame is run-length encoded as
   * [value, run, value, run, …] in row order, value = player id + 1 (0 = nobody).
   */
  timelapse: { cell: number; w: number; h: number; frames: { tick: number; rle: number[] }[] };
  /** LOS-blocking smoke clouds (§12.3; vision owns them via addSmoke). Absent = none. */
  losSmoke?: SmokeCloud[];
  /** The map's neutral sites as generated, before anyone touched them (the Orbital View shows them, §4.1). */
  sites: MapSite[];
}

/** A generated neutral site: its type, structure def and footprint (top-left tile, size). */
export interface MapSite {
  type: string;
  structure: string;
  tx: number;
  ty: number;
  w: number;
  h: number;
}

export type Entity = Unit | Structure;
