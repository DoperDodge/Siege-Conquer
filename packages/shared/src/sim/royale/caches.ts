// Orbital Caches (§13.2): supply drops announced 45 s ahead with an exact marker for everyone, landing on valid
// land ≥ 25 tiles from any core, weighted toward the ground between players. Claimed by any unit or commander
// channeling 4 s within 1 tile (behavior.ts / commander.ts); the roll is resolved here, inside grantPickup.
import { CACHES, COMBAT, RELICS_MAX_HELD } from '../../data/constants';
import { RELIC_IDS } from '../../data/relics';
import { COMMON_ROSTER, GUARDIAN_ROSTER, rosterFor, unitDef, unitRole } from '../../data/registry';
import { TERRAIN } from '../../data/terrain';
import type { MapDef, MaterialId } from '../../data/types';
import { MILLI, SUB_PER_TILE, dist, secToTicks } from '../../math/fixed';
import type { Rng } from '../../math/prng';
import { damageArea } from '../damage';
import { moveClassOf, nearestPassable } from '../nav';
import { setPickupResolver, spawnCache } from '../pickups';
import { brExtrasEnabled, type LobbySettings } from '../settings';
import { NEUTRAL, type Pickup, type World } from '../types';
import { unitValueMilli, rankedMaxHp } from '../veterancy';
import { coreOf, emit, matchSec, spawnUnit, vox, voxAll } from '../world';
import { intelPings } from './locator';

const SUB = SUB_PER_TILE;

/** Orbital Caches are on in this lobby (the setting, and only in modes with the battle-royale extras). */
export function cachesOn(settings: LobbySettings): boolean {
  return settings.orbitalCaches !== 'off' && brExtrasEnabled(settings);
}

export function cachesEnabled(world: World): boolean {
  return cachesOn(world.settings);
}

function frequency(settings: LobbySettings): { intervalPct: number; extra: number } {
  const f = settings.orbitalCaches;
  return f === 'off' ? CACHES.frequency.normal : CACHES.frequency[f];
}

/** Seconds between waves (§13.2 by map class, scaled by the lobby's Orbital Caches setting). */
export function cacheIntervalSec(settings: LobbySettings, def: MapDef): number {
  return Math.floor((CACHES.intervalSec[def.sizeClass] * frequency(settings).intervalPct) / 100);
}

/** Ticks between waves. */
export function cacheIntervalTicks(world: World): number {
  return secToTicks(cacheIntervalSec(world.settings, world.mapDef));
}

/** Caches per wave (Worldscar 4). */
export function cachesPerWave(world: World): number {
  const base = world.mapDef.isWorldscar ? CACHES.perWaveWorldscar : CACHES.perWave[world.mapDef.sizeClass];
  return base + frequency(world.settings).extra;
}

/**
 * The tick the next cache wave lands (its announcement + 45 s; a wave may already be in the air), for HUD countdowns,
 * from the same schedule as cachesTick. −1 when caches are off. A wave with no valid spot never comes, which a
 * countdown can't know.
 */
export function nextCacheLandingTick(settings: LobbySettings, def: MapDef, touchdownTick: number, tick: number): number {
  if (!cachesOn(settings)) return -1;
  const first = touchdownTick + secToTicks(CACHES.firstWaveSec) + secToTicks(CACHES.announceSec);
  if (tick <= first) return first;
  const iv = secToTicks(cacheIntervalSec(settings, def));
  return first + Math.ceil((tick - first) / iv) * iv;
}

// ------------------------------------------------------------------------------------------ landing spots
function landableTile(world: World, tx: number, ty: number): boolean {
  const i = ty * world.map.width + tx;
  return TERRAIN[world.map.terrain[i]].landable && world.occ[i] === 0;
}

interface Spot {
  x: number;
  y: number;
  w: number;
}

/**
 * "Between players" weight (D-BR-5): with d1 ≤ d2 the distances to the two nearest living cores, a spot whose
 * d1/d2 is near 1 sits between two bases; one deep in a single player's backyard scores near 0.
 */
function betweenWeight(cores: { x: number; y: number }[], x: number, y: number): number {
  if (cores.length < 2) return 1;
  let d1 = Infinity;
  let d2 = Infinity;
  for (const c of cores) {
    const d = dist(c.x, c.y, x, y);
    if (d < d1) {
      d2 = d1;
      d1 = d;
    } else if (d < d2) d2 = d;
  }
  const r = d2 > 0 ? Math.floor((100 * d1) / d2) : 100;
  return 1 + Math.floor((r * r) / 100);
}

function weightedPick(rng: Rng, spots: Spot[]): Spot {
  let total = 0;
  for (const s of spots) total += s.w;
  let r = rng.int(total);
  for (const s of spots) {
    if (r < s.w) return s;
    r -= s.w;
  }
  return spots[spots.length - 1];
}

/**
 * Up to `n` landing spots: valid land, ≥ 25 tiles from every living core, spread apart within the wave, weighted
 * toward the ground between players. Fewer when the map has no room.
 */
export function pickCacheSpots(world: World, n: number): { x: number; y: number }[] {
  const rng = world.rng.caches;
  const { width: W, height: H } = world.map;
  const m = CACHES.edgeMargin;
  const cores: { x: number; y: number }[] = [];
  for (const p of world.players) {
    if (!p.alive) continue;
    const c = coreOf(world, p.id);
    if (c) cores.push({ x: c.x, y: c.y });
  }
  const minCore = CACHES.minDistFromCore * SUB;
  const spacing = CACHES.waveSpacing * SUB;
  const out: { x: number; y: number }[] = [];
  for (let k = 0; k < n; k++) {
    const cands: Spot[] = [];
    for (let t = 0; t < CACHES.spotTries && cands.length < CACHES.spotCandidates; t++) {
      const tx = rng.range(m, W - 1 - m);
      const ty = rng.range(m, H - 1 - m);
      if (!landableTile(world, tx, ty)) continue;
      const x = tx * SUB + (SUB >> 1);
      const y = ty * SUB + (SUB >> 1);
      let ok = true;
      for (const c of cores) {
        const dx = c.x - x;
        const dy = c.y - y;
        if (dx * dx + dy * dy < minCore * minCore) {
          ok = false;
          break;
        }
      }
      for (const o of out) {
        const dx = o.x - x;
        const dy = o.y - y;
        if (ok && dx * dx + dy * dy < spacing * spacing) ok = false;
      }
      if (ok) cands.push({ x, y, w: betweenWeight(cores, x, y) });
    }
    if (!cands.length) break;
    const s = weightedPick(rng, cands);
    out.push({ x: s.x, y: s.y });
  }
  return out;
}

function rollContents(rng: Rng): string {
  let total = 0;
  for (const r of CACHES.rolls) total += r.weight;
  let v = rng.int(total);
  for (const r of CACHES.rolls) {
    if (v < r.weight) return r.kind;
    v -= r.weight;
  }
  return CACHES.rolls[0].kind;
}

// ------------------------------------------------------------------------------------------ waves
/** Announce a wave: caches appear with their landing tick; everyone gets the marker, a VOX line and an alert. */
export function announceWave(world: World): number {
  const spots = pickCacheSpots(world, cachesPerWave(world));
  if (!spots.length) return 0;
  const landTick = world.tick + secToTicks(CACHES.announceSec);
  for (const s of spots) spawnCache(world, s.x, s.y, rollContents(world.rng.caches), landTick);
  world.timers.cachesAirborne = (world.timers.cachesAirborne ?? 0) + spots.length;
  voxAll(world, 'Orbital cache inbound.');
  for (const p of world.players) emit(world, { t: 'alert', to: p.id, kind: 'cache', x: spots[0].x, y: spots[0].y });
  return spots.length;
}

/**
 * Touchdown: 300 damage to anything underneath (ground units and structures), a big impact everyone can hear. Built over
 * since it was announced? It slides off to the nearest open ground, so that ground units can get at it (D-BR-29).
 */
function land(world: World, pk: Pickup): void {
  damageArea(world, pk.x, pk.y, Math.round(CACHES.impactRadius * SUB), CACHES.impactDamage, { type: 'kinetic', attackerOwner: -1, trueDamage: true, environment: true });
  if (world.occ[Math.floor(pk.y / SUB) * world.map.width + Math.floor(pk.x / SUB)] !== 0) {
    const spot = nearestPassable(world, pk.x, pk.y, 'wheeled', NEUTRAL);
    if (spot) {
      pk.x = spot.x;
      pk.y = spot.y;
    }
  }
  emit(world, { t: 'fx', id: 'cache_impact', x: pk.x, y: pk.y });
  emit(world, { t: 'sound', id: 'cache_impact', x: pk.x, y: pk.y, big: true });
}

/** First wave at 6:00 (announced; it lands 45 s later), then every interval (§3.1, §13.2). */
export function cachesTick(world: World): void {
  if (!cachesEnabled(world)) return;
  if (world.timers.cacheNext === undefined) world.timers.cacheNext = world.touchdownTick + secToTicks(CACHES.firstWaveSec);
  if (world.tick >= world.timers.cacheNext) {
    announceWave(world);
    world.timers.cacheNext += cacheIntervalTicks(world);
  }
  if (!world.timers.cachesAirborne) return;
  for (const pk of world.pickups.values()) {
    if (pk.kind !== 'cache' || pk.landTick !== world.tick) continue;
    world.timers.cachesAirborne--;
    land(world, pk);
  }
}

// ------------------------------------------------------------------------------------------ contents (resolved on claim)
/** 0..span along the first-wave → scaleEndSec ramp (D-BR-4). */
function ramp(world: World): { num: number; span: number } {
  const span = Math.max(1, CACHES.scaleEndSec - CACHES.firstWaveSec);
  const num = Math.max(0, Math.min(span, matchSec(world) - CACHES.firstWaveSec));
  return { num, span };
}

/** Cash roll in milli-$: $1,500 at the first wave rising linearly to $4,000 at 30:00. */
export function cacheCashMilli(world: World): number {
  const { num, span } = ramp(world);
  return (CACHES.cashMin + Math.floor(((CACHES.cashMax - CACHES.cashMin) * num) / span)) * MILLI;
}

/** Material crate in milli: the base crate scaled by the same factor as the cash roll. */
export function cacheCrateMilli(world: World): Partial<Record<MaterialId, number>> {
  const cash = cacheCashMilli(world) / MILLI;
  const out: Partial<Record<MaterialId, number>> = {};
  for (const [m, n] of Object.entries(CACHES.materialCrate)) out[m as MaterialId] = Math.floor(((n ?? 0) * MILLI * cash) / CACHES.cashMin);
  return out;
}

/** Combat units the player could field at a tier: its faction roster without the common and Guardian units. */
function reinforcementPool(world: World, pid: number, tier: number): string[] {
  const p = world.players[pid];
  return rosterFor(p.faction).filter((id) => {
    const role = unitRole(id);
    if (COMMON_ROSTER.includes(role) || GUARDIAN_ROSTER.includes(role)) return false;
    const d = unitDef(id);
    if (d.tier !== tier || d.weapons.length === 0) return false;
    if (d.flags?.includes('harvester') || d.flags?.includes('commander')) return false;
    return d.producedAt === 'barracks' || d.producedAt === 'war_factory';
  });
}

/** Reinforcements: 3 Veteran ground units from the T2 roster (T1 without a Tech Lab), at the cache (D-BR-8). */
export function spawnReinforcements(world: World, pid: number, x: number, y: number): number {
  const p = world.players[pid];
  let pool = reinforcementPool(world, pid, p.tech.has('tech_lab') ? 2 : 1);
  if (!pool.length) pool = reinforcementPool(world, pid, 1);
  if (!pool.length) return 0;
  let n = 0;
  for (let i = 0; i < CACHES.reinforcements; i++) {
    const def = world.rng.caches.pick(pool);
    const u = spawnUnit(world, def, pid, x, y);
    const spot = nearestPassable(world, x, y, moveClassOf(u), pid);
    if (spot) {
      u.x = spot.x;
      u.y = spot.y;
    }
    u.rank = CACHES.reinforcementRank as 0 | 1 | 2 | 3;
    u.xp = unitValueMilli(def) * COMBAT.veterancy[u.rank].xpMult;
    u.maxHp = rankedMaxHp(world, u);
    u.hp = u.maxHp;
    emit(world, { t: 'fx', id: 'reinforce', x: u.x, y: u.y, owner: pid });
    n++;
  }
  return n;
}

/** Hand a relic to the player if a slot is free (§13.3: up to 2). */
function giveRelic(world: World, pid: number, relic: string): boolean {
  const p = world.players[pid];
  if (p.relics.length >= RELICS_MAX_HELD) {
    vox(world, pid, 'Relic slots full.', 10);
    return false;
  }
  p.relics.push(relic);
  vox(world, pid, 'Relic acquired.');
  return true;
}

/** grantPickup hook for caches: fill cash/materials, or hand out a relic, units or Intel pings. */
export function resolveCache(world: World, pk: Pickup, pid: number): boolean {
  switch (pk.roll) {
    case 'cash':
      pk.cash = cacheCashMilli(world);
      vox(world, pid, 'Cache secured.');
      return true;
    case 'materials':
      pk.materials = cacheCrateMilli(world);
      vox(world, pid, 'Cache secured.');
      return true;
    case 'relic': {
      const relic = pk.relic ?? world.rng.relics.pick(RELIC_IDS);
      if (giveRelic(world, pid, relic)) return true;
      // Nobody's slot is free: the relic stays on the ground for whoever can carry it (D-BR-6).
      pk.kind = 'relic';
      pk.relic = relic;
      pk.roll = undefined;
      return false;
    }
    case 'reinforcements':
      spawnReinforcements(world, pid, pk.x, pk.y);
      vox(world, pid, 'Reinforcements have arrived.');
      return true;
    case 'intel':
      intelPings(world, pid, pk.x, pk.y);
      vox(world, pid, 'Intel acquired.');
      return true;
    default:
      return true;
  }
}

/** grantPickup hook for ground relics. */
export function resolveRelic(world: World, pk: Pickup, pid: number): boolean {
  return !pk.relic || giveRelic(world, pid, pk.relic);
}

setPickupResolver('cache', resolveCache);
setPickupResolver('relic', resolveRelic);
