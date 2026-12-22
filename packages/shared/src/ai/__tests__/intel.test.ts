// Bot intel (ai/intel.ts): narrowing ping circles, exact fixes, Battle Smoke, choosing and searching for a target.
import { describe, expect, it } from 'vitest';
import { AI } from '../../data/ai';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { Rng } from '../../math/prng';
import { benchCommander, core, moveCore, placeUnit, run, see, testSim, weaponsFree } from '../../sim/__tests__/helpers';
import type { World } from '../../sim/types';
import { spawnUnit } from '../../sim/world';
import { isExact, nearestSmoke, newIntel, overlap, pickFoe, searchPoint, updateIntel, type Circle } from '../intel';

const S = SUB_PER_TILE;
const T = TICK_RATE;
const inside = (c: Circle, x: number, y: number) => Math.hypot(x - c.x, y - c.y) <= c.r;
const ping = (w: World, target: number, x: number, y: number, tiles: number, tick = w.tick) => w.players[0].pings.push({ target, x: x * S, y: y * S, r: tiles * S, tick, kind: 'locator' });

/** Four players on a dark map: only what stands around the first one is seen. */
function dark() {
  const sim = testSim({ factions: ['bulwark', 'voltwrights', 'cipher', 'starfall'] });
  const w = sim.world;
  for (const id of [0, 1, 2, 3]) benchCommander(w, id);
  weaponsFree(w);
  see(w);
  const st = newIntel();
  return { sim, w, p: w.players[0], st, look: (narrow = true) => updateIntel(w, w.players[0], st, narrow) };
}

describe('overlap', () => {
  it('holds everything two circles share, and is never bigger than the smaller one', () => {
    const rng = new Rng(7);
    let lenses = 0;
    for (let i = 0; i < 400; i++) {
      const core = { x: rng.range(0, 100 * S), y: rng.range(0, 100 * S) };
      const around = (): Circle => {
        const r = rng.range(6 * S, 40 * S);
        for (;;) {
          const c = { x: core.x + rng.range(-r, r), y: core.y + rng.range(-r, r), r };
          if (inside(c, core.x, core.y)) return c;
        }
      };
      const a = around();
      const b = around();
      const o = overlap(a, b)!;
      expect(o).not.toBeNull();
      expect(inside(o, core.x, core.y), `${JSON.stringify([a, b, o, core])}`).toBe(true);
      expect(o.r).toBeLessThanOrEqual(Math.min(a.r, b.r));
      if (o.r < Math.min(a.r, b.r)) lenses++;
    }
    expect(lenses).toBeGreaterThan(100); // it does narrow things down
  });

  it('is the inner circle when one holds the other, and nothing when they are apart', () => {
    const big = { x: 0, y: 0, r: 20 * S };
    const small = { x: 5 * S, y: 0, r: 6 * S };
    expect(overlap(big, small)).toEqual(small);
    expect(overlap(small, big)).toEqual(small);
    expect(overlap(small, { x: 40 * S, y: 0, r: 6 * S })).toBeNull();
  });
});

describe('what the bot knows', () => {
  it('narrows a Core down over several pings; an Easy bot only has the last one', () => {
    const { w, st, look, p } = dark();
    const c = core({ world: w } as never, 1);
    const [cx, cy] = [Math.round(c.x / S), Math.round(c.y / S)];
    ping(w, 1, cx - 15, cy, 18);
    look();
    expect(st.fixes.get(1)).toMatchObject({ player: 1, r: 18 * S });
    p.pings = [];
    ping(w, 1, cx + 15, cy, 18, w.tick + 1);
    look();
    const f = st.fixes.get(1)!;
    expect(f.r).toBeLessThan(11 * S);
    expect(inside(f, c.x, c.y)).toBe(true);
    look(); // the same ping isn't read twice
    expect(st.fixes.get(1)).toEqual(f);
    const easy = newIntel();
    updateIntel(w, p, easy, false);
    expect(easy.fixes.get(1)).toMatchObject({ x: (cx + 15) * S, r: 18 * S });
  });

  it('starts over when a ping cannot be squared with the last ones (the Core has moved)', () => {
    const { w, st, look, p } = dark();
    ping(w, 1, 190, 190, 12);
    look();
    p.pings = [];
    ping(w, 1, 100, 60, 14, w.tick + 1);
    look();
    expect(st.fixes.get(1)).toMatchObject({ x: 100 * S, y: 60 * S, r: 14 * S });
  });

  it('knows a Core it has seen exactly, until it looks there again and it is gone', () => {
    const { sim, w, st, look } = dark();
    ping(w, 1, 180, 190, 20);
    const c = core(sim, 1);
    const eye = spawnUnit(w, 'scout_bike', 0, 0, 0);
    placeUnit(eye, 186, 192);
    see(w);
    look();
    expect(st.fixes.get(1)).toMatchObject({ x: c.x, y: c.y, r: 0 });
    // Out of sight it is remembered; moved meanwhile (Core Relaunch), it is only gone once somebody looks.
    placeUnit(eye, 62, 70);
    run(sim, 2);
    moveCore(w, 1, 100, 100);
    look();
    expect(st.fixes.get(1)?.r).toBe(0);
    placeUnit(eye, 186, 192);
    run(sim, 4);
    look();
    expect(st.fixes.has(1)).toBe(false);
  });

  it('sees the Most Wanted through the fog while they are revealed', () => {
    const { sim, w, st, look } = dark();
    look();
    expect(st.fixes.size).toBe(0);
    w.players[2].coreRevealUntil = w.tick + 15 * T;
    w.players[2].mostWantedUntil = w.tick + 180 * T;
    run(sim, 2);
    look();
    expect(st.fixes.get(2)).toMatchObject({ x: core(sim, 2).x, y: core(sim, 2).y, r: 0 });
  });

  it('forgets players who lost their Core', () => {
    const { w, st, look } = dark();
    ping(w, 1, 190, 190, 12);
    ping(w, 2, 190, 60, 12);
    look();
    w.players[1].alive = false;
    w.players[2].exile = { untilTick: w.tick + 90 * T } as never;
    look();
    expect(st.fixes.size).toBe(0);
  });

  it('remembers Battle Smoke by its public marker only', () => {
    const { w, st, look } = dark();
    w.smokeMarkers.push({ x: 90 * S, y: 80 * S, cx: 94 * S, cy: 83 * S, untilTick: w.tick + 400 });
    look();
    expect(st.smoke).toEqual([{ x: 90 * S, y: 80 * S, tick: w.tick }]);
    expect(nearestSmoke(w, st, 62 * S, 62 * S, 50)).toEqual({ x: 90 * S, y: 80 * S });
    expect(nearestSmoke(w, st, 62 * S, 62 * S, 20)).toBeNull();
    w.smokeMarkers = [];
    w.tick++;
    look();
    expect(nearestSmoke(w, st, 62 * S, 62 * S, 50)).toBeNull(); // over: a lead to a base, not a fight to join
    expect(st.smoke).toHaveLength(1);
    w.tick += AI.smokeMemorySec * T;
    look();
    expect(st.smoke).toHaveLength(0);
  });
});

describe('choosing and finding a target', () => {
  it('goes for the nearest located enemy; the Most Wanted, a fight and the current target count as nearer', () => {
    const { w, st, look } = dark();
    ping(w, 1, 120, 60, 10);
    ping(w, 2, 60, 130, 10);
    look();
    const from = { x: 62 * S, y: 62 * S };
    expect(pickFoe(w, st, { ...from, current: -1 })?.player).toBe(1);
    expect(pickFoe(w, st, { ...from, current: 2 })?.player).toBe(2);
    w.players[2].mostWantedUntil = w.tick + 100;
    expect(pickFoe(w, st, { ...from, current: -1 })?.player).toBe(2);
    w.players[2].mostWantedUntil = 0;
    w.smokeMarkers.push({ x: 64 * S, y: 128 * S, cx: 0, cy: 0, untilTick: w.tick + 400 });
    look();
    expect(pickFoe(w, st, { ...from, current: -1 })?.player).toBe(2);
    expect(pickFoe(w, newIntel(), { ...from, current: -1 })).toBeNull();
  });

  it('searches a ping circle cell by cell, nearest first, until nothing is left of it', () => {
    const { w, st, look } = dark();
    ping(w, 1, 150, 150, 14);
    look();
    const f = st.fixes.get(1)!;
    expect(isExact(f)).toBe(false);
    let at = { x: 62 * S, y: 62 * S };
    let steps = 0;
    for (; steps < 60; steps++) {
      const next = searchPoint(w, st, f, at);
      if (!next) break;
      if (!steps) expect(Math.hypot(next.x - 150 * S, next.y - 150 * S)).toBeGreaterThan(8 * S); // the near side first
      expect(Math.hypot(next.x - f.x, next.y - f.y)).toBeLessThanOrEqual(f.r + (AI.searchCellTiles / 2) * S);
      const cell = Math.floor(next.y / (AI.searchCellTiles * S)) * Math.ceil(w.map.width / AI.searchCellTiles) + Math.floor(next.x / (AI.searchCellTiles * S));
      expect(st.looked.has(cell)).toBe(false);
      st.looked.set(cell, w.tick);
      at = next;
    }
    expect(steps).toBeGreaterThan(8);
    expect(steps).toBeLessThan(40);
    w.tick += AI.searchMemorySec * T; // long ago: worth another look
    expect(searchPoint(w, st, f, at)).not.toBeNull();
  });
});
