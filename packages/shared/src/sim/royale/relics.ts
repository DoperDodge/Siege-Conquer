// Relics (§13.3): one-use power items, up to 2 held (Y / Shift+Y). RELIC_USE {slot, x?, y?, player?} spends the
// relic only if its effect can start; otherwise it stays in its slot with a VOX (D-BR-14).
//
// Relic Sites: each is guarded by ~1,500 HP of Sentinels (neutral guards on posts around it). Clearing them drops
// a Relic on the site, claimed like a cache, and the site re-arms 8 min later (D-BR-15). Off without the battle
// royale extras (Classic, Duel).
import { ECON, RELIC_EFFECTS, RELIC_SITE } from '../../data/constants';
import { rosterFor, structureDef, unitDef } from '../../data/registry';
import { RELIC_IDS } from '../../data/relics';
import { Ore } from '../../data/terrain';
import { MILLI, SUB_PER_TILE, secToTicks } from '../../math/fixed';
import { NON_ORE_TERRAIN, growBlob } from '../../mapgen/generate';
import { damageArea } from '../damage';
import { mainGrid } from '../grid';
import { moveClassOf, nearestPassable } from '../nav';
import { spawnRelicPickup } from '../pickups';
import { brExtrasEnabled } from '../settings';
import { defineCommand } from '../systems/apply';
import type { Player, Structure, Unit, World } from '../types';
import { NEUTRAL } from '../types';
import { tileExplored, tileVisible } from '../visibility';
import { areEnemies, coreOf, emit, inBounds, spawnUnit, vox } from '../world';
import { startRelaunch } from './relaunch';

const SUB = SUB_PER_TILE;

interface Target {
  x?: number;
  y?: number;
  player?: number;
}

/** A point target on the map, as a tile index (or −1). */
function targetTile(world: World, t: Target): number {
  if (t.x === undefined || t.y === undefined) return -1;
  const tx = Math.floor(t.x / SUB);
  const ty = Math.floor(t.y / SUB);
  return inBounds(world, tx, ty) ? ty * world.map.width + tx : -1;
}

/** Where summoned units appear: the commander, else the Core. */
function summonPoint(world: World, p: Player): { x: number; y: number } | null {
  const u = world.units.get(p.commanderId);
  if (u && u.hp > 0) return { x: u.x, y: u.y };
  const c = coreOf(world, p.id);
  return c ? { x: c.x, y: c.y + 3 * SUB } : null;
}

function summon(world: World, p: Player, def: string, x: number, y: number): Unit {
  const u = spawnUnit(world, def, p.id, x, y);
  const spot = nearestPassable(world, x, y, moveClassOf(u), p.id);
  if (spot) {
    u.x = spot.x;
    u.y = spot.y;
  }
  emit(world, { t: 'fx', id: 'reinforce', x: u.x, y: u.y, owner: p.id });
  return u;
}

// ------------------------------------------------------------------------------------------ effects
/** Orbital Strike Beacon: 1,500 true damage in radius 3 (ground and air, enemies only) where the team sees. */
function orbitalStrike(world: World, p: Player, t: Target): boolean {
  const tile = targetTile(world, t);
  if (tile < 0 || !tileVisible(world, p.team, tile)) return false;
  const { damage, radius } = RELIC_EFFECTS.orbitalStrike;
  damageArea(world, t.x!, t.y!, radius * SUB, damage, { type: 'explosive', attackerOwner: p.id, trueDamage: true, includeAir: true });
  emit(world, { t: 'fx', id: 'orbital_strike', x: t.x!, y: t.y!, owner: p.id, r: radius });
  emit(world, { t: 'sound', id: 'orbital_strike', x: t.x!, y: t.y!, big: true });
  return true;
}

/** Cloak Field: own structures within radius 10 of the point vanish from enemy sight for 90 s. */
function cloakField(world: World, p: Player, t: Target): boolean {
  if (targetTile(world, t) < 0) return false;
  const { radius, sec } = RELIC_EFFECTS.cloakField;
  const r = radius * SUB;
  const until = world.tick + secToTicks(sec);
  let n = 0;
  for (const s of world.structures.values()) {
    if (s.owner !== p.id || s.state === 'plan' || s.hp <= 0) continue;
    const dx = s.x - t.x!;
    const dy = s.y - t.y!;
    if (dx * dx + dy * dy > r * r) continue;
    s.fx.cloakUntil = Math.max(s.fx.cloakUntil ?? 0, until);
    n++;
  }
  if (!n) return false;
  emit(world, { t: 'fx', id: 'cloak_field', x: t.x!, y: t.y!, owner: p.id, r: radius });
  return true;
}

/** Chrono Battery: Main Grid at 100% for 60 s without draining, batteries filled. */
function chronoBattery(world: World, p: Player): boolean {
  const g = mainGrid(world, p.id);
  if (!g) return false;
  p.fx.chronoUntil = world.tick + secToTicks(RELIC_EFFECTS.chronoBattery.sec);
  for (const s of g.members) {
    const cap = (structureDef(s.def).batteryPU ?? 0) * MILLI;
    if (cap > 0) s.batteryStored = cap;
  }
  const c = coreOf(world, p.id);
  if (c) emit(world, { t: 'fx', id: 'chrono_battery', x: c.x, y: c.y, owner: p.id });
  return true;
}

/** Prototype Walker: the faction's T3 walker at the commander, even without T3 tech. */
export function prototypeDef(p: Player): string | undefined {
  const roster = rosterFor(p.faction);
  const t3 = roster.filter((id) => unitDef(id).tier === 3 && unitDef(id).weapons.length > 0 && !unitDef(id).flags?.includes('guardian'));
  return t3.find((id) => unitDef(id).archetype === 't3') ?? t3.sort((a, b) => (unitDef(b).cost.cash ?? 0) - (unitDef(a).cost.cash ?? 0) || (a < b ? -1 : 1))[0];
}

function prototypeWalker(world: World, p: Player): boolean {
  const def = prototypeDef(p);
  const at = summonPoint(world, p);
  if (!def || !at) return false;
  summon(world, p, def, at.x, at.y);
  return true;
}

/** Nanite Cloud: every own structure heals 3% of max HP each second for 10 s (30%). */
function naniteCloud(world: World, p: Player): boolean {
  p.fx.nanite = { start: world.tick, until: world.tick + secToTicks(RELIC_EFFECTS.naniteCloud.sec) };
  const c = coreOf(world, p.id);
  if (c) emit(world, { t: 'fx', id: 'nanite_cloud', x: c.x, y: c.y, owner: p.id });
  return true;
}

function naniteTick(world: World, p: Player): void {
  const n = p.fx.nanite as { start: number; until: number } | undefined;
  if (!n) return;
  if (world.tick > n.until) {
    delete p.fx.nanite;
    return;
  }
  const since = world.tick - n.start;
  if (since <= 0 || since % 20 !== 0) return;
  const { healPct, sec } = RELIC_EFFECTS.naniteCloud;
  for (const s of world.structures.values()) {
    if (s.owner !== p.id || s.hp <= 0 || s.hp >= s.maxHp || (s.state !== 'active' && s.state !== 'building')) continue;
    s.hp = Math.min(s.maxHp, s.hp + Math.floor((s.maxHp * healPct) / (100 * sec)));
  }
}

/** Signal Scrambler: a player you hold a ping on loses their Locator for 5 min (the countdown holds). */
function signalScrambler(world: World, p: Player, t: Target): boolean {
  const q = t.player !== undefined ? world.players[t.player] : undefined;
  if (!q || !q.alive || !areEnemies(world, p.id, q.id) || !p.pings.some((g) => g.target === q.id)) return false;
  q.locatorOfflineUntil = Math.max(q.locatorOfflineUntil, world.tick + secToTicks(RELIC_EFFECTS.signalScrambler.sec));
  vox(world, q.id, 'Locator offline.');
  emit(world, { t: 'alert', to: q.id, kind: 'locator_offline', x: 0, y: 0 });
  return true;
}

/** Gold Seeder: a 16-tile gold vein with one Vein Heart, grown from an explored, open tile. */
function goldSeeder(world: World, p: Player, t: Target): boolean {
  const start = targetTile(world, t);
  const m = world.map;
  const ok = (i: number) => !NON_ORE_TERRAIN.has(m.terrain[i]) && m.ore[i] === Ore.None && world.occ[i] === 0 && !m.tempTerrain.has(i);
  if (start < 0 || !tileExplored(world, p.team, start) || !ok(start)) return false;
  const blob = growBlob(m, start, RELIC_EFFECTS.goldSeeder.tiles, world.rng.relics, ok);
  const amount = (world.mapDef.sizeClass === 'S' || world.mapDef.sizeClass === 'M' ? ECON.goldTileAmountSM : ECON.goldTileAmountLXL) * MILLI;
  for (const i of blob) {
    m.ore[i] = Ore.Gold;
    m.oreAmount[i] = amount;
    m.oreCap[i] = amount;
  }
  m.veinHeart[blob[world.rng.relics.int(blob.length)]] = 1;
  m.version++;
  emit(world, { t: 'fx', id: 'gold_seeder', x: t.x!, y: t.y!, owner: p.id });
  return true;
}

/** Mercenary Contract: a rifle squad and 2 gun jeeps fight for you for 3 min, then leave. */
function mercenaryContract(world: World, p: Player): boolean {
  const at = summonPoint(world, p);
  if (!at) return false;
  const until = world.tick + secToTicks(RELIC_EFFECTS.mercenaryContract.sec);
  const ring = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -2], [0, 2], [-2, 0], [2, 0]];
  let k = 0;
  for (const [def, n] of RELIC_EFFECTS.mercenaryContract.units) {
    for (let i = 0; i < n; i++, k++) {
      const [dx, dy] = ring[k % ring.length];
      summon(world, p, def, at.x + dx * SUB, at.y + dy * SUB).expiresTick = until;
    }
  }
  return true;
}

/** Apply a relic's effect; false = nothing happened (bad or missing target), so the relic is kept. */
export function applyRelic(world: World, p: Player, relic: string, t: Target): boolean {
  switch (relic) {
    case 'orbital_strike':
      return orbitalStrike(world, p, t);
    case 'cloak_field':
      return cloakField(world, p, t);
    case 'chrono_battery':
      return chronoBattery(world, p);
    case 'prototype_walker':
      return prototypeWalker(world, p);
    case 'phase_scanner':
      p.phaseScannerArmed = true;
      return true;
    case 'nanite_cloud':
      return naniteCloud(world, p);
    case 'signal_scrambler':
      return signalScrambler(world, p, t);
    case 'gold_seeder':
      return goldSeeder(world, p, t);
    case 'mercenary_contract':
      return mercenaryContract(world, p);
    case 'emergency_thrusters':
      return t.x !== undefined && t.y !== undefined && startRelaunch(world, p, t.x, t.y, { emergency: true });
    default:
      return false;
  }
}

defineCommand('relic_use', (world, pid, cmd) => {
  const p = world.players[pid];
  if (!p.alive || (world.phase !== 'grace' && world.phase !== 'live')) return;
  const relic = p.relics[cmd.slot];
  if (!relic) return;
  if (!applyRelic(world, p, relic, { x: cmd.x, y: cmd.y, player: cmd.player })) {
    vox(world, pid, 'Invalid target.', 2);
    return;
  }
  p.relics.splice(cmd.slot, 1);
});

// ------------------------------------------------------------------------------------------ Relic Sites
/** Sentinel posts around a site's center, in units of `RELIC_SITE.postTiles`. */
export const SENTINEL_POSTS: readonly (readonly [number, number])[] = [
  [0, -1],
  [-1, 1],
  [1, 1],
];

function sentinelCount(): number {
  return Math.max(1, Math.round(RELIC_SITE.sentinelHp / unitDef(RELIC_SITE.sentinelDef).hp));
}

/** Post the Sentinels: the site is armed while any of them lives. */
function arm(world: World, s: Structure): void {
  const ids: number[] = [];
  const n = sentinelCount();
  for (let i = 0; i < n; i++) {
    const [ox, oy] = SENTINEL_POSTS[i % SENTINEL_POSTS.length];
    const x = s.x + ox * RELIC_SITE.postTiles * SUB;
    const y = s.y + oy * RELIC_SITE.postTiles * SUB;
    const u = spawnUnit(world, RELIC_SITE.sentinelDef, NEUTRAL, x, y);
    const spot = nearestPassable(world, x, y, moveClassOf(u), NEUTRAL);
    if (spot) {
      u.x = spot.x;
      u.y = spot.y;
    }
    u.fx.site = s.id;
    ids.push(u.id);
  }
  s.fx.sentinels = ids;
  emit(world, { t: 'fx', id: 'relic_site_armed', x: s.x, y: s.y });
}

/**
 * Where the Relic lies: at the foot of the site. In the middle of its 3×3 footprint no ground unit could get within a
 * claim's reach of it.
 */
function relicSpot(world: World, s: Structure): { x: number; y: number } {
  return nearestPassable(world, s.x, s.y + ((s.h * SUB) >> 1) + (SUB >> 1), 'wheeled', NEUTRAL) ?? { x: s.x, y: s.y };
}

/** Every Sentinel is down: a Relic waits in front of the site, which re-arms 8 min from now. */
function clear(world: World, s: Structure): void {
  delete s.fx.sentinels;
  s.site = { ...(s.site ?? { type: 'relic_site' }), armedTick: world.tick + secToTicks(RELIC_SITE.rearmSec) };
  const at = relicSpot(world, s);
  spawnRelicPickup(world, at.x, at.y, world.rng.relics.pick(RELIC_IDS), NEUTRAL);
  emit(world, { t: 'fx', id: 'relic_site_cleared', x: s.x, y: s.y });
}

/** Arm each Relic Site at touchdown; watch its Sentinels; re-arm 8 min after it was cleared. */
export function relicSitesTick(world: World): void {
  if (!brExtrasEnabled(world.settings) || (world.phase !== 'grace' && world.phase !== 'live')) return;
  for (const s of world.structures.values()) {
    if (s.site?.type !== 'relic_site') continue;
    const guards = s.fx.sentinels as number[] | undefined;
    if (!guards) {
      if ((s.site.armedTick ?? 0) <= world.tick) arm(world, s);
      continue;
    }
    if (!guards.some((id) => (world.units.get(id)?.hp ?? 0) > 0)) clear(world, s);
  }
}

/** Per tick: Relic Sites and running relic effects (Nanite Cloud). */
export function relicsTick(world: World): void {
  relicSitesTick(world);
  for (const p of world.players) if (p.alive && p.fx.nanite) naniteTick(world, p);
}
