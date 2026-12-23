// Jobs away from the army (§24: contesting caches, capture targets, Vault grabbing): squads race for Orbital Caches and
// Relics on the ground, the army at home clears a Relic Site, an Engineer takes a Derrick, a squad fights for the one
// that surges, and the commander flies to Core Vaults. A bot knows of pickups and sites what its own screen shows: beacons, what is in sight, and what was
// there when it last looked. State is plain data kept in the Bot, which also sends the orders.
import { AI, type BotLevelDef } from '../data/ai';
import { RELIC_SITE, RELICS_MAX_HELD } from '../data/constants';
import { structureDef, unitDef } from '../data/registry';
import { isqrt, SUB_PER_TILE, TICK_RATE } from '../math/fixed';
import type { Command } from '../sim/commands';
import { moveClassOf, nearestPassable, pathDistanceEstimate } from '../sim/nav';
import { isChannelPickup, ownVault } from '../sim/pickups';
import { SENTINEL_POSTS } from '../sim/royale/relics';
import { canCaptureStructure } from '../sim/systems/behavior';
import type { Player, Unit, World } from '../sim/types';
import { tileVisible } from '../sim/visibility';
import { teamSeesRect, teamSeesUnit } from '../sim/vision/query';
import { type Sight, turretWorth } from './army';

const T = TICK_RATE;
const S = SUB_PER_TILE;

export interface Pt {
  x: number;
  y: number;
}

/** A cache, ground Relic or Core Vault the bot knows of. */
export interface KnownPickup extends Pt {
  id: number;
  kind: 'cache' | 'relic' | 'vault';
  landTick: number;
  /** Everyone sees it until this tick; afterwards only those who look. */
  beaconUntil: number;
  /** The Vault of its own old Core, which it can't take. */
  own: boolean;
}

/** A neutral site of the map (public): Derricks, Relic Sites... */
export interface Site extends Pt {
  id: number;
  type: string;
  tx: number;
  ty: number;
  w: number;
  h: number;
}

/** `pickup`: a cache or ground Relic. `site`: a Relic Site's Sentinels. `capture`: an Engineer and a neutral site. `surge`: a
 *  squad with an Engineer and the Derrick that pays more for a while. */
export type ErrandKind = 'pickup' | 'site' | 'capture' | 'surge';

export interface Errand {
  kind: ErrandKind;
  /** Pickup or structure id. */
  target: number;
  units: number[];
  /** What they were worth ($) when they left. */
  value: number;
  since: number;
  /** Tick of the last order to the group. */
  orderAt: number;
  /** Detached from the attacking wave: they go back to it. */
  wave: boolean;
}

export interface Errands {
  list: Errand[];
  /** Pickup or structure id → tick before which it is left alone. */
  skip: Map<number, number>;
  pickups: Map<number, KnownPickup>;
  sites: Site[];
  /** The pickup the commander is after (0 = none). */
  job: number;
  /** No squad leaves for a surge before this tick (it gave one up). */
  surgeAfter: number;
}

/** What the Bot hands over: its units, what it sees, and a way to send orders. */
export interface Crew {
  world: World;
  p: Player;
  level: BotLevelDef;
  /** Healthy fighters at home, and those in the attacking wave. */
  home: Unit[];
  wave: Unit[];
  engineers: Unit[];
  /** Enemy units in sight, and known enemy turrets. */
  foes: readonly Unit[];
  turrets: readonly (Pt & { def: string })[];
  base: Pt;
  /** Where the army gathers at home. */
  rally: Pt;
  /** Value ($) of the enemy fighters in sight at the gates (0 = home is calm). */
  raid: number;
  /** Nothing better to do than waiting for the next wave to be big enough. */
  idle: boolean;
  send(c: Command): boolean;
  worth(units: readonly Sight[]): number;
}

const dist2 = (a: Pt, b: Pt): number => (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y);
const within = (a: Pt, b: Pt, tiles: number): boolean => dist2(a, b) <= (tiles * S) ** 2;

export function newErrands(world: World): Errands {
  const sites = world.sites.map((s) => ({
    id: world.occ[s.ty * world.map.width + s.tx],
    type: s.type,
    x: s.tx * S + ((s.w * S) >> 1),
    y: s.ty * S + ((s.h * S) >> 1),
    tx: s.tx,
    ty: s.ty,
    w: s.w,
    h: s.h,
  }));
  return { list: [], skip: new Map(), pickups: new Map(), sites: sites.filter((s) => s.id > 0), job: 0, surgeAfter: 0 };
}

// ------------------------------------------------------------------------------------------ what the bot knows
function inSight(world: World, team: number, at: Pt): boolean {
  return tileVisible(world, team, Math.floor(at.y / S) * world.map.width + Math.floor(at.x / S));
}

/** Refresh what is known: beacons and what is in sight. A pickup or site that is gone is struck off once that shows. */
export function updateKnown(world: World, p: Player, st: Errands): void {
  for (const pk of world.pickups.values()) {
    if (!isChannelPickup(pk.kind) || (pk.beaconUntil <= world.tick && !inSight(world, p.team, pk))) continue;
    st.pickups.set(pk.id, { id: pk.id, kind: pk.kind as KnownPickup['kind'], x: pk.x, y: pk.y, landTick: pk.landTick, beaconUntil: pk.beaconUntil, own: ownVault(pk, p.id) });
  }
  for (const [id, k] of [...st.pickups]) {
    if (!world.pickups.has(id) && (k.beaconUntil > world.tick || inSight(world, p.team, k))) st.pickups.delete(id);
  }
  st.sites = st.sites.filter((s) => world.structures.has(s.id) || !teamSeesRect(world, p.team, s.tx, s.ty, s.w, s.h));
}

/** Who holds a neutral site as far as the team knows: −1 = nobody, or never seen otherwise. */
export function siteOwner(world: World, team: number, s: Site): number {
  if (teamSeesRect(world, team, s.tx, s.ty, s.w, s.h)) return world.structures.get(s.id)?.owner ?? -1;
  return world.vision[team].ghosts.get(s.id)?.owner ?? -1;
}

const armed = (u: Unit): boolean => unitDef(u.def).weapons.length > 0 && !u.isCommander;

/** Enemy fighters in sight around a point. */
function fightersNear(c: Crew, at: Pt, tiles: number): Unit[] {
  return c.foes.filter((u) => armed(u) && within(u, at, tiles));
}

/** Value ($) of what the enemy has around a point: fighters in sight and turrets known to reach it. */
function danger(c: Crew, at: Pt, air = false): number {
  const foes = fightersNear(c, at, AI.errandGuardTiles).filter((u) => !air || unitDef(u.def).weapons.some((w) => w.targetsAir));
  let v = c.worth(foes);
  for (const t of c.turrets) {
    const w = structureDef(t.def).turret;
    if (w && within(t, at, w.range + 1)) v += turretWorth(t.def, air);
  }
  return v;
}

function leave(st: Errands, world: World, id: number, sec: number): false {
  st.skip.set(id, world.tick + sec * T);
  return false;
}

/** Outmatched: everybody runs for home instead of fighting on. */
function flee(c: Crew, st: Errands, units: readonly Unit[], id: number, sec: number): boolean {
  return c.send({ t: 'move', units: units.map((u) => u.id), x: c.rally.x, y: c.rally.y, force: true }) ? leave(st, c.world, id, sec) : true;
}

function centroid(units: readonly Unit[]): Pt {
  let x = 0;
  let y = 0;
  for (const u of units) {
    x += u.x;
    y += u.y;
  }
  return { x: Math.trunc(x / units.length), y: Math.trunc(y / units.length) };
}

function nearestTo(units: readonly Unit[], at: Pt): Unit {
  let best = units[0];
  for (const u of units) {
    const d = dist2(u, at) - dist2(best, at);
    if (d < 0 || (d === 0 && u.id < best.id)) best = u;
  }
  return best;
}

/** A point `tiles` from `at` on the way to `to`. */
function short(at: Pt, to: Pt, tiles: number): Pt {
  const dx = to.x - at.x;
  const dy = to.y - at.y;
  const len = isqrt(dx * dx + dy * dy) || 1;
  return { x: at.x + Math.trunc((dx * tiles * S) / len), y: at.y + Math.trunc((dy * tiles * S) / len) };
}

/** Walking time in ticks (Infinity = no way there). */
function eta(world: World, u: Unit, to: Pt): number {
  const tiles = pathDistanceEstimate(world, moveClassOf(u), u.x, u.y, to.x, to.y);
  return tiles < 0 ? Infinity : Math.floor((tiles * S) / Math.max(1, u.speed));
}

// ------------------------------------------------------------------------------------------ manager
/** Carry on with every errand, drop the ones that are over, and start at most one of each kind. */
export function runErrands(c: Crew, st: Errands): void {
  const { world } = c;
  for (const [id, until] of [...st.skip]) if (world.tick >= until) st.skip.delete(id);
  const outnumbered = c.raid > c.worth(c.home);
  st.list = st.list.filter((e) => {
    const units = e.units.map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0 && u.owner === c.p.id && !u.inside);
    e.units = units.map((u) => u.id);
    if (e.kind === 'surge') return surgeStep(c, st, e, units, outnumbered);
    if (!units.length) {
      if (e.kind !== 'capture') return leave(st, world, e.target, AI.errandRetrySec);
      return holds(c, e.target) ? false : leave(st, world, e.target, AI.captureLostSec);
    }
    if (e.kind === 'capture') return captureStep(c, st, e, units[0]);
    // Home needs everyone, except the wave's own and who is about to finish.
    if (outnumbered && !e.wave && !units.some((u) => u.order?.k === 'claim')) return leave(st, world, e.target, AI.recallSec);
    return e.kind === 'site' ? siteStep(c, st, e, units) : pickupStep(c, st, e, units);
  });
  startPickup(c, st);
  startSite(c, st);
  startSurge(c, st);
  startCapture(c, st);
}

function busy(st: Errands, id: number): boolean {
  return st.skip.has(id) || st.list.some((e) => e.target === id);
}

function order(c: Crew, e: Errand, units: readonly Unit[], at: Pt, formation: boolean): boolean {
  if (!units.length || !c.send({ t: 'move', units: units.map((u) => u.id), x: at.x, y: at.y, attackMove: true, formation })) return false;
  e.orderAt = c.world.tick;
  return true;
}

/** What a squad should be worth ($): a part of the army at home, or enough for what waits there. */
function squadWorth(c: Crew, risk: number): number {
  return Math.max(AI.squadMin, Math.min(AI.squadMax, Math.floor((c.worth(c.home) * AI.squadPct) / 100)), Math.floor((risk * 100) / AI.errandFleePct));
}

/** The quickest ones to a place, worth `want` together, of those who can be there within so many ticks. */
function quickest(c: Crew, from: readonly Unit[], at: Pt, want: number, ticks: number): Unit[] {
  const timed = from.map((u) => ({ u, t: eta(c.world, u, at) })).filter((q) => q.t <= ticks);
  timed.sort((a, b) => a.t - b.t || a.u.id - b.u.id);
  const squad: Unit[] = [];
  for (const q of timed) {
    if (c.worth(squad) >= want) break;
    squad.push(q.u);
  }
  return squad;
}

// ------------------------------------------------------------------------------------------ caches and Relics
/** Is there room for it? Caches hold a Relic only sometimes, so those are always welcome. */
const room = (c: Crew, k: KnownPickup): boolean => k.kind !== 'relic' || c.p.relics.length < RELICS_MAX_HELD;

function startPickup(c: Crew, st: Errands): void {
  const { world } = c;
  if (st.list.filter((e) => e.kind === 'pickup').length >= c.level.squads) return;
  const spots = [...st.pickups.values()].filter((k) => k.kind !== 'vault' && room(c, k) && !busy(st, k.id) && st.job !== k.id);
  spots.sort((a, b) => dist2(a, c.base) - dist2(b, c.base) || a.id - b.id);
  for (const k of spots) {
    const risk = danger(c, k);
    // The wave passing by sends a few; otherwise a squad leaves from home if it can still make it.
    const passing = risk ? [] : c.wave.filter((u) => within(u, k, AI.waveDetourTiles));
    const from = passing.length ? passing : c.home;
    const want = passing.length ? AI.squadMin : squadWorth(c, risk);
    const squad = quickest(c, from, k, want, Math.max(0, k.landTick - world.tick) + AI.squadLateSec * T);
    const value = c.worth(squad);
    if (!squad.length || risk * 100 > value * AI.errandFleePct) continue;
    if (c.raid && !passing.length && c.raid > c.worth(c.home) - value) continue; // needed at home
    const e: Errand = { kind: 'pickup', target: k.id, units: squad.map((u) => u.id), value, since: world.tick, orderAt: 0, wave: passing.length > 0 };
    // Fast units ahead: whoever is there first claims it.
    if (order(c, e, squad, short(k, centroid(squad), AI.standOffTiles), false)) st.list.push(e);
    return;
  }
}

/** Get there, wait clear of the landing spot, fight off whoever contests it, then one unit claims while the rest cover it. */
function pickupStep(c: Crew, st: Errands, e: Errand, units: Unit[]): boolean {
  const { world } = c;
  const k = st.pickups.get(e.target);
  if (!k) return false; // somebody has it
  if (!room(c, k)) return leave(st, world, k.id, AI.errandRetrySec);
  if (world.tick - Math.max(e.since, k.landTick) > AI.errandMaxSec * T) return leave(st, world, k.id, AI.errandRetrySec);
  const mid = centroid(units);
  if (Math.max(danger(c, k), danger(c, mid)) * 100 > c.worth(units) * AI.errandFleePct) return flee(c, st, units, k.id, AI.errandRetrySec);
  const foes = fightersNear(c, k, AI.errandGuardTiles);
  const landed = k.landTick <= world.tick;
  let claimer = units.find((u) => u.order?.k === 'claim' && u.order.target === k.id);
  if (landed && !foes.length) {
    if (!claimer) {
      const u = nearestTo(units, k);
      if (c.send({ t: 'claim', units: [u.id], target: k.id })) claimer = u;
    }
  } else if (claimer && order(c, e, [claimer], k, false)) claimer = undefined; // fight first
  if (world.tick - e.orderAt < AI.reorderSec * T) return true;
  // Once it is down, drive the others off; before that, stay clear of the landing spot and let them come.
  const press = landed && foes.length > 0;
  const post = press ? nearestTo(foes, k) : short(k, c.base, AI.standOffTiles);
  order(c, e, units.filter((u) => u !== claimer && !u.order && !u.targetId && (press || !within(u, k, AI.standOffTiles + 3))), post, false);
  return true;
}

// ------------------------------------------------------------------------------------------ Relic Sites
/** Sentinels (or any armed neutral) in sight around a site. */
function guardsAt(c: Crew, s: Pt): Unit[] {
  const out: Unit[] = [];
  for (const u of c.world.units.values()) {
    if (u.owner < 0 && u.hp > 0 && armed(u) && within(u, s, AI.siteGuardTiles) && teamSeesUnit(c.world, c.p.team, u, c.p.faction)) out.push(u);
  }
  return out;
}

/** The army waiting at home clears a Relic Site near it, during the grace period if it can be back in time. */
function startSite(c: Crew, st: Errands): void {
  const { world, p } = c;
  if (!c.level.raids || !c.idle || p.relics.length >= RELICS_MAX_HELD || st.list.some((e) => e.kind === 'site')) return;
  const value = c.worth(c.home);
  if (value < AI.siteValue) return;
  let best: Site | null = null;
  for (const s of st.sites) {
    if (s.type !== 'relic_site' || busy(st, s.id) || !within(s, c.base, AI.siteTiles)) continue;
    if (!best || dist2(s, c.base) < dist2(best, c.base)) best = s;
  }
  if (!best || danger(c, best)) return;
  const walk = Math.max(...c.home.map((u) => Math.floor(isqrt(dist2(u, best)) / Math.max(1, u.speed))));
  if (world.phase === 'grace' && world.graceEndTick - world.tick < 2 * walk + AI.siteFightSec * T) return;
  const e: Errand = { kind: 'site', target: best.id, units: c.home.map((u) => u.id), value, since: world.tick, orderAt: 0, wave: false };
  if (order(c, e, c.home, short(best, c.base, AI.siteApproachTiles), true)) st.list.push(e);
}

function siteStep(c: Crew, st: Errands, e: Errand, units: Unit[]): boolean {
  const { world, p } = c;
  const s = st.sites.find((q) => q.id === e.target)!;
  // Cleared: the Relic lies in front of it, and the Sentinels are back in 8 minutes.
  for (const k of st.pickups.values()) {
    if (k.kind !== 'relic' || !within(k, s, AI.siteGuardTiles)) continue;
    leave(st, world, s.id, RELIC_SITE.rearmSec);
    e.kind = 'pickup';
    e.target = k.id;
    e.since = world.tick;
    return pickupStep(c, st, e, units);
  }
  const value = c.worth(units);
  if (value * 100 < e.value * AI.siteRetreatPct || world.tick - e.since > AI.siteMaxSec * T || danger(c, centroid(units)) * 100 > value * AI.errandFleePct) return flee(c, st, units, s.id, AI.siteEmptySec);
  const guards = guardsAt(c, s);
  if (guards.length) {
    // One at a time, everybody on it. They only fight back at whoever comes close, so nobody shoots them unasked.
    const g = nearestTo(guards, centroid(units));
    const send = units.filter((u) => u.order?.k !== 'attack' || u.order.target !== g.id);
    if (send.length) c.send({ t: 'attack', units: send.map((u) => u.id), target: g.id, force: true });
    return true;
  }
  // None in sight: look at the posts that can't be seen from here.
  const post = SENTINEL_POSTS.map(([ox, oy]) => ({ x: s.x + ox * RELIC_SITE.postTiles * S, y: s.y + oy * RELIC_SITE.postTiles * S })).find((q) => !inSight(world, p.team, q));
  if (!post) return leave(st, world, s.id, AI.siteEmptySec); // nobody home
  if (world.tick - e.orderAt >= AI.reorderSec * T && units.some((u) => !u.order)) order(c, e, units, post, true);
  return true;
}

// ------------------------------------------------------------------------------------------ surges
/** In front of a site: where an Engineer goes, and what is measured to. */
const door = (s: Site): Pt => ({ x: s.x, y: s.y + ((s.h * S) >> 1) + S });

const ours = (c: Crew, pid: number): boolean => pid >= 0 && c.world.players[pid].team === c.p.team;

/** A squad for the Derrick that pays more for a while. Everybody knows which one, so others may come, too. */
function startSurge(c: Crew, st: Errands): void {
  const { world } = c;
  const g = world.surge;
  const s = g && st.sites.find((q) => q.id === g.site);
  if (!s || world.tick < st.surgeAfter || !within(s, c.base, AI.surgeTiles) || st.list.some((e) => e.kind === 'surge')) return;
  const risk = danger(c, s);
  const squad = quickest(c, c.home, door(s), squadWorth(c, risk), g.until - world.tick - AI.surgeLeastSec * T);
  const value = c.worth(squad);
  if (value < AI.squadMin || risk * 100 > value * AI.errandFleePct) return;
  if (c.raid && c.raid > c.worth(c.home) - value) return; // needed at home
  const e: Errand = { kind: 'surge', target: s.id, units: squad.map((u) => u.id), value, since: world.tick, orderAt: 0, wave: false };
  if (!order(c, e, squad, short(s, c.base, AI.standOffTiles), true)) return;
  // An Engineer on the way there goes with them.
  for (const q of st.list) if (q.kind === 'capture' && q.target === s.id) e.units.push(...q.units);
  st.list = [...st.list.filter((q) => q.kind !== 'capture' || q.target !== s.id), e];
}

/** The squad at a surging Derrick that isn't ours yet, if it has no Engineer. */
function lacksEngineer(c: Crew, st: Errands): Errand | undefined {
  const { world, p } = c;
  return st.list.find((e) => {
    const s = e.kind === 'surge' && st.sites.find((q) => q.id === e.target);
    return s && world.surge && world.surge.until - world.tick > AI.surgeLeastSec * T && !ours(c, siteOwner(world, p.team, s)) && e.units.every((id) => armed(world.units.get(id)!));
  });
}

/** Drive the others off, shoot up an enemy's Derrick until the Engineer can have it, and hold it while it pays. */
function surgeStep(c: Crew, st: Errands, e: Errand, units: Unit[], outnumbered: boolean): boolean {
  const { world, p } = c;
  const g = world.surge;
  const s = st.sites.find((q) => q.id === e.target);
  if (!g || !s || g.site !== s.id) return false;
  const troops = units.filter(armed);
  const eng = units.find((u) => !armed(u));
  if (outnumbered || !troops.length) {
    st.surgeAfter = troops.length ? world.tick + AI.recallSec * T : g.until;
    return false;
  }
  if (Math.max(danger(c, s), danger(c, centroid(troops))) * 100 > c.worth(troops) * AI.errandFleePct) {
    st.surgeAfter = g.until;
    return flee(c, st, units, s.id, AI.errandRetrySec);
  }
  const foes = fightersNear(c, s, AI.errandGuardTiles);
  const owner = siteOwner(world, p.team, s);
  if (eng && ours(c, owner)) e.units = troops.map((u) => u.id);
  else if (eng) {
    const well = teamSeesRect(world, p.team, s.tx, s.ty, s.w, s.h) ? world.structures.get(s.id) : undefined;
    const post = short(s, c.base, AI.surgeWaitTiles);
    if (well && !foes.length && troops.some((u) => within(u, s, AI.captureNearTiles)) && canCaptureStructure(world, p.id, well)) {
      if (eng.order?.k !== 'capture') c.send({ t: 'capture', units: [eng.id], target: s.id });
    } else if (eng.order?.k === 'capture' || (!eng.order && !within(eng, post, 2))) c.send({ t: 'move', units: [eng.id], x: post.x, y: post.y, force: true });
  }
  if (world.tick - e.orderAt < AI.reorderSec * T) return true;
  const shooting = (u: Unit): boolean => u.order?.k === 'attack' && u.order.target === s.id;
  if (foes.length) order(c, e, troops.filter((u) => shooting(u) || (!u.order && !u.targetId)), nearestTo(foes, s), false);
  else if (owner >= 0 && !ours(c, owner)) {
    const rest = troops.filter((u) => !shooting(u)).map((u) => u.id);
    if (rest.length && c.send({ t: 'attack', units: rest, target: s.id, force: true })) e.orderAt = world.tick;
  } else order(c, e, troops.filter((u) => shooting(u) || (!u.order && !u.targetId && !within(u, s, AI.standOffTiles + 3))), short(s, c.base, AI.standOffTiles), false);
  return true;
}

// ------------------------------------------------------------------------------------------ captures
const holds = (c: Crew, id: number): boolean => c.world.structures.get(id)?.owner === c.p.id;

/** The neutral site worth sending an Engineer to: near home, free as far as the bot knows, with no enemy in sight of it. */
export function captureTarget(c: Crew, st: Errands): Site | null {
  const { world, p } = c;
  const reach = st.sites.some((s) => holds(c, s.id)) ? AI.captureMoreTiles : AI.captureTiles;
  let best: Site | null = null;
  let bs = Infinity;
  for (const s of st.sites) {
    const weight = AI.captureWeight[s.type];
    if (!weight || st.skip.has(s.id) || !within(s, c.base, reach) || siteOwner(world, p.team, s) !== -1) continue;
    const score = isqrt(dist2(s, c.base)) * weight;
    if (score >= bs || danger(c, s)) continue;
    const front = nearestPassable(world, s.x, s.y + ((s.h * S) >> 1), 'foot', p.id);
    const core = nearestPassable(world, c.base.x, c.base.y, 'foot', p.id);
    if (!front || !core || pathDistanceEstimate(world, 'foot', core.x, core.y, front.x, front.y) < 0) continue;
    best = s;
    bs = score;
  }
  return best;
}

/** Is there work for one more Engineer? */
export function wantsEngineer(c: Crew, st: Errands): boolean {
  return !!lacksEngineer(c, st) || !!captureTarget(c, st);
}

function startCapture(c: Crew, st: Errands): void {
  const free = c.engineers.filter((u) => !st.list.some((e) => e.units.includes(u.id)));
  if (!free.length) return;
  const squad = lacksEngineer(c, st);
  if (squad) {
    squad.units.push(nearestTo(free, st.sites.find((q) => q.id === squad.target)!).id);
    return;
  }
  const s = captureTarget(c, st);
  if (s && !busy(st, s.id)) {
    const eng = nearestTo(free, s);
    const e: Errand = { kind: 'capture', target: s.id, units: [eng.id], value: 0, since: c.world.tick, orderAt: c.world.tick, wave: false };
    if (c.send({ t: 'move', units: [eng.id], ...door(s) })) st.list.push(e);
    return;
  }
  // Out of work: wait at home instead of out in the field.
  const lost = free.filter((u) => !within(u, c.base, AI.gatherTiles) && !(u.order?.k === 'move' && within(u.order, c.base, AI.gatherTiles)));
  if (lost.length) c.send({ t: 'move', units: lost.map((u) => u.id), x: c.base.x, y: c.base.y, force: true });
}

function captureStep(c: Crew, st: Errands, e: Errand, eng: Unit): boolean {
  const { world, p } = c;
  const s = st.sites.find((q) => q.id === e.target);
  if (!s) return false; // destroyed
  if (siteOwner(world, p.team, s) !== -1) return leave(st, world, s.id, AI.captureLostSec); // somebody was faster
  if (danger(c, s) || fightersNear(c, eng, AI.errandGuardTiles).length || guardsAt(c, s).length) return leave(st, world, s.id, AI.errandRetrySec);
  const near = within(eng, s, AI.captureNearTiles) && teamSeesRect(world, p.team, s.tx, s.ty, s.w, s.h);
  if (near) {
    if (eng.order?.k !== 'capture') c.send({ t: 'capture', units: [eng.id], target: s.id });
  } else if (!eng.order && world.tick - e.orderAt >= AI.reorderSec * T && c.send({ t: 'move', units: [eng.id], ...door(s) })) e.orderAt = world.tick;
  return true;
}

// ------------------------------------------------------------------------------------------ the commander's own
/**
 * What the commander should fetch: a Core Vault (only commanders and Harvesters can), or a cache or Relic nobody else of
 * its own is after, unless something that can shoot it down waits there. Keeps the current job while it is good.
 */
export function pickJob(c: Crew, st: Errands, u: Unit, calm: boolean): KnownPickup | null {
  const { world } = c;
  if (u.hp * 100 < u.maxHp * (st.job ? AI.cmdrJobHpPct : AI.tripMinHpPct)) {
    if (st.job) leave(st, world, st.job, AI.errandRetrySec);
    return null;
  }
  let best: KnownPickup | null = null;
  let bs = Infinity;
  for (const k of st.pickups.values()) {
    if (k.own || st.skip.has(k.id)) continue;
    const vault = k.kind === 'vault';
    const d = isqrt(dist2(u, k));
    if (vault) {
      if (k.id !== st.job && k.beaconUntil <= world.tick && d > AI.staleVaultTiles * S) continue;
    } else {
      if (!calm || !room(c, k) || !within(k, c.base, AI.cmdrJobTiles) || st.list.some((e) => e.target === k.id)) continue;
      if (k.landTick > world.tick + Math.floor(d / u.speed)) continue;
    }
    const own = c.worth([...c.home, ...c.wave].filter((q) => within(q, k, AI.errandGuardTiles)));
    if (danger(c, k, true) > own) {
      if (k.id === st.job) leave(st, world, k.id, AI.recallSec);
      continue;
    }
    const score = d - (vault ? AI.vaultPullTiles * S : 0) - (k.id === st.job ? AI.stickTiles * S : 0);
    if (score < bs) {
      bs = score;
      best = k;
    }
  }
  return best;
}
