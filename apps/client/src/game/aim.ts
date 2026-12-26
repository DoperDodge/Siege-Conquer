// Aim mode (§13.3 relics, §9.2 Sweep, §13.8 Core Relaunch, §15 abilities and contraband, §7.2 Flare): the reticle you
// place before a power goes out.
// Pure rules shared by the controller (validity, what to send), the renderer (the reticle) and the HUD (the aim
// strip): what each power targets, whether it can be used right now, and whether a spot is a valid target for it.
//
// The client checks what it can see so a bad click keeps the relic and says why (the server re-checks everything
// and answers "Unable to relaunch." / keeps the relic when it disagrees, D-BR-14). What the client can't know is
// left to the server: enemy Cores it has never seen, structures built in the fog since it last looked.
import { COMMANDER_FLARE, CORE_SIZE, MILLI, NON_ORE_TERRAIN, Ore, PX_PER_TILE, RELAUNCH, RELIC_EFFECTS, SUB_PER_PX, TERRAIN, TICK_RATE, UPGRADES, factionDef, factionStructureId, hasStructureDef, hasUnitDef, relaunchDescending, relicDef, structureDef, structureRole, unitDef, type AbilityDef, type Cost, type FactionId } from '@fallpoint/shared';
import { inClass } from '@fallpoint/shared/data/classes';
import { FOG_SHROUD, FOG_VISIBLE, SF, UF, previewPlacement, tileHeld, type MatchInfo, type PlacementPreview, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { withinReach } from '@fallpoint/shared/sim/abilities';
import { moveInfo } from '@fallpoint/shared/sim/nav/info';
import { rowAcross } from '@fallpoint/shared/sim/placerules';
import { abilityReady } from './abilities';
import { shortfall } from './actions';
import { dropMask } from './drop';
import { unitPickRadius } from './hittest';
import type { AbilitySlot } from './intents';
import type { InputMode, PlacementState } from './state';
import { lacking } from './trade';

export type AimKind = 'relic' | 'sweep' | 'relaunch' | 'contraband' | 'ability' | 'ship';
type Relation = 'own' | 'ally' | 'enemy' | 'neutral';

/** The power being aimed: a relic in a slot (and which relic, to notice the slot changing), Sweep, Relaunch, a piece of contraband, an ability of units or of your ship. */
export interface AimTarget {
  kind: AimKind;
  /** Relic slot (kind 'relic'). */
  slot: 0 | 1;
  /** Relic id (kind 'relic'), '' otherwise. */
  relic: string;
  /** What your ship throws (kind 'contraband') or does (kind 'ship': its signature, the Flare), or one of `units` (kind 'ability'). */
  ability?: AbilityDef;
  /** The selected units that can do it. */
  units?: readonly number[];
}

/** What the reticle shows this frame (recomputed by the controller, read by the renderer and the HUD). */
export interface AimPreview {
  /** A target point is known: the cursor is over the map, or a touch reticle has been placed. */
  has: boolean;
  /**
   * The target in world px: the cursor for point powers, the Core's centre (a tile corner) for a landing. What your ship does
   * comes down no further off than it reaches (then this isn't a whole number).
   */
  x: number;
  y: number;
  /** Footprint powers: the Core's top-left tile. */
  tx: number;
  ty: number;
  /** The power can be used now and the spot is valid. */
  ok: boolean;
  /** Why the power can't be used right now ('' = it can). */
  blocked: string;
  /** Why this spot isn't a valid target ('' = it is). */
  reason: string;
  /** The unit or building the ability takes: x and y are its middle then (0 = none). */
  target: number;
  /** What it works on there: the structures a Cloak Field would hide, whom a Grapple would catch, the target. */
  hits: number[];
  /** What it puts up there (Raise Rampart, a Sapper's rows), in the order it goes up: `ok` = this piece will stand. */
  pieces: PlacementPreview[];
  /** What all that will stand costs, in words. */
  bill: string;
}

export interface AimState extends AimTarget {
  /** Touch: where the reticle was put (world px, NaN = nowhere yet); null = it follows the cursor (mouse). */
  at: { x: number; y: number } | null;
  preview: AimPreview;
  /** client.now() of the last refused fire (the reticle and the aim strip flash), 0 = none. */
  denied: number;
  /** Core Relaunch: one is under way, so this picks its new landing spot (D-BR-16; kept up by the controller). */
  moving: boolean;
  /** The key that is held down to see it: it goes out when that comes up (D-CLIENT-56). */
  held: AbilitySlot | null;
  /** client.now() when aiming began. */
  since: number;
  /** What a held key interrupted: it goes on when the aim ends. */
  before: { mode: InputMode; placement: PlacementState | null } | null;
}

/** The slice of the GameClient the rules read (tests build it from plain objects). */
export interface AimWorld {
  readonly info: MatchInfo | null;
  readonly view: ViewSnapshot | null;
  readonly fog: Uint8Array | null;
  readonly me: number;
  relation(owner: number): Relation;
  now(): number;
  /** Where a unit shows at that time (world px). */
  interpolatedPos(id: number, now: number): { x: number; y: number } | null;
  /** Your ship. */
  commander(): UnitView | undefined;
}

/** A refused fire flashes the reticle and the aim strip this long (ms). */
export const DENIED_FLASH_MS = 450;

/** How far beside a target the pointer may be to mean it (CSS px): a finger is less exact than a mouse. */
export const AIM_SLOP_CSS = { mouse: 24, touch: 40 } as const;

/** The refused-fire flash is lit at `now` (it blinks every 75 ms for DENIED_FLASH_MS). */
export function deniedFlash(a: Pick<AimState, 'denied'>, now: number): boolean {
  if (!a.denied) return false;
  const t = now - a.denied;
  return t >= 0 && t < DENIED_FLASH_MS && (Math.floor(t / 75) & 1) === 0;
}

export function emptyPreview(): AimPreview {
  return { has: false, x: 0, y: 0, tx: 0, ty: 0, ok: false, blocked: '', reason: '', target: 0, hits: [], pieces: [], bill: '' };
}

export function aimState(t: AimTarget, at: { x: number; y: number } | null = null, since = 0): AimState {
  return { ...t, at, preview: emptyPreview(), denied: 0, moving: false, held: null, since, before: null };
}

// ------------------------------------------------------------------------------------------ shapes & words
/** Lands a Core (a 4×4 footprint on tile corners) instead of hitting a point. */
export function aimFootprint(t: Pick<AimTarget, 'kind' | 'relic'>): boolean {
  return t.kind === 'relaunch' || (t.kind === 'relic' && t.relic === 'emergency_thrusters');
}

/** Effect radius in tiles drawn around a point target (0 for footprints). The Gold Seeder's 16-tile vein ≈ r 2. */
export function aimRadius(t: Pick<AimTarget, 'kind' | 'relic' | 'ability'>): number {
  if (t.ability) return (t.ability.params.radius as number | undefined) ?? 0;
  if (t.kind === 'sweep') return UPGRADES.sweep.radius;
  if (t.kind !== 'relic') return 0;
  switch (t.relic) {
    case 'orbital_strike':
      return RELIC_EFFECTS.orbitalStrike.radius;
    case 'cloak_field':
      return RELIC_EFFECTS.cloakField.radius;
    case 'gold_seeder':
      return 2;
    default:
      return 0;
  }
}

/** The aim strip's title. `moving`: a Relaunch is under way and this picks its new landing spot. */
export function aimTitle(t: Pick<AimTarget, 'kind' | 'relic' | 'ability'>, moving = false): string {
  if (t.ability) return (t.ability.name ?? t.ability.id).toUpperCase();
  if (t.kind === 'sweep') return 'SWEEP';
  if (t.kind === 'relaunch') return moving ? 'MOVE THE LANDING' : 'CORE RELAUNCH';
  return (relicDef(t.relic)?.name ?? t.relic).toUpperCase();
}

const NOUNS: Record<string, string> = { ground_vehicles: 'VEHICLE', ground_units: 'GROUND UNIT' };

/** What an ability is for: 'ENEMY VEHICLE', 'ENEMY REFINERY, EXCHANGE OR CORE'. */
function quarry(a: AbilityDef): string {
  const nouns = (a.on ?? []).map((cls) => {
    const id = cls.replace(/^(role|id):/, '');
    return NOUNS[cls] ?? (hasStructureDef(id) ? structureDef(id) : unitDef(id)).name.toUpperCase();
  });
  const last = nouns.pop() ?? 'TARGET';
  return `${a.hostile ? 'ENEMY ' : ''}${nouns.length ? `${nouns.join(', ')} OR ` : ''}${last}`;
}

/** What to pick, under the title. */
export function aimHint(t: Pick<AimTarget, 'kind' | 'relic' | 'ability'>): string {
  if (t.ability) {
    if (!t.ability.on) return `PICK A SPOT${t.kind === 'contraband' ? ' NEAR YOUR SHIP' : ''}`;
    return t.ability.targeting === 'point' ? `PICK ${quarry(t.ability)}S` : `PICK AN ${quarry(t.ability)}`;
  }
  if (t.kind === 'sweep') return 'PICK AN EXPLORED SPOT TO REVEAL';
  if (aimFootprint(t)) return `PICK EXPLORED GROUND ${RELAUNCH.minDistFromEnemyCore}+ TILES FROM ENEMY CORES`;
  switch (t.relic) {
    case 'orbital_strike':
      return 'PICK A SPOT YOU CAN SEE';
    case 'cloak_field':
      return 'PICK A SPOT NEAR YOUR STRUCTURES';
    case 'gold_seeder':
      return 'PICK OPEN, EXPLORED GROUND';
    default:
      return 'PICK A TARGET';
  }
}

/** '0:42' / '10:00' for a number of seconds (rounded up). */
export function clock(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Tone of the aim strip's status line. */
export type AimTone = 'bad' | 'good' | 'text';

/** What the aim strip needs to know of the player: the Relaunch under way, and whether the next one is free. */
export interface AimPlayer {
  readonly tick: number;
  readonly you: Pick<ViewSnapshot['you'], 'relaunch' | 'relaunchFree'>;
}

/** Seconds until the Relaunch under way lands (what is left of its prep, plus the flight), or −1 with none. */
export function relaunchLandsIn(v: AimPlayer): number {
  const r = v.you.relaunch;
  if (!r) return -1;
  const left = Math.max(0, r.untilTick - v.tick) / TICK_RATE;
  return Math.ceil(r.stage === 'prep' ? left + RELAUNCH.flightSec : left);
}

/**
 * The aim strip's status line: why the power can't go (red), what it does at the spot under the reticle (green), or
 * what to pick while nothing is under it.
 */
export function aimStatus(a: AimState, v: AimPlayer | null = null): { text: string; tone: AimTone } {
  const p = a.preview;
  if (p.blocked) return { text: p.blocked, tone: 'bad' };
  if (!p.has) return { text: aimHint(a), tone: 'text' };
  if (p.reason) return { text: p.reason, tone: 'bad' };
  return { text: aimEffect(a, v), tone: 'good' };
}

/** What an ability does in a few words (data/types.ts `brief`). */
export function abilityBrief(a: AbilityDef): string {
  return (a.brief ?? a.desc ?? '').replace(/\{(\w+)\}/g, (_, k: string) => a.params[k].toLocaleString('en-US')).toUpperCase();
}

/** Field works (§9.1): which building an ability puts up, how many of it, and what one costs you. */
export interface Works {
  def: string;
  count: number;
  price: Cost;
}

/** What an ability puts up, or null. */
export function worksOf(w: Pick<AimWorld, 'info' | 'view' | 'me'>, a: AbilityDef): Works | null {
  const { structure, count } = a.params as { structure?: string; count: number };
  if (!structure || !w.info) return null;
  const def = factionStructureId(w.info.players[w.me].faction as FactionId, structure);
  return { def, count, price: w.view?.you.buildables.find((b) => b.id === def)?.cost ?? structureDef(def).cost };
}

/** '5 COPPER WALLS', '3 OF 5 COPPER WALLS', 'LANDMINE'. */
export function worksName(def: string, count: number, n = count): string {
  const name = structureDef(def).name.toUpperCase();
  return count === 1 ? name : `${n}${n < count ? ` OF ${count}` : ''} ${name}S`;
}

export const timesCost = (c: Cost, n: number): Cost => ({ cash: (c.cash ?? 0) * n, materials: Object.fromEntries(Object.entries(c.materials ?? {}).map(([k, v]) => [k, v * n])) });

/** What the aimed power does at a valid spot. */
export function aimEffect(a: Pick<AimState, 'kind' | 'relic' | 'ability' | 'preview'>, v: AimPlayer | null = null): string {
  const { pieces, bill } = a.preview;
  if (pieces.length) return `${worksName(pieces[0].def, pieces.length, pieces.filter((q) => q.ok).length)}: ${bill}`;
  if (a.ability) return abilityBrief(a.ability);
  if (a.kind === 'sweep') return `REVEALS RADIUS ${UPGRADES.sweep.radius} FOR ${UPGRADES.sweep.durationSec}S`;
  const flight = RELAUNCH.flightSec;
  if (a.kind === 'relaunch') {
    const landsIn = v ? relaunchLandsIn(v) : -1;
    if (landsIn >= 0) return `LANDS HERE IN ${clock(landsIn)}`;
    const cost = v?.you.relaunchFree ? 'FREE' : `$${RELAUNCH.cost.cash} + ${RELAUNCH.cost.materials.steel} STEEL`;
    return `LANDS IN ${RELAUNCH.prepSec + flight}S, ${cost}`;
  }
  switch (a.relic) {
    case 'orbital_strike':
      return `${RELIC_EFFECTS.orbitalStrike.damage} DAMAGE IN RADIUS ${RELIC_EFFECTS.orbitalStrike.radius}`;
    case 'cloak_field': {
      const n = a.preview.hits.length;
      return `HIDES ${n} STRUCTURE${n === 1 ? '' : 'S'} FOR ${RELIC_EFFECTS.cloakField.sec}S`;
    }
    case 'gold_seeder':
      return `SEEDS A ${RELIC_EFFECTS.goldSeeder.tiles}-TILE GOLD VEIN`;
    case 'emergency_thrusters':
      return `LANDS IN ${RELIC_EFFECTS.emergencyThrusters.prepSec + flight}S, FREE`;
    default:
      return 'READY';
  }
}

// ------------------------------------------------------------------------------------------ availability
const readyIn = (ticks: number) => (ticks > 0 ? `READY IN ${clock(ticks / TICK_RATE)}` : '');

/** A working Comms Array of yours (Sweep needs one, §9.2): built, switched on and with some power. */
export function hasWorkingComms(v: ViewSnapshot, me: number): boolean {
  for (const s of v.structures) {
    if (s.owner !== me || s.state !== 'active' || s.hp <= 0 || structureRole(s.def) !== 'comms_array') continue;
    if (s.flags & SF.OFF) continue;
    if (s.satisfaction === 0) continue;
    return true;
  }
  return false;
}

/** Why Sweep can't be used at all right now, whatever its cooldown (eliminated, not researched, no working Comms Array). */
export function sweepUnavailable(v: ViewSnapshot, me: number): string {
  const you = v.you;
  if (!you.alive) return 'ELIMINATED';
  if (!you.upgrades.includes('sweep')) return 'RESEARCH SWEEP AT A COMMS ARRAY';
  if (!hasWorkingComms(v, me)) return 'NEEDS A POWERED COMMS ARRAY';
  return '';
}

/** Why Sweep can't be used now, or '' (§9.2: researched, a working Comms Array, off cooldown). */
export function sweepBlocked(v: ViewSnapshot, me: number): string {
  const you = v.you;
  const hard = sweepUnavailable(v, me);
  if (hard) return hard;
  return readyIn(you.sweepReadyTick - v.tick);
}

/** The Iron Caravan never relaunches: it drives instead (§13.8). */
export function drivesInstead(v: ViewSnapshot, info: MatchInfo | null): boolean {
  return info?.players.find((p) => p.id === v.you.pid)?.faction === 'iron_caravan';
}

/**
 * Why you can't start a Relaunch at all right now, whatever the clock, cooldown and cost: no Core (eliminated, in
 * Exile, or not built), not Weapons Free yet, a Relaunch already under way, or the Caravan. '' otherwise.
 */
export function relaunchUnavailable(v: ViewSnapshot, info: MatchInfo | null): string {
  const you = v.you;
  if (!you.alive || you.exile) return 'NO CORE';
  if (v.phase !== 'live') return 'WEAPONS FREE FIRST';
  if (you.relaunch) return 'ALREADY RELAUNCHING'; // before the Core: it is packed while it flies
  const core = you.coreId ? v.structures.find((s) => s.id === you.coreId) : undefined;
  if (!core || core.state !== 'active' || core.hp <= 0) return 'NO CORE';
  if (drivesInstead(v, info)) return 'THE CARAVAN DRIVES INSTEAD';
  return '';
}

/**
 * Why a Core Relaunch can't start now, or '' (mirrors the sim's relaunchBlocked, §13.8). While one is under way the
 * same command moves its landing spot instead, for free, until the pod starts down (D-BR-16). Emergency Thrusters
 * skip the clock, the cooldown and the cost, but can't start a second one.
 */
export function relaunchBlockedView(v: ViewSnapshot, info: MatchInfo | null, emergency = false): string {
  const you = v.you;
  if (you.relaunch && !emergency && v.phase === 'live') return relaunchDescending(you.relaunch, v.tick) ? 'ALREADY COMING DOWN' : '';
  const hard = relaunchUnavailable(v, info);
  if (hard || emergency) return hard;
  if (v.matchSec < RELAUNCH.availableSec) return `AVAILABLE FROM ${clock(RELAUNCH.availableSec)}`;
  if (v.tick < you.relaunchReadyTick) return `COOLING DOWN ${clock((you.relaunchReadyTick - v.tick) / TICK_RATE)}`;
  if (!you.relaunchFree) {
    if (you.cash < RELAUNCH.cost.cash * 1000) return 'INSUFFICIENT FUNDS';
    if ((you.materials.steel ?? 0) < RELAUNCH.cost.materials.steel * 1000) return 'INSUFFICIENT MATERIALS';
  }
  return '';
}

/** Why nobody of yours can do this right now, however long ago they last did, or ''. */
export function abilityBlocked(v: ViewSnapshot, a: Pick<AbilityDef, 'hostile'>): string {
  if (!v.you.alive) return 'ELIMINATED';
  return a.hostile && v.phase !== 'live' ? 'WEAPONS FREE FIRST' : '';
}

/** The same for your ship. */
export function shipBlocked(v: ViewSnapshot, a: Pick<AbilityDef, 'hostile'>): string {
  return v.you.alive && v.you.commanderRespawnTick >= 0 ? 'YOUR SHIP IS DOWN' : abilityBlocked(v, a);
}

/** That player's signature (Q), which comes with the faction. */
export function signatureOf(info: Pick<MatchInfo, 'players'> | null, pid: number): AbilityDef | null {
  const p = info?.players[pid];
  return p ? factionDef(p.faction as FactionId).commander.signature : null;
}

/** Why a press on Q does nothing now, or '': its button shows for itself that it recharges or is at it already. */
export function signatureRefusal(w: AimWorld): string {
  const v = w.view;
  const a = signatureOf(w.info, w.me);
  if (!v || !a) return '';
  const blocked = shipBlocked(v, a);
  if (blocked || a.targeting !== 'near' || v.you.abilities.signature > 0 || v.you.channel) return blocked;
  return inReach(w, a) ? '' : 'NOTHING TO STEAL HERE';
}

/** What a press on Q would take right now, if your signature picks its target itself (Smash & Grab): 0 = nothing. */
export function signatureMark(w: AimWorld): number {
  const v = w.view;
  const a = signatureOf(w.info, w.me);
  if (!v || a?.targeting !== 'near' || shipBlocked(v, a) || v.you.abilities.signature > 0 || v.you.channel) return 0;
  return inReach(w, a);
}

/** Why the aimed power can't be used right now, or ''. A relic that left its slot ends the aim (controller). */
export function aimBlocked(w: AimWorld, t: AimTarget): string {
  const v = w.view;
  if (!v) return 'NOT IN A MATCH';
  if (t.kind === 'sweep') return sweepBlocked(v, w.me);
  if (t.kind === 'relaunch') return relaunchBlockedView(v, w.info);
  if (t.kind === 'contraband') return shipBlocked(v, t.ability!);
  if (t.kind === 'ship') return shipBlocked(v, t.ability!) || readyIn(v.you.abilities[t.ability === COMMANDER_FLARE ? 'flare' : 'signature']);
  if (!v.you.alive) return 'ELIMINATED';
  if (t.ability) return abilityBlocked(v, t.ability) || readyIn(abilityReady(v, t.ability, t.units ?? []).wait);
  if (t.relic === 'emergency_thrusters') return relaunchBlockedView(v, w.info, true);
  return '';
}

// ------------------------------------------------------------------------------------------ spots
const fogAt = (w: AimWorld, i: number): number => (w.fog ? w.fog[i] : FOG_VISIBLE);

/** A known structure (seen now, or remembered in the fog) stands on tile (tx, ty); plans and packed wagons don't. */
function structureOn(v: ViewSnapshot, tx: number, ty: number): boolean {
  for (const s of v.structures) {
    if (s.state === 'plan' || s.state === 'packed') continue;
    if (tx >= s.tx && tx < s.tx + s.w && ty >= s.ty && ty < s.ty + s.h) return true;
  }
  for (const g of v.ghosts) {
    if (g.state === 'plan' || g.state === 'packed') continue;
    if (tx >= g.tx && tx < g.tx + g.w && ty >= g.ty && ty < g.ty + g.h) return true;
  }
  return false;
}

/**
 * Why a Core can't land with its top-left on (tx, ty), or '' (§13.8 / D-CLIENT-29): ground a drop could land on
 * (§4.2: terrain, edge margin, neutral sites), every tile explored, no known structure in the way, and the Core's
 * centre at least 30 tiles from every enemy Core you know of.
 */
export function landingReason(w: AimWorld, tx: number, ty: number): string {
  const info = w.info;
  const v = w.view;
  if (!info || !v) return 'NOT IN A MATCH';
  const W = info.mapW;
  const H = info.mapH;
  if (tx < 0 || ty < 0 || tx + CORE_SIZE > W || ty + CORE_SIZE > H) return 'OFF THE MAP';
  for (let y = ty; y < ty + CORE_SIZE; y++) for (let x = tx; x < tx + CORE_SIZE; x++) if (fogAt(w, y * W + x) === FOG_SHROUD) return 'UNEXPLORED';
  const mask = dropMask(info);
  if (mask) {
    if (mask[ty * W + tx] !== 1) return "CAN'T LAND HERE";
  } else {
    for (let y = ty; y < ty + CORE_SIZE; y++) for (let x = tx; x < tx + CORE_SIZE; x++) if (!TERRAIN[info.terrain[y * W + x]]?.landable) return "CAN'T LAND HERE";
  }
  for (const s of v.structures) {
    if (s.state === 'plan' || s.state === 'packed') continue;
    if (s.tx < tx + CORE_SIZE && tx < s.tx + s.w && s.ty < ty + CORE_SIZE && ty < s.ty + s.h) return 'BLOCKED';
  }
  for (const g of v.ghosts) {
    if (g.state === 'plan' || g.state === 'packed') continue;
    if (g.tx < tx + CORE_SIZE && tx < g.tx + g.w && g.ty < ty + CORE_SIZE && ty < g.ty + g.h) return 'BLOCKED';
  }
  const cx = tx + CORE_SIZE / 2;
  const cy = ty + CORE_SIZE / 2;
  const min2 = RELAUNCH.minDistFromEnemyCore * RELAUNCH.minDistFromEnemyCore;
  for (const c of knownEnemyCores(w)) {
    const dx = c.x / PX_PER_TILE - cx;
    const dy = c.y / PX_PER_TILE - cy;
    if (dx * dx + dy * dy < min2) return 'TOO CLOSE TO AN ENEMY CORE';
  }
  return '';
}

/** Centres (world px) of the enemy Cores you can see or remember. */
export function knownEnemyCores(w: AimWorld, out: { x: number; y: number }[] = []): { x: number; y: number }[] {
  out.length = 0;
  const v = w.view;
  if (!v) return out;
  for (const s of v.structures) {
    if (structureRole(s.def) !== 'core' || s.owner < 0 || w.relation(s.owner) !== 'enemy' || s.state === 'packed') continue;
    out.push({ x: (s.tx + s.w / 2) * PX_PER_TILE, y: (s.ty + s.h / 2) * PX_PER_TILE });
  }
  for (const g of v.ghosts) {
    if (structureRole(g.def) !== 'core' || g.owner < 0 || w.relation(g.owner) !== 'enemy') continue;
    if (v.structures.some((s) => s.id === g.id)) continue;
    out.push({ x: (g.tx + g.w / 2) * PX_PER_TILE, y: (g.ty + g.h / 2) * PX_PER_TILE });
  }
  return out;
}

/** How far (tiles, Chebyshev) a landing pick snaps to the nearest valid spot. */
export const LANDING_SNAP = 2;

/**
 * The landing spot for a Core centred on tile corner (cx, cy): that spot if valid, else the valid one nearest to it
 * within LANDING_SNAP tiles (so a pick a tile too close to a cliff still lands), else the spot itself with its reason.
 */
export function landingSpot(w: AimWorld, cx: number, cy: number): { tx: number; ty: number; reason: string } {
  const tx0 = cx - CORE_SIZE / 2;
  const ty0 = cy - CORE_SIZE / 2;
  const reason = landingReason(w, tx0, ty0);
  if (!reason) return { tx: tx0, ty: ty0, reason };
  let best: { tx: number; ty: number } | null = null;
  let bestD = Infinity;
  for (let dy = -LANDING_SNAP; dy <= LANDING_SNAP; dy++) {
    for (let dx = -LANDING_SNAP; dx <= LANDING_SNAP; dx++) {
      const d = dx * dx + dy * dy;
      if (d === 0 || d >= bestD) continue;
      if (!landingReason(w, tx0 + dx, ty0 + dy)) {
        best = { tx: tx0 + dx, ty: ty0 + dy };
        bestD = d;
      }
    }
  }
  return best ? { tx: best.tx, ty: best.ty, reason: '' } : { tx: tx0, ty: ty0, reason };
}

/** Own structures (built or building) whose centre is within `r` tiles of a world point: what a Cloak Field hides. */
export function cloakHits(w: AimWorld, x: number, y: number, r: number, out: number[] = []): number[] {
  out.length = 0;
  const v = w.view;
  if (!v) return out;
  const R = r * PX_PER_TILE;
  for (const s of v.structures) {
    if (s.owner !== w.me || s.state === 'plan' || s.hp <= 0) continue;
    const dx = (s.tx + s.w / 2) * PX_PER_TILE - x;
    const dy = (s.ty + s.h / 2) * PX_PER_TILE - y;
    if (dx * dx + dy * dy <= R * R) out.push(s.id);
  }
  return out;
}

/** Is this unit or building something the ability is for? (The sim's abilitySuits, as far as the view tells.) */
function suits(w: AimWorld, a: AbilityDef, kind: 'unit' | 'structure', id: string, owner: number): boolean {
  if (a.hostile && w.relation(owner) !== 'enemy') return false;
  if (!(kind === 'unit' ? hasUnitDef(id) : hasStructureDef(id))) return false;
  const def = kind === 'unit' ? unitDef(id) : structureDef(id);
  return !a.on || a.on.some((cls) => inClass(kind, def, cls));
}

/** How far a point (world px) is from a building's edge, 0 inside. */
function edgeGap(s: { tx: number; ty: number; w: number; h: number }, x: number, y: number): number {
  const x0 = s.tx * PX_PER_TILE;
  const y0 = s.ty * PX_PER_TILE;
  return Math.hypot(Math.max(x0 - x, 0, x - x0 - s.w * PX_PER_TILE), Math.max(y0 - y, 0, y - y0 - s.h * PX_PER_TILE));
}

/** A unit or building near the reticle: its middle (world px), and how far it is from the ship (tiles, to its edge). */
interface Near {
  id: number;
  x: number;
  y: number;
  far: number;
  flags: number;
}

/**
 * The unit or building the ability is for that is nearest to a point (world px), if its edge is within `slop` of it.
 * Buildings may be ones you only remember (D-BEHAV-14).
 */
export function aimedAt(w: AimWorld, a: AbilityDef, x: number, y: number, slop: number): Near | null {
  const v = w.view!;
  const ship = w.commander();
  const sx = ship ? ship.x / SUB_PER_PX : NaN;
  const sy = ship ? ship.y / SUB_PER_PX : NaN;
  let best: Near | null = null;
  let bestGap = slop;
  let bestMid = Infinity;
  const look = (gap: number, mid: number): boolean => {
    if (gap > bestGap || (gap === bestGap && mid >= bestMid)) return false;
    bestGap = gap;
    bestMid = mid;
    return true;
  };
  if (a.targeting !== 'structure') {
    for (const u of v.units) {
      if (u.flags & UF.INSIDE || !suits(w, a, 'unit', u.def, u.owner)) continue;
      const p = w.interpolatedPos(u.id, w.now());
      if (!p) continue;
      const mid = Math.hypot(p.x - x, p.y - y);
      if (look(Math.max(0, mid - unitPickRadius(u.def)), mid)) {
        best = { id: u.id, x: p.x, y: p.y, far: Math.hypot(u.x / SUB_PER_PX - sx, u.y / SUB_PER_PX - sy) / PX_PER_TILE, flags: u.flags };
      }
    }
    return best;
  }
  for (const s of [...v.structures, ...v.ghosts]) {
    if (s.state !== 'active' || !suits(w, a, 'structure', s.def, s.owner)) continue;
    const cx = (s.tx + s.w / 2) * PX_PER_TILE;
    const cy = (s.ty + s.h / 2) * PX_PER_TILE;
    if (look(edgeGap(s, x, y), Math.hypot(cx - x, cy - y))) best = { id: s.id, x: cx, y: cy, far: edgeGap(s, sx, sy) / PX_PER_TILE, flags: 0 };
  }
  return best;
}

/** What an ability that picks its target itself (Smash & Grab) would take from where your ship is: the nearest, 0 = nothing. */
export function inReach(w: AimWorld, a: AbilityDef): number {
  const v = w.view;
  const ship = w.commander();
  if (!v || !ship) return 0;
  const x = ship.x / SUB_PER_PX;
  const y = ship.y / SUB_PER_PX;
  let best = 0;
  let bestD = a.range! * PX_PER_TILE;
  const look = (id: number, d: number) => {
    if (d > bestD || (best && d === bestD)) return;
    best = id;
    bestD = d;
  };
  for (const s of v.structures) if (s.state === 'active' && suits(w, a, 'structure', s.def, s.owner)) look(s.id, edgeGap(s, x, y));
  for (const u of v.units) if (!(u.flags & UF.INSIDE) && suits(w, a, 'unit', u.def, u.owner)) look(u.id, Math.hypot(u.x / SUB_PER_PX - x, u.y / SUB_PER_PX - y));
  return best;
}

/** Whom a Grapple would catch (sim/factions/plunder.ts): the nearest to the spot that aren't too big or dug in. */
function caught(w: AimWorld, a: AbilityDef, x: number, y: number, out: number[]): void {
  const R = aimRadius({ kind: 'ability', relic: '', ability: a }) * PX_PER_TILE;
  const near: { id: number; d: number }[] = [];
  for (const u of w.view!.units) {
    if (u.flags & (UF.INSIDE | UF.DEPLOYED | UF.DEPLOYING | UF.BURROWED) || !suits(w, a, 'unit', u.def, u.owner) || moveInfo(u.def).large) continue;
    const d = Math.hypot(u.x / SUB_PER_PX - x, u.y / SUB_PER_PX - y);
    if (d <= R) near.push({ id: u.id, d });
  }
  near.sort((p, q) => p.d - q.d || p.id - q.id);
  for (const { id } of near.slice(0, a.params.targets as number)) out.push(id);
}

/** Where your ship is as you see it, in sub-units. */
function shipAt(w: AimWorld): { x: number; y: number } | null {
  const ship = w.commander();
  const p = ship && w.interpolatedPos(ship.id, w.now());
  return p ? { x: p.x * SUB_PER_PX, y: p.y * SUB_PER_PX } : null;
}

/** Which of the units goes there (the sim's `ability` command): one that is ready, rather not on an errand like this already, then the closest. */
function casterOf(v: ViewSnapshot, t: AimTarget, x: number, y: number): UnitView | null {
  const units = t.units!.flatMap((id) => v.units.find((u) => u.id === id) ?? []);
  const ready = units.filter((u) => abilityReady(v, t.ability!, [u.id]).ready);
  const free = ready.filter((u) => !u.cast);
  let best: UnitView | null = null;
  let bestD = Infinity;
  for (const u of free.length ? free : ready.length ? ready : units) {
    const d = Math.hypot(u.x - x, u.y - y);
    if (d < bestD) [best, bestD] = [u, d];
  }
  return best;
}

/** '7.5 IRON + 3.8 COAL', and what auto-buy pays for it. */
function billOf(v: ViewSnapshot, c: Cost): string {
  const parts = Object.entries(c.materials ?? {}).map(([k, n]) => `${+n.toFixed(1)} ${k.toUpperCase()}`);
  if (c.cash) parts.unshift(`$${c.cash}`);
  const { cash } = lacking(v.you, c);
  return parts.join(' + ') + (cash ? ` (AUTO-BUY $${Math.ceil(cash / MILLI)})` : '');
}

/**
 * The row an ability puts up where the preview is (§9.1), piece by piece as the sim does it (sim/fieldworks.ts): into `pieces`
 * and `bill`. Why not one of them can stand, or ''.
 */
function layOut(w: AimWorld, t: AimTarget, p: AimPreview): string {
  const [info, v] = [w.info!, w.view!];
  const [x, y] = [p.x * SUB_PER_PX, p.y * SUB_PER_PX];
  const from = t.kind === 'ship' ? shipAt(w) : casterOf(v, t, x, y);
  if (!from) return '';
  const { def, count, price } = worksOf(w, t.ability!)!;
  const limit = v.you.buildables.find((b) => b.id === def)?.reason;
  let n = 0;
  let why = '';
  let short = '';
  for (const [tx, ty] of rowAcross(from.x, from.y, x, y, count)) {
    const q = previewPlacement(info, v, def, tx, ty, 0, { field: true });
    const bar = limit ?? (q.ok && tileHeld(info, v, tx, ty) ? 'Units in the way' : null);
    if (bar) [q.ok, q.reason] = [false, bar];
    if (q.ok) short ||= shortfall(v, timesCost(price, n + 1));
    else why ||= q.reason!.toUpperCase();
    if (short) q.ok = false;
    if (q.ok) n++;
    p.pieces.push(q);
  }
  p.bill = billOf(v, timesCost(price, n));
  return n ? '' : short || why;
}

/** What your units are on their way to put up (a Sapper's rows), as far as it could stand there now. */
export function rowsToCome(w: AimWorld, out: PlacementPreview[] = []): PlacementPreview[] {
  const [info, v] = [w.info, w.view];
  if (!info || !v) return out;
  for (const { def, cast } of v.units) {
    if (!cast) continue;
    const works = worksOf(w, unitDef(def).abilities.find((a) => a.id === cast.id)!);
    if (!works) continue;
    for (const [tx, ty] of rowAcross(cast.fromX, cast.fromY, cast.x, cast.y, works.count)) {
      const q = previewPlacement(info, v, works.def, tx, ty, 0, { field: true });
      if (q.ok) out.push(q);
    }
  }
  return out;
}

/** Why an ability can't go where the preview is, or ''; a target it takes draws the preview to it. */
function abilityReason(w: AimWorld, t: AimTarget, slop: number, p: AimPreview): string {
  const a = t.ability!;
  if (p.tx < 0 || p.ty < 0 || p.tx >= w.info!.mapW || p.ty >= w.info!.mapH) return 'OFF THE MAP';
  if (a.targeting === 'point') {
    if (a.params.structure) return layOut(w, t, p);
    if (a.on) {
      caught(w, a, p.x, p.y, p.hits);
      if (!p.hits.length) return `NO ${quarry(a)} HERE`;
    }
    const ship = t.kind === 'contraband' ? w.commander() : undefined;
    return ship && Math.hypot(ship.x / SUB_PER_PX - p.x, ship.y / SUB_PER_PX - p.y) > a.range! * PX_PER_TILE ? 'TOO FAR FROM YOUR SHIP' : '';
  }
  const e = aimedAt(w, a, p.x, p.y, slop);
  if (!e) return `NO ${quarry(a)} HERE`;
  p.x = Math.round(e.x);
  p.y = Math.round(e.y);
  p.target = e.id;
  p.hits.push(e.id);
  if (t.kind !== 'contraband') return ''; // your units go there
  if (e.far > a.range!) return 'TOO FAR FROM YOUR SHIP';
  return a.id === 'sticky_mine' && e.flags & UF.MINED ? 'IT HAS A MINE ALREADY' : '';
}

/** Why a point (world px) isn't a valid target for a point power, or '' (the sim's rules, §13.3 / §9.2). */
export function pointReason(w: AimWorld, t: AimTarget, x: number, y: number, hits: number[] = []): string {
  hits.length = 0;
  const info = w.info;
  const v = w.view;
  if (!info || !v) return 'NOT IN A MATCH';
  const tx = Math.floor(x / PX_PER_TILE);
  const ty = Math.floor(y / PX_PER_TILE);
  if (tx < 0 || ty < 0 || tx >= info.mapW || ty >= info.mapH) return 'OFF THE MAP';
  const i = ty * info.mapW + tx;
  if (t.kind === 'sweep') return fogAt(w, i) === FOG_SHROUD ? 'UNEXPLORED' : '';
  switch (t.relic) {
    case 'orbital_strike':
      return fogAt(w, i) === FOG_VISIBLE ? '' : 'NEEDS VISION';
    case 'cloak_field':
      return cloakHits(w, x, y, RELIC_EFFECTS.cloakField.radius, hits).length ? '' : 'NO STRUCTURES OF YOURS IN RANGE';
    case 'gold_seeder':
      if (fogAt(w, i) === FOG_SHROUD) return 'UNEXPLORED';
      if (NON_ORE_TERRAIN.has(info.terrain[i])) return 'NEEDS OPEN GROUND';
      if (info.ore[i] !== Ore.None) return 'ORE IS ALREADY HERE';
      if (structureOn(v, tx, ty)) return 'BLOCKED';
      return '';
    default:
      return '';
  }
}

/**
 * Fill `out` for the power aimed at world point (wx, wy): snapped position, availability and spot validity.
 * `has` false (nothing to aim at) when the point is NaN. An ability takes a target no more than `slop` world px away.
 */
export function aimCheck(w: AimWorld, t: AimTarget, wx: number, wy: number, out: AimPreview = emptyPreview(), slop = 0): AimPreview {
  out.hits.length = 0;
  out.pieces.length = 0;
  out.target = 0;
  out.blocked = aimBlocked(w, t);
  if (Number.isNaN(wx) || Number.isNaN(wy) || !w.info || !w.view) {
    out.has = false;
    out.ok = false;
    out.reason = '';
    return out;
  }
  out.has = true;
  if (aimFootprint(t)) {
    const cx = Math.round(wx / PX_PER_TILE);
    const cy = Math.round(wy / PX_PER_TILE);
    const spot = landingSpot(w, cx, cy);
    out.tx = spot.tx;
    out.ty = spot.ty;
    out.x = (spot.tx + CORE_SIZE / 2) * PX_PER_TILE;
    out.y = (spot.ty + CORE_SIZE / 2) * PX_PER_TILE;
    out.reason = spot.reason;
  } else {
    out.x = Math.round(wx);
    out.y = Math.round(wy);
    const ship = t.kind === 'ship' && t.ability!.targeting === 'point' && shipAt(w);
    if (ship) {
      const at = withinReach(ship, t.ability!, out.x * SUB_PER_PX, out.y * SUB_PER_PX);
      out.x = at.x / SUB_PER_PX;
      out.y = at.y / SUB_PER_PX;
    }
    out.tx = Math.floor(out.x / PX_PER_TILE);
    out.ty = Math.floor(out.y / PX_PER_TILE);
    out.reason = t.ability ? abilityReason(w, t, slop, out) : pointReason(w, t, out.x, out.y, out.hits);
  }
  out.ok = !out.blocked && !out.reason;
  return out;
}

// ------------------------------------------------------------------------------------------ Signal Scrambler
/** Enemies you hold a Locator ping on (the Signal Scrambler's targets, §13.3), each once, alive, in ping order. */
export function scramblerTargets(w: AimWorld, out: number[] = []): number[] {
  out.length = 0;
  const v = w.view;
  if (!v) return out;
  for (const p of v.you.pings) {
    if (p.kind === 'superweapon' || out.includes(p.target)) continue;
    if (w.relation(p.target) !== 'enemy') continue;
    if (!v.players.find((q) => q.id === p.target)?.alive) continue;
    out.push(p.target);
  }
  return out;
}
