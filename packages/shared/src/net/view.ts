// Client-facing, fog-filtered view of the world (§21.5 interest management, §12.4 "what fog hides").
//
// The same builder feeds the offline skirmish worker (M1) and, from M2 on, the server's per-client
// snapshotter, so it must NEVER leak hidden information (§21.5 "Never sent"): enemy cash/materials,
// queues, plans out of vision, other players' Locator results, hidden units. Everything private lives
// in `ViewSnapshot.you` and is built only from the viewer's own Player record.
//
// Visibility comes exclusively from sim/visibility.ts (teamFogStates — the whole-map form of tileVisible /
// tileExplored — and canSee), so the vision module stays the single source of truth for fog, stealth, veils
// and Disciple shroud.
//
// Wire semantics (shared with the binary codec in M2):
//  - Positions are sim sub-units (1 px = 256, 1 tile = 4096). Clients round to whole native px.
//  - `fog`, `you.buildable` and `you.severed` are sent only when they changed (null otherwise); the
//    client keeps the last copy (GameClient "materializes" snapshots, see apps/client/src/game/client.ts).
//  - `tilePatches` carries terrain/ore changes for tiles the viewer currently sees (initial map state is
//    public: it is derivable from map id + seed, D-CLIENT-1).

import { CORE_RADIUS, CORE_RADIUS_WORLDSCAR, CORE_TIERS, ECON, MATERIALS } from '../data/constants';
import '../data/maps';
import { factionDef, mapDef, rosterFor, structureDef, structuresFor, unitDef, unitRole, weaponById } from '../data/registry';
import type { Cost, FactionId, MaterialId, SidebarTab, StatusId, UnitDef } from '../data/types';
import { isqrt, MILLI, SUB_PER_TILE } from '../math/fixed';
import { atan2Int, dir16 } from '../math/trig';
import { channelProgress } from '../sim/abilities';
import { beams, beamTileAt } from '../sim/beams';
import { changing } from '../sim/deploy';
import { batteryPct, fieldReach, pylonUp } from '../sim/fields';
import { isMined } from '../sim/factions/contraband';
import type { LobbySettings } from '../sim/settings';
import { allGrids, mainGridPower } from '../sim/grid';
import { canAct, hasStatus } from '../sim/status';
import { bubbleLeft, bubbles, bubbleUp } from '../sim/shields';
import { missingRequirement } from '../sim/tech';
import type { CargoId, MapSite, Order, Phase, Player, QueueCategory, SimEvent, Structure, StructureState, Unit, World } from '../sim/types';
import { NEUTRAL, QUEUE_CATEGORIES } from '../sim/types';
import type { TargetPriority } from '../sim/targeting';
import { canSee, shownVeils, teamFogStates, tileVisible } from '../sim/visibility';
import { inDisc } from '../sim/vision/los';
import { isStealthed, structureHidden } from '../sim/vision/query';
import { locatorOf, locatorPaused } from '../sim/royale/locator';
import { exileChannelProgress, salvageProgress } from '../sim/royale/exile';
import { relaunchStageTicks } from '../sim/royale/relaunch';
import type { WatchOption } from '../sim/royale/spectate';
import { matchSummary, type MatchSummary } from '../sim/royale/stats';
import { voteTally } from '../sim/royale/vote';
import { holderOf } from '../sim/garrison';
import { matchSec, queueCategoryFor } from '../sim/world';
import { tradePrices, type TradePrices } from '../sim/exchange';
import { canAfford, costFor, fromMilli } from '../sim/resources';
import { foreignUnits } from '../sim/systems/production';

/** Bumped whenever the shape of MatchInfo / ViewSnapshot changes (checked by the M2 codec). */
export const VIEW_VERSION = 27;

/** Fog states per tile (§12.1). */
export const FOG_SHROUD = 0;
export const FOG_EXPLORED = 1;
export const FOG_VISIBLE = 2;

/** Ghosts older than this are flagged `stale` (rendered with heavier dither). */
export const GHOST_STALE_TICKS = 60 * 20;
/** Income/material rates are averaged over this window. */
export const RATE_WINDOW_TICKS = 100;
/** Fogged sounds are rounded to this grid (§21.5 "muffled events with coarse positions"). */
export const MUFFLE_GRID_TILES = 8;

// ------------------------------------------------------------------------------------------ flags
/** UnitView.flags bitmask. Relation bits (OWN/ALLY/HOSTILE/NEUTRAL) are relative to the viewer. */
export const UF = {
  MOVING: 1 << 0,
  FIRING: 1 << 1,
  BURROWED: 1 << 2,
  /** It has set itself up (§11.6), and may be about to pack up again (with DEPLOYING). */
  DEPLOYED: 1 << 3,
  /** Own unit that enemies currently can't see (render dithered for the owner only). */
  STEALTHED: 1 << 4,
  /** Can be selected/commanded by the viewer (own, alive, not inside a transport). */
  SELECTABLE: 1 << 5,
  COMMANDER: 1 << 6,
  AIR: 1 << 7,
  /** Own unit inside a transport/garrison/tunnel (do not render in the world). */
  INSIDE: 1 << 8,
  /** Took damage in the last 10 ticks (hit flash). */
  HIT: 1 << 9,
  BOOSTING: 1 << 10,
  MINING: 1 << 11,
  OWN: 1 << 12,
  ALLY: 1 << 13,
  HOSTILE: 1 << 14,
  NEUTRAL: 1 << 15,
  /** Own unit with no current order. */
  IDLE: 1 << 16,
  /** Builder currently beaming a structure (see UnitView.beam). */
  BUILDING: 1 << 17,
  /** Being mended by a Repair Depot or Airpad (§9.2). */
  MENDING: 1 << 18,
  /** A Sticky Mine is ticking on it (§15.1). */
  MINED: 1 << 19,
  /** At an ability that takes its time (Smash & Grab, §15.1): there is time to stop it. */
  CHANNELING: 1 << 20,
  /** Unfolding or, together with DEPLOYED, folding again (§11.6). */
  DEPLOYING: 1 << 21,
  /** A Coil Rover that is parked: there is a power field around it (§15.5). Seen by everyone who sees it. */
  PYLON: 1 << 22,
} as const;

/** StructureView.flags bitmask. */
export const SF = {
  OFF: 1 << 0,
  /** Own: its Grid's satisfaction < 100% (§8.7). */
  LOW_POWER: 1 << 1,
  /** Own: not on the Main Grid (§8.5). */
  ISOLATED: 1 << 2,
  /** Own Core Tower / structure on Severed ground (§9.1). */
  SEVERED: 1 << 3,
  SELLING: 1 << 4,
  REPAIRING: 1 << 5,
  /** Has a current target (turret firing animation). */
  ACTIVE: 1 << 6,
  /** Own primary factory (§9.6). */
  PRIMARY: 1 << 7,
  DERELICT: 1 << 8,
  SHIELD: 1 << 9,
  CAPTURING: 1 << 10,
  HIT: 1 << 11,
  OWN: 1 << 12,
  ALLY: 1 << 13,
  HOSTILE: 1 << 14,
  NEUTRAL: 1 << 15,
  /** Core upgrade in progress. */
  UPGRADING: 1 << 16,
  /** Own plan / construction stalled (broke, Severed, blocked) — the plan blinks (§7.4). */
  STALLED: 1 << 17,
  /** A Core preparing to relaunch: thruster glow, seen by anyone who sees it (§13.8). */
  THRUSTERS: 1 << 18,
  /** Own Core in flight (nobody else sees it, §13.8). */
  FLYING: 1 << 19,
  /** Own structure under a Cloak Field (enemies don't see it, §13.3). */
  CLOAKED: 1 << 20,
  /** Relic Site guarded by Sentinels (§13.3). */
  ARMED: 1 << 21,
  /** Own turret with Coolant on (§8.9: +30% fire rate for 0.5 water/s). */
  COOLANT: 1 << 22,
  /** Own drill with Water Boost on (§8.3: +50% output for 1 water/s). */
  WATER_BOOST: 1 << 23,
  /** Infantry in it (§11.9), seen by everyone who sees the building. */
  MANNED: 1 << 24,
  /** Put out by an EMP or frozen: it does nothing (§11.7). Seen by everyone who sees the building. */
  DISABLED: 1 << 25,
  /** Gets twice as much done for a while (§15.5 Overcharge). Seen by everyone who sees the building. */
  OVERCHARGED: 1 << 26,
  /**
   * A node, or the Core, with power on it, of somebody whose machines run on that: there is a power field around it, and
   * its lines to other live nodes hurt their enemies (§15.5). Seen by everyone who sees the building.
   */
  LIVE: 1 << 27,
} as const;

/** Bit index of each status effect in UnitView.status (§11.7). */
export const STATUS_BITS: StatusId[] = [
  'slow', 'stun', 'chill', 'frozen', 'burning', 'emp', 'revealed', 'clouded', 'haunted', 'hacked', 'corroded', 'entrenched', 'tether_lost', 'glitched', 'drained', 'overcharged',
];

// ------------------------------------------------------------------------------------------ public match info
export interface PublicPlayer {
  id: number;
  name: string;
  faction: FactionId;
  team: number;
  /** Team color index (player ramp id used by the palette swap, §19.1 rule 7). */
  color: number;
  isBot: boolean;
}

/** MATCH_INIT payload (§22.2): sent once per client, before the first snapshot. */
export interface MatchInfo {
  version: number;
  mapId: string;
  mapName: string;
  seed: number;
  /** Lobby settings with private fields (password) stripped. */
  settings: LobbySettings;
  players: PublicPlayer[];
  /** The viewer's player id and team. */
  you: number;
  team: number;
  mapW: number;
  mapH: number;
  /** Terrain id per tile (data/terrain.ts T). Patched in place by the client from `tilePatches`. */
  terrain: Uint8Array;
  /** 0 = low ground, 1 = high ground. */
  elevation: Uint8Array;
  /** Ore overlay per tile (data/terrain.ts Ore). */
  ore: Uint8Array;
  /** Ore amount bucket per tile: 0 none/depleted, 1 low, 2 medium, 3 full (or infinite). */
  oreAmount: Uint8Array;
  /** Core build radius in tiles at T1 (§9.1), also the Grace Veil radius. */
  coreRadius: number;
  /** The map's neutral sites as generated (public: the Orbital View shows them, §4.1). */
  sites: MapSite[];
  /** World tick when this info was built. */
  tick: number;
}

// ------------------------------------------------------------------------------------------ snapshot
export type OrderKind = Order['k'];

export interface CargoView {
  /** Gold carried (milli). */
  gold: number;
  /** Materials carried (milli). */
  materials: Partial<Record<MaterialId, number>>;
}

export interface UnitView {
  id: number;
  owner: number;
  def: string;
  /** Position in sub-units (1 px = 256). Render with GameClient.interpolatedPos (whole native px). */
  x: number;
  y: number;
  /** Body facing as a 16-direction bucket (0 = east, clockwise). Infantry use (facing + 1) >> 1 & 7. */
  facing: number;
  /** Turret facing (16 directions). */
  turret: number;
  hp: number;
  maxHp: number;
  rank: 0 | 1 | 2 | 3;
  /** UF bitmask. */
  flags: number;
  /** Status effects bitmask (bit i = STATUS_BITS[i]). */
  status: number;
  /** Entity being attacked, only if the viewer can see it (0 = none). */
  target: number;
  /** Structure being built/repaired by this builder, only if visible (0 = none). */
  beam: number;
  /** Ore tile being mined (−1 = none). */
  mineTile: number;
  // ---- own units only (defaults for everyone else) ----
  order: OrderKind | null;
  /** Goal point of the current order in sub-units (move/patrol/attack_ground), else 0. */
  orderX: number;
  orderY: number;
  /** Number of queued (Shift) orders. */
  queued: number;
  /** Own commander / harvester cargo. */
  cargo: CargoView | null;
  /** Own unit inside a transport or a garrisoned building: that host's id (0 = not inside). */
  inside: number;
  /** What an own unit is on its way to use an ability on. */
  cast: CastView | null;
  /** How full the battery of a unit on your side is, 0..100 (§15.5 Electric Army); −1 = it has none, or it's not for you to know. */
  charge: number;
}

/** An ability (its id), the spot it is for, and where the unit was when it was told to, all in sub-units. */
export interface CastView {
  id: string;
  x: number;
  y: number;
  fromX: number;
  fromY: number;
}

export interface StructureView {
  id: number;
  owner: number;
  def: string;
  tx: number;
  ty: number;
  w: number;
  h: number;
  rot: number;
  state: StructureState;
  /** Construction / sell progress 0..1000. */
  progress: number;
  hp: number;
  maxHp: number;
  /** SF bitmask. */
  flags: number;
  /** Current target entity id, if visible to the viewer (0 = none). */
  target: number;
  /** HP of the shield it makes (0: none); of one that has broken −(the tick from which on it mends). `SF.SHIELD`: it is up. */
  shield: number;
  /** Capture progress 0..1000 (0 = none). */
  capture: number;
  /** Neutral site type (derrick, relic_site...), or null. */
  site: string | null;
  /** Whose infantry is in a building that is nobody's: it is on their side (§11.9, D-COMBAT-14). −1 = nobody's, or it has an owner. */
  holder: number;
  /** How many are in it. Only their side is told; for everybody else it is 0, and `SF.MANNED` says that somebody is (D-NET-33). */
  men: number;
  /** Power-node links to structures the viewer can see. */
  links: number[];
  // ---- own structures only ----
  /** Grid id (−1 = not yours / unknown). */
  gridId: number;
  /** Grid satisfaction 0..1000 (−1 = not yours). */
  satisfaction: number;
  rallyX: number;
  rallyY: number;
  rallyTarget: number;
  /** Own crafters: who gets inputs first when they're scarce, 0 Low · 1 Normal · 2 High (§8.5); 1 when not yours. */
  priority: number;
  /** Own turrets: what they shoot first (§10.2); 'nearest' when not yours. */
  targeting: TargetPriority;
}

/** On whose side a building is: its owner's, or that of whoever is in one that is nobody's (−1 = nobody's). */
export function sideOf(s: Pick<StructureView, 'owner' | 'holder'>): number {
  return s.owner < 0 ? s.holder : s.owner;
}

/** Last-known enemy structure in fog (§12.4). Never sent for Fog Disciple structures (the sim forgets them). */
export interface GhostView {
  id: number;
  def: string;
  owner: number;
  tx: number;
  ty: number;
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  state: StructureState;
  /** Tick the structure was last seen. */
  seenTick: number;
  stale: boolean;
}

/** (Where a shot will land isn't in here: nobody but the shooter should know.) */
export interface ProjectileView {
  id: number;
  owner: number;
  /** Weapon id, or 'bundle_<material>' for a Mass Driver's bundle (§8.5.7). */
  weapon: string;
  x: number;
  y: number;
  /** Flight direction (16 directions). */
  dir: number;
  /** Arc height in native px (0 for straight shots). */
  arcH: number;
}

export interface PickupView {
  id: number;
  kind: string;
  x: number;
  y: number;
  /** Beacon visible to everyone (caches, vaults). */
  beacon: boolean;
  relic: boolean;
  /** Claim progress 0..1000. */
  claim: number;
  landTick: number;
}

export interface PlayerStatus {
  id: number;
  alive: boolean;
  placement: number;
  connected: boolean;
  /** Most Wanted right now (§13.6): +50% bounty on their units and structures. */
  wanted: boolean;
}

/** A fogged sound, heard but not seen: coarse position only (§21.5). */
export interface MuffledEvent {
  t: 'muffled';
  id: string;
  x: number;
  y: number;
  big?: boolean;
}
type FxEvent = Extract<SimEvent, { t: 'fx' }>;
/** An effect. One between two points of which the viewer sees only one stops where their sight ends: `cut` is that end. */
export type FxView = FxEvent & { cut?: 'from' | 'to' };
export type ViewEvent = Exclude<SimEvent, FxEvent> | FxView | MuffledEvent;

export interface PowerView {
  /** Main Grid generation and demand (milli-PU/s). */
  gen: number;
  demand: number;
  /** Battery charge and capacity (milli-PU). */
  stored: number;
  cap: number;
  /** Main Grid satisfaction 0..1000. */
  satisfaction: number;
}

export interface QueueItemView {
  def: string;
  /** Consecutive identical items are grouped. */
  count: number;
  /** Progress of the first item 0..1000. */
  progress: number;
}

export interface QueueView {
  cat: QueueCategory;
  paused: boolean;
  items: QueueItemView[];
  /** Own active structures producing this category. */
  producers: number[];
  /** Primary producer (0 = auto). */
  primary: number;
  maintain: Record<string, number> | null;
}

export interface BuildableView {
  id: string;
  kind: 'unit' | 'structure';
  tab: SidebarTab;
  /** Production queue for units (null for structures). */
  cat: QueueCategory | null;
  cost: Cost;
  /** Tech/caps met (cost is paid progressively, so affordability doesn't disable, §7.4/§9.6). */
  enabled: boolean;
  /** Tooltip reason when disabled ("Requires Tech Lab", "Available at 5:00", "Limit reached"). */
  reason: string | null;
  /** Enough cash and materials right now to pay the full cost. */
  afford: boolean;
  /** Hotkey letter shown on the cameo ('' if none). */
  hotkey: string;
  /** Units: number queued; structures: own plans of this def not yet started. */
  queued: number;
  /** Units: progress of the first queued item 0..1000. */
  progress: number;
}

export interface AbilityCooldowns {
  /** Remaining ticks until ready (0 = ready). */
  boost: number;
  flare: number;
  signature: number;
  payload: number;
}

/** You're out and the match goes on (§13.10): the rest of the view is that of the player you watch (`you.pid`). */
export interface SpectateView {
  /** Your placement. */
  placement: number;
  /** Ticks this view is behind the match (0 = live). */
  behind: number;
  /** The tick your own view gives way to someone else's; 0 = it has already, or there is nobody to watch. */
  until: number;
  /** Whom you may watch, the default first. */
  options: WatchOption[];
}

export interface PrivateState {
  /** Whose view this is: yours, or that of the player you watch. */
  pid: number;
  alive: boolean;
  placement: number;
  /** Cash (milli-$) and income rate (milli-$/s, from income only). */
  cash: number;
  cashRate: number;
  /** Bank materials (milli) and net rates (milli/s, +/−). */
  materials: Record<MaterialId, number>;
  materialRates: Record<MaterialId, number>;
  storageCap: number;
  waterCap: number;
  /** What your Exchange (Plunder's Black Market) pays and asks per unit, in milli-$ (§8.8); null without a finished one. */
  trade: TradePrices | null;
  /** Orders buy the materials they lack there (D-ECON-13). */
  autoBuy: boolean;
  power: PowerView;
  supply: { used: number; cap: number };
  harvesters: number;
  coreTier: number;
  coreId: number;
  coreUpgrade: { toTier: number; progress: number } | null;
  commanderId: number;
  /** Tick the commander respawns (−1 = alive). */
  commanderRespawnTick: number;
  commanderDeaths: number;
  abilities: AbilityCooldowns;
  /** Your units' and buildings' own abilities that are cooling down: id → ability id → the tick it is ready again. */
  abilityReady: Record<number, Record<string, number>>;
  /** What is in your batteries that can do something with it (a Capacitor Bank, §15.5): id → PU, by the hundred. */
  charge: Record<number, number>;
  /** Faction signature ability id (Q). */
  signature: string;
  cmdr: { assist: boolean; priority: number; mineTile: number };
  queues: QueueView[];
  buildables: BuildableView[];
  /** Build Area bitset (1 byte per tile); only when changed (see buildableVersion). */
  buildableVersion: number;
  buildable: Uint8Array | null;
  severed: Uint8Array | null;
  upgrades: string[];
  rebuildGhosts: { def: string; tx: number; ty: number; rot: number; untilTick: number }[];
  controlGroups: number[][];
  primary: Record<QueueCategory, number>;
  relics: string[];
  /** What your ship has in its hold from the Black Market (§15.1). */
  contraband: string[];
  /** Your Locator pings only (§21.5). */
  pings: { target: number; x: number; y: number; r: number; tick: number; army?: string; kind?: string }[];
  locatorNextTick: number;
  /** The Locator countdown is holding (low power, switched off, scrambled, §6.2). */
  locatorPaused: boolean;
  /** Comms Array Sweep ready at this tick (0 = ready, §9.2). */
  sweepReadyTick: number;
  /** Battle Smoke markers everyone sees (§13.7), fuzzed positions in sub-units. */
  smoke: { x: number; y: number; untilTick: number }[];
  /** The Overcharge Surge announced or under way (docs/IDEAS.md #1), everybody's: the Derrick's tiles, from which tick
   *  until which it pays more. Whose it is, everybody has to see for themselves. */
  surge: { tx: number; ty: number; w: number; h: number; from: number; until: number } | null;
  /** The Afterlife Vote under way (docs/IDEAS.md #2), everybody's. A spectator gets the live match's, whatever they watch. */
  vote: VoteView | null;
  /** Grace Veils (§5.1): your team's, and those whose edge it has seen. Centres in sub-units; the radius is
   *  `MatchInfo.coreRadius`. Empty outside the grace period. */
  veils: { owner: number; x: number; y: number }[];
  /** Energy Barrier beams (§10.1): every stretch your team has in view. */
  beams: BeamView[];
  /** Smoke that blocks sight (§12.3), if your team sees any of it: centre in sub-units, radius in tiles, until which tick. */
  clouds: { x: number; y: number; r: number; until: number }[];
  /** Shield bubbles that are up (§10.2, §10.3): your side's, and others of which your team sees any tile. */
  shields: ShieldView[];
  /** What your isolated Grids hold (§8.5.3); empty ones aren't listed. */
  outposts: OutpostView[];
  superweapon: { id: number; readyTick: number; charge: number } | null;
  /** Core Relaunch under way (§13.8): stage, when it ends, how long it lasts in all (ticks), landing top-left tile. */
  relaunch: { stage: 'prep' | 'flight'; untilTick: number; ticks: number; tx: number; ty: number } | null;
  /** Relaunch cooldown end tick, and whether the next one is free (Starfall's first). */
  relaunchReadyTick: number;
  relaunchFree: boolean;
  /** Exile (§13.5): the deadline and the reboot channel's progress 0..1000 (−1 = not channeling). */
  exile: { untilTick: number; channel: number } | null;
  /** The one Exile per match is spent. */
  exileUsed: boolean;
  /** The commander's salvage channel (§13.4, §13.5): the derelict's id and progress 0..1000. */
  salvage: { id: number; progress: number } | null;
  /** The commander's signature (Q) while it takes its time (Smash & Grab, §15.1): what it is after and progress 0..1000. */
  channel: { ability: string; id: number; progress: number } | null;
  /** Relic effects running until these ticks (0 = none): Chrono Battery, Nanite Cloud (§13.3). */
  chronoUntil: number;
  naniteUntil: number;
  stats: { kills: number; unitsLost: number; structuresKilled: number; structuresLost: number; cashEarned: number };
  /** Drop phase and landing (§4.1–§4.4); null once the Cores are down. */
  drop: DropView | null;
  /** What the post-match screen shows (§3.3), once the match is over; null before. */
  summary: MatchSummary | null;
  /** Set while you spectate (net/spectate.ts), null while you play and once the match is over. */
  spectate: SpectateView | null;
}

export interface VoteView {
  /** The tick it closes and the wave is announced. */
  until: number;
  /** The landing zones, centres in sub-units, and how many have voted for each. */
  zones: { x: number; y: number; votes: number }[];
  /** The zone you have voted for (−1 = none). Only those who are out have a vote. */
  mine: number;
}

/** A stretch of an Energy Barrier's beam, west to east or north to south, in sub-units (see `shownBeams`). */
export interface BeamView {
  owner: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The tick it rose, for `BEAM_FRESH_TICKS`; 0 after that. */
  since: number;
}
export const BEAM_FRESH_TICKS = 20;

/** A shield bubble that is up (§10.2 Shield Projector, §10.3 Aegis Drone). */
export interface ShieldView {
  /** What makes it: a building or a unit, which the viewer may not see. */
  id: number;
  owner: number;
  /** Its middle in sub-units, its radius in tiles. */
  x: number;
  y: number;
  r: number;
  /** How much of it is left: 5..100 percent, in steps of 5. */
  left: number;
}

export interface OutpostView {
  gridId: number;
  /** Whole items in its Depots, Water Tanks and buffers. */
  items: Partial<Record<CargoId, number>>;
}

export interface DropView {
  /** Drop phase: the tick the picks resolve; landing: the touchdown tick. */
  endTick: number;
  /** Your pin: the tile your Core's centre lands on; null until you pick (no pick = farthest-point spot, §4.3). */
  pick: { x: number; y: number } | null;
  locked: boolean;
  /**
   * Drop phase: teammates' pins, plus other players' picks as the lobby's Drop Intel allows (§14.2): with 'flares'
   * they come as player −1, ordered by position so the list can't be matched to players.
   */
  pins: { player: number; x: number; y: number; locked: boolean }[];
  /**
   * Landing: your Core's top-left tile, whether your pick was moved (§4.3 rule 4), the tick the pods left orbit
   * and the tick yours hits the ground (§4.4; touchdown is `endTick`).
   */
  land: { tx: number; ty: number; rerouted: boolean; startTick: number; impactTick: number } | null;
}

export type { MatchSummary, SummaryPlayer } from '../sim/royale/stats';
export type { WatchOption } from '../sim/royale/spectate';

export interface ViewSnapshot {
  tick: number;
  phase: Phase;
  /** Match clock in seconds since touchdown (negative during drop). */
  matchSec: number;
  touchdownTick: number;
  graceEndTick: number;
  night: boolean;
  winnerTeam: number;
  /** Exposure (§13.1): every surviving core is revealed to everyone. */
  exposure: boolean;
  players: PlayerStatus[];
  units: UnitView[];
  structures: StructureView[];
  ghosts: GhostView[];
  projectiles: ProjectileView[];
  pickups: PickupView[];
  /** Incremented whenever the fog changed; `fog` is non-null exactly then. */
  fogVersion: number;
  /** FOG_* per tile (row-major), or null if unchanged since the previous snapshot for this viewer. */
  fog: Uint8Array | null;
  /** Flat [tile, terrain, ore, oreBucket]* for visible tiles that changed, or null. */
  tilePatches: number[] | null;
  events: ViewEvent[];
  you: PrivateState;
}

// ------------------------------------------------------------------------------------------ viewer state
/** Per-viewer memory between snapshots (what this client already knows). One per connected client. */
export interface ViewerState {
  /** Whose eyes its views are from, and how many ticks behind the match (aimViewer changes them). */
  pid: number;
  team: number;
  behind: number;
  fog: Uint8Array;
  scratch: Uint8Array;
  fogVersion: number;
  knownTerrain: Uint8Array;
  knownOre: Uint8Array;
  knownBucket: Uint8Array;
  buildable: Uint8Array | null;
  severed: Uint8Array | null;
  buildableVersion: number;
  /** Set by resyncViewer: the next view carries the whole fog and Build Area (FULL_SYNC). */
  resync: boolean;
  /** Footprint last seen per structure id (w | h << 8 | rot << 16), used for ghosts. */
  ghostDims: Map<number, number>;
  rateTick: Int32Array;
  rateCash: Float64Array;
  rateMat: Float64Array;
  rateHead: number;
  rateCount: number;
  // scratch collections reused between builds (allocation-light)
  visible: Set<number>;
  visUnits: Unit[];
  visStructs: Structure[];
}

const RATE_RING = 128;

export function createViewerState(world: World, pid: number): ViewerState {
  const p = world.players[pid];
  if (!p) throw new Error(`No such player: ${pid}`);
  const n = world.map.width * world.map.height;
  return {
    pid,
    team: p.team,
    behind: 0,
    fog: new Uint8Array(n),
    scratch: new Uint8Array(n),
    fogVersion: 0,
    knownTerrain: world.map.terrain.slice(),
    knownOre: world.map.ore.slice(),
    knownBucket: oreBuckets(world),
    buildable: null,
    severed: null,
    buildableVersion: 0,
    resync: false,
    ghostDims: new Map(),
    rateTick: new Int32Array(RATE_RING),
    rateCash: new Float64Array(RATE_RING),
    rateMat: new Float64Array(RATE_RING * MATERIALS.length),
    rateHead: 0,
    rateCount: 0,
    visible: new Set(),
    visUnits: [],
    visStructs: [],
  };
}

// ------------------------------------------------------------------------------------------ match info
export function coreRadiusFor(mapId: string): number {
  const d = mapDef(mapId);
  return d.isWorldscar ? CORE_RADIUS_WORLDSCAR : CORE_RADIUS[d.sizeClass];
}

/** MatchInfo without the tile layers (the remote MATCH_INIT regenerates them, net/matchinit.ts). */
export function publicMatchInfo(world: World, pid: number): Omit<MatchInfo, 'terrain' | 'elevation' | 'ore' | 'oreAmount'> {
  const p = world.players[pid];
  if (!p) throw new Error(`No such player: ${pid}`);
  const settings: LobbySettings = { ...world.settings };
  delete settings.password;
  return {
    version: VIEW_VERSION,
    mapId: world.mapDef.id,
    mapName: world.mapDef.name,
    seed: world.seed,
    settings,
    players: world.players.map((q) => ({ id: q.id, name: q.name, faction: q.faction, team: q.team, color: q.color, isBot: q.isBot })),
    you: pid,
    team: p.team,
    mapW: world.map.width,
    mapH: world.map.height,
    coreRadius: coreRadiusFor(world.mapDef.id),
    sites: world.sites.map((q) => ({ ...q })),
    tick: world.tick,
  };
}

/** MATCH_INIT for one viewer. The map's initial state is public (derivable from map id + seed). */
export function buildMatchInfo(world: World, pid: number): MatchInfo {
  return {
    ...publicMatchInfo(world, pid),
    terrain: world.map.terrain.slice(),
    elevation: world.map.elevation.slice(),
    ore: world.map.ore.slice(),
    oreAmount: oreBuckets(world),
  };
}

/** Ore amount bucket for one tile (0 none/depleted, 1 low, 2 medium, 3 full/infinite). */
export function oreBucket(ore: number, amount: number, cap: number): number {
  if (ore === 0) return 0;
  if (amount < 0) return 3;
  if (amount === 0) return 0;
  if (cap <= 0) return 3;
  const r = (amount * 3) / cap;
  return r > 2 ? 3 : r > 1 ? 2 : 1;
}

function oreBuckets(world: World): Uint8Array {
  const { ore, oreAmount, oreCap } = world.map;
  const out = new Uint8Array(ore.length);
  for (let i = 0; i < ore.length; i++) out[i] = oreBucket(ore[i], oreAmount[i], oreCap[i]);
  return out;
}

// ------------------------------------------------------------------------------------------ build
/**
 * Build the fog-filtered view of `world` for player `pid`.
 * Pass the same `state` every time for one client so fog/buildable/tile deltas are only sent when they
 * change; without a state, a full view (fog + buildable included) is produced. `reader`: who reads its events, if not
 * `pid` (see filterEvents).
 */
export function buildView(world: World, pid: number, state: ViewerState = createViewerState(world, pid), reader: number = pid): ViewSnapshot {
  const p = world.players[pid];
  if (!p) throw new Error(`No such player: ${pid}`);
  const team = p.team;
  const tick = world.tick;
  // The match is over: the whole map is shown to everyone (D-BR-27).
  const over = revealed(world);

  // ---- fog + visible tile patches --------------------------------------------------------
  const W = world.map.width;
  const n = W * world.map.height;
  const scratch = state.scratch;
  const prevFog = state.fog;
  let fogChanged = state.fogVersion === 0 || state.resync;
  let patches: number[] | null = null;
  const { terrain, ore, oreAmount, oreCap } = world.map;
  const { knownTerrain, knownOre, knownBucket } = state;
  if (over) scratch.fill(FOG_VISIBLE, 0, n);
  else teamFogStates(world, team, scratch);
  for (let i = 0; i < n; i++) {
    const v = scratch[i];
    if (v === FOG_VISIBLE) {
      const t = terrain[i];
      const o = ore[i];
      const b = o === 0 ? 0 : oreBucket(o, oreAmount[i], oreCap[i]);
      if (t !== knownTerrain[i] || o !== knownOre[i] || b !== knownBucket[i]) {
        knownTerrain[i] = t;
        knownOre[i] = o;
        knownBucket[i] = b;
        (patches ??= []).push(i, t, o, b);
      }
    }
    if (v !== prevFog[i]) fogChanged = true;
  }
  let fogOut: Uint8Array | null = null;
  if (fogChanged) {
    prevFog.set(scratch);
    state.fogVersion++;
    fogOut = scratch.slice(); // a fresh buffer the caller may transfer
  }

  // ---- pass 1: visibility of entities -----------------------------------------------------
  const visible = state.visible;
  visible.clear();
  const visUnits = state.visUnits;
  const visStructs = state.visStructs;
  visUnits.length = 0;
  visStructs.length = 0;
  for (const u of world.units.values()) {
    const rel = relation(world, team, pid, u.owner);
    if (rel === UF.OWN || rel === UF.ALLY) {
      if (u.inside && rel !== UF.OWN) continue; // allies' passengers stay hidden
    } else if (u.inside || !(over || canSee(world, pid, u))) continue;
    visUnits.push(u);
    visible.add(u.id);
  }
  for (const s of world.structures.values()) {
    const rel = relation(world, team, pid, s.owner);
    // Over: everything that stands. Not other players' plans, nor a Core in the air (nothing is on the ground).
    if (rel !== UF.OWN && rel !== UF.ALLY && !(over ? s.state !== 'plan' && !s.fx.flying : canSee(world, pid, s))) continue;
    visStructs.push(s);
    visible.add(s.id);
    state.ghostDims.set(s.id, s.w | (s.h << 8) | (s.rot << 16));
  }

  // ---- pass 2: entity views ----------------------------------------------------------------
  const units: UnitView[] = new Array(visUnits.length);
  for (let i = 0; i < visUnits.length; i++) units[i] = unitView(world, pid, team, visUnits[i], visible);

  const core = p.coreId ? world.structures.get(p.coreId) : undefined;
  const mainGrid = core ? core.gridId : 0;
  const mp = mainGridPower(world, pid);
  const power: PowerView = { gen: mp.gen, demand: mp.demand, stored: mp.stored, cap: mp.cap, satisfaction: Math.floor(mp.satisfaction / 1000) };
  const structures: StructureView[] = new Array(visStructs.length);
  for (let i = 0; i < visStructs.length; i++) structures[i] = structureView(world, pid, team, p, visStructs[i], visible, mainGrid);

  // ---- ghosts (team memory of enemy structures, maintained by the vision system) -----------
  const ghosts: GhostView[] = [];
  const tv = world.vision[team];
  if (tv) {
    for (const [id, g] of tv.ghosts) {
      if (visible.has(id)) continue;
      const dims = state.ghostDims.get(id);
      let w: number, h: number;
      if (g.w !== undefined && g.h !== undefined) {
        w = g.w;
        h = g.h;
      } else if (dims !== undefined) {
        w = dims & 0xff;
        h = (dims >> 8) & 0xff;
      } else {
        [w, h] = structureDef(g.def).size;
      }
      ghosts.push({ id, def: g.def, owner: g.owner, tx: g.tx, ty: g.ty, w, h, hp: g.hp, maxHp: g.maxHp, state: g.state, seenTick: g.tick, stale: tick - g.tick > GHOST_STALE_TICKS });
    }
  }

  // Forget footprints of structures that are neither visible nor remembered (bounded memory).
  if (tick % 600 === 0) {
    for (const id of state.ghostDims.keys()) if (!visible.has(id) && !(tv && tv.ghosts.has(id))) state.ghostDims.delete(id);
  }

  // ---- projectiles & pickups ---------------------------------------------------------------
  // The world stops the moment the match is over: shots in the air would hang there, so they go.
  const projectiles: ProjectileView[] = [];
  for (const pr of over ? NO_PROJECTILES : world.projectiles) {
    // A Mass Driver's bundle is tracked by its own side all the way (§8.5.7); it sees nothing itself.
    if (!subVisible(world, team, pr.x, pr.y) && !(pr.cargo && world.players[pr.owner]?.team === team)) continue;
    const dir = dir16(atan2Int(pr.ty - pr.sy, pr.tx - pr.sx));
    let arcH = 0;
    if (pr.arc && pr.totalTicks > 0) {
      // Parabola peaking at 1/4 of the flight distance (in px), integer math is fine client-side. Bundles fly far and flat.
      const t = 1 - pr.ttl / pr.totalTicks;
      const peak = (Math.abs(pr.tx - pr.sx) + Math.abs(pr.ty - pr.sy)) / 256 / 4;
      arcH = Math.round((pr.cargo ? Math.min(BUNDLE_ARC_PX, peak) : peak) * 4 * t * (1 - t));
    }
    projectiles.push({ id: pr.id, owner: pr.owner, weapon: pr.weapon, x: pr.x, y: pr.y, dir, arcH });
  }
  const pickups: PickupView[] = [];
  for (const pk of world.pickups.values()) {
    const beacon = pk.beaconUntil > tick;
    const seen = over || subVisible(world, team, pk.x, pk.y);
    if (!beacon && !seen) continue;
    pickups.push({
      id: pk.id,
      kind: pk.kind,
      x: pk.x,
      y: pk.y,
      beacon,
      relic: !!pk.relic,
      // A beacon shows where a cache or Vault is, not who is claiming it: progress only where the team sees.
      claim: seen && pk.claim && pk.claim.total > 0 ? Math.floor((pk.claim.progress * 1000) / pk.claim.total) : 0,
      landTick: pk.landTick,
    });
  }

  const view: ViewSnapshot = {
    tick,
    phase: world.phase,
    matchSec: matchSec(world),
    touchdownTick: world.touchdownTick,
    graceEndTick: world.graceEndTick,
    night: world.night,
    winnerTeam: world.winnerTeam,
    exposure: world.exposure,
    players: world.players.map((q) => ({ id: q.id, alive: q.alive, placement: q.placement, connected: q.connected, wanted: q.mostWantedUntil > tick })),
    units,
    structures,
    ghosts,
    projectiles,
    pickups,
    fogVersion: state.fogVersion,
    fog: fogOut,
    tilePatches: patches,
    events: filterEvents(world, pid, team, world.events, reader),
    you: privateState(world, p, state, power, reader),
  };
  state.resync = false;
  return view;
}

/**
 * Make the next buildView for this viewer a complete one (whole fog and Build Area), for a FULL_SYNC
 * after a reconnect. Everything else in a view is complete anyway; tile knowledge travels in MATCH_INIT.
 */
export function resyncViewer(state: ViewerState): void {
  state.resync = true;
}

/**
 * Point a client's views at a player, in the match as it was `behind` ticks ago (spectating, §13.10). What the client
 * knows about the ground stays; everything else about the former view is forgotten and the next one is complete.
 */
export function aimViewer(state: ViewerState, world: World, pid: number, behind: number): void {
  if (state.pid === pid && state.behind === behind) return;
  state.pid = pid;
  state.team = world.players[pid].team;
  state.behind = behind;
  state.rateCount = 0;
  state.ghostDims.clear();
  resyncViewer(state);
}

// ------------------------------------------------------------------------------------------ helpers
/** Relation of an owner to the viewer as a UF relation bit (OWN / ALLY / HOSTILE / NEUTRAL). */
function relation(world: World, team: number, pid: number, owner: number): number {
  if (owner === pid) return UF.OWN;
  if (owner < 0) return UF.NEUTRAL;
  return world.players[owner].team === team ? UF.ALLY : UF.HOSTILE;
}

/**
 * Once the match is over nothing on the map is secret any more: everyone sees the last explosion, and what they
 * were up against (D-BR-27). Players' private state (cash, queues, orders) stays their own.
 */
function revealed(world: World): boolean {
  return world.phase === 'ended';
}

function subVisible(world: World, team: number, x: number, y: number): boolean {
  const tx = Math.floor(x / SUB_PER_TILE);
  const ty = Math.floor(y / SUB_PER_TILE);
  if (tx < 0 || ty < 0 || tx >= world.map.width || ty >= world.map.height) return false;
  return tileVisible(world, team, ty * world.map.width + tx);
}

function statusBits(statuses: { id: StatusId }[]): number {
  let b = 0;
  for (const s of statuses) {
    const i = STATUS_BITS.indexOf(s.id);
    if (i >= 0) b |= 1 << i;
  }
  return b;
}

function orderGoal(o: Order): [number, number] {
  switch (o.k) {
    case 'move':
    case 'attack_ground':
    case 'unload':
      return [o.x, o.y];
    case 'patrol':
      return o.leg === 0 ? [o.bx, o.by] : [o.ax, o.ay];
    default:
      return [0, 0];
  }
}

function unitView(world: World, pid: number, team: number, u: Unit, visible: Set<number>): UnitView {
  const d = unitDef(u.def);
  const own = u.owner === pid;
  const tick = world.tick;
  // After the end nobody moves, mines or builds any more (the world is frozen in mid-step).
  const still = revealed(world);
  let flags = relation(world, team, pid, u.owner);
  if (!still && (u.vx !== 0 || u.vy !== 0)) flags |= UF.MOVING;
  if (tick - u.lastFiredTick < 4) flags |= UF.FIRING;
  if (u.burrowed) flags |= UF.BURROWED;
  const turning = changing(u);
  if (u.deployed && turning !== 'up') flags |= UF.DEPLOYED;
  if (turning) flags |= UF.DEPLOYING;
  if (u.isCommander) flags |= UF.COMMANDER;
  if (d.move === 'air') flags |= UF.AIR;
  if (tick - u.lastDamagedTick < 10) flags |= UF.HIT;
  if ((u.fx.mendUntil ?? 0) > tick) flags |= UF.MENDING;
  if (isMined(u)) flags |= UF.MINED;
  if (!still && u.fx.channel) flags |= UF.CHANNELING;
  if (u.isCommander && u.boostUntil > tick) flags |= UF.BOOSTING;
  if (!still && u.mineTile >= 0) flags |= UF.MINING;
  const beam = !still && u.buildTarget && visible.has(u.buildTarget) ? u.buildTarget : 0;
  if (beam) flags |= UF.BUILDING;
  if (pylonUp(world, u)) flags |= UF.PYLON;
  let order: OrderKind | null = null;
  let orderX = 0;
  let orderY = 0;
  let queued = 0;
  let cargo: CargoView | null = null;
  let inside = 0;
  let cast: CastView | null = null;
  if (own) {
    if (u.inside) {
      flags |= UF.INSIDE;
      inside = u.inside;
    } else flags |= UF.SELECTABLE;
    if (isStealthed(world, u)) flags |= UF.STEALTHED;
    if (u.order) {
      order = u.order.k;
      [orderX, orderY] = orderGoal(u.order);
    } else flags |= UF.IDLE;
    queued = u.queue.length;
    if (u.gold > 0 || hasAny(u.cargo)) cargo = { gold: u.gold, materials: { ...u.cargo } };
    const pc = u.fx.pendingCast;
    if (pc) cast = { id: pc.id, x: pc.x, y: pc.y, fromX: pc.from.x, fromY: pc.from.y };
  }
  return {
    id: u.id,
    owner: u.owner,
    def: u.def,
    x: u.x,
    y: u.y,
    facing: dir16(u.facing),
    turret: dir16(u.turretFacing),
    hp: u.hp,
    maxHp: u.maxHp,
    rank: u.rank,
    flags,
    status: u.statuses.length ? statusBits(u.statuses) : 0,
    target: u.targetId && visible.has(u.targetId) ? u.targetId : 0,
    beam,
    mineTile: u.mineTile,
    order,
    orderX,
    orderY,
    queued,
    cargo,
    inside,
    cast,
    charge: flags & (UF.OWN | UF.ALLY) ? batteryPct(world, u) : -1,
  };
}

function hasAny(r: Partial<Record<string, number>>): boolean {
  for (const k in r) if (r[k]) return true;
  return false;
}

const NO_LINKS: number[] = [];
const NO_PROJECTILES: World['projectiles'] = [];
/** How high a Mass Driver's bundle climbs, at most (native px). */
const BUNDLE_ARC_PX = 40;

function structureView(world: World, pid: number, team: number, p: Player, s: Structure, visible: Set<number>, mainGrid: number): StructureView {
  const own = s.owner === pid;
  const tick = world.tick;
  let flags = relation(world, team, pid, s.owner) as number;
  if (!s.on) flags |= SF.OFF;
  if (s.state === 'selling') flags |= SF.SELLING;
  if (s.repairing) flags |= SF.REPAIRING;
  if (s.targetId) flags |= SF.ACTIVE;
  if (s.derelict) flags |= SF.DERELICT;
  if (bubbleUp(world, s)) flags |= SF.SHIELD;
  if (s.capture) flags |= SF.CAPTURING;
  if (tick - s.lastDamagedTick < 10) flags |= SF.HIT;
  if (s.def === 'core' && s.owner >= 0 && world.players[s.owner].coreUpgrade) flags |= SF.UPGRADING;
  if (s.owner >= 0 && world.players[s.owner].coreId === s.id && world.players[s.owner].relaunch?.stage === 'prep') flags |= SF.THRUSTERS;
  if (s.fx.flying) flags |= SF.FLYING;
  if (s.fx.cloakUntil !== undefined && s.fx.cloakUntil > tick) flags |= SF.CLOAKED;
  if (s.fx.sentinels) flags |= SF.ARMED;
  const holder = holderOf(world, s);
  if (s.garrison.length) flags |= SF.MANNED;
  if (!canAct(s)) flags |= SF.DISABLED;
  if (hasStatus(s, 'overcharged')) flags |= SF.OVERCHARGED;
  if (fieldReach(world, s)) flags |= SF.LIVE;
  let links = NO_LINKS;
  if (s.links.length) {
    links = [];
    for (const id of s.links) if (visible.has(id)) links.push(id);
  }
  let gridId = -1;
  let satisfaction = -1;
  let rallyX = 0;
  let rallyY = 0;
  let rallyTarget = 0;
  let priority = 1;
  let targeting: TargetPriority = 'nearest';
  if (own) {
    gridId = s.gridId;
    priority = s.priority;
    targeting = s.targeting;
    satisfaction = Math.floor(s.satisfaction / 1000);
    if (s.satisfaction < 1_000_000) flags |= SF.LOW_POWER;
    if (mainGrid !== 0 && s.gridId !== mainGrid && s.state === 'active') flags |= SF.ISOLATED;
    if (!s.linked) flags |= SF.SEVERED;
    if (s.fx.stallTick !== undefined && tick - s.fx.stallTick < 20) flags |= SF.STALLED;
    rallyX = s.rallyX;
    rallyY = s.rallyY;
    rallyTarget = s.rallyTarget;
    for (const c of QUEUE_CATEGORIES) if (p.primary[c] === s.id) flags |= SF.PRIMARY;
    if (s.coolant) flags |= SF.COOLANT;
    if (s.waterBoost) flags |= SF.WATER_BOOST;
  }
  return {
    id: s.id,
    owner: s.owner,
    def: s.def,
    tx: s.tx,
    ty: s.ty,
    w: s.w,
    h: s.h,
    rot: s.rot,
    state: s.state,
    progress: Math.floor(s.progress / 1000),
    hp: s.hp,
    maxHp: s.maxHp,
    flags,
    target: s.targetId && visible.has(s.targetId) ? s.targetId : 0,
    shield: s.shieldRebootTick > tick ? -s.shieldRebootTick : s.shieldHp,
    capture: s.capture && s.capture.total > 0 ? Math.floor((s.capture.progress * 1000) / s.capture.total) : 0,
    site: s.site ? s.site.type : null,
    holder: s.owner < 0 ? holder : -1,
    men: revealed(world) || (holder >= 0 && world.players[holder].team === team) ? s.garrison.length : 0,
    links,
    gridId,
    satisfaction,
    rallyX,
    rallyY,
    rallyTarget,
    priority,
    targeting,
  };
}

/** fx ids that are global by design (everyone sees them regardless of fog). */
const GLOBAL_FX = new Set(['veil_shatter', 'superweapon_launch', 'exposure']);

/**
 * The last point in sight on the way from (x0, y0), which is in sight, to (x1, y1), which isn't. It goes by steps of a
 * fixed length, so that it says nothing about how far off the hidden end is.
 */
function sightEnd(world: World, team: number, x0: number, y0: number, x1: number, y1: number): [number, number] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = isqrt(dx * dx + dy * dy) || 1;
  let end: [number, number] = [x0, y0];
  for (let d = SUB_PER_TILE / 4; d < len; d += SUB_PER_TILE / 4) {
    const x = x0 + Math.round((dx * d) / len);
    const y = y0 + Math.round((dy * d) / len);
    if (!subVisible(world, team, x, y)) break;
    end = [x, y];
  }
  return end;
}

/** An effect as `team` sees it (§12.5), or null: nobody learns where in the fog a shot came from or went to. */
function shownFx(world: World, team: number, e: FxEvent): FxView | null {
  // Your side's own, to where it was aimed. (A chain picks its own way.)
  if (e.id !== 'chain' && e.owner !== undefined && world.players[e.owner]?.team === team) return e;
  const from = subVisible(world, team, e.x, e.y);
  if (e.x2 === undefined || e.y2 === undefined) return from ? e : null;
  const to = subVisible(world, team, e.x2, e.y2);
  if (from && to) return e;
  if (from) {
    const [x2, y2] = sightEnd(world, team, e.x, e.y, e.x2, e.y2);
    return { ...e, x2, y2, cut: 'to' };
  }
  // Of a shot whose projectile is seen for itself, or whose rail is, this is only the flash.
  const w = weaponById(e.id);
  if (!to || w?.projectile || w?.pierce) return null;
  const [x, y] = sightEnd(world, team, e.x2, e.y2, e.x, e.y);
  return { ...e, x, y, cut: 'from' };
}

/**
 * Filter this tick's events for one viewer (§21.5): VOX/alerts/banners addressed to them; fx only when
 * visible, and only as much of them; fogged big sounds become coarse `muffled` events; kill feed for big kills and kills involving
 * the viewer's team; team chat only within the team. In the tick the match ends, every fx and sound (D-BR-27).
 *
 * A spectator (`reader`) sees and hears what the player `pid` does, except that chat and votes are their own, and
 * that "you have been eliminated" isn't said to them again when that player falls (§13.10).
 */
export function filterEvents(world: World, pid: number, team: number, events: SimEvent[], reader: number = pid): ViewEvent[] {
  const out: ViewEvent[] = [];
  const over = revealed(world);
  const to = reader === pid || world.players[pid].alive ? pid : NEUTRAL;
  for (const e of events) {
    // What happens to something hidden is its own side's secret.
    if ((e.t === 'fx' || e.t === 'sound') && e.own && !over && world.players[e.owner ?? NEUTRAL]?.team !== team) continue;
    switch (e.t) {
      case 'vox':
      case 'alert':
        if ((e.to === to && to >= 0) || (e.t === 'vox' && e.to === -1)) out.push(e);
        break;
      case 'banner':
        if (e.to === to || e.to === -1) out.push(e);
        break;
      case 'sound':
        if (over || subVisible(world, team, e.x, e.y)) out.push(e);
        else if (e.big) {
          const g = MUFFLE_GRID_TILES * SUB_PER_TILE;
          out.push({ t: 'muffled', id: e.id, x: Math.round(e.x / g) * g, y: Math.round(e.y / g) * g, big: true });
        }
        break;
      case 'fx': {
        const fx = over || GLOBAL_FX.has(e.id) ? e : shownFx(world, team, e);
        if (fx) out.push(fx);
        break;
      }
      case 'kill': {
        const involved = (o: number) => o >= 0 && world.players[o] !== undefined && world.players[o].team === team;
        if (e.big || involved(e.killer) || involved(e.victim)) out.push(e);
        break;
      }
      case 'medal':
        if (e.open || world.players[e.player]?.team === team) out.push(e);
        break;
      case 'eliminated':
      case 'presence':
      case 'vote':
        out.push(e);
        break;
      case 'chat': {
        const from = world.players[e.from];
        const by = world.players[reader];
        if (!from || !by) break;
        if (e.team && from.team !== by.team) break;
        // Anti-ghosting (§13.10): those who may watch other teams can't chat to the living. In FFA that's everyone who is
        // out; a team mate who is out still talks to everybody as long as someone on the team plays.
        if (by.alive && !world.players.some((q) => q.alive && q.team === from.team)) break;
        out.push(e);
        break;
      }
      case 'ping':
        if (world.players[e.from]?.team === team) out.push(e);
        break;
    }
  }
  return out;
}

function tabForUnit(d: UnitDef): SidebarTab {
  switch (d.producedAt) {
    case 'barracks':
      return 'INF';
    case 'war_factory':
      return 'VEH';
    case 'airpad':
      return 'AIR';
    case 'guardian_bay':
      return 'DEF';
    default:
      return 'CMD'; // Core-built drones (D-CLIENT-3)
  }
}

const TAB_BY_CATEGORY: Record<string, SidebarTab> = { command: 'CMD', industry: 'IND', power: 'PWR', defense: 'DEF', special: 'SPC' };

function buildables(world: World, p: Player): BuildableView[] {
  const out: BuildableView[] = [];
  // Count own structures and plans per def once.
  const built = new Map<string, number>();
  const plans = new Map<string, number>();
  let drones = 0;
  for (const s of world.structures.values()) {
    if (s.owner !== p.id) continue;
    const m = s.state === 'plan' ? plans : built;
    m.set(s.def, (m.get(s.def) ?? 0) + 1);
  }
  for (const u of world.units.values()) if (u.owner === p.id && unitRole(u.def) === 'constructor_drone') drones++;
  const roster = rosterFor(p.faction as FactionId);
  /** Letters taken, tab by tab: a captured factory's units (§11.3) only get what is left. */
  const keys = new Set<string>();
  for (const id of [...roster, ...foreignUnits(world, p)]) {
    const d = unitDef(id);
    const price = costFor(world, p, 'unit', d);
    const cat = queueCategoryFor(id);
    const q = p.queues[cat];
    let queued = 0;
    let progress = 0;
    for (const it of q.items) {
      if (it.def !== id) continue;
      if (queued === 0 && it.total > 0) progress = Math.floor((it.progress * 1000) / it.total);
      queued++;
    }
    let reason = missingRequirement(world, p, d, 'unit');
    if (!reason && d.flags?.includes('harvester') && p.harvesters + queued >= ECON.harvesterCap) reason = 'Limit reached';
    if (!reason && unitRole(id) === 'constructor_drone' && drones + queued >= (CORE_TIERS[p.coreTier]?.droneCap ?? 4)) reason = 'Limit reached';
    const tab = tabForUnit(d);
    const key = d.hotkey && !keys.has(tab + d.hotkey) ? d.hotkey : '';
    if (key) keys.add(tab + key);
    out.push({ id, kind: 'unit', tab, cat, cost: fromMilli(price), enabled: !reason, reason, afford: canAfford(p, price), hotkey: key, queued, progress });
  }
  for (const id of structuresFor(p.faction as FactionId)) {
    const d = structureDef(id);
    const price = costFor(world, p, 'structure', d);
    let reason = missingRequirement(world, p, d, 'structure');
    const have = (built.get(id) ?? 0) + (plans.get(id) ?? 0);
    if (!reason && d.unique && have > 0) reason = 'Already built';
    if (!reason && d.maxCount !== undefined && have >= d.maxCount) reason = 'Limit reached';
    out.push({ id, kind: 'structure', tab: d.tab ?? TAB_BY_CATEGORY[d.category] ?? 'SPC', cat: null, cost: fromMilli(price), enabled: !reason, reason, afford: canAfford(p, price), hotkey: d.hotkey ?? '', queued: plans.get(id) ?? 0, progress: 0 });
  }
  return out;
}

function queues(world: World, p: Player): QueueView[] {
  const out: QueueView[] = [];
  for (const cat of QUEUE_CATEGORIES) {
    const q = p.queues[cat];
    const items: QueueItemView[] = [];
    for (const it of q.items) {
      const last = items[items.length - 1];
      if (last && last.def === it.def) last.count++;
      else items.push({ def: it.def, count: 1, progress: it.total > 0 ? Math.floor((it.progress * 1000) / it.total) : 0 });
    }
    const producers: number[] = [];
    for (const s of world.structures.values()) {
      if (s.owner !== p.id || s.state !== 'active') continue;
      if (structureDef(s.def).produces?.includes(cat)) producers.push(s.id);
    }
    out.push({ cat, paused: !!q.paused, items, producers, primary: p.primary[cat], maintain: q.maintain ? { ...q.maintain } : null });
  }
  return out;
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function remaining(readyTick: number | undefined, tick: number): number {
  return readyTick !== undefined && readyTick > tick ? readyTick - tick : 0;
}

/** Is the player's Locator countdown holding right now? */
function locatorStalled(world: World, p: Player): boolean {
  if (p.locatorNextTick < 0) return false;
  const loc = locatorOf(world, p.id);
  return !!loc && locatorPaused(world, p, loc);
}

function privateState(world: World, p: Player, state: ViewerState, power: PowerView, reader: number): PrivateState {
  const tick = world.tick;

  // Build Area bitsets: only when changed.
  let buildable: Uint8Array | null = null;
  let severed: Uint8Array | null = null;
  if (state.buildableVersion === 0 || state.resync || !sameBytes(p.buildable, state.buildable) || !sameBytes(p.severed, state.severed)) {
    state.buildable = p.buildable ? p.buildable.slice() : null;
    state.severed = p.severed ? p.severed.slice() : null;
    state.buildableVersion++;
    buildable = state.buildable ? state.buildable.slice() : null;
    severed = state.severed ? state.severed.slice() : null;
  }

  // Rates over RATE_WINDOW_TICKS (ring of samples, one per build).
  const M = MATERIALS.length;
  const head = state.rateHead;
  state.rateTick[head] = tick;
  state.rateCash[head] = p.stats.cashEarned;
  for (let m = 0; m < M; m++) state.rateMat[head * M + m] = p.materials[MATERIALS[m]];
  state.rateHead = (head + 1) % RATE_RING;
  state.rateCount = Math.min(RATE_RING, state.rateCount + 1);
  let oldest = head;
  for (let k = 1; k < state.rateCount; k++) {
    const idx = (head - k + RATE_RING) % RATE_RING;
    if (tick - state.rateTick[idx] > RATE_WINDOW_TICKS) break;
    oldest = idx;
  }
  const dt = tick - state.rateTick[oldest];
  const cashRate = dt > 0 ? Math.round(((p.stats.cashEarned - state.rateCash[oldest]) * 20) / dt) : 0;
  const materials = {} as Record<MaterialId, number>;
  const materialRates = {} as Record<MaterialId, number>;
  for (let m = 0; m < M; m++) {
    const id = MATERIALS[m];
    materials[id] = p.materials[id];
    materialRates[id] = dt > 0 ? Math.round(((p.materials[id] - state.rateMat[oldest * M + m]) * 20) / dt) : 0;
  }

  const cmdr = p.commanderId ? world.units.get(p.commanderId) : undefined;
  const sig = factionDef(p.faction).commander.signature;
  const signature = sig.id;
  const primary = {} as Record<QueueCategory, number>;
  for (const c of QUEUE_CATEGORIES) primary[c] = p.primary[c];

  return {
    pid: p.id,
    alive: p.alive,
    placement: p.placement,
    cash: p.cash,
    cashRate,
    materials,
    materialRates,
    storageCap: p.storageCap,
    waterCap: p.waterCap,
    trade: tradePrices(world, p),
    autoBuy: p.autoBuy,
    power,
    supply: { used: p.supplyUsed, cap: p.supplyCap },
    harvesters: p.harvesters,
    coreTier: p.coreTier,
    coreId: p.coreId,
    coreUpgrade: p.coreUpgrade ? { toTier: p.coreUpgrade.toTier, progress: p.coreUpgrade.total > 0 ? Math.floor((p.coreUpgrade.progress * 1000) / p.coreUpgrade.total) : 0 } : null,
    commanderId: p.commanderId,
    commanderRespawnTick: p.commanderRespawnTick,
    commanderDeaths: p.commanderDeaths,
    abilities: {
      boost: cmdr ? remaining(cmdr.boostReadyTick, tick) : 0,
      flare: cmdr ? remaining(cmdr.abilityReady.flare, tick) : 0,
      signature: cmdr ? remaining(cmdr.abilityReady[signature], tick) : 0,
      payload: cmdr ? remaining(cmdr.abilityReady.payload, tick) : 0,
    },
    abilityReady: coolingDown(world, p.id),
    charge: charged(world, p.id),
    signature,
    cmdr: { assist: p.cmdr.assist, priority: p.cmdr.priority, mineTile: p.cmdr.mineTile },
    queues: queues(world, p),
    buildables: buildables(world, p),
    buildableVersion: state.buildableVersion,
    buildable,
    severed,
    upgrades: [...p.upgrades],
    rebuildGhosts: p.rebuildGhosts.map((g) => ({ def: g.def, tx: g.tx, ty: g.ty, rot: g.rot, untilTick: g.untilTick })),
    controlGroups: p.controlGroups.map((g) => g.slice()),
    primary,
    relics: p.relics.slice(),
    contraband: p.contraband.slice(),
    pings: p.pings.map((g) => ({ target: g.target, x: g.x, y: g.y, r: g.r, tick: g.tick, army: g.army, kind: g.kind })),
    locatorNextTick: p.locatorNextTick,
    locatorPaused: locatorStalled(world, p),
    sweepReadyTick: p.abilityReady.sweep ?? 0,
    smoke: world.smokeMarkers.map((m) => ({ x: m.x, y: m.y, untilTick: m.untilTick })),
    surge: surgeView(world),
    vote: voteView(world, reader),
    veils: shownVeils(world, p.team),
    beams: shownBeams(world, state.scratch),
    clouds: shownClouds(world, state.scratch),
    shields: shownShields(world, p.team, state.scratch, revealed(world)),
    outposts: outposts(world, p.id),
    superweapon: p.superweapon ? { id: p.superweapon.id, readyTick: p.superweapon.readyTick, charge: p.superweapon.charge } : null,
    relaunch: p.relaunch ? { stage: p.relaunch.stage, untilTick: p.relaunch.untilTick, ticks: relaunchStageTicks(p.relaunch.stage, p.relaunch.emergency), tx: p.relaunch.tx, ty: p.relaunch.ty } : null,
    relaunchReadyTick: p.relaunchReadyTick,
    relaunchFree: p.faction === 'starfall' && !p.fx.relaunched,
    exile: p.exile ? { untilTick: p.exile.untilTick, channel: exileChannelProgress(world, p) } : null,
    exileUsed: p.exileUsed,
    salvage: cmdr ? salvageProgress(world, cmdr) : null,
    channel: cmdr ? channelProgress(world, cmdr, sig) : null,
    chronoUntil: p.fx.chronoUntil ?? 0,
    naniteUntil: p.fx.nanite?.until ?? 0,
    stats: { kills: p.stats.kills, unitsLost: p.stats.unitsLost, structuresKilled: p.stats.structuresKilled, structuresLost: p.stats.structuresLost, cashEarned: p.stats.cashEarned },
    drop: dropView(world, p),
    summary: world.phase === 'ended' ? summaryOf(world) : null,
    spectate: null,
  };
}

/** What of the units' and buildings' own abilities isn't ready yet; the commander's are in `abilities`. */
function coolingDown(world: World, pid: number): PrivateState['abilityReady'] {
  const out: PrivateState['abilityReady'] = {};
  for (const u of world.units.values()) {
    if (u.owner !== pid) continue;
    for (const a of unitDef(u.def).abilities) if (u.abilityReady[a.id] > world.tick) (out[u.id] ??= {})[a.id] = u.abilityReady[a.id];
  }
  for (const s of world.structures.values()) {
    const a = s.owner === pid ? structureDef(s.def).ability : undefined;
    if (a && s.fx.abilityReady > world.tick) out[s.id] = { [a.id]: s.fx.abilityReady };
  }
  return out;
}

function charged(world: World, pid: number): PrivateState['charge'] {
  const out: PrivateState['charge'] = {};
  for (const s of world.structures.values()) {
    if (s.owner !== pid) continue;
    const d = structureDef(s.def);
    if (d.ability && d.batteryPU) out[s.id] = Math.floor(s.batteryStored / (100 * MILLI)) * 100;
  }
  return out;
}

function surgeView(world: World): PrivateState['surge'] {
  const g = world.surge;
  const s = g && world.structures.get(g.site);
  return s ? { tx: s.tx, ty: s.ty, w: s.w, h: s.h, from: g.from, until: g.until } : null;
}

/** The vote as `reader` sees it, on the clock of a match that runs `behind` ticks behind this one. */
export function voteView(world: World, reader: number, behind = 0): VoteView | null {
  const v = world.phase === 'ended' ? null : world.vote;
  if (!v) return null;
  const votes = voteTally(v);
  return { until: v.until - behind, zones: v.spots.map((s, i) => ({ x: s.x, y: s.y, votes: votes[i] })), mine: v.by[reader] ?? -1 };
}

function outposts(world: World, pid: number): OutpostView[] {
  const out: OutpostView[] = [];
  for (const g of allGrids(world).values()) {
    if (g.main || g.owner !== pid) continue;
    const milli: Partial<Record<CargoId, number>> = {};
    const add = (m: CargoId, v: number) => (milli[m] = (milli[m] ?? 0) + v);
    for (const s of g.members) {
      for (const m in s.buffer) add(m as MaterialId, s.buffer[m as MaterialId] ?? 0);
      if (s.fx.goldBuf) add('gold', s.fx.goldBuf);
    }
    const items: OutpostView['items'] = {};
    for (const m in milli) if (milli[m as CargoId]! >= MILLI) items[m as CargoId] = Math.floor(milli[m as CargoId]! / MILLI);
    if (Object.keys(items).length) out.push({ gridId: g.id, items });
  }
  return out;
}

/**
 * The standing beams of Energy Barriers, cut down to the tiles the viewer sees (`fog`: FOG_* per tile). A stretch covers
 * whole tiles; on an emitter's tile it starts in the middle. So a beam in view is shown even when its emitters
 * aren't, and it never tells how far it goes on in the fog, nor for how long it has been standing.
 */
function shownBeams(world: World, fog: Uint8Array): BeamView[] {
  const out: BeamView[] = [];
  for (const b of beams(world)) {
    const since = world.tick - b.since < BEAM_FRESH_TICKS ? b.since : 0;
    const from = beamTileAt(world, b.x0, b.y0);
    const step = b.south ? world.map.width : 1;
    const first = Math.floor((b.south ? b.y0 : b.x0) / SUB_PER_TILE);
    const last = b.tiles.length + 1;
    for (let i = 0; i <= last; i++) {
      if (fog[from + i * step] !== FOG_VISIBLE) continue;
      let j = i;
      while (j < last && fog[from + (j + 1) * step] === FOG_VISIBLE) j++;
      const start = i === 0 ? null : (first + i) * SUB_PER_TILE;
      const end = j === last ? null : (first + j + 1) * SUB_PER_TILE;
      if (b.south) out.push({ owner: b.owner, x0: b.x0, y0: start ?? b.y0, x1: b.x1, y1: end ?? b.y1, since });
      else out.push({ owner: b.owner, x0: start ?? b.x0, y0: b.y0, x1: end ?? b.x1, y1: b.y1, since });
      i = j;
    }
  }
  return out;
}

/** Does the viewer see a tile of a disc of radius `r` tiles round the tile (x, y) (sub-units) lies on? */
function discSeen(world: World, fog: Uint8Array, cx: number, cy: number, r: number): boolean {
  const W = world.map.width;
  const tx = Math.floor(cx / SUB_PER_TILE);
  const ty = Math.floor(cy / SUB_PER_TILE);
  for (let y = Math.max(0, ty - r); y <= Math.min(world.map.height - 1, ty + r); y++) {
    for (let x = Math.max(0, tx - r); x <= Math.min(W - 1, tx + r); x++) {
      if (fog[y * W + x] === FOG_VISIBLE && inDisc(x - tx, y - ty, r)) return true;
    }
  }
  return false;
}

/** The smoke clouds the viewer sees at least one tile of. */
function shownClouds(world: World, fog: Uint8Array): PrivateState['clouds'] {
  const out: PrivateState['clouds'] = [];
  for (const c of world.losSmoke ?? []) if (discSeen(world, fog, c.x, c.y, c.r)) out.push({ x: c.x, y: c.y, r: c.r, until: c.untilTick });
  return out;
}

/** A bubble glows out of the fog as soon as a tile under it is in view, unless what makes it is hidden (D-NET-36). */
function shownShields(world: World, team: number, fog: Uint8Array, over: boolean): ShieldView[] {
  const out: ShieldView[] = [];
  for (const b of bubbles(world)) {
    const e = b.e;
    if (!bubbleUp(world, e)) continue;
    const hidden = e.kind === 'unit' ? isStealthed(world, e) : structureHidden(world, e);
    if (!over && b.team !== team && (hidden || !discSeen(world, fog, e.x, e.y, b.r))) continue;
    out.push({ id: e.id, owner: e.owner, x: e.x, y: e.y, r: b.r, left: bubbleLeft(b) });
  }
  return out;
}

/** The drop-phase pins and the landing spot (§4.1, §4.3). Others' picks only as Drop Intel allows (§14.2). */
function dropView(world: World, p: Player): DropView | null {
  if (world.phase !== 'drop' && world.phase !== 'landing') return null;
  const pins: DropView['pins'] = [];
  if (world.phase === 'drop') {
    const intel = world.settings.dropIntel;
    const flares: DropView['pins'] = [];
    for (const q of world.players) {
      if (q.id === p.id || !q.alive || !q.dropPick) continue;
      const pin = { player: q.id, x: q.dropPick.x, y: q.dropPick.y, locked: q.dropPick.lockTick >= 0 };
      if (q.team === p.team || intel === 'full') pins.push(pin);
      else if (intel === 'flares') flares.push({ ...pin, player: -1 });
    }
    flares.sort((a, b) => a.y - b.y || a.x - b.x || Number(a.locked) - Number(b.locked));
    pins.push(...flares);
  }
  const at = p.dropLand;
  const land =
    world.phase === 'landing' && at
      ? { tx: at.tx, ty: at.ty, rerouted: p.dropRerouted, startTick: world.timers.landingStart ?? world.tick, impactTick: at.impactTick }
      : null;
  return {
    endTick: (world.phase === 'drop' ? world.timers.dropEnd : world.timers.landing) ?? world.tick,
    pick: p.dropPick ? { x: p.dropPick.x, y: p.dropPick.y } : null,
    locked: !!p.dropPick && p.dropPick.lockTick >= 0,
    pins,
    land,
  };
}

/** The post-match summary, built once when the match ends and shared by every viewer's snapshots. */
function summaryOf(world: World): MatchSummary {
  const cached = world.cache.summary as MatchSummary | undefined;
  if (cached && cached.endTick === world.endedTick) return cached;
  const s = matchSummary(world);
  world.cache.summary = s;
  return s;
}
