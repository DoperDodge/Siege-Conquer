// When a bot spends a Relic (§13.3, §24 "Royale"). Each one waits for the moment it was made for, and is content with
// less while both slots are full, so that there is room for the next find. Nothing here looks past the fog: a strike
// counts what is in sight or remembered, gold is seeded on ground the bot sees, and an enemy's Locator is one it saw.
import { AI } from '../data/ai';
import { COMMANDER, LOCATOR_FIRST_PULSE_SEC, RELIC_EFFECTS, RELICS_MAX_HELD } from '../data/constants';
import { structureDef, structureRole } from '../data/registry';
import { Ore } from '../data/terrain';
import { secToTicks, SUB_PER_TILE } from '../math/fixed';
import { NON_ORE_TERRAIN } from '../mapgen/generate';
import type { Command } from '../sim/commands';
import { mainGrid } from '../sim/grid';
import { locatorOf, locatorPaused } from '../sim/royale/locator';
import { prototypeDef } from '../sim/royale/relics';
import type { Structure, Unit } from '../sim/types';
import { costValueMilli, unitValueMilli } from '../sim/veterancy';
import { tileVisible } from '../sim/visibility';
import { areEnemies } from '../sim/world';
import type { Crew, Pt } from './errands';
import { type Fix, isExact } from './intel';

const S = SUB_PER_TILE;

/** An enemy structure the team knows of. */
export interface KnownStructure extends Pt {
  id: number;
  def: string;
  owner: number;
}

/** The crew of the errands, and how things stand. */
export interface RelicCrew extends Crew {
  structs: readonly KnownStructure[];
  /** Where raiders are (null = home is calm), what they are worth in a fight ($), and everybody who defends the base. */
  threat: Pt | null;
  raiders: number;
  guard: number;
  fixes: ReadonlyMap<number, Fix>;
  /** The enemy the army is after (−1 = none yet). */
  foe: number;
  /** What the army at home is short of its next wave ($; Infinity while it isn't waiting for one). */
  short: number;
}

type Target = { x?: number; y?: number; player?: number };

const dist2 = (a: Pt, b: Pt): number => (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y);
const within = (a: Pt, b: Pt, tiles: number): boolean => dist2(a, b) <= (tiles * S) ** 2;
const structureValue = (def: string): number => Math.floor(costValueMilli(structureDef(def).cost) / 1000);

/** The Relic to use right now, if this is the moment for one of them. */
export function relicUse(c: RelicCrew): Command | null {
  const full = c.p.relics.length >= RELICS_MAX_HELD;
  for (const slot of [0, 1] as const) {
    const relic = c.p.relics[slot];
    const at = relic ? aim(c, relic, full ? 1 : 0) : null;
    if (at) return { t: 'relic_use', slot, ...at };
  }
  return null;
}

/** `full` picks the second number of a pair in `AI.relics`: what is enough while both slots are taken. */
function aim(c: RelicCrew, relic: string, full: 0 | 1): Target | null {
  switch (relic) {
    case 'orbital_strike':
      return strike(c, AI.relics.strikeMin[full]);
    case 'cloak_field':
      return cloak(c, AI.relics.cloakMin[full]);
    case 'chrono_battery':
      return battery(c, full);
    case 'prototype_walker':
      return prototypeDef(c.p) && (commanderNear(c, c.base, AI.relics.homeTiles) || c.wave.some((u) => commanderNear(c, u, AI.relics.waveTiles))) ? {} : null;
    case 'phase_scanner':
      return scanner(c, full);
    case 'nanite_cloud':
      return nanites(c, AI.relics.healMin[full]);
    case 'signal_scrambler':
      return scramble(c);
    case 'gold_seeder':
      return seed(c);
    case 'mercenary_contract':
      return mercs(c, full);
    default:
      return null;
  }
}

// ------------------------------------------------------------------------------------------ Orbital Strike
/** Its effect on something worth `value` with `hp` left: all of it, or the share of HP it loses. */
function loss(value: number, hp: number, maxHp: number): number {
  const { damage } = RELIC_EFFECTS.orbitalStrike;
  return hp <= damage ? value : Math.floor((value * damage) / Math.max(1, maxHp));
}

/** What a strike on a point costs the enemy ($), as far as the bot can tell. A Core it brings down decides everything. */
export function strikeWorth(c: RelicCrew, at: Pt): number {
  const r2 = (RELIC_EFFECTS.orbitalStrike.radius * S) ** 2;
  const ghosts = c.world.vision[c.p.team].ghosts;
  let v = 0;
  for (const u of c.foes) {
    if (dist2(u, at) > r2) continue;
    v += u.isCommander ? COMMANDER.killBounty[c.world.players[u.owner].coreTier] : loss(Math.floor(unitValueMilli(u.def) / 1000), u.hp, u.maxHp);
  }
  for (const k of c.structs) {
    const g = ghosts.get(k.id);
    if (!g) continue;
    const [w, h] = [(g.w ?? 1) * S, (g.h ?? 1) * S];
    const dx = Math.max(0, Math.abs(k.x - at.x) - w / 2);
    const dy = Math.max(0, Math.abs(k.y - at.y) - h / 2);
    if (dx * dx + dy * dy > r2) continue;
    if (structureRole(k.def) === 'core') v += g.hp <= RELIC_EFFECTS.orbitalStrike.damage ? AI.relics.coreKill : 0;
    else v += loss(structureValue(k.def), g.hp, g.maxHp);
  }
  return v;
}

/** The best spot in sight, if it is worth it: on one of the enemies, with whatever stands around it. */
function strike(c: RelicCrew, min: number): Target | null {
  const W = c.world.map.width;
  let best: Pt | null = null;
  let bv = min - 1;
  for (const at of [...c.foes, ...c.structs]) {
    if (!tileVisible(c.world, c.p.team, Math.floor(at.y / S) * W + Math.floor(at.x / S))) continue;
    const v = strikeWorth(c, at);
    if (v <= bv) continue;
    bv = v;
    best = at;
  }
  return best && { x: best.x, y: best.y };
}

// ------------------------------------------------------------------------------------------ the base under attack
/** More raiders than the defenders can handle: they lose sight of everything they were shooting at. */
function cloak(c: RelicCrew, min: number): Target | null {
  if (!c.threat || c.raiders < min || c.raiders * 100 < c.guard * AI.relics.cloakPct) return null;
  if (within(c.threat, c.base, AI.relics.cloakCoreTiles)) return { x: c.base.x, y: c.base.y };
  let best: Structure | null = null;
  for (const s of mine(c)) if (!best || dist2(s, c.threat) < dist2(best, c.threat)) best = s;
  return best && { x: best.x, y: best.y };
}

/** Turrets and Guardians fight as well as the power allows; without a fight a brownout is only worth the free slot. */
function battery(c: RelicCrew, full: 0 | 1): Target | null {
  const g = mainGrid(c.world, c.p.id);
  if (!g || g.satisfaction >= AI.relics.lowPowerPct * 10_000) return null;
  return full || c.raiders >= AI.fightMin ? {} : null;
}

/** When the Core is in danger, or when there is enough to mend all over the base. */
function nanites(c: RelicCrew, min: number): Target | null {
  const { healPct } = RELIC_EFFECTS.naniteCloud;
  if (c.p.fx.nanite) return null;
  let worth = 0;
  for (const s of mine(c)) {
    if (s.hp >= s.maxHp) continue;
    if (s.id === c.p.coreId && c.threat && s.hp * 100 < s.maxHp * AI.relics.corePct) return {};
    worth += Math.floor((structureValue(s.def) * Math.min(s.maxHp - s.hp, Math.floor((s.maxHp * healPct) / 100))) / s.maxHp);
  }
  return worth >= min ? {} : null;
}

/** Six guns for three minutes: against raiders the guard isn't sure to beat, or as the last bit of the next wave. */
function mercs(c: RelicCrew, full: 0 | 1): Target | null {
  if (c.threat) return c.raiders >= AI.fightMin && c.raiders * 100 >= c.guard * AI.relics.mercPct && commanderNear(c, c.threat, AI.relics.homeTiles) ? {} : null;
  if (c.world.phase !== 'live' || !commanderNear(c, c.rally, AI.gatherTiles)) return null;
  let worth = 0;
  for (const [def, n] of RELIC_EFFECTS.mercenaryContract.units) worth += n * Math.floor(unitValueMilli(def) / 1000);
  return c.short <= worth * (full + 1) ? {} : null;
}

// ------------------------------------------------------------------------------------------ finding and hiding
/** The next pulse of a working Locator counts, as long as there is an enemy whose Core it doesn't know. */
function scanner(c: RelicCrew, full: 0 | 1): Target | null {
  const loc = locatorOf(c.world, c.p.id);
  if (!loc || c.p.phaseScannerArmed || locatorPaused(c.world, c.p, loc)) return null;
  return full || others(c).some((id) => { const f = c.fixes.get(id); return !f || !isExact(f); }) ? {} : null;
}

/** Someone it has a ping on: whoever it saw a Locator at, else the enemy it is after, else the nearest one. */
function scramble(c: RelicCrew): Target | null {
  if (c.world.tick < c.world.graceEndTick + secToTicks(LOCATOR_FIRST_PULSE_SEC)) return null; // nobody has one before that
  const seen = new Set(c.structs.filter((k) => structureRole(k.def) === 'locator_array').map((k) => k.owner));
  const rank = (id: number): number => (seen.has(id) ? 0 : id === c.foe ? 1 : 2);
  let best = -1;
  let bd = 0;
  for (const g of c.p.pings) {
    if (!others(c).includes(g.target)) continue;
    const d = dist2(g, c.base);
    if (best >= 0 && (rank(g.target) - rank(best) || d - bd) >= 0) continue;
    best = g.target;
    bd = d;
  }
  return best < 0 ? null : { player: best };
}

// ------------------------------------------------------------------------------------------ Gold Seeder
/** Open ground in sight, a short drive from a Refinery and clear of the Core, on the side away from the front. */
function seed(c: RelicCrew): Target | null {
  const { world } = c;
  const m = world.map;
  const { seedTiles: [near, far], seedCoreTiles, seedRoom } = AI.relics;
  const open = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= m.width || y >= m.height) return false;
    const i = y * m.width + x;
    return tileVisible(world, c.p.team, i) && !NON_ORE_TERRAIN.has(m.terrain[i]) && m.ore[i] === Ore.None && !world.occ[i] && !m.tempTerrain.has(i);
  };
  let best: Pt | null = null;
  let bs = -Infinity;
  for (const s of mine(c)) {
    if (structureRole(s.def) !== 'refinery' || s.state !== 'active') continue;
    const cx = Math.floor(s.x / S);
    const cy = Math.floor(s.y / S);
    for (let y = cy - far; y <= cy + far; y++) {
      for (let x = cx - far; x <= cx + far; x++) {
        const at = { x: x * S + S / 2, y: y * S + S / 2 };
        if (!open(x, y) || within(at, s, near) || !within(at, s, far) || within(at, c.base, seedCoreTiles)) continue;
        // The closer to the Refinery and the farther from the front, the better.
        const score = dist2(at, c.rally) - 4 * dist2(at, s);
        if (score <= bs) continue;
        let n = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (open(x + dx, y + dy)) n++;
        if (n < seedRoom) continue;
        bs = score;
        best = at;
      }
    }
  }
  return best && { x: best.x, y: best.y };
}

// ------------------------------------------------------------------------------------------ helpers
/** Its own standing structures. */
function mine(c: RelicCrew): Structure[] {
  const out: Structure[] = [];
  for (const s of c.world.structures.values()) if (s.owner === c.p.id && s.hp > 0 && (s.state === 'active' || s.state === 'building')) out.push(s);
  return out;
}

function others(c: RelicCrew): number[] {
  return c.world.players.filter((q) => q.alive && areEnemies(c.world, c.p.id, q.id)).map((q) => q.id);
}

/** Summoned units appear at the commander; while that is down, at the Core. */
function commanderNear(c: RelicCrew, at: Pt, tiles: number): boolean {
  const u: Unit | undefined = c.world.units.get(c.p.commanderId);
  return within(u && u.hp > 0 ? u : c.base, at, tiles);
}
