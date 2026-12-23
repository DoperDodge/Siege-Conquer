import { describe, expect, it } from 'vitest';
import '../../index';
import { T } from '../../data/terrain';
import { SUB_PER_TILE } from '../../math/fixed';
import { findPath, goalWasUnreachable, isMoving, issueMove, navStats, passable, reachable, nearestPassable, stopMoving } from '../nav';
import { MAX_NODES } from '../nav/consts';
import type { NavWorld } from '../nav/types';
import { coreRadius } from '../systems/matchflow';
import { movement } from '../systems/movement';
import { pathing } from '../systems/pathing';
import { rebuildSpatial } from '../spatial';
import { Sim } from '../sim';
import { defaultSettings } from '../settings';
import type { Unit, World } from '../types';
import { addStructure, removeStructure, removeUnit, spawnUnit } from '../world';
import { commander, core as coreOf, moveCore, run, testSim } from './helpers';

const S = SUB_PER_TILE;
const sub = (t: number): number => t * S + (S >> 1);

function makeSim(seed = 1, mapId = 'sandbox'): Sim {
  return new Sim({
    seed,
    mapId,
    settings: defaultSettings({ skipDrop: true, mapId }),
    players: [
      { id: 0, name: 'A', faction: 'bulwark', team: 0, color: 0 },
      { id: 1, name: 'B', faction: 'plunder', team: 1, color: 1 },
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
      const w = testSim({ factions: ['bulwark', 'voltwrights', 'starfall'] }).world;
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
