// Where a base belongs (§4.1 drop picks, §13.8 Core Relaunch): bots rate places by the gold around them, near gold more
// than far gold, the copper and iron they could put drills on, and the room to build. They read the ground in areas of
// many tiles, as the Orbital View shows it to everybody (fuzzy fields, not exact tiles), and never know where the others
// will land.
import { AI, type BotLevelDef } from '../data/ai';
import { CORE_SIZE, RELAUNCH } from '../data/constants';
import { Ore, TERRAIN } from '../data/terrain';
import { isqrt, PX_PER_TILE, SUB_PER_PX, SUB_PER_TILE, TICK_RATE } from '../math/fixed';
import { Rng } from '../math/prng';
import { coreRadius, isLandable } from '../sim/systems/matchflow';
import type { Player, World } from '../sim/types';
import { tileExplored } from '../sim/visibility';
import { knownOccupant } from './base';
import type { Pt } from './errands';
import type { Circle } from './intel';

const S = SUB_PER_TILE;
const T = TICK_RATE;

/** The middle of a Core (tiles), and what the place is worth. */
export interface Place {
  x: number;
  y: number;
  worth: number;
}

/** Running totals over the map: the sum of any rectangle takes four lookups. */
interface Survey {
  w: number;
  h: number;
  gold: Int32Array;
  copper: Int32Array;
  iron: Int32Array;
  /** Tiles one can build on. */
  room: Int32Array;
}

const dist2 = (ax: number, ay: number, bx: number, by: number): number => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);

function totals(w: number, h: number, has: (i: number) => boolean): Int32Array {
  const t = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      if (has(y * w + x)) row++;
      t[(y + 1) * (w + 1) + x + 1] = t[y * (w + 1) + x + 1] + row;
    }
  }
  return t;
}

/** Look at the whole map. `gold`: count only these gold tiles (what a bot knows of later in the match). */
export function survey(world: World, gold?: ReadonlySet<number>): Survey {
  const { width: w, height: h, terrain, ore } = world.map;
  return {
    w,
    h,
    gold: totals(w, h, gold ? (i) => gold.has(i) : (i) => ore[i] === Ore.Gold),
    copper: totals(w, h, (i) => ore[i] === Ore.Copper),
    iron: totals(w, h, (i) => ore[i] === Ore.Iron),
    room: totals(w, h, (i) => TERRAIN[terrain[i]].buildable),
  };
}

/** Sum over the tiles up to `r` away from a tile, both ways. */
function around(s: Survey, t: Int32Array, cx: number, cy: number, r: number): number {
  const x0 = Math.max(0, cx - r);
  const y0 = Math.max(0, cy - r);
  const x1 = Math.min(s.w, cx + r + 1);
  const y1 = Math.min(s.h, cy + r + 1);
  const row = s.w + 1;
  return t[y1 * row + x1] - t[y0 * row + x1] - t[y1 * row + x0] + t[y0 * row + x0];
}

/** What a place is worth as a base with a Build Area of `radius` tiles. */
export function placeWorth(s: Survey, cx: number, cy: number, radius: number): number {
  const q = AI.spots;
  let v = 0;
  for (const g of q.gold) v += Math.min(g.enough, around(s, s.gold, cx, cy, g.tiles)) * g.worth;
  v += Math.min(q.copper.enough, around(s, s.copper, cx, cy, radius)) * q.copper.worth;
  v += Math.min(q.iron.enough, around(s, s.iron, cx, cy, radius)) * q.iron.worth;
  const side = 2 * radius + 1;
  const room = Math.floor((around(s, s.room, cx, cy, radius) * 100) / (side * side));
  return Math.floor((v * Math.min(100, room + q.roomSlackPct)) / 100);
}

/** Every place a Core could be put, in steps of a few tiles, that `ok` (its top-left tile) agrees to. */
function rate(world: World, s: Survey, ok: (tx: number, ty: number) => boolean): Place[] {
  const step = Math.max(AI.spots.stepTiles, Math.floor(s.w / 64));
  const half = CORE_SIZE / 2;
  const radius = coreRadius(world);
  const out: Place[] = [];
  for (let y = 0; y + CORE_SIZE <= s.h; y += step) {
    for (let x = 0; x + CORE_SIZE <= s.w; x += step) if (ok(x, y)) out.push({ x: x + half, y: y + half, worth: placeWorth(s, x + half, y + half, radius) });
  }
  return out.sort((a, b) => b.worth - a.worth || a.y - b.y || a.x - b.x);
}

// ------------------------------------------------------------------------------------------ the drop
/** The same for every bot of a match, so it is worked out once. */
const landings = new WeakMap<World, Place[]>();

/** Next to somebody of the squad who has put a pin down, and not on top of any of them (tiles). */
function besideMates(a: Pt, pins: readonly Pt[]): boolean {
  const [from, to] = AI.spots.mateTiles;
  return pins.every((n) => dist2(a.x, a.y, n.x, n.y) >= from * from) && pins.some((n) => dist2(a.x, a.y, n.x, n.y) <= to * to);
}

/**
 * The places of the map worth a drop, best first and well apart: what a player who can read a map would consider. With
 * the `pins` of teammates, those beside them, if there are any.
 */
export function dropSpots(world: World, pins: readonly Pt[] = []): Place[] {
  let all = landings.get(world);
  if (!all) landings.set(world, (all = rate(world, survey(world), (x, y) => isLandable(world, x, y))));
  const beside = all.filter((a) => besideMates(a, pins));
  const list = beside.length ? beside : all;
  const out: Place[] = [];
  for (const a of list) {
    if (a.worth <= 0 || a.worth * 100 < list[0].worth * AI.spots.choicePct) break;
    if (out.every((o) => dist2(a.x, a.y, o.x, o.y) >= AI.spots.apartTiles ** 2)) out.push(a);
  }
  return out;
}

/**
 * Where a bot wants to drop (tiles). The better a place, the more likely, but never the same one for sure: picks are
 * secret, and if everybody took the best, all but one would be sent elsewhere. A pin it has put down stays, unless its
 * squad goes somewhere else.
 */
export function dropSpot(world: World, p: Player): Pt | null {
  const pins = world.players.filter((q) => q.team === p.team && q.id !== p.id && q.dropPick).map((q) => q.dropPick!);
  if (p.dropPick && (!pins.length || besideMates(p.dropPick, pins))) return p.dropPick;
  const spots = dropSpots(world, pins);
  if (!spots.length) return null;
  let k = Rng.stream(world.seed, `drop${p.id}`).int(spots.reduce((n, a) => n + a.worth, 0));
  return spots.find((a) => (k -= a.worth) < 0)!;
}

/** When a bot puts its pin down and when it locks it in (ticks into the drop phase): who is first gets a contested spot. */
export function dropTimes(world: World, pid: number, level: BotLevelDef): { pick: number; lock: number } {
  const lock = Rng.stream(world.seed, `lock${pid}`).range(level.dropSec[0] * T, level.dropSec[1] * T);
  return { pick: Math.floor(lock / 2), lock };
}

// ------------------------------------------------------------------------------------------ Core Relaunch
export interface Flight {
  /** Gold tiles the bot knows of. */
  gold: readonly number[];
  /** What it runs from (sub-units). */
  from: Pt;
  /** Where enemies live, as far as it knows. */
  fixes: Iterable<Circle>;
  /** Spots the sim has said no to: an enemy Core the bot doesn't know of is near them. */
  refused: readonly Pt[];
  /** Enemy troops the bot has seen lately. */
  troops: Iterable<Pt>;
}

/** Pixels are fine enough here, and small enough to multiply exactly. */
const px = (a: Pt): Pt => ({ x: Math.round(a.x / SUB_PER_PX), y: Math.round(a.y / SUB_PER_PX) });

/** How far `p` is from the straight way between `a` and `b`. */
function offRoad(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(len2, (p.x - a.x) * dx + (p.y - a.y) * dy)) : 0;
  return isqrt(len2 ? dist2(p.x, p.y, a.x + Math.round((dx * t) / len2), a.y + Math.round((dy * t) / len2)) : dist2(p.x, p.y, a.x, a.y));
}

/** What is left of a place's worth (%) with trouble this near (px): `leastPct` right on it, all of it from `tiles` on. */
function keptPct(near: number, k: { tiles: number; leastPct: number }): number {
  return k.leastPct + Math.floor(((100 - k.leastPct) * Math.min(near, k.tiles * PX_PER_TILE)) / (k.tiles * PX_PER_TILE));
}

/**
 * The best known place to move the Core to: ground the team has explored, clear of everything it knows is there, away
 * from the raiders and far enough from every enemy Core it has an idea of (from all of the circle it may be in, or if
 * that leaves nothing, from the middle of it). Next to gold, but off the ways the enemies take, between their bases and
 * home from this one, and where no troops stand: whoever finds a Core that has just landed can walk over it.
 */
export function relaunchSpot(world: World, p: Player, f: Flight): Pt | null {
  const W = world.map.width;
  const q = AI.spots;
  const min = (RELAUNCH.minDistFromEnemyCore + q.enemyMarginTiles) * S;
  const fixes = [...f.fixes];
  const ends = [f.from, ...fixes].map(px);
  const troops = [...f.troops].map(px);
  const quiet = (a: Place): number => {
    const at = { x: a.x * PX_PER_TILE, y: a.y * PX_PER_TILE };
    let road = Infinity;
    for (let i = 1; i < ends.length; i++) for (let j = 0; j < i; j++) road = Math.min(road, offRoad(at, ends[i], ends[j]));
    let troop = Infinity;
    for (const u of troops) troop = Math.min(troop, isqrt(dist2(at.x, at.y, u.x, u.y)));
    return Math.floor((a.worth * keptPct(road, q.roads) * keptPct(troop, q.troops)) / 10_000);
  };
  const places = rate(world, survey(world, new Set(f.gold)), (tx, ty) => {
    const x = (tx + CORE_SIZE / 2) * S;
    const y = (ty + CORE_SIZE / 2) * S;
    if (dist2(x, y, f.from.x, f.from.y) < (q.fleeTiles * S) ** 2 || fixes.some((c) => dist2(x, y, c.x, c.y) < min * min)) return false;
    if (f.refused.some((r) => dist2(x, y, r.x, r.y) < (q.refusedTiles * S) ** 2)) return false;
    for (let j = ty; j < ty + CORE_SIZE; j++) for (let i = tx; i < tx + CORE_SIZE; i++) if (!tileExplored(world, p.team, j * W + i)) return false;
    return isLandable(world, tx, ty, (id) => knownOccupant(world, p.id, id));
  }).filter((a) => a.worth >= q.minWorth);
  const clear = places.filter((a) => fixes.every((c) => dist2(a.x * S, a.y * S, c.x, c.y) >= (min + c.r) ** 2));
  let best: Place | null = null;
  let most = -1;
  for (const a of clear.length ? clear : places) {
    const v = quiet(a);
    if (v > most) {
      best = a;
      most = v;
    }
  }
  return best && { x: best.x * S, y: best.y * S };
}
