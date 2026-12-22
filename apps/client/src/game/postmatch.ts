// The numbers behind the post-match screen (§3.3), from the summary that comes once when the match ends: the
// scoreboard's rows and awards, the graphs' series, axes and values, each drop against how long it lasted, and the
// conquest timelapse (§13.1). Pure: menus/PostMatch.tsx lays it out, menus/results/ draws it (D-CLIENT-36).
import { TICK_RATE, type FactionId } from '@fallpoint/shared';
import { hash2 } from '@fallpoint/shared/art/index';
import type { MatchInfo, MatchSummary, SummaryPlayer } from '@fallpoint/shared/net/index';
import { decodeTimelapse } from '@fallpoint/shared/sim/royale/stats';
import { fmtInt } from '../hud/model';

// ------------------------------------------------------------------------------------------ scoreboard
/** One line of the scoreboard. */
export interface ResultRow {
  id: number;
  name: string;
  faction: FactionId;
  team: number;
  /** Player ramp id (PublicPlayer.color). */
  color: number;
  bot: boolean;
  /** 1 = first; 0 = unknown. */
  placement: number;
  /** On the team that won. */
  won: boolean;
  you: boolean;
  /** On your team, you included. */
  ally: boolean;
  s: SummaryPlayer;
}

/** Everyone, best place first. Teammates who won together share #1: the longest-lived, then the deadliest, leads. */
export function resultRows(sum: MatchSummary, info: Pick<MatchInfo, 'players' | 'you' | 'team'>): ResultRow[] {
  const rows: ResultRow[] = [];
  for (const s of sum.players) {
    const p = info.players[s.id];
    if (!p) continue;
    rows.push({
      id: p.id,
      name: p.name,
      faction: p.faction,
      team: p.team,
      color: p.color,
      bot: p.isBot,
      placement: s.placement,
      won: p.team === sum.winnerTeam,
      you: p.id === info.you,
      ally: p.team === info.team,
      s,
    });
  }
  const rank = (r: ResultRow) => r.placement || Infinity;
  const byRank = (a: ResultRow, b: ResultRow) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b));
  return rows.sort((a, b) => byRank(a, b) || Number(b.won) - Number(a.won) || b.s.survivedSec - a.s.survivedSec || b.s.kills - a.s.kills || a.id - b.id);
}

/** Length of the match, touchdown to the end (s). */
export function matchSeconds(sum: Pick<MatchSummary, 'touchdownTick' | 'endTick'>): number {
  return Math.max(0, Math.floor((sum.endTick - sum.touchdownTick) / TICK_RATE));
}

// ------------------------------------------------------------------------------------------ numbers
/** At most five characters: 9,999 · 12.3K · 123K · 1.2M. */
export function short(n: number): string {
  const v = Math.max(0, Math.floor(n));
  if (v < 10_000) return fmtInt(v);
  const [unit, letter] = v < 1_000_000 ? [1000, 'K'] : [1_000_000, 'M'];
  const q = v / unit;
  return `${q < 100 ? Math.floor(q * 10) / 10 : Math.floor(q)}${letter}`;
}

/** Whole dollars, in full below a million. */
export function money(n: number): string {
  const v = Math.max(0, Math.floor(n));
  return `$${v < 1_000_000 ? fmtInt(v) : short(v)}`;
}

/** A share in percent: one decimal below 10. */
export function pct(n: number): string {
  const v = Math.max(0, n);
  return `${v < 10 ? Math.floor(v * 10 + 1e-6) / 10 : Math.floor(v + 1e-6)}%`;
}

/** How far apart things are on the map. */
export const fmtDistance = (tiles: number): string => `${tiles} ${tiles === 1 ? 'tile' : 'tiles'}`;

// ------------------------------------------------------------------------------------------ graphs
/** What the graphs can show, one at a time (one axis each); the first is shown first. */
export const METRICS = ['army', 'cash', 'materials', 'map'] as const;
export type Metric = (typeof METRICS)[number];

/** Its tab, what it is, and the heading over everyone's best (it has to fit a column of the scoreboard). */
export const METRIC_TEXT: Readonly<Record<Metric, { tab: string; short?: string; title: string; peak: string }>> = {
  cash: { tab: 'Cash', title: 'Cash on hand', peak: 'Peak cash' },
  materials: { tab: 'Materials', short: 'Mats', title: 'Value of materials held', peak: 'Peak mats' },
  army: { tab: 'Army', title: 'Value of the army', peak: 'Peak army' },
  map: { tab: 'Map', title: 'Share of the map', peak: 'Peak map' },
};

/** A player's line: one value every 10 s from touchdown until they fell. */
export interface Series {
  id: number;
  /** Seconds since touchdown. */
  t: number[];
  /** Dollars, or percent of the map. */
  v: number[];
  /** Fell before the end: the line stops there. */
  fell: boolean;
}

export function metricSeries(rows: readonly ResultRow[], metric: Metric, sum: Pick<MatchSummary, 'touchdownTick'>): Series[] {
  const col = metric === 'cash' ? 1 : metric === 'materials' ? 2 : 3;
  return rows.map((r): Series => {
    const t: number[] = [];
    const v: number[] = [];
    r.s.history.forEach((h, k) => {
      t.push((h[0] - sum.touchdownTick) / TICK_RATE);
      v.push(metric === 'map' ? (r.s.territory[k] ?? 0) / 10 : h[col] / 1000);
    });
    return { id: r.id, t, v, fell: r.placement !== 1 && !(r.won && r.placement === 0) };
  });
}

/** Every moment some line has a value at, in order: the crosshair stops here. */
export function sampleTimes(series: readonly Series[]): number[] {
  let longest: number[] = [];
  for (const s of series) if (s.t.length > longest.length) longest = s.t;
  return longest;
}

/** A line's value at one of the sample times; null once the player has fallen (or before their first sample). */
export function valueAt(s: Series, t: number): number | null {
  const k = s.t.indexOf(t);
  if (k >= 0) return s.v[k];
  if (!s.t.length || t < s.t[0]) return null;
  return s.fell ? null : s.v[s.v.length - 1];
}

/** The most a player ever had. */
export function peakOf(s: Pick<Series, 'v'>): number {
  let best = 0;
  for (const v of s.v) if (v > best) best = v;
  return best;
}

export function metricValue(metric: Metric, v: number): string {
  return metric === 'map' ? pct(v) : money(v);
}

export interface Axis {
  step: number;
  /** From 0 up to the first step past every value. */
  ticks: number[];
}

/** Clean steps (1, 2 or 5 × 10ⁿ) that reach `max` in at most `intervals` of them. */
export function valueAxis(max: number, intervals: number, metric: Metric): Axis {
  const top = Math.max(max, metric === 'map' ? 1 : 100);
  let p = 10 ** Math.floor(Math.log10(top / intervals));
  if (p * 10 * intervals < top) p *= 10; // log10 rounding
  const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s * intervals >= top * (1 - 1e-9))!;
  const n = Math.max(1, Math.ceil(top / step - 1e-9));
  return { step, ticks: Array.from({ length: n + 1 }, (_, i) => Number((i * step).toPrecision(12))) };
}

/** Axis labels with their unit, in one style: dollars in full below 10,000, else in K or M. */
export function axisLabels(axis: Axis, metric: Metric): string[] {
  if (metric === 'map') return axis.ticks.map((v) => `${v}%`);
  const top = axis.ticks[axis.ticks.length - 1];
  const [unit, letter] = top < 10_000 ? [1, ''] : top < 1_000_000 ? [1000, 'K'] : [1_000_000, 'M'];
  return axis.ticks.map((v) => (v === 0 ? '0' : unit === 1 ? `$${fmtInt(v)}` : `$${Number((v / unit).toPrecision(6))}${letter}`));
}

const TIME_STEPS = [10, 20, 30, 60, 120, 300, 600, 900, 1800, 3600];

/** Clock ticks over `sec` seconds, at most `most` steps apart from 0:00. */
export function timeTicks(sec: number, most: number): number[] {
  const step = TIME_STEPS.find((s) => sec / s <= most) ?? TIME_STEPS[TIME_STEPS.length - 1];
  const out: number[] = [];
  for (let t = 0; t <= sec; t += step) out.push(t);
  return out;
}

// ------------------------------------------------------------------------------------------ awards
export type AwardId = 'comeback' | 'kills' | 'damage' | 'razed' | 'cash' | 'materials' | 'land' | 'taken' | 'apm';

/** A title for the best of the match at something. */
export interface Award {
  id: AwardId;
  player: number;
  title: string;
  /** What earned it. */
  why: string;
}

/** The comeback: won after having at most `share` % of the strongest rival's army, worth at least `minRival`, past `fromSec`. */
export const COMEBACK = { fromSec: 300, share: 40, minRival: 2000 } as const;

const TITLES: readonly { id: AwardId; title: string; of: (r: ResultRow) => number; why: (n: number) => string; humans?: number }[] = [
  { id: 'kills', title: 'Top gun', of: (r) => r.s.kills, why: (n) => `${fmtInt(n)} ${n === 1 ? 'kill' : 'kills'}` },
  { id: 'damage', title: 'Heavy hitter', of: (r) => r.s.damageDealt, why: (n) => `${short(n)} damage dealt` },
  { id: 'razed', title: 'Wrecking ball', of: (r) => r.s.structuresKilled, why: (n) => `${fmtInt(n)} ${n === 1 ? 'structure' : 'structures'} destroyed` },
  { id: 'cash', title: 'Tycoon', of: (r) => Math.floor(r.s.cashEarned / 1000), why: (n) => `$${short(n)} earned` },
  { id: 'materials', title: 'Prospector', of: (r) => Math.floor(r.s.materialsEarned / 1000), why: (n) => `${short(n)} materials dug up` },
  { id: 'land', title: 'Landlord', of: (r) => peakOf({ v: r.s.territory }) / 10, why: (n) => `held ${pct(n)} of the map` },
  { id: 'taken', title: 'Bullet sponge', of: (r) => r.s.damageTaken, why: (n) => `${short(n)} damage taken` },
  // Bots' orders say nothing about anyone's fingers.
  { id: 'apm', title: 'Fast hands', of: (r) => (r.bot ? 0 : r.s.apm), why: (n) => `${n} actions a minute`, humans: 2 },
];

function comeback(rows: readonly ResultRow[], sum: Pick<MatchSummary, 'touchdownTick'>): Award | null {
  const w = rows.find((r) => r.won && r.placement === 1);
  if (!w) return null;
  const army = metricSeries(rows, 'army', sum);
  const mine = army.find((a) => a.id === w.id)!;
  const rivals = army.filter((a) => rows.find((r) => r.id === a.id)!.team !== w.team);
  let worst = 1;
  let at = -1;
  let seen = 0;
  mine.t.forEach((t, k) => {
    if (t < COMEBACK.fromSec) return;
    const best = Math.max(0, ...rivals.map((s) => valueAt(s, t) ?? 0));
    if (best < COMEBACK.minRival || mine.v[k] / best >= worst) return;
    worst = mine.v[k] / best;
    at = k;
    seen = best;
  });
  if (at < 0 || worst * 100 > COMEBACK.share) return null;
  return { id: 'comeback', player: w.id, title: 'Comeback', why: `won from ${money(mine.v[at])} against ${money(seen)}` };
}

/** Who was best at what: one clear leader each, nothing for a tie or for nothing done. */
export function awards(rows: readonly ResultRow[], sum: Pick<MatchSummary, 'touchdownTick'>): Award[] {
  const out: Award[] = [];
  if (rows.length < 2) return out;
  const back = comeback(rows, sum);
  if (back) out.push(back);
  const humans = rows.filter((r) => !r.bot).length;
  for (const a of TITLES) {
    if (a.humans && humans < a.humans) continue;
    const vals = rows.map(a.of);
    const best = Math.max(...vals);
    if (best > 0 && vals.filter((v) => v === best).length === 1) out.push({ id: a.id, player: rows[vals.indexOf(best)].id, title: a.title, why: a.why(best) });
  }
  return out;
}

// ------------------------------------------------------------------------------------------ drops
/** Where a Core landed, and how it went from there. */
export interface DropSpot {
  id: number;
  /** Tile corner under the Core's middle. */
  x: number;
  y: number;
  placement: number;
  survivedSec: number;
  /** Still standing at the end. */
  stood: boolean;
  /** The closest rival's drop, in tiles. */
  rival: { id: number; dist: number } | null;
}

export function dropSpots(rows: readonly ResultRow[]): DropSpot[] {
  const landed = rows.filter((r) => r.s.dropX >= 0 && r.s.dropY >= 0);
  return landed.map((r) => {
    let rival: DropSpot['rival'] = null;
    for (const o of landed) {
      if (o.team === r.team) continue;
      const dist = Math.round(Math.hypot(o.s.dropX - r.s.dropX, o.s.dropY - r.s.dropY));
      if (!rival || dist < rival.dist) rival = { id: o.id, dist };
    }
    return { id: r.id, x: r.s.dropX, y: r.s.dropY, placement: r.placement, survivedSec: r.s.survivedSec, stood: r.won && r.placement === 1, rival };
  });
}

/** Step 0..steps−1 of the heat scale for a survival time: the whole match is the hottest. */
export function heatStep(survivedSec: number, matchSec: number, steps: number): number {
  if (matchSec <= 0) return steps - 1;
  return Math.max(0, Math.min(steps - 1, Math.floor((survivedSec / matchSec) * steps)));
}

// ------------------------------------------------------------------------------------------ conquest timelapse
/** The whole map's owners over time. */
export interface Conquest {
  /** Tiles per cell side, and the grid. */
  cell: number;
  w: number;
  h: number;
  /** Seconds since touchdown of each frame. The first is the empty map a moment before the landing. */
  sec: number[];
  /** Owner of each cell per frame: player id + 1, 0 = nobody. */
  frames: Uint8Array[];
  /** Cells per owner value in each frame. */
  held: number[][];
  /** flipOrder() of the step from each frame to the next, worked out when first shown. */
  order: (Uint8Array | undefined)[];
}

/** The bases open up on an empty map over this share of the match's length. */
const LANDING_SHARE = 0.06;

export function conquestOf(sum: MatchSummary): Conquest {
  const { cell, w, h, frames } = sum.timelapse;
  const cells = frames.map((f) => decodeTimelapse(f.rle, w * h));
  const sec = frames.map((f) => (f.tick - sum.touchdownTick) / TICK_RATE);
  if (cells.length) {
    cells.unshift(new Uint8Array(w * h));
    sec.unshift(sec[0] - Math.max(5, Math.round(matchSeconds(sum) * LANDING_SHARE)));
  }
  const held = cells.map((c) => {
    const n = new Array<number>(sum.players.length + 1).fill(0);
    for (let i = 0; i < c.length; i++) if (c[i] < n.length) n[c[i]]++;
    return n;
  });
  return { cell, w, h, sec, frames: cells, held, order: [] };
}

/** A base on the timelapse. */
export interface BaseSpot {
  id: number;
  /** Cell. */
  x: number;
  y: number;
  /** Still holds land; else this is where it last did. */
  up: boolean;
}

/**
 * Where each player's base stands in every frame: on the Core's landing spot while they hold it, else in the middle of
 * their land (a Relaunched Core). A fallen player's stays where it was.
 */
export function basesOf(c: Conquest, spots: readonly DropSpot[]): BaseSpot[][] {
  const { w, h, cell } = c;
  const seats = new Map<number, BaseSpot>();
  return c.frames.map((own, k) => {
    c.held[k].forEach((n, o) => {
      if (o === 0) return;
      const id = o - 1;
      const seat = seats.get(id);
      if (!n) {
        if (seat) seats.set(id, { ...seat, up: false });
        return;
      }
      const drop = spots.find((s) => s.id === id);
      const x = drop ? Math.min(w - 1, Math.floor(drop.x / cell)) : -1;
      const y = drop ? Math.min(h - 1, Math.floor(drop.y / cell)) : -1;
      if (drop && own[y * w + x] === o) seats.set(id, { id, x, y, up: true });
      else seats.set(id, { id, ...middleOf(own, o, w), up: true });
    });
    return [...seats.values()];
  });
}

/** The cell of owner `o` nearest the middle of all of them. */
function middleOf(own: Uint8Array, o: number, w: number): { x: number; y: number } {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let i = 0; i < own.length; i++) {
    if (own[i] !== o) continue;
    sx += i % w;
    sy += Math.floor(i / w);
    n++;
  }
  let best = { x: 0, y: 0 };
  let near = Infinity;
  for (let i = 0; i < own.length; i++) {
    if (own[i] !== o) continue;
    const x = i % w;
    const y = Math.floor(i / w);
    const d = (x - sx / n) ** 2 + (y - sy / n) ** 2;
    if (d < near) {
      near = d;
      best = { x, y };
    }
  }
  return best;
}

/**
 * When each cell changes hands on the way from one frame to the next: 1..255 parts of the step, 0 = it does not.
 * Land spreads from what its new owner keeps, so a base grows outwards and a fallen one crumbles from its edges; a
 * landing (nothing to spread from) opens up from its middle.
 */
export function flipOrder(from: Uint8Array, to: Uint8Array, w: number, h: number): Uint8Array {
  const n = w * h;
  const out = new Uint8Array(n);
  const dist = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let tail = 0;
  const around = (i: number, fn: (j: number) => void) => {
    const x = i % w;
    if (x > 0) fn(i - 1);
    if (x < w - 1) fn(i + 1);
    if (i >= w) fn(i - w);
    if (i < n - w) fn(i + w);
  };
  const add = (i: number, d: number) => {
    dist[i] = d;
    queue[tail++] = i;
  };
  /** Walk outwards from the queue through cells going to the same owner; returns where it began. */
  const spread = (head: number) => {
    while (head < tail) {
      const i = queue[head++];
      around(i, (j) => {
        if (dist[j] < 0 && from[j] !== to[j] && to[j] === to[i]) add(j, dist[i] + 1);
      });
    }
  };
  for (let i = 0; i < n; i++) {
    if (from[i] === to[i]) continue;
    let touches = false;
    around(i, (j) => {
      if (from[j] === to[i] && to[j] === to[i]) touches = true;
    });
    if (touches) add(i, 0);
  }
  spread(0);
  for (let i = 0; i < n; i++) {
    if (from[i] === to[i] || dist[i] >= 0) continue;
    // An island: find all of it, then start over from the cell nearest its middle.
    const start = tail;
    add(i, 0);
    spread(start);
    const size = tail - start;
    let sx = 0;
    let sy = 0;
    for (let q = start; q < tail; q++) {
      sx += queue[q] % w;
      sy += Math.floor(queue[q] / w);
    }
    let mid = queue[start];
    let near = Infinity;
    for (let q = start; q < tail; q++) {
      const d = (queue[q] % w - sx / size) ** 2 + (Math.floor(queue[q] / w) - sy / size) ** 2;
      if (d < near) {
        near = d;
        mid = queue[q];
      }
      dist[queue[q]] = -1;
    }
    tail = start;
    add(mid, 0);
    spread(start);
  }
  const far = new Map<number, number>();
  for (let i = 0; i < n; i++) if (dist[i] > (far.get(to[i]) ?? -1)) far.set(to[i], dist[i]);
  for (let i = 0; i < n; i++) {
    if (dist[i] < 0) continue;
    // A little noise makes the edge ragged instead of a ruler-straight front.
    const d = (dist[i] + hash2(i % w, Math.floor(i / w), 7) / 256) / (far.get(to[i])! + 1);
    out[i] = 1 + Math.floor(d * 254);
  }
  return out;
}

export function orderOf(c: Conquest, k: number): Uint8Array | null {
  if (k + 1 >= c.frames.length) return null;
  return (c.order[k] ??= flipOrder(c.frames[k], c.frames[k + 1], c.w, c.h));
}

/** Where a moment falls: `f` (0..1) of the way from frame `k` to the next. */
export function momentAt(c: Pick<Conquest, 'sec'>, sec: number): { k: number; f: number } {
  const n = c.sec.length;
  let k = 0;
  while (k + 1 < n && c.sec[k + 1] <= sec) k++;
  if (k + 1 >= n) return { k: Math.max(0, n - 1), f: 0 };
  return { k, f: Math.max(0, Math.min(1, (sec - c.sec[k]) / (c.sec[k + 1] - c.sec[k]))) };
}

/** Share of the map (%) held by each owner value at a moment. */
export function sharesAt(c: Conquest, sec: number): number[] {
  if (!c.frames.length) return [];
  const { k, f } = momentAt(c, sec);
  const a = c.held[k];
  const b = c.held[Math.min(k + 1, c.held.length - 1)];
  const cells = c.w * c.h || 1;
  return a.map((v, i) => ((v + (b[i] - v) * f) * 100) / cells);
}

/** How long the whole timelapse plays (s): longer matches get a little more time, never dragging. */
export function playSeconds(c: Pick<Conquest, 'sec'>): number {
  const n = c.sec.length;
  return n < 2 ? 0 : Math.max(5, Math.min(16, 5 + (c.sec[n - 1] - c.sec[0]) / 120));
}
