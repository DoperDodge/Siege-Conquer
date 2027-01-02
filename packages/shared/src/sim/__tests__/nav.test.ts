import { describe, expect, it } from 'vitest';
import '../../index';
import { MOVEMENT } from '../../data/constants';
import { structureDef } from '../../data/registry';
import { T } from '../../data/terrain';
import { SUB_PER_TILE } from '../../math/fixed';
import { findPath, goalWasUnreachable, isMoving, issueMove, navStats, passable, pathEnd, reachable, nearestPassable, stopMoving } from '../nav';
import { COST_PER_TILE, DIRECT_CAP, DIRECT_MARGIN, ENDS_CACHE, MAX_NODES } from '../nav/consts';
import { layerFor, markParked } from '../nav/collide';
import { getNav, park, parkedOn, PK_DUG, PK_SHOVE } from '../nav/grid';
import { astar, lineClear, type SearchOpts } from '../nav/search';
import type { NavWorld } from '../nav/types';
import { coreRadius } from '../systems/matchflow';
import { movement } from '../systems/movement';
import { pathing } from '../systems/pathing';
import { rebuildSpatial } from '../spatial';
import { Sim } from '../sim';
import { defaultSettings } from '../settings';
import type { Unit, World } from '../types';
import { addStructure, removeStructure, removeUnit, spawnUnit } from '../world';
import { PLAIN, commander, core as coreOf, moveCore, run, testSim, weaponsFree } from './helpers';

const S = SUB_PER_TILE;
const sub = (t: number): number => t * S + (S >> 1);

function makeSim(seed = 1, mapId = 'sandbox'): Sim {
  return new Sim({
    seed,
    mapId,
    settings: defaultSettings({ skipDrop: true, mapId }),
    players: [
      { id: 0, name: 'A', faction: PLAIN, team: 0, color: 0 },
      { id: 1, name: 'B', faction: PLAIN, team: 1, color: 1 },
    ],
  });
}

/** Flatten a test arena to plain grass (removing any neutral site in it). */
function carve(world: World, x0: number, y0: number, x1: number, y1: number, t: number = T.Grass): void {
  const W = world.map.width;
  for (const s of [...world.structures.values()]) {
    if (s.tx + s.w > x0 && s.tx < x1 && s.ty + s.h > y0 && s.ty < y1) removeStructure(world, s);
  }
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) world.map.terrain[y * W + x] = t;
  world.map.version++;
}

/** Only the nav systems (pathing → movement → spatial), like stepWorld's slice for systems 5–6. */
function stepNav(world: World, n = 1): void {
  for (let i = 0; i < n; i++) {
    world.tick++;
    world.events = [];
    pathing(world);
    movement(world);
    rebuildSpatial(world);
  }
}

function tileOf(world: World, u: Unit): number {
  return Math.floor(u.y / S) * world.map.width + Math.floor(u.x / S);
}

/** Run until the unit stops (or maxTicks), asserting it never stands on a blocked tile. */
function runUntilIdle(world: World, units: Unit[], maxTicks: number, check?: () => void): number {
  for (let t = 0; t < maxTicks; t++) {
    stepNav(world);
    for (const u of units) {
      const occ = world.occ[tileOf(world, u)];
      if (occ) {
        const s = world.structures.get(occ)!;
        const vehicle = !['rifleman', 'rocket_trooper', 'engineer'].includes(u.def);
        if (!(s.def === 'tank_trap' && !vehicle)) throw new Error(`unit ${u.def} inside structure ${s.def} at tick ${world.tick}`);
      }
    }
    check?.();
    if (units.every((u) => !isMoving(u))) return t + 1;
  }
  return maxTicks;
}

function distTiles(u: Unit, tx: number, ty: number): number {
  const dx = (u.x - sub(tx)) / S;
  const dy = (u.y - sub(ty)) / S;
  return Math.max(Math.abs(dx), Math.abs(dy));
}

function wallLine(world: World, x0: number, y0: number, x1: number, y1: number, def = 'copper_wall', owner = 0): void {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) addStructure(world, def, owner, x, y, 0, 'active');
}

/** Tile offsets from a core toward the map center: px(d) / py(d) = core tile ± d. */
function toward(w: World, cx: number, cy: number): { px: (d: number) => number; py: (d: number) => number } {
  const ctx = Math.floor(cx / S);
  const cty = Math.floor(cy / S);
  const sx = ctx < w.map.width / 2 ? 1 : -1;
  const sy = cty < w.map.height / 2 ? 1 : -1;
  return { px: (d) => ctx + sx * d, py: (d) => cty + sy * d };
}

/** Stand-in for the deaths system (owned by another module): remove dead structures/units. */
function reap(w: World): void {
  for (const st of [...w.structures.values()]) if (st.hp <= 0) removeStructure(w, st);
  for (const u of [...w.units.values()]) if (u.hp <= 0) w.units.delete(u.id);
}

function arena(seed = 1): Sim {
  const sim = makeSim(seed);
  carve(sim.world, 140, 16, 220, 96);
  return sim;
}

describe('nav: paths', () => {
  it('drives a straight path and arrives at the goal', () => {
    const sim = arena();
    const w = sim.world;
    const u = spawnUnit(w, 'gun_buggy', 0, sub(150), sub(30));
    issueMove(w, u, sub(180), sub(30));
    expect(u.pathPending).toBe(true);
    const ticks = runUntilIdle(w, [u], 600);
    expect(isMoving(u)).toBe(false);
    expect(distTiles(u, 180, 30)).toBeLessThan(0.5);
    // 30 tiles at 2.8 t/s ≈ 214 ticks; allow turning/accel slack.
    expect(ticks).toBeLessThan(260);
    expect(Math.abs(u.y - sub(30))).toBeLessThan(S / 4);
  });

  it('avoids a wall of structures', () => {
    const sim = arena();
    const w = sim.world;
    wallLine(w, 165, 20, 165, 45);
    const u = spawnUnit(w, 'gun_buggy', 0, sub(155), sub(30));
    issueMove(w, u, sub(175), sub(30));
    runUntilIdle(w, [u], 800);
    expect(isMoving(u)).toBe(false);
    expect(goalWasUnreachable(u)).toBe(false);
    expect(distTiles(u, 175, 30)).toBeLessThan(0.5);
  });

  it('moves to the closest reachable point when the target is unreachable', () => {
    const sim = arena();
    const w = sim.world;
    // Closed ring around (200, 60).
    wallLine(w, 196, 56, 204, 56);
    wallLine(w, 196, 64, 204, 64);
    wallLine(w, 196, 57, 196, 63);
    wallLine(w, 204, 57, 204, 63);
    const u = spawnUnit(w, 'rifleman', 0, sub(180), sub(60));
    expect(reachable(w, 'foot', u.x, u.y, sub(200), sub(60))).toBe(false);
    issueMove(w, u, sub(200), sub(60));
    runUntilIdle(w, [u], 800);
    expect(isMoving(u)).toBe(false);
    expect(goalWasUnreachable(u)).toBe(true);
    const tx = Math.floor(u.x / S);
    const ty = Math.floor(u.y / S);
    expect(tx < 196 || tx > 204 || ty < 56 || ty > 64).toBe(true);
    expect(Math.hypot(u.x - sub(200), u.y - sub(60)) / S).toBeLessThan(5.2);
  });

  it('repaths when a structure is placed across its path', () => {
    const sim = arena();
    const w = sim.world;
    const u = spawnUnit(w, 'gun_buggy', 0, sub(150), sub(80));
    issueMove(w, u, sub(210), sub(80));
    stepNav(w, 40);
    expect(isMoving(u)).toBe(true);
    expect(u.x).toBeLessThan(sub(170));
    wallLine(w, 180, 68, 180, 92);
    runUntilIdle(w, [u], 1200);
    expect(isMoving(u)).toBe(false);
    expect(distTiles(u, 210, 80)).toBeLessThan(0.5);
  });

  it('tank traps block vehicles but not infantry', () => {
    const sim = arena();
    const w = sim.world;
    // Closed box split by a line of tank traps at x = 160.
    wallLine(w, 150, 50, 170, 50);
    wallLine(w, 150, 60, 170, 60);
    wallLine(w, 150, 51, 150, 59);
    wallLine(w, 170, 51, 170, 59);
    wallLine(w, 160, 51, 160, 59, 'tank_trap');
    const trap = 55 * w.map.width + 160;
    expect(passable(w, trap, 'foot', 0)).toBe(true);
    expect(passable(w, trap, 'tracked', 0)).toBe(false);
    expect(passable(w, trap, 'wheeled', 1)).toBe(false);
    const inf = spawnUnit(w, 'rifleman', 0, sub(155), sub(54));
    const tank = spawnUnit(w, 'battle_tank', 0, sub(153), sub(57));
    issueMove(w, inf, sub(165), sub(54));
    issueMove(w, tank, sub(165), sub(57));
    runUntilIdle(w, [inf, tank], 900);
    expect(distTiles(inf, 165, 54)).toBeLessThan(0.6);
    expect(goalWasUnreachable(inf)).toBe(false);
    expect(goalWasUnreachable(tank)).toBe(true);
    expect(Math.floor(tank.x / S)).toBe(159);
  });

  it('landmines and plans do not block; gates open only for the owner team', () => {
    const sim = arena();
    const w = sim.world;
    const mine = addStructure(w, 'landmine', 1, 200, 30, 0, 'active');
    const plan = addStructure(w, 'copper_wall', 1, 201, 30, 0, 'plan');
    const gate = addStructure(w, 'gate', 0, 202, 30, 0, 'active');
    const W = w.map.width;
    expect(passable(w, 30 * W + 200, 'tracked', 1)).toBe(true);
    expect(passable(w, 30 * W + 201, 'tracked', 1)).toBe(true);
    expect(passable(w, 30 * W + 202, 'tracked', 0)).toBe(true);
    expect(passable(w, 30 * W + 203, 'foot', 0)).toBe(true);
    expect(passable(w, 30 * W + 202, 'tracked', 1)).toBe(false);
    expect(passable(w, 30 * W + 203, 'foot', 1)).toBe(false);
    expect(mine.id && plan.id && gate.id).toBeTruthy();
  });

  it('finds the gaps between gates on the borders of a path cluster, however many there are', () => {
    const sim = arena();
    const w = sim.world;
    const W = w.map.width;
    // Cluster 144..159 x 48..63: P0's gates and gaps take turns along all four sides. Row 48 is closed elsewhere.
    for (let x = 0; x < W; x++) if (x < 144 || x > 159) w.map.terrain[48 * W + x] = T.Cliff;
    w.map.version++;
    for (let x = 144; x < 160; x += 2) for (const y of [47, 63]) addStructure(w, 'gate', 0, x, y, 1, 'active');
    for (let y = 50; y < 62; y += 2) for (const x of [143, 159]) addStructure(w, 'gate', 0, x, y, 0, 'active');
    for (const pid of [0, 1]) {
      const path = findPath(w, 'tracked', pid, sub(150), sub(20), sub(150), sub(90));
      expect(path).not.toBeNull();
      expect(path!.length).toBeLessThan(90);
      for (const t of path!) expect(passable(w, t, 'tracked', pid)).toBe(true);
    }
    const nav = w.cache.nav as NavWorld;
    const most = Math.max(...nav.layers.flatMap((l) => l?.graph?.clusters.map((c) => c.n) ?? []));
    expect(most).toBeGreaterThan(20);
    expect(most).toBeLessThanOrEqual(MAX_NODES);
  });

  /** Ridges down the whole map; the only pass in each (rows 50 and 51) is closed by a gate of player 0's. */
  const pass = (...at: number[]): World => {
    const w = arena().world;
    for (const x of at.length ? at : [180]) {
      for (let y = 0; y < w.map.height; y++) if (y !== 50 && y !== 51) w.map.terrain[y * w.map.width + x] = T.Cliff;
      addStructure(w, 'gate', 0, x, 50, 1, 'active');
    }
    w.map.version++;
    return w;
  };

  it('ends right in front of what is closed to its side only, however far away that is', () => {
    const w = pass();
    for (const from of [186, 192, 216]) {
      const u = spawnUnit(w, 'battle_tank', 1, sub(from), sub(38));
      issueMove(w, u, sub(174), sub(50));
      stepNav(w, 20);
      expect([from, goalWasUnreachable(u), pathEnd(u)]).toEqual([from, true, { x: sub(181), y: sub(50) }]);
      const path = findPath(w, 'tracked', 1, sub(from), sub(38), sub(174), sub(50))!;
      expect(path[path.length - 1]).toBe(50 * w.map.width + 181);
      runUntilIdle(w, [u], 900);
      expect(distTiles(u, 181, 50)).toBeLessThan(1);
      // Once there it stays, also when it is told so again.
      const s0 = navStats(w).expansions;
      issueMove(w, u, sub(174), sub(50));
      stepNav(w, 20);
      expect(isMoving(u)).toBe(false);
      expect(navStats(w).expansions - s0).toBeLessThan(4000);
      removeUnit(w, u);
    }
  });

  it('gets as close as it can when it is close by already', () => {
    const w = pass();
    const u = spawnUnit(w, 'battle_tank', 1, sub(184), sub(56));
    issueMove(w, u, sub(174), sub(56));
    stepNav(w, 20);
    expect(pathEnd(u)).toEqual({ x: sub(181), y: sub(56) });
  });

  it('goes a long way round to get closer to it', () => {
    const w = pass();
    // A wall of its own side's enemies runs along in front of the pass, 25 tiles each way.
    wallLine(w, 186, 25, 186, 75);
    const u = spawnUnit(w, 'battle_tank', 1, sub(190), sub(50));
    issueMove(w, u, sub(174), sub(50));
    stepNav(w, 20);
    expect(pathEnd(u)).toEqual({ x: sub(181), y: sub(50) });
    runUntilIdle(w, [u], 1600);
    expect(distTiles(u, 181, 50)).toBeLessThan(1);
  });

  /**
   * Sends them there again every half second, as a chase does, for 10 s. How far they get on average (tiles), and how
   * much searching that takes per tick.
   */
  const chase = (w: World, us: Unit[], x: number, y: number) => {
    stepNav(w, 60); // (the planner has its maps ready then)
    const from = us.map((u) => [u.x, u.y]);
    const e0 = navStats(w).expansions;
    for (let i = 0; i < 20; i++) {
      for (const u of us) issueMove(w, u, x, y);
      stepNav(w, 10);
    }
    const way = us.map((u, i) => Math.hypot(u.x - from[i][0], u.y - from[i][1]) / S);
    return { tiles: way.reduce((a, b) => a + b, 0) / us.length, work: (navStats(w).expansions - e0) / 200 };
  };
  const squad = (w: World, def: string, n: number, tx: number, ty: number) =>
    Array.from({ length: n }, (_, i) => spawnUnit(w, def, 1, sub(tx + 2 * (i % 5)), sub(ty + 2 * Math.floor(i / 5))));
  /** A ring of player 0's large walls from (152, 42) to (169, 59): nobody crushes those. */
  const bulky = (w: World) => {
    for (let i = 0; i < 9; i++) for (let k = 0; k < 9; k++) if (i % 8 === 0 || k % 8 === 0) addStructure(w, 'large_copper_wall', 0, 152 + 2 * i, 42 + 2 * k, 0, 'active');
  };

  it('lets a whole group share one search for a way that is closed to its side', () => {
    const w = pass();
    const { tiles, work } = chase(w, squad(w, 'battle_tank', 40, 200, 42), sub(174), sub(50));
    expect(tiles).toBeGreaterThan(13); // (they drive 1.6 tiles/s)
    expect(work).toBeLessThan(400);
  });

  it('doesn’t search again for every change on the map, the less the longer it took', () => {
    /** The searching per tick, for units sent there in every tick, while somebody far away builds and tears down all the time. */
    const busy = (def: string, sent: boolean) => {
      const heavy = def === 'titan_walker'; // (one of those has to look at the whole map)
      const w = heavy ? arena().world : pass();
      if (heavy) bulky(w);
      const us = squad(w, def, 8, 200, 46);
      stepNav(w, 60);
      const e0 = navStats(w).expansions;
      for (let i = 0; i < 100; i++) {
        if (i % 2) removeStructure(w, [...w.structures.values()].at(-1)!);
        else addStructure(w, 'depot', 0, 20, 20, 0, 'active');
        if (sent) for (const u of us) issueMove(w, u, sub(heavy ? 160 : 174), sub(50));
        stepNav(w);
      }
      expect(us.every((u) => goalWasUnreachable(u) === sent)).toBe(true);
      return (navStats(w).expansions - e0) / 100;
    };
    // (The rest is the upkeep of the planner's own map.)
    expect(busy('battle_tank', true) - busy('battle_tank', false)).toBeLessThan(1000);
    expect(busy('titan_walker', true) - busy('titan_walker', false)).toBeLessThan(2000);
  });

  it('sends heavy units straight at a building, whatever they could crush on the way', () => {
    const w = arena().world;
    const s = addStructure(w, 'refinery', 0, 160, 50, 0, 'active');
    const { tiles, work } = chase(w, squad(w, 'titan_walker', 8, 190, 48), s.x, s.y);
    expect(tiles).toBeGreaterThan(8.5); // (1 tile/s)
    expect(work).toBeLessThan(200);
    // Nor do they scan the map again and again where the walls are too large for them.
    bulky(w);
    const again = chase(w, squad(w, 'titan_walker', 8, 190, 70), s.x, s.y);
    expect(again.tiles).toBeGreaterThan(8);
    expect(again.work).toBeLessThan(1000);
  });

  /** A ring of player 0's walls from (150, 40) to (170, 60), with a gate in it or without. */
  const walled = (gate: boolean): World => {
    const w = arena().world;
    weaponsFree(w); // (nothing is crushed during the Grace Period)
    for (const y of [40, 60]) wallLine(w, 150, y, 170, y);
    for (const x of [150, 170]) {
      wallLine(w, x, 41, x, gate && x === 170 ? 54 : 59);
      if (gate && x === 170) wallLine(w, x, 57, x, 59);
    }
    if (gate) addStructure(w, 'gate', 0, 170, 55, 1, 'active');
    return w;
  };

  /** Where its way leads to: a tile. */
  const last = (w: World, u: Unit) => [u.path!.at(-1)! % w.map.width, Math.floor(u.path!.at(-1)! / w.map.width)];

  it('sends heavy units through walls that stop the others', () => {
    const w = walled(true);
    const [tank, titan] = [spawnUnit(w, 'battle_tank', 1, sub(186), sub(50)), spawnUnit(w, 'titan_walker', 1, sub(186), sub(46))];
    for (const u of [tank, titan, tank, titan]) {
      stopMoving(w, u);
      issueMove(w, u, sub(164), sub(50));
      stepNav(w, 20);
    }
    expect(pathEnd(tank)).toEqual({ x: sub(171), y: sub(50) });
    expect(goalWasUnreachable(tank)).toBe(true);
    expect(last(w, titan)).toEqual([164, 50]);
    expect(goalWasUnreachable(titan)).toBe(false);
  });

  it('sends them right up to a building behind walls, and onto a wall if told so', () => {
    const w = walled(false);
    const s = addStructure(w, 'refinery', 0, 159, 49, 0, 'active');
    const titan = spawnUnit(w, 'titan_walker', 1, sub(186), sub(50));
    issueMove(w, titan, s.x, s.y);
    stepNav(w, 20);
    const [x, y] = last(w, titan);
    expect(Math.max(Math.abs(x - 160), Math.abs(y - 50))).toBe(2);
    issueMove(w, titan, sub(170), sub(45));
    stepNav(w, 20);
    expect(last(w, titan)).toEqual([170, 45]);
  });

  it('lets them through as soon as it opens', () => {
    const w = pass();
    const us = squad(w, 'battle_tank', 6, 186, 46);
    chase(w, us, sub(174), sub(50));
    expect(us.every((u) => u.x > sub(180))).toBe(true);
    removeStructure(w, w.structures.get(w.occ[50 * w.map.width + 180])!);
    chase(w, us, sub(174), sub(50));
    expect(us.filter((u) => u.x < sub(180)).length).toBe(6);
  });

  it('ends elsewhere for whoever stands elsewhere', () => {
    const w = pass(160, 214);
    const [outside, between] = [spawnUnit(w, 'battle_tank', 1, sub(219), sub(30)), spawnUnit(w, 'battle_tank', 1, sub(176), sub(60))];
    for (let i = 0; i < 4; i++) {
      for (const u of i % 2 ? [outside, between] : [between, outside]) {
        stopMoving(w, u);
        issueMove(w, u, sub(154), sub(50));
      }
      stepNav(w, 20);
      expect([pathEnd(outside)!.x, pathEnd(between)!.x], String(i)).toEqual([sub(215), sub(161)]);
      expect([last(w, outside), last(w, between)], String(i)).toEqual([[215, 50], [161, 50]]);
    }
    runUntilIdle(w, [outside, between], 600);
    expect(distTiles(outside, 215, 50)).toBeLessThan(1);
    expect(distTiles(between, 161, 50)).toBeLessThan(1);
  });

  it('ends elsewhere once somebody builds right there', () => {
    const w = pass();
    const us = squad(w, 'battle_tank', 10, 200, 46);
    const send = () => {
      for (const u of us) issueMove(w, u, sub(174), sub(50));
      stepNav(w, 2);
    };
    stepNav(w, 60);
    send();
    expect(us.map((u) => pathEnd(u))).toEqual(us.map(() => ({ x: sub(181), y: sub(50) })));
    addStructure(w, 'gate', 0, 181, 50, 1, 'active');
    send();
    expect(us.map((u) => pathEnd(u))).toEqual(us.map(() => ({ x: sub(181), y: sub(49) })));
  });

  it('remembers only so many of them', () => {
    const w = pass();
    const u = spawnUnit(w, 'battle_tank', 1, sub(186), sub(50));
    for (let i = 0; i < 80; i++) {
      issueMove(w, u, sub(165 + (i % 10)), sub(40 + Math.floor(i / 10)));
      stepNav(w, 2);
    }
    expect((w.cache.nav as NavWorld).ends!.size).toBe(ENDS_CACHE);
  });

  it('plans long paths with HPA* (adjacent, passable, no corner cutting)', () => {
    const sim = makeSim(5);
    const w = sim.world;
    for (const move of ['foot', 'wheeled', 'tracked', 'hover'] as const) {
      const path = findPath(w, move, 0, sub(30), sub(40), sub(225), sub(200));
      expect(path).not.toBeNull();
      expect(path!.length).toBeGreaterThan(150);
      const W = w.map.width;
      let prev = 40 * W + 30;
      for (const t of path!) {
        const dx = (t % W) - (prev % W);
        const dy = Math.floor(t / W) - Math.floor(prev / W);
        expect(Math.max(Math.abs(dx), Math.abs(dy))).toBe(1);
        expect(passable(w, t, move, 0)).toBe(true);
        if (dx !== 0 && dy !== 0) {
          expect(passable(w, prev + dx, move, 0)).toBe(true);
          expect(passable(w, prev + dy * W, move, 0)).toBe(true);
        }
        prev = t;
      }
    }
    // Wheeled units never route through forest (§12.6: impassable).
    const wheeled = findPath(w, 'wheeled', 0, sub(14), sub(160), sub(60), sub(165))!;
    expect(wheeled.length).toBeGreaterThan(40);
    for (const t of wheeled) expect(w.map.terrain[t]).not.toBe(T.Forest);
    expect(nearestPassable(w, sub(35), sub(160), 'wheeled')).not.toBeNull();
  });

  it('finds the free spot closest to the point itself, not to the middle of its tile', () => {
    const w = arena().world;
    wallLine(w, 160, 40, 160, 44);
    const from = (x: number, y: number) => {
      const p = nearestPassable(w, Math.round((160 + x) * S), Math.round((42 + y) * S), 'foot')!;
      return [p.x / S - 160.5, p.y / S - 42.5];
    };
    expect([from(0.3, 0.5), from(0.7, 0.5)]).toEqual([[-1, 0], [1, 0]]);
    expect([from(0.3, 0.1), from(0.3, 2.8)]).toEqual([[-1, 0], [0, 3]]);
  });

  it('moves a group with a shared flow field', () => {
    const sim = arena();
    const w = sim.world;
    const units: Unit[] = [];
    for (let i = 0; i < 24; i++) units.push(spawnUnit(w, 'gun_buggy', 0, sub(146 + (i % 6) * 2), sub(20 + Math.floor(i / 6) * 2)));
    for (const u of units) issueMove(w, u, sub(205), sub(85));
    const before = navStats(w).flowsBuilt;
    runUntilIdle(w, units, 1500);
    expect(navStats(w).flowsBuilt).toBeGreaterThan(before);
    for (const u of units) {
      expect(isMoving(u)).toBe(false);
      expect(distTiles(u, 205, 85)).toBeLessThan(7);
    }
  });

  it('drives around parked vehicles instead of waiting behind them', () => {
    const sim = arena();
    const w = sim.world;
    // Nine tanks side by side across the way, nobody inside the gap-free row moves.
    const row: Unit[] = [];
    for (let i = 0; i < 9; i++) row.push(spawnUnit(w, 'battle_tank', 0, sub(175), sub(46 + i)));
    const buggy = spawnUnit(w, 'gun_buggy', 0, sub(165), sub(50));
    issueMove(w, buggy, sub(185), sub(50));
    // 20 tiles straight, about 25 around the end of the row, at 2.8 tiles/s.
    const ticks = runUntilIdle(w, [buggy], 600);
    expect(distTiles(buggy, 185, 50)).toBeLessThan(1);
    expect(ticks).toBeLessThan(12 * 20);
    for (const [i, u] of row.entries()) expect(distTiles(u, 175, 46 + i)).toBeLessThan(0.3);
  });

  it('vehicles that park in the way later are driven around too', () => {
    const sim = arena();
    const w = sim.world;
    const buggy = spawnUnit(w, 'gun_buggy', 0, sub(150), sub(50));
    issueMove(w, buggy, sub(205), sub(50)); // far away: a path over several clusters
    stepNav(w, 20);
    const row: Unit[] = [];
    for (let i = 0; i < 5; i++) row.push(spawnUnit(w, 'battle_tank', 0, sub(170), sub(48 + i)));
    const ticks = runUntilIdle(w, [buggy], 900);
    expect(distTiles(buggy, 205, 50)).toBeLessThan(1);
    expect(ticks).toBeLessThan(25 * 20);
    for (const [i, u] of row.entries()) expect(distTiles(u, 170, 48 + i)).toBeLessThan(0.3);
  });

  it('pushes through when a parked vehicle plugs the only way', () => {
    const sim = arena();
    const w = sim.world;
    wallLine(w, 175, 16, 175, 49);
    wallLine(w, 175, 51, 175, 95);
    const plug = spawnUnit(w, 'gun_buggy', 0, sub(175), sub(50));
    const tank = spawnUnit(w, 'battle_tank', 0, sub(170), sub(50));
    issueMove(w, tank, sub(182), sub(50));
    runUntilIdle(w, [tank], 1200);
    expect(distTiles(tank, 182, 50)).toBeLessThan(1);
    expect(plug.hp).toBeGreaterThan(0);
  });

  /** Vehicles that have dug in: nobody shoves them aside. */
  const dugIn = (w: World, ...at: [number, number][]): Unit[] =>
    at.map(([x, y]) => {
      const u = spawnUnit(w, 'battle_tank', 0, sub(x), sub(y));
      u.deployed = true;
      return u;
    });

  it('long ones lead around somebody who has dug in right where they cross from one part of the map to the next', () => {
    const sim = arena();
    const w = sim.world;
    // Paths across the map are planned in pieces of 16 × 16 tiles, with two crossings on each side: here in rows 20 and 27.
    const way = findPath(w, 'tracked', 0, sub(157), sub(27), sub(205), sub(27))!;
    expect(way).toEqual(expect.arrayContaining([159, 160].map((x) => 27 * w.map.width + x)));
    dugIn(w, [159, 27], [160, 27]);
    const tank = spawnUnit(w, 'battle_tank', 0, sub(157), sub(27));
    issueMove(w, tank, sub(205), sub(27));
    const ticks = runUntilIdle(w, [tank], 60 * 20);
    expect(distTiles(tank, 205, 27)).toBeLessThan(1);
    expect(ticks).toBeLessThan(((48 + 4) / 1.6) * 20);
  });

  it.each(['battle_tank', 'gun_buggy', 'rifleman', 'titan_walker'])('leads around those who have dug in side by side, even if that is a long way (%s)', (def) => {
    const sim = arena();
    const w = sim.world;
    dugIn(w, ...Array.from({ length: 25 }, (_, i): [number, number] => [175, 38 + i]));
    const u = spawnUnit(w, def, 0, sub(172), sub(50));
    issueMove(w, u, sub(178), sub(50));
    runUntilIdle(w, [u], 60 * 20);
    expect(distTiles(u, 178, 50)).toBeLessThan(1);
  });

  it('looks further for a way around on long ones too', () => {
    const sim = arena();
    const w = sim.world;
    // Right across one of those pieces (x 176 to 191, y 48 to 63) and 4 tiles beyond on either side.
    dugIn(w, ...Array.from({ length: 24 }, (_, i): [number, number] => [184, 44 + i]));
    const u = spawnUnit(w, 'battle_tank', 0, sub(182), sub(56));
    issueMove(w, u, sub(215), sub(56));
    runUntilIdle(w, [u], 60 * 20);
    expect(distTiles(u, 215, 56)).toBeLessThan(1);
  });

  it('leads a whole group around them without a stop', () => {
    const drive = (...row: [number, number][]) => {
      const sim = arena();
      const w = sim.world;
      dugIn(w, ...row);
      const us = Array.from({ length: 12 }, (_, i) => spawnUnit(w, 'battle_tank', 0, sub(150 + (i % 4)), sub(49 + Math.floor(i / 4))));
      for (const u of us) issueMove(w, u, sub(205), sub(50));
      const ticks = runUntilIdle(w, us, 90 * 20);
      for (const u of us) expect(distTiles(u, 205, 50)).toBeLessThan(5);
      return ticks / 20;
    };
    // Seven tiles to either side of a line 13 long: two more in all.
    const free = drive();
    expect(drive(...Array.from({ length: 13 }, (_, i): [number, number] => [178, 44 + i]))).toBeLessThan(free + 4);
  });

  it('a group drives up to those that only stand in the way, as most of them make way, but turns off early where somebody has dug in', () => {
    /** Has anybody of a group looked for a way of its own by the time that its first ones are two tiles away from the row? */
    const turned = (deployed: boolean) => {
      const sim = arena();
      const w = sim.world;
      for (const u of dugIn(w, ...Array.from({ length: 5 }, (_, i): [number, number] => [172, 48 + i]))) u.deployed = deployed;
      const us = Array.from({ length: 12 }, (_, i) => spawnUnit(w, 'battle_tank', 0, sub(150 + (i % 4)), sub(49 + Math.floor(i / 4))));
      for (const u of us) issueMove(w, u, sub(205), sub(50));
      while (us.some((u) => u.pathPending)) stepNav(w);
      expect(navStats(w).flowsBuilt).toBeGreaterThan(0);
      const n0 = navStats(w).served;
      while (Math.max(...us.map((u) => u.x)) < sub(170)) stepNav(w);
      return navStats(w).served > n0;
    };
    expect([turned(false), turned(true)]).toEqual([false, true]);
  });

  it('goes as close as it can to where somebody has dug in, on long ones too, and plans that way only once', () => {
    const sim = arena();
    const w = sim.world;
    dugIn(w, [205, 50]);
    const u = spawnUnit(w, 'battle_tank', 0, sub(150), sub(50));
    issueMove(w, u, sub(205), sub(50));
    while (distTiles(u, 205, 50) > 8) stepNav(w);
    expect(navStats(w).served).toBe(1);
    runUntilIdle(w, [u], 60 * 20);
    expect(distTiles(u, 205, 50)).toBeLessThan(2);
  });

  it('air units fly straight over obstacles', () => {
    const sim = arena();
    const w = sim.world;
    wallLine(w, 170, 20, 170, 60);
    const jet = spawnUnit(w, 'strike_jet', 0, sub(150), sub(40));
    issueMove(w, jet, sub(190), sub(40));
    expect(jet.pathPending).toBe(false);
    const ticks = runUntilIdle(w, [], 1);
    expect(ticks).toBe(1);
    for (let i = 0; i < 400 && isMoving(jet); i++) stepNav(w);
    expect(isMoving(jet)).toBe(false);
    expect(Math.abs(jet.y - sub(40))).toBeLessThan(S / 2);
    expect(distTiles(jet, 190, 40)).toBeLessThan(1);
  });

  it('infantry take sub-cell slots (5 per tile) on arrival', () => {
    const sim = arena();
    const w = sim.world;
    const inf: Unit[] = [];
    for (let i = 0; i < 7; i++) inf.push(spawnUnit(w, 'rifleman', 0, sub(160 + i), sub(70)));
    for (const u of inf) issueMove(w, u, sub(175), sub(70));
    runUntilIdle(w, inf, 900);
    stepNav(w, 40);
    const W = w.map.width;
    const perTile = new Map<number, Set<number>>();
    for (const u of inf) {
      const st = u.fx.nav;
      expect(st.slotTile).toBeGreaterThanOrEqual(0);
      const set = perTile.get(st.slotTile) ?? new Set<number>();
      expect(set.has(u.subcell)).toBe(false);
      set.add(u.subcell);
      perTile.set(st.slotTile, set);
    }
    expect(perTile.get(70 * W + 175)?.size).toBe(5);
  });

  it('stopMoving clears the order', () => {
    const sim = arena();
    const w = sim.world;
    const u = spawnUnit(w, 'battle_tank', 0, sub(150), sub(30));
    issueMove(w, u, sub(200), sub(30));
    stepNav(w, 30);
    stopMoving(w, u);
    const x = u.x;
    stepNav(w, 10);
    expect(isMoving(u)).toBe(false);
    expect(u.path).toBeNull();
    expect(Math.abs(u.x - x)).toBeLessThan(S);
  });
});

describe('nav: what is parked in the way', () => {
  const at = (w: World, x: number, y: number) => y * w.map.width + x;
  const TOLL = { shove: 500, dug: 5000, gap: 2000 };

  /** What the way from (150, 50) to `to` costs a tank that has nothing but the tiles up to there to drive on. */
  const cost = (to: [number, number], marks: [number, number, number][], tick = 0) => {
    const w = arena().world;
    w.tick = 10;
    const nav = getNav(w);
    const layer = layerFor(w, nav, spawnUnit(w, 'battle_tank', 0, sub(200), sub(80)))!;
    for (const [x, y, kind] of marks) park(nav, at(w, x, y), w.tick + tick, kind);
    const o: SearchOpts = { x0: 150, y0: 50, x1: to[0] + 1, y1: to[1] + 1, tk: -1, cap: 1000, parked: TOLL };
    expect(astar(w, nav, layer, at(w, 150, 50), at(w, ...to), o).status).toBe(0);
    return nav.g[at(w, ...to)];
  };
  const DIAGONAL = cost([151, 51], []);

  it('costs more to drive through, most of all somebody who has dug in; but not where it is going anyway', () => {
    const free = 10 * COST_PER_TILE;
    expect(cost([160, 50], [])).toBe(free);
    expect(cost([160, 50], [[155, 50, PK_SHOVE]])).toBe(free + TOLL.shove);
    expect(cost([160, 50], [[155, 50, PK_DUG]])).toBe(free + TOLL.dug);
    expect(cost([160, 50], [[160, 50, PK_DUG]])).toBe(free);
  });

  it('counts for one tick only', () => {
    expect(cost([160, 50], [[155, 50, PK_DUG]], -1)).toBe(10 * COST_PER_TILE);
  });

  it('two that stand corner to corner leave a gap that costs as well', () => {
    const between = (a: number, b: number) => cost([151, 51], [[151, 50, a], [150, 51, b]]) - DIAGONAL;
    expect([between(PK_SHOVE, PK_SHOVE), between(PK_SHOVE, PK_DUG), between(PK_DUG, PK_SHOVE)]).toEqual([TOLL.shove, TOLL.shove, TOLL.shove]);
    expect(between(PK_DUG, PK_DUG)).toBe(TOLL.gap);
    // Past a single one there is room.
    expect([cost([151, 51], [[151, 50, PK_DUG]]), cost([151, 51], [[150, 51, PK_SHOVE]])]).toEqual([DIAGONAL, DIAGONAL]);
  });

  it('the one that has dug in counts where another one stands on the same tile', () => {
    const w = arena().world;
    const nav = getNav(w);
    const both = (a: number, b: number, i: number) => {
      park(nav, i, w.tick, a);
      park(nav, i, w.tick, b);
      return parkedOn(nav, i, w.tick);
    };
    expect([both(PK_DUG, PK_SHOVE, 700), both(PK_SHOVE, PK_DUG, 701), parkedOn(nav, 702, w.tick)]).toEqual([PK_DUG, PK_DUG, 0]);
    expect(parkedOn(nav, 700, w.tick + 1)).toBe(0);
  });

  it('takes up its own tile, and the next one too if it stands close to that', () => {
    /** Which tiles around (160, 60) a unit takes up that stands that far (tiles) off its middle, and how. */
    const taken = (def: string, dx: number, dy: number, deployed = false) => {
      const w = arena().world;
      const nav = getNav(w);
      const u = spawnUnit(w, def, 0, sub(160) + Math.round(dx * S), sub(60) + Math.round(dy * S));
      u.deployed = deployed;
      markParked(w, nav);
      const out: Record<string, number> = {};
      for (let y = 58; y <= 62; y++) for (let x = 158; x <= 162; x++) if (parkedOn(nav, at(w, x, y), w.tick)) out[`${x - 160},${y - 60}`] = parkedOn(nav, at(w, x, y), w.tick);
      return out;
    };
    expect(taken('battle_tank', 0, 0)).toEqual({ '0,0': PK_SHOVE });
    expect(taken('battle_tank', 0, 0, true)).toEqual({ '0,0': PK_DUG });
    expect(taken('battle_tank', 0.45, 0, true)).toEqual({ '0,0': PK_DUG, '1,0': PK_DUG });
    expect(taken('titan_walker', 0, 0)).toEqual({ '0,0': PK_SHOVE, '1,0': PK_SHOVE, '-1,0': PK_SHOVE, '0,1': PK_SHOVE, '0,-1': PK_SHOVE });
    expect([taken('rifleman', 0, 0), taken('strike_jet', 0, 0)]).toEqual([{}, {}]);
  });

  /** The first tiles of the way a unit is given, with those that stand in its way (dug in or not). */
  const way = (def: string, from: [number, number], to: [number, number], parked: [number, number][], deployed: boolean, prepare: (w: World) => void = () => {}) => {
    const w = arena().world;
    prepare(w);
    for (const [x, y] of parked) spawnUnit(w, 'battle_tank', 0, sub(x), sub(y)).deployed = deployed;
    const u = spawnUnit(w, def, 0, sub(from[0]), sub(from[1]));
    // In its first ticks a match makes the graphs of the whole map that long paths need.
    do stepNav(w);
    while (navStats(w).lastTickExp > 0);
    issueMove(w, u, sub(to[0]), sub(to[1]));
    const n0 = navStats(w).expansions;
    stepNav(w);
    return { w, u, path: u.path ?? [], work: navStats(w).expansions - n0 };
  };

  it('infantry squeezes past parked vehicles where others drive around them', () => {
    // A wall with two openings: a tank stands in the one straight ahead, the other one is 6 tiles farther down.
    const through = (def: string) => {
      const { w, path } = way(def, [166, 50], [174, 50], [[170, 50]], false, (w) => {
        for (let y = 38; y <= 62; y++) if (y !== 50 && y !== 56) wallLine(w, 170, y, 170, y);
      });
      return [50, 56].filter((y) => path.includes(at(w, 170, y)));
    };
    expect(through('rifleman')).toEqual([50]);
    expect(through('gun_buggy')).toEqual([56]);
  });

  it('infantry walks between two that have dug in corner to corner, a vehicle takes the long way round', () => {
    const row = Array.from({ length: 25 }, (_, i): [number, number] => [158 + i, 38 + i]);
    const steps = (def: string) => way(def, [168, 52], [172, 48], row, true).path.length;
    expect(steps('rifleman')).toBeLessThan(7);
    expect(steps('battle_tank')).toBeGreaterThan(20);
  });

  it('one look for a way is enough, unless it leads through somebody who has dug in', () => {
    /** How many times as much as the first look (within 12 tiles around the two ends) the unit's path has cost to find. */
    const looks = (parked: [number, number][], deployed: boolean) => {
      const { w, u, work } = way('battle_tank', [160, 50], [180, 50], parked, deployed);
      const nav = getNav(w);
      const { vehicle, dugIn } = MOVEMENT.parkedCostTiles;
      const o: SearchOpts = {
        x0: 160 - DIRECT_MARGIN, y0: 50 - DIRECT_MARGIN, x1: 181 + DIRECT_MARGIN, y1: 51 + DIRECT_MARGIN, tk: 1, cap: DIRECT_CAP, partial: true,
        parked: { shove: vehicle * COST_PER_TILE, dug: dugIn * COST_PER_TILE, gap: dugIn * COST_PER_TILE },
      };
      return work / astar(w, nav, layerFor(w, nav, u)!, at(w, 160, 50), at(w, 180, 50), o).expansions;
    };
    // Shoulder to shoulder from one end of what it looks at to the other.
    const row = Array.from({ length: 27 }, (_, i): [number, number] => [170, 37 + i]);
    expect(looks([], false)).toBe(1);
    expect(looks(row, false)).toBe(1);
    expect(looks([[180, 50]], true)).toBe(1);
    expect(looks(row, true)).toBeGreaterThan(1.5);
  });
});

describe('nav: a straight way', () => {
  it.each([[152, 51], [151, 52]])('leads past a corner only if there is room on both sides of it: not with a wall at (%i, %i)', (tx, ty) => {
    const w = arena().world;
    const u = spawnUnit(w, 'gun_buggy', 0, sub(150), sub(50));
    const clear = () => {
      stepNav(w);
      return lineClear(w, getNav(w), layerFor(w, getNav(w), u)!, -1, sub(150), sub(50), sub(154), sub(54), 0xffff);
    };
    expect(clear()).toBe(true);
    addStructure(w, 'copper_wall', 1, tx, ty, 0, 'active');
    expect(clear()).toBe(false);
  });
});

describe('nav: a way that gets closed', () => {
  /** `n` of them on the way east along row 50, as soon as the first is at x = `at`. */
  const march = (def: string, n: number, at: number) => {
    const w = arena().world;
    weaponsFree(w);
    const us = Array.from({ length: n }, (_, i) => spawnUnit(w, def, 0, sub(150 - Math.floor(i / 3)), sub(49 + (i % 3))));
    const go = () => us.forEach((u, i) => issueMove(w, u, sub(186 - Math.floor(i / 3)), sub(49 + (i % 3))));
    go();
    const front = () => Math.floor(Math.max(...us.map((u) => u.x)) / S);
    while (front() < at) stepNav(w);
    stepNav(w); // and has looked round from there
    /** Walls across the way, so many tiles in front of the first: from the middle as far as that to both sides. */
    const close = (ahead: number, half = 2, def = 'copper_wall') => {
      const step = structureDef(def).size[1];
      for (let y = 50 - half; y <= 50 + half; y += step) addStructure(w, def, 1, front() + ahead, y, 0, 'active');
    };
    return { w, us, go, front, close };
  };

  it.each([
    ['battle_tank', 1, 160, 1], ['battle_tank', 1, 160, 2], ['battle_tank', 1, 160, 12], ['rifleman', 1, 160, 2], ['gun_buggy', 3, 160, 3],
    ['battle_tank', 9, 160, 1], ['battle_tank', 9, 160, 2], ['rifleman', 9, 160, 6, 20], ['gun_buggy', 9, 178, 2], ['rifleman', 9, 178, 2], ['titan_walker', 1, 160, 2, 3, 'large_copper_wall'],
  ] as const)(
    'is noticed at once: %s × %i at x = %i, walls %i tiles ahead', (def, n, at, ahead, half?: number, wall?: string) => {
      const [late, known] = [false, true].map((told) => {
        const { w, us, go, close } = march(def, n, at);
        close(ahead, half, wall);
        if (told) for (const u of us) stopMoving(w, u);
        if (told) go(); // told anew: this way leads round them from the start
        return runUntilIdle(w, us, 1500);
      });
      expect(late).toBeLessThanOrEqual(known + (ahead > 8 ? 20 : 10));
    });

  it('is no matter to whoever rolls over walls', () => {
    const [walls, none] = [true, false].map((closed) => {
      const { w, us, close } = march('titan_walker', 1, 160);
      if (closed) close(2);
      for (let t = 1; t < 1500; t++) {
        stepNav(w);
        reap(w);
        if (!isMoving(us[0])) return t;
      }
      return 1500;
    });
    expect(walls).toBeLessThanOrEqual(none + 5);
  });

  it('makes nobody look for another who isn\'t near it, or on another', () => {
    const { w, us, front, close } = march('battle_tank', 1, 155);
    const { served } = navStats(w);
    wallLine(w, front() - 2, 48, front() - 2, 52, 'copper_wall', 1); // behind it
    wallLine(w, front() + 2, 52, front() + 2, 56, 'copper_wall', 1); // beside its way
    close(14);
    const x = front() + 14;
    while (front() < x - 9) stepNav(w);
    expect(navStats(w).served).toBe(served);
    runUntilIdle(w, us, 1500);
    expect(navStats(w).served).toBe(served + 1);
  });

  /** A buggy on its way east along row 50 and then south along column 170, both one tile wide, 5 tiles before the corner. There's another way round, from further back. */
  const corner = () => {
    const w = arena().world;
    weaponsFree(w);
    carve(w, 140, 16, 220, 96, T.Cliff);
    for (const [x0, y0, x1, y1] of [[150, 50, 171, 51], [170, 50, 171, 81], [154, 50, 155, 81], [154, 80, 171, 81]]) carve(w, x0, y0, x1, y1);
    const u = spawnUnit(w, 'gun_buggy', 0, sub(150), sub(50));
    const go = () => issueMove(w, u, sub(170), sub(76));
    go();
    while (u.x < 165 * S) stepNav(w);
    /** A wall so many tiles after the corner. */
    const close = (after: number) => addStructure(w, 'copper_wall', 1, 170, 50 + after, 0, 'active');
    return { w, u, go, close };
  };

  it.each([1, 3])('is noticed at once behind a corner too: %i tiles after it', (after) => {
    const [late, known] = [false, true].map((told) => {
      const { w, u, go, close } = corner();
      close(after);
      if (told) stopMoving(w, u);
      if (told) go();
      return runUntilIdle(w, [u], 3000);
    });
    expect(late).toBeLessThanOrEqual(known + 10);
  });

  it('makes nobody look for another far behind a corner', () => {
    const { w, u, close } = corner();
    const { served } = navStats(w);
    close(14);
    while (u.y < 55 * S) stepNav(w);
    expect(navStats(w).served).toBe(served);
    while (u.y < 58 * S && navStats(w).served === served) stepNav(w);
    expect(navStats(w).served).toBe(served + 1);
  });
});

describe('nav: Grace Veil (§5.1)', () => {
  it('blocks enemies from entering during grace and pushes intruders out', () => {
    const sim = makeSim(2);
    const w = sim.world;
    expect(w.phase).toBe('grace');
    const core = w.structures.get(w.players[0].coreId)!;
    const R = coreRadius(w) * S;
    const inVeil = (u: Unit): boolean => (u.x - core.x) ** 2 + (u.y - core.y) ** 2 < (R - S) ** 2;
    const { px, py } = toward(w, core.x, core.y);
    // Enemy ordered into the veil stops at its edge; never inside.
    const enemy = spawnUnit(w, 'gun_buggy', 1, sub(px(45)), sub(py(40)));
    issueMove(w, enemy, sub(px(10)), sub(py(10)));
    // Own unit may enter.
    const own = spawnUnit(w, 'gun_buggy', 0, sub(px(45)), sub(py(44)));
    issueMove(w, own, sub(px(10)), sub(py(12)));
    runUntilIdle(w, [enemy, own], 1200, () => {
      if (inVeil(enemy)) {
        throw new Error(`enemy entered the veil at ${enemy.x / S}, ${enemy.y / S} (tick ${w.tick})`);
      }
    });
    expect(goalWasUnreachable(enemy)).toBe(true);
    expect(inVeil(own)).toBe(true);
    // Intruders (ground + air) placed inside get pushed out.
    const intruder = spawnUnit(w, 'rifleman', 1, sub(px(12)), sub(py(12)));
    const jet = spawnUnit(w, 'strike_jet', 1, sub(px(8)), sub(py(14)));
    stepNav(w, 200);
    expect(inVeil(intruder)).toBe(false);
    expect(inVeil(jet)).toBe(false);
    // After grace, the veil is gone.
    w.phase = 'live';
    w.graceEndTick = 0;
    issueMove(w, enemy, sub(px(12)), sub(py(12)));
    runUntilIdle(w, [enemy], 1200);
    expect(inVeil(enemy)).toBe(true);
  });

  it('routes enemies around a veil instead of through it', () => {
    const sim = makeSim(2);
    const w = sim.world;
    const core = w.structures.get(w.players[0].coreId)!;
    const R = coreRadius(w) * S;
    const { px, py } = toward(w, core.x, core.y);
    const enemy = spawnUnit(w, 'rifleman', 1, sub(px(40)), sub(py(6)));
    issueMove(w, enemy, sub(px(10)), sub(py(40)));
    runUntilIdle(w, [enemy], 2000, () => {
      if ((enemy.x - core.x) ** 2 + (enemy.y - core.y) ** 2 < (R - S) ** 2) throw new Error('enemy cut through the veil');
    });
    expect(isMoving(enemy)).toBe(false);
    expect(distTiles(enemy, px(10), py(40))).toBeLessThan(0.6);
  });

  it('lets aircraft slide along a veil to the other side, wherever they meet it', () => {
    const w = testSim().world;
    const core = coreOf({ world: w } as Sim, 1);
    const R = coreRadius(w) * S;
    for (const off of [-22, -9, -1, 0, 1, 9, 22]) {
      const u = spawnUnit(w, 'gunship', 0, core.x - 40 * S, core.y + off * S);
      issueMove(w, u, core.x + 40 * S, core.y + off * S);
      // Half the way around is π/2 times the way through; it may take twice that.
      const ticks = runUntilIdle(w, [u], Math.ceil((3.2 * 80 * S) / u.speed), () => {
        if ((u.x - core.x) ** 2 + (u.y - core.y) ** 2 < (R - S) ** 2) throw new Error(`${off}: flew into the veil`);
      });
      expect(isMoving(u), `${off}: still under way after ${ticks} ticks at ${(u.x - core.x) / S}, ${(u.y - core.y) / S}`).toBe(false);
      expect(Math.hypot(u.x - core.x - 40 * S, u.y - core.y - off * S) / S).toBeLessThan(1);
      removeUnit(w, u);
    }
  });

  it('sends aircraft all the way around: past the dents between a squad\'s veils, and back from the end of the map', () => {
    const flight = (cores: [number, number][], from: [number, number], to: [number, number]): Unit => {
      const w = testSim({ factions: [PLAIN, PLAIN, PLAIN] }).world;
      w.players[2].team = 1;
      cores.forEach(([x, y], i) => moveCore(w, i + 1, x, y));
      const u = spawnUnit(w, 'gunship', 0, sub(from[0]), sub(from[1]));
      issueMove(w, u, sub(to[0]), sub(to[1]));
      runUntilIdle(w, [u], 3000, () => {
        for (const p of [1, 2]) {
          const c = w.structures.get(w.players[p].coreId)!;
          if (Math.hypot(u.x - c.x, u.y - c.y) < (coreRadius(w) - 1) * S) throw new Error('flew into the veil');
        }
      });
      return u;
    };
    // Straight into the dent between two of them.
    expect(distTiles(flight([[150, 80], [150, 115]], [100, 99], [205, 99]), 205, 99)).toBeLessThan(1);
    // The short way around is off the map.
    expect(distTiles(flight([[10, 100], [190, 190]], [5, 60], [5, 145]), 5, 145)).toBeLessThan(1);
  });

  it('ends an aircraft\'s order into a veil at its edge', () => {
    const w = testSim().world;
    const c = coreOf({ world: w } as Sim, 1);
    const u = spawnUnit(w, 'gunship', 0, c.x - 50 * S, c.y - 3 * S);
    issueMove(w, u, c.x, c.y);
    runUntilIdle(w, [u], 600);
    expect(isMoving(u)).toBe(false);
    expect(goalWasUnreachable(u)).toBe(true);
    expect(Math.hypot(u.x - c.x, u.y - c.y) / S).toBeLessThan(coreRadius(w) + 1);
  });

  it('lets a commander slide along a veil when the stick is held against it', () => {
    const sim = testSim();
    const w = sim.world;
    const u = commander(sim, 0);
    const core = coreOf(sim, 1);
    const R = coreRadius(w) + 1;
    for (const off of [-20, -7, 0, 7, 20]) {
      for (const [fx, fy] of [[1024, 0], [1024, 240], [1024, -240], [900, 900]]) {
        u.x = core.x - Math.round(Math.sqrt(R * R - off * off) * S);
        u.y = core.y + off * S;
        const from = { x: u.x, y: u.y };
        sim.command(0, { t: 'cmdr', fx, fy, boost: false });
        run(sim, 3 * 20);
        // At 4 tiles/s it covers at least a third of what it would in the open.
        expect(Math.hypot(u.x - from.x, u.y - from.y) / S, `${off} tiles off the middle, stick ${fx},${fy}`).toBeGreaterThan(4);
        expect(Math.hypot(u.x - core.x, u.y - core.y) / S).toBeGreaterThan(R - 2);
      }
    }
  });
});

describe('nav: crush & hazards', () => {
  it('tracked heavy vehicles crush enemy infantry only after grace', () => {
    for (const live of [false, true]) {
      const sim = arena(3);
      const w = sim.world;
      if (live) {
        w.phase = 'live';
        w.graceEndTick = 0;
      }
      const tank = spawnUnit(w, 'battle_tank', 0, sub(150), sub(40));
      const victims: Unit[] = [];
      for (let i = 0; i < 4; i++) {
        const v = spawnUnit(w, 'rifleman', 1, sub(160 + i * 4), sub(40));
        issueMove(w, v, sub(150 + i * 4), sub(40)); // walking into the tank's lane (moving → no dodge)
        victims.push(v);
      }
      issueMove(w, tank, sub(185), sub(40));
      stepNav(w, 300);
      const dead = victims.filter((v) => v.hp <= 0).length;
      if (live) expect(dead).toBeGreaterThan(0);
      else expect(dead).toBe(0);
    }
  });

  it('titan walkers crush 1×1 enemy walls in their way (live phase)', () => {
    const sim = arena(4);
    const w = sim.world;
    w.phase = 'live';
    w.graceEndTick = 0;
    wallLine(w, 170, 16, 170, 95, 'copper_wall', 1);
    const titan = spawnUnit(w, 'titan_walker', 0, sub(160), sub(50));
    issueMove(w, titan, sub(180), sub(50));
    for (let i = 0; i < 1200 && isMoving(titan); i++) {
      stepNav(w);
      reap(w);
    }
    expect(isMoving(titan)).toBe(false);
    expect(distTiles(titan, 180, 50)).toBeLessThan(1);
  });

  it('heavy units fall through thin ice after 2 s (Rimebound immune)', () => {
    const sim = arena();
    const w = sim.world;
    carve(w, 200, 30, 206, 36, T.ThinIce);
    const tank = spawnUnit(w, 'battle_tank', 0, sub(202), sub(32));
    w.players[1].faction = 'rimebound';
    const rime = spawnUnit(w, 'battle_tank', 1, sub(204), sub(34));
    const inf = spawnUnit(w, 'rifleman', 0, sub(201), sub(34));
    stepNav(w, 30);
    expect(tank.hp).toBeGreaterThan(0);
    stepNav(w, 15);
    expect(tank.hp).toBeLessThanOrEqual(0);
    expect(rime.hp).toBe(rime.maxHp);
    expect(inf.hp).toBe(inf.maxHp);
  });
});

describe('nav: determinism', () => {
  it('two sims with the same seed and orders produce the same checksums', () => {
    const run = (): number[] => {
      const sim = arena(11);
      const w = sim.world;
      const defs = ['rifleman', 'gun_buggy', 'battle_tank', 'rocket_trooper', 'strike_jet'];
      const units: Unit[] = [];
      for (let i = 0; i < 40; i++) units.push(spawnUnit(w, defs[i % defs.length], i % 2, sub(145 + (i % 10) * 3), sub(20 + Math.floor(i / 10) * 3)));
      wallLine(w, 180, 30, 180, 70);
      const sums: number[] = [];
      for (let t = 0; t < 300; t++) {
        if (t === 0) for (const u of units) issueMove(w, u, sub(200 + (u.id % 5)), sub(60 + (u.id % 7)));
        if (t === 120) for (const u of units.slice(0, 10)) issueMove(w, u, sub(150), sub(90));
        sim.step();
        if (t % 50 === 49) sums.push(sim.checksum());
      }
      return sums;
    };
    const a = run();
    const b = run();
    expect(a).toEqual(b);
  });
});
