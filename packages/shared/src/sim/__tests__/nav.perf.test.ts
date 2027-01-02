// §26 M1 acceptance: 500 units pathing on a 256² map in < 8 ms/tick (pathing + movement).
// Wall-clock timing is allowed in test files only (perf measurement).
import { describe, expect, it } from 'vitest';
import '../../index';
import { unitDef } from '../../data/registry';
import { SUB_PER_TILE } from '../../math/fixed';
import { Rng } from '../../math/prng';
import { isMoving, issueMove, navStats, nearestPassable, passable } from '../nav';
import { coreRadius } from '../systems/matchflow';
import { movement } from '../systems/movement';
import { pathing } from '../systems/pathing';
import { rebuildSpatial } from '../spatial';
import { Sim } from '../sim';
import { defaultSettings } from '../settings';
import type { Unit, World } from '../types';
import { spawnUnit } from '../world';
import { PLAIN } from './helpers';

const S = SUB_PER_TILE;
const now = (): number => (globalThis as any).performance.now();
const log = (...a: unknown[]): void => (globalThis as any).console.log(...a);

function farFromCores(w: World, tx: number, ty: number): boolean {
  const r = coreRadius(w) + 4;
  for (const p of w.players) {
    const c = w.structures.get(p.coreId)!;
    const dx = tx - Math.floor(c.x / S);
    const dy = ty - Math.floor(c.y / S);
    if (dx * dx + dy * dy < r * r) return false;
  }
  return true;
}

function randomSpot(w: World, rng: Rng, def: string, owner: number, cx: number, cy: number, spread: number): { x: number; y: number } {
  const move = unitDef(def).move;
  for (let i = 0; i < 200; i++) {
    const tx = Math.max(1, Math.min(w.map.width - 2, cx + rng.range(-spread, spread)));
    const ty = Math.max(1, Math.min(w.map.height - 2, cy + rng.range(-spread, spread)));
    if (farFromCores(w, tx, ty) && passable(w, ty * w.map.width + tx, move, owner)) return { x: tx * S + S / 2, y: ty * S + S / 2 };
  }
  const p = nearestPassable(w, cx * S, cy * S, move, owner)!;
  return { x: p.x, y: p.y };
}

/** One nav-only tick (systems 5–6 of §21.3 plus the spatial rebuild that follows movement). */
function navTick(w: World): { path: number; move: number } {
  w.tick++;
  w.events = [];
  const t1 = now();
  pathing(w);
  const t2 = now();
  movement(w);
  rebuildSpatial(w);
  const t3 = now();
  return { path: t2 - t1, move: t3 - t2 };
}

interface PerfResult {
  avg: number;
  p95: number;
  max: number;
  first: number;
  path: number;
  move: number;
  moved: number;
  waiting: number;
  line: string;
}

/**
 * 500 ground units (foot / wheeled / tracked): 12 group orders of 25 units to shared far targets (flow
 * fields) + 200 individual orders to far targets (HPA*). `warmTicks` idle ticks run first (the pathing
 * system pre-builds clusters with leftover budget, as during a real match's opening).
 */
function scenario(warmTicks: number, ticks: number): PerfResult {
  const sim = new Sim({
    seed: 42,
    mapId: 'sandbox',
    settings: defaultSettings({ skipDrop: true, mapId: 'sandbox' }),
    players: [
      { id: 0, name: 'A', faction: PLAIN, team: 0, color: 0 },
      { id: 1, name: 'B', faction: PLAIN, team: 1, color: 1 },
    ],
  });
  const w = sim.world;
  const rng = new Rng(7);
  const defs = ['rifleman', 'gun_buggy', 'battle_tank', 'rocket_trooper', 'scout_bike'];
  const units: Unit[] = [];
  const orders: { u: Unit; x: number; y: number }[] = [];
  for (let g = 0; g < 12; g++) {
    const cx = rng.range(30, 225);
    const cy = rng.range(30, 225);
    let gx = rng.range(20, 235);
    let gy = rng.range(20, 235);
    while ((gx - cx) ** 2 + (gy - cy) ** 2 < 120 * 120) {
      gx = rng.range(20, 235);
      gy = rng.range(20, 235);
    }
    const def = defs[g % 3];
    const owner = g % 2;
    for (let i = 0; i < 25; i++) {
      const p = randomSpot(w, rng, def, owner, cx, cy, 7);
      const u = spawnUnit(w, def, owner, p.x, p.y);
      units.push(u);
      orders.push({ u, x: gx * S + rng.range(0, S - 1), y: gy * S + rng.range(0, S - 1) });
    }
  }
  for (let i = 0; i < 200; i++) {
    const def = defs[i % defs.length];
    const owner = i % 2;
    const p = randomSpot(w, rng, def, owner, rng.range(20, 235), rng.range(20, 235), 0);
    const u = spawnUnit(w, def, owner, p.x, p.y);
    units.push(u);
    const tx = Math.floor(p.x / S) < 128 ? rng.range(150, 235) : rng.range(20, 105);
    const ty = Math.floor(p.y / S) < 128 ? rng.range(150, 235) : rng.range(20, 105);
    orders.push({ u, x: tx * S + S / 2, y: ty * S + S / 2 });
  }
  expect(units.length).toBe(500);
  for (let t = 0; t < warmTicks; t++) navTick(w);
  const start = new Map(units.map((u) => [u.id, { x: u.x, y: u.y }]));
  const exp0 = navStats(w).expansions;

  const times: number[] = [];
  let tPath = 0;
  let tMove = 0;
  for (let t = 0; t < ticks; t++) {
    const t0 = now();
    if (t === 0) for (const o of orders) issueMove(w, o.u, o.x, o.y);
    const r = navTick(w);
    tPath += r.path;
    tMove += r.move;
    times.push(now() - t0);
  }
  const avg = times.reduce((a, b) => a + b, 0) / ticks;
  const sorted = [...times].sort((a, b) => a - b);
  const stats = navStats(w);
  let moved = 0;
  let travelled = 0;
  let waiting = 0;
  for (const u of units) {
    const s0 = start.get(u.id)!;
    const d = Math.hypot(u.x - s0.x, u.y - s0.y) / S;
    travelled += d;
    if (d > 2) moved++;
    if (u.pathPending) waiting++;
  }
  const res: PerfResult = {
    avg,
    p95: sorted[Math.floor(ticks * 0.95)],
    max: sorted[ticks - 1],
    first: times[0],
    path: tPath / ticks,
    move: tMove / ticks,
    moved,
    waiting,
    line: '',
  };
  res.line =
    `avg ${avg.toFixed(2)} ms/tick (pathing ${res.path.toFixed(2)}, movement ${res.move.toFixed(2)}), p95 ${res.p95.toFixed(2)}, max ${res.max.toFixed(2)}, ` +
    `first ${res.first.toFixed(2)}; served ${stats.served}, expansions ${stats.expansions - exp0}, flows ${stats.flowsBuilt}, clusters built ${stats.rebuilt}; ` +
    `moved>2 tiles ${moved}/500, avg travelled ${(travelled / units.length).toFixed(1)} tiles, still moving ${units.filter((u) => isMoving(u)).length}, waiting ${waiting}`;
  return res;
}

describe('nav perf (§26 M1)', () => {
  it('500 ground units path across the 256² sandbox in < 8 ms/tick', () => {
    const TICKS = 200;
    const cold = scenario(0, TICKS);
    log(`[nav perf] cold start (orders on tick 0), ${TICKS} ticks: ${cold.line}`);
    const warm = scenario(100, TICKS);
    log(`[nav perf] after 100 warm-up ticks, ${TICKS} ticks: ${warm.line}`);
    for (const r of [cold, warm]) {
      expect(r.avg).toBeLessThan(8);
      expect(r.waiting).toBe(0);
      expect(r.moved).toBeGreaterThan(450);
    }
  });
});
