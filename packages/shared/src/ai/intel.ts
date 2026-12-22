// What a bot knows about where its enemies live (§6, §12.1, §13.1, §13.6, §13.7): Cores it has seen, Grace Veil
// edges, Locator and Intel pings (narrowed over several pulses), and Battle Smoke. Everything read here is on a
// player's own screen: ghosts, veil edges, the player's pings, the public smoke markers and the kill feed (who has
// lost a Core). State is plain data kept in the Bot.
import { AI } from '../data/ai';
import { isqrt, SUB_PER_TILE, TICK_RATE } from '../math/fixed';
import type { Player, World } from '../sim/types';
import { seenVeils, tileVisible } from '../sim/visibility';
import { areEnemies } from '../sim/world';

const T = TICK_RATE;
const S = SUB_PER_TILE;

export interface Circle {
  x: number;
  y: number;
  /** Sub-units; 0 = an exact spot. */
  r: number;
}

/** Where an enemy's Core is thought to be. */
export interface Fix extends Circle {
  player: number;
  /** When it was last confirmed. */
  tick: number;
}

export interface Intel {
  /** Player id → the best guess at their Core. */
  fixes: Map<number, Fix>;
  /** Player id → tick of the last ping read, so each counts once. */
  pinged: Map<number, number>;
  /** Fights others are having (Battle Smoke), oldest first. */
  smoke: { x: number; y: number; tick: number }[];
  /** Search cell → tick the team last saw its middle. */
  looked: Map<number, number>;
}

export function newIntel(): Intel {
  return { fixes: new Map(), pinged: new Map(), smoke: [], looked: new Map() };
}

const dist2 = (ax: number, ay: number, bx: number, by: number): number => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);

/**
 * The smallest circle around the area two circles share, or null when they don't touch. The Core is inside every ping
 * circle (§6.2), so it is inside what they share.
 */
export function overlap(a: Circle, b: Circle): Circle | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d2 = dx * dx + dy * dy;
  const d = isqrt(d2);
  if (d > a.r + b.r) return null;
  const small = a.r <= b.r ? a : b;
  const big = small === a ? b : a;
  if (d + small.r <= big.r) return { x: small.x, y: small.y, r: small.r };
  // Distance from a's center to the chord through the two crossings. Past a center, that circle's part of the lens is
  // more than half of it, so nothing smaller than the circle itself holds it.
  const k = Math.trunc((d2 + a.r * a.r - b.r * b.r) / (2 * d));
  if (k <= 0) return { x: a.x, y: a.y, r: a.r };
  if (k >= d) return { x: b.x, y: b.y, r: b.r };
  // +3: the centers and the root are rounded down.
  return { x: a.x + Math.trunc((dx * k) / d), y: a.y + Math.trunc((dy * k) / d), r: Math.min(small.r, isqrt(Math.max(0, a.r * a.r - k * k)) + 3) };
}

const cellCols = (world: World): number => Math.ceil(world.map.width / AI.searchCellTiles);

/** Middle tile of a search cell. */
function cellTile(world: World, cx: number, cy: number): { tx: number; ty: number } {
  const c = AI.searchCellTiles;
  return { tx: Math.min(world.map.width - 1, cx * c + (c >> 1)), ty: Math.min(world.map.height - 1, cy * c + (c >> 1)) };
}

/** Refresh everything the player can currently see or read. `narrow` = combine a player's pings instead of just taking the last one. */
export function updateIntel(world: World, p: Player, st: Intel, narrow: boolean): void {
  // Dead, or without a Core (an Exile): the kill feed says so.
  for (const id of [...st.fixes.keys()]) if (!world.players[id].alive || world.players[id].exile) st.fixes.delete(id);

  const W = world.map.width;
  const cols = cellCols(world);
  for (let cy = 0; cy * AI.searchCellTiles < world.map.height; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const { tx, ty } = cellTile(world, cx, cy);
      if (tileVisible(world, p.team, ty * W + tx)) st.looked.set(cy * cols + cx, world.tick);
    }
  }

  // Pings: each is read once. One that can't be squared with what was known means the Core has moved.
  for (const g of p.pings) {
    if (g.kind === 'superweapon' || st.pinged.get(g.target) === g.tick) continue;
    st.pinged.set(g.target, g.tick);
    const old = st.fixes.get(g.target);
    const c = narrow && old ? overlap(old, g) : null;
    st.fixes.set(g.target, { player: g.target, x: c?.x ?? g.x, y: c?.y ?? g.y, r: c?.r ?? g.r, tick: g.tick });
  }

  // Exact: Cores seen (or revealed: Most Wanted, Exposure), as last seen, and the edges of Grace Veils.
  const seen = new Set<number>();
  for (const [id, g] of world.vision[p.team].ghosts) {
    if (g.owner < 0 || !areEnemies(world, p.id, g.owner) || world.players[g.owner].coreId !== id) continue;
    const x = g.tx * S + ((g.w ?? 1) * S) / 2;
    const y = g.ty * S + ((g.h ?? 1) * S) / 2;
    st.fixes.set(g.owner, { player: g.owner, x, y, r: 0, tick: g.tick });
    seen.add(g.owner);
  }
  if (world.phase === 'grace') {
    for (const v of seenVeils(world, p.team)) {
      if (seen.has(v.owner)) continue;
      st.fixes.set(v.owner, { player: v.owner, x: v.x, y: v.y, r: 0, tick: world.tick });
      seen.add(v.owner);
    }
  }
  // An exact spot in plain sight without a Core on it: it moved (or was never there).
  for (const [id, f] of [...st.fixes]) {
    if (f.r === 0 && !seen.has(id) && tileVisible(world, p.team, Math.floor(f.y / S) * W + Math.floor(f.x / S))) st.fixes.delete(id);
  }

  st.smoke = st.smoke.filter((m) => world.tick - m.tick < AI.smokeMemorySec * T);
  for (const m of world.smokeMarkers) {
    const old = st.smoke.find((o) => o.x === m.x && o.y === m.y);
    if (old) old.tick = world.tick;
    else st.smoke.push({ x: m.x, y: m.y, tick: world.tick });
  }
}

/** Is the fix good enough to walk straight to? */
export function isExact(f: Circle): boolean {
  return f.r <= AI.exactTiles * S;
}

export interface FoeQuery {
  /** Distances count from here. */
  x: number;
  y: number;
  /** The player attacked now: switching costs something. */
  current: number;
  /** Players whose army has just been shot down before the bot's eyes. */
  weak?: ReadonlySet<number>;
}

/** The enemy to go for: near, well located, worth more (Most Wanted), in a fight already or without an army. Null while none is located. */
export function pickFoe(world: World, st: Intel, q: FoeQuery): Fix | null {
  let best: Fix | null = null;
  let bs = Infinity;
  for (const f of st.fixes.values()) {
    let score = isqrt(dist2(q.x, q.y, f.x, f.y)) + f.r;
    if (world.players[f.player].mostWantedUntil > world.tick) score -= AI.wantedPullTiles * S;
    if (st.smoke.some((m) => dist2(m.x, m.y, f.x, f.y) <= (f.r + AI.smokeNearTiles * S) ** 2)) score -= AI.smokePullTiles * S;
    if (f.player === q.current) score -= AI.stickTiles * S;
    if (q.weak?.has(f.player)) score -= AI.weakPullTiles * S;
    if (score < bs || (score === bs && best && f.player < best.player)) {
      bs = score;
      best = f;
    }
  }
  return best;
}

/** The next place to look inside a circle: the nearest cell nobody has looked at lately. Null when all of it was searched. */
export function searchPoint(world: World, st: Intel, c: Circle, from: { x: number; y: number }): { x: number; y: number } | null {
  const size = AI.searchCellTiles * S;
  const cols = cellCols(world);
  const rows = Math.ceil(world.map.height / AI.searchCellTiles);
  const reach = c.r + (size >> 1);
  let best: { x: number; y: number } | null = null;
  let bd = Infinity;
  for (let cy = Math.max(0, Math.floor((c.y - reach) / size)); cy <= Math.min(rows - 1, Math.floor((c.y + reach) / size)); cy++) {
    for (let cx = Math.max(0, Math.floor((c.x - reach) / size)); cx <= Math.min(cols - 1, Math.floor((c.x + reach) / size)); cx++) {
      const at = st.looked.get(cy * cols + cx);
      if (at !== undefined && world.tick - at < AI.searchMemorySec * T) continue;
      const { tx, ty } = cellTile(world, cx, cy);
      const x = tx * S + (S >> 1);
      const y = ty * S + (S >> 1);
      if (dist2(x, y, c.x, c.y) > reach * reach) continue;
      const d = dist2(x, y, from.x, from.y);
      if (d < bd) {
        bd = d;
        best = { x, y };
      }
    }
  }
  return best;
}

/** A fight between others right now, nearest to a point and within `tiles` of it: a chance to be the third party (§13.7). */
export function nearestSmoke(world: World, st: Intel, x: number, y: number, tiles: number): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bd = (tiles * S) ** 2;
  for (const m of st.smoke) {
    if (m.tick !== world.tick) continue; // only live markers
    const d = dist2(m.x, m.y, x, y);
    if (d <= bd) {
      bd = d;
      best = { x: m.x, y: m.y };
    }
  }
  return best;
}
