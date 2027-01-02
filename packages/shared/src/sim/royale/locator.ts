// Locator Array (§6): pulses that ping every living enemy core with a deliberately inaccurate circle, the
// Intel cache roll (§13.2) that reuses the same ping math, and the Comms Array Sweep (§9.2).
//
// All math is integer (sub-units), so pings are identical on every machine. A ping's center is the core's
// position plus a uniform random offset inside the error disc, and its radius is the error itself: the core is
// always inside the drawn circle (§6.2), except for Iron Caravan, whose pings show where the core was (§6.3).
import { LOCATOR, LOCATOR_FIRST_PULSE_SEC } from '../../data/constants';
import { structureDef, structureRole, unitDef } from '../../data/registry';
import { UPGRADES } from '../../data/structures';
import { SUB_PER_TILE, dist, dist2, secToTicks } from '../../math/fixed';
import type { Rng } from '../../math/prng';
import { satisfactionOf } from '../grid';
import { forUnitsInRadius } from '../spatial';
import { canAct } from '../status';
import { modifyStat } from '../traits';
import type { Ping, Player, Structure, Unit, World } from '../types';
import { addRevealer, teamCanSee, tileExplored } from '../visibility';
import { areEnemies, coreOf, emit, teamOf, vox } from '../world';
import { defineCommand } from '../systems/apply';

const PPM = 1_000_000;
const SUB = SUB_PER_TILE;

// ------------------------------------------------------------------------------------------ error math (§6.2, §6.3)
function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Percent form of a data multiplier (0.7 → 70). */
export function pct(mult: number): number {
  return Math.round(mult * 100);
}

/** Base error radius E (sub-units) for a Locator→core distance in sub-units: 10 + 0.08·d tiles, clamped to [10, 48]. */
export function baseErrorSub(distSub: number): number {
  const perMille = Math.round(LOCATOR.errorPerTile * 1000);
  const e = LOCATOR.baseError * SUB + Math.floor((Math.max(0, distSub) * perMille) / 1000);
  return clampInt(e, LOCATOR.baseClamp[0] * SUB, LOCATOR.baseClamp[1] * SUB);
}

/** E after multipliers (percent each, stacked multiplicatively), clamped to [6, 64] tiles (§6.3). */
export function modifiedErrorSub(baseSub: number, multPcts: readonly number[]): number {
  let e = baseSub;
  for (const m of multPcts) e = Math.floor((e * m) / 100);
  return clampInt(e, LOCATOR.modClamp[0] * SUB, LOCATOR.modClamp[1] * SUB);
}

/** A uniform random point in the disc of radius r (sub-units), by rejection: integer-exact and deterministic. */
export function discOffset(rng: Rng, r: number): [number, number] {
  if (r <= 0) return [0, 0];
  const r2 = r * r;
  for (;;) {
    const dx = rng.range(-r, r);
    const dy = rng.range(-r, r);
    if (dx * dx + dy * dy <= r2) return [dx, dy];
  }
}

// ------------------------------------------------------------------------------------------ helpers
/** Is this structure a Locator (the Locator Array or a faction's reskin, e.g. Cipher's Data Spire)? */
export function isLocator(s: Structure): boolean {
  return s.def === 'locator_array' || structureRole(s.def) === 'locator_array';
}

/** Cipher's Data Spire (§15.8) pulses every 1:30 at E ×0.5. */
function isDataSpire(s: Structure): boolean {
  return s.def === 'data_spire';
}

/** The player's working Locator: finished, still theirs (not Derelict). */
export function locatorOf(world: World, pid: number): Structure | undefined {
  let best: Structure | undefined;
  for (const s of world.structures.values()) {
    if (s.owner !== pid || s.derelict || s.state !== 'active' || s.hp <= 0 || !isLocator(s)) continue;
    if (!best || s.id < best.id) best = s;
  }
  return best;
}

/** Below 50% Grid satisfaction (or switched off, stunned, scrambled) the countdown pauses (§6.2, §13.3). */
export function locatorPaused(world: World, p: Player, loc: Structure): boolean {
  if (p.locatorOfflineUntil > world.tick) return true;
  if (!canAct(loc)) return true;
  return satisfactionOf(world, loc) < LOCATOR.pauseBelowSatisfaction * PPM;
}

/** Pulse interval in ticks: the lobby's Locator interval, or the Data Spire's 1:30. */
function intervalTicks(world: World, loc: Structure): number {
  return secToTicks(isDataSpire(loc) ? LOCATOR.dataSpireIntervalSec : world.settings.locatorIntervalSec);
}

/** Working Signal Jammers per owner (same power rule as the Locator, D-BR-1). */
function jammersByOwner(world: World): Map<number, Structure[]> {
  const out = new Map<number, Structure[]>();
  for (const s of world.structures.values()) {
    if (s.owner < 0 || s.derelict || s.state !== 'active' || s.hp <= 0 || structureRole(s.def) !== 'signal_jammer') continue;
    if (!canAct(s) || satisfactionOf(world, s) < LOCATOR.pauseBelowSatisfaction * PPM) continue;
    let list = out.get(s.owner);
    if (!list) out.set(s.owner, (list = []));
    list.push(s);
  }
  return out;
}

function jammed(jammers: Map<number, Structure[]>, target: number, core: Structure): boolean {
  const r = LOCATOR.jammerRadius * SUB;
  for (const j of jammers.get(target) ?? []) {
    const dx = j.x - core.x;
    const dy = j.y - core.y;
    if (dx * dx + dy * dy <= r * r) return true;
  }
  return false;
}

/** Deep Scan (§6.4): army size bucket from the supply of the target's units within 40 tiles of its core. */
export function armyBucket(world: World, target: number, core: Structure): string {
  let supply = 0;
  forUnitsInRadius(world, core.x, core.y, LOCATOR.deepScanRadius * SUB, (u) => {
    if (u.owner === target && u.hp > 0 && !u.isCommander) supply += unitDef(u.def).supply;
  });
  for (const b of LOCATOR.armyBuckets) if (supply <= b.max) return b.label;
  return LOCATOR.armyBuckets[LOCATOR.armyBuckets.length - 1].label;
}

// ------------------------------------------------------------------------------------------ stale pings (Iron Caravan)
type Trail = [tick: number, x: number, y: number][];

/** Sample core positions for factions whose pings are stale (§6.3), every trailSampleSec. */
export function sampleTrails(world: World): void {
  if (world.tick % secToTicks(LOCATOR.trailSampleSec) !== 0) return;
  for (const p of world.players) {
    const stale = LOCATOR.stalePingSec[p.faction];
    if (!stale || !p.alive) continue;
    const core = coreOf(world, p.id);
    if (!core) continue;
    const trail = ((p.fx.coreTrail as Trail | undefined) ??= []);
    trail.push([world.tick, core.x, core.y]);
    const keepFrom = world.tick - secToTicks(stale + LOCATOR.trailSampleSec);
    while (trail.length > 1 && trail[1][0] <= keepFrom) trail.shift();
  }
}

/** Where pings on this core point: its position now, or `stalePingSec` ago for Iron Caravan. */
function pingedPosition(world: World, target: Player, core: Structure): [number, number] {
  const stale = LOCATOR.stalePingSec[target.faction];
  const trail = target.fx.coreTrail as Trail | undefined;
  if (!stale || !trail || trail.length === 0) return [core.x, core.y];
  const at = world.tick - secToTicks(stale);
  let best = trail[0];
  for (const e of trail) if (e[0] <= at) best = e;
  return [best[1], best[2]];
}

// ------------------------------------------------------------------------------------------ pings
export interface PingSpec {
  kind: NonNullable<Ping['kind']>;
  /** Where the distance is measured from (the Locator, or the claimer's core for Intel). */
  fromX: number;
  fromY: number;
  /** Multipliers from the pinging side (Phased Array, Data Spire, Intel ×0.5), percent. */
  mults: number[];
  /** Phase Scanner: E = 2 tiles, no other modifier. */
  scanner?: boolean;
  deepScan?: boolean;
  /** Jammer near the target core (§6.3). */
  jammed?: boolean;
}

/** Build one ping on `target`'s core (does not store it). */
export function makePing(world: World, rng: Rng, target: Player, core: Structure, spec: PingSpec): Ping {
  let e: number;
  if (spec.scanner) e = LOCATOR.phaseScannerError * SUB;
  else {
    const mults = [...spec.mults];
    if (spec.jammed) mults.push(pct(LOCATOR.jammerErrorMult));
    mults.push(modifyStat(world, target, 'structure', structureDef(core.def), 'locatorErrorPct', 100));
    e = modifiedErrorSub(baseErrorSub(dist(spec.fromX, spec.fromY, core.x, core.y)), mults);
  }
  const [px, py] = pingedPosition(world, target, core);
  const [dx, dy] = discOffset(rng, e);
  // Clamping the center onto the map moves it toward the core, so the core stays inside the circle.
  const maxX = world.map.width * SUB - 1;
  const maxY = world.map.height * SUB - 1;
  const ping: Ping = { target: target.id, x: clampInt(px + dx, 0, maxX), y: clampInt(py + dy, 0, maxY), r: e, tick: world.tick, kind: spec.kind };
  if (spec.deepScan) ping.army = armyBucket(world, target.id, core);
  return ping;
}

/** Keep one core ping per target: a new Locator or Intel ping replaces the "last ping" outline (§6.2). */
export function storePing(p: Player, ping: Ping): void {
  p.pings = p.pings.filter((g) => g.target !== ping.target || g.kind === 'superweapon');
  p.pings.push(ping);
}

/** Pinged player: VOX "Locator sweep detected." (they don't learn who, §6.2) and a HUD alert. */
function warnPinged(world: World, target: number): void {
  vox(world, target, 'Locator sweep detected.');
  emit(world, { t: 'alert', to: target, kind: 'locator', x: 0, y: 0 });
}

/** Whoever asked: VOX "Enemy located." and a HUD alert that leads to the circle, to the nearest one of several. */
function tellLocated(world: World, pid: number, fromX: number, fromY: number, found: readonly Ping[]): void {
  if (!found.length) return;
  const at = found.reduce((a, g) => (dist2(g.x, g.y, fromX, fromY) < dist2(a.x, a.y, fromX, fromY) ? g : a));
  vox(world, pid, 'Enemy located.');
  emit(world, { t: 'alert', to: pid, kind: 'located', x: at.x, y: at.y });
}

/** One Locator pulse: ping every living enemy core (Jammers: E ×1.5 and a 25% chance to miss it). */
export function pulse(world: World, p: Player, loc: Structure): void {
  const rng = world.rng.locator;
  const scanner = p.phaseScannerArmed;
  p.phaseScannerArmed = false;
  const mults: number[] = [];
  if (p.upgrades.has('phased_array')) mults.push(pct(LOCATOR.phasedArrayMult));
  if (isDataSpire(loc)) mults.push(pct(LOCATOR.dataSpireMult));
  const deepScan = p.upgrades.has('deep_scan');
  const jammers = jammersByOwner(world);
  const found: Ping[] = [];
  for (const q of world.players) {
    if (!q.alive || !areEnemies(world, p.id, q.id)) continue;
    const core = coreOf(world, q.id);
    if (!core || core.fx.flying) continue; // a Core in flight can't be fixed (§13.8)
    const jam = jammed(jammers, q.id, core);
    if (jam && rng.chance(LOCATOR.jammerSkipPct)) continue;
    found.push(makePing(world, rng, q, core, { kind: 'locator', fromX: loc.x, fromY: loc.y, mults, scanner, deepScan, jammed: jam }));
    storePing(p, found.at(-1)!);
    warnPinged(world, q.id);
  }
  tellLocated(world, p.id, loc.x, loc.y, found);
  emit(world, { t: 'fx', id: 'locator_pulse', x: loc.x, y: loc.y, owner: p.id });
}

/**
 * Intel (§13.2 cache roll): an instant ping at E ×0.5 of the 2 enemy cores nearest the claimer's core (the
 * cache itself when they have none), D-BR-7. Jammers widen it but never hide a core from Intel.
 */
export function intelPings(world: World, pid: number, x: number, y: number): number {
  const [fx, fy] = tipFrom(world, pid, x, y);
  const targets = enemyCores(world, pid).map((c) => ({ ...c, d: dist(fx, fy, c.core.x, c.core.y) }));
  targets.sort((a, b) => a.d - b.d || a.q.id - b.q.id);
  const picked = targets.slice(0, LOCATOR.intelTargets);
  tip(world, pid, fx, fy, picked, pct(LOCATOR.intelErrorMult));
  return picked.length;
}

/**
 * Bribed Informant (§15.1): the same for one enemy Core picked at random among those the team can't see right now, measured
 * from the own Core or, without one, from the ship. False if there's nothing to tell.
 */
export function informantPing(world: World, ship: Unit, errorPct: number): boolean {
  const team = teamOf(world, ship.owner);
  const targets = enemyCores(world, ship.owner).filter((c) => !teamCanSee(world, team, c.core));
  if (!targets.length) return false;
  const [fx, fy] = tipFrom(world, ship.owner, ship.x, ship.y);
  tip(world, ship.owner, fx, fy, [world.rng.locator.pick(targets)], errorPct);
  return true;
}

interface CoreTarget {
  q: Player;
  core: Structure;
}

/** The living enemies' Cores; one in flight can't be fixed (§13.8). */
function enemyCores(world: World, pid: number): CoreTarget[] {
  const out: CoreTarget[] = [];
  for (const q of world.players) {
    if (!q.alive || !areEnemies(world, pid, q.id)) continue;
    const core = coreOf(world, q.id);
    if (core && !core.fx.flying) out.push({ q, core });
  }
  return out;
}

/** Where the distance of a tip is measured from: the player's Core, else (x, y). */
function tipFrom(world: World, pid: number, x: number, y: number): [number, number] {
  const own = coreOf(world, pid);
  return own ? [own.x, own.y] : [x, y];
}

function tip(world: World, pid: number, fromX: number, fromY: number, targets: CoreTarget[], errorPct: number): void {
  const jammers = jammersByOwner(world);
  const found = targets.map((t) => makePing(world, world.rng.locator, t.q, t.core, { kind: 'intel', fromX, fromY, mults: [errorPct], jammed: jammed(jammers, t.q.id, t.core) }));
  for (const g of found) {
    storePing(world.players[pid], g);
    warnPinged(world, g.target);
  }
  tellLocated(world, pid, fromX, fromY, found);
}

// ------------------------------------------------------------------------------------------ system
/**
 * Per tick: start the countdown 30 s after a Locator finishes (§6.2), hold it while paused, pulse when due, and
 * clear it while the player has no Locator. Pings on eliminated players are dropped.
 */
export function locatorTick(world: World): void {
  sampleTrails(world);
  for (const p of world.players) {
    if (p.pings.length) p.pings = p.pings.filter((g) => world.players[g.target]?.alive !== false);
    if (!p.alive) {
      p.locatorNextTick = -1;
      continue;
    }
    const loc = locatorOf(world, p.id);
    if (!loc) {
      p.locatorNextTick = -1;
      continue;
    }
    if (p.locatorNextTick < 0) {
      p.locatorNextTick = world.tick + secToTicks(LOCATOR_FIRST_PULSE_SEC);
      continue;
    }
    if (locatorPaused(world, p, loc)) {
      p.locatorNextTick++;
      continue;
    }
    if (world.tick < p.locatorNextTick) continue;
    pulse(world, p, loc);
    p.locatorNextTick = world.tick + intervalTicks(world, loc);
  }
}

// ------------------------------------------------------------------------------------------ Sweep (§9.2)
/** The player's working Comms Array (Sweep needs one). */
function commsOf(world: World, pid: number): Structure | undefined {
  for (const s of world.structures.values()) {
    if (s.owner !== pid || s.derelict || s.state !== 'active' || s.hp <= 0 || structureRole(s.def) !== 'comms_array') continue;
    if (canAct(s) && satisfactionOf(world, s) > 0) return s;
  }
  return undefined;
}

/** Ticks until the player's Sweep is ready (0 = ready). */
export function sweepCooldown(world: World, p: Player): number {
  return Math.max(0, (p.abilityReady.sweep ?? 0) - world.tick);
}

// Sweep: reveal radius 10 (with detection, through Disciple mist) at any explored point for 8 s; 60 s cooldown.
defineCommand('sweep', (world, pid, cmd) => {
  const p = world.players[pid];
  if (!p.alive || !p.upgrades.has('sweep') || sweepCooldown(world, p) > 0) return;
  const tx = Math.floor(cmd.x / SUB);
  const ty = Math.floor(cmd.y / SUB);
  if (tx < 0 || ty < 0 || tx >= world.map.width || ty >= world.map.height) return;
  const team = teamOf(world, pid);
  if (!tileExplored(world, team, ty * world.map.width + tx)) return;
  if (!commsOf(world, pid)) return;
  const up = UPGRADES.sweep;
  const x = tx * SUB + (SUB >> 1);
  const y = ty * SUB + (SUB >> 1);
  addRevealer(world, team, x, y, up.radius, secToTicks(up.durationSec), true);
  p.abilityReady.sweep = world.tick + secToTicks(up.cooldownSec);
  emit(world, { t: 'fx', id: 'sweep', x, y, owner: pid, r: up.radius });
});
