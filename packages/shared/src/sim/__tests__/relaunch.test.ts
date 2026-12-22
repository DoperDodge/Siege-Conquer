// Core Relaunch (§13.8): clock, cost, prep, flight, landing, cooldown, faction rules.
import { describe, expect, it } from 'vitest';
import { POD_DESCENT_TICKS, RELAUNCH } from '../../data/constants';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { inBuildArea } from '../buildarea';
import { onMainGrid } from '../grid';
import { placeBuilt } from '../systems/construction';
import type { World } from '../types';
import { teamSeesStructure } from '../vision/query';
import { spawnUnit } from '../world';
import { relaunchDescending } from '../royale/relaunch';
import { core, placeUnit, player, rich, run, see, testSim, weaponsFree, wire, type TestSimOptions } from './helpers';

const SUB = SUB_PER_TILE;
const T = 20;

/** Weapons free at 10:00 with money to spend. */
function setup(opts: TestSimOptions = {}) {
  const sim = testSim(opts);
  const w = sim.world;
  weaponsFree(w);
  w.touchdownTick = w.tick - RELAUNCH.availableSec * T;
  for (const p of w.players) {
    p.cash = 10_000 * MILLI;
    p.materials.steel = 1_000 * MILLI;
  }
  return { sim, w };
}

/** Center (sub-units) of a Core whose top-left is (tx, ty). */
const centre = (tx: number, ty: number) => ({ x: (tx + 2) * SUB, y: (ty + 2) * SUB });

function relaunch(sim: ReturnType<typeof testSim>, tx: number, ty: number, pid = 0): string[] {
  sim.command(pid, { t: 'relaunch', ...centre(tx, ty) });
  return run(sim, 1, pid);
}

function occAt(w: World, tx: number, ty: number): number {
  return w.occ[ty * w.map.width + tx];
}

describe('Core Relaunch (§13.8)', () => {
  it('$2,500 + 150 steel, 20 s prep, 10 s flight, lands where asked; 10:00 cooldown', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    const c0 = core(sim, 0);
    const [ox, oy] = [c0.tx, c0.ty];
    const cash = p0.cash;
    const lines = relaunch(sim, 110, 60);
    expect(lines).toContain('Core relaunch initiated.');
    expect(p0.relaunch).toMatchObject({ stage: 'prep', tx: 110, ty: 60, free: false });
    expect(cash - p0.cash).toBeGreaterThanOrEqual(RELAUNCH.cost.cash * MILLI - 10 * MILLI); // + a tick of stipend
    expect(p0.materials.steel).toBe(1_000 * MILLI - RELAUNCH.cost.materials.steel * MILLI);
    // Prep: still on the ground (and still hittable).
    run(sim, RELAUNCH.prepSec * T - 2);
    expect(c0.state).toBe('active');
    expect(occAt(w, ox, oy)).toBe(c0.id);
    // A scout of P1's next to it sees it lift off.
    const scout = spawnUnit(w, 'rifleman', 1, 0, 0);
    scout.stance = 'hold_fire';
    placeUnit(scout, ox - 2, oy + 1);
    see(w);
    expect(teamSeesStructure(w, 1, c0)).toBe(true);
    const air = run(sim, 2);
    expect(air).toContain('Core launched.');
    expect(p0.relaunch!.stage).toBe('flight');
    expect(c0.state).toBe('packed');
    expect(c0.fx.flying).toBe(true);
    expect(occAt(w, ox, oy)).toBe(0);
    expect(teamSeesStructure(w, 1, c0)).toBe(false);
    // Something standing on the landing spot.
    const victim = spawnUnit(w, 'battle_tank', 1, 0, 0);
    victim.stance = 'hold_fire';
    placeUnit(victim, 111, 61);
    const land = run(sim, RELAUNCH.flightSec * T);
    expect(land).toContain('Core landed.');
    expect(p0.relaunch).toBeNull();
    expect([c0.tx, c0.ty, c0.state]).toEqual([110, 60, 'active']);
    expect(c0.x).toBe(centre(110, 60).x);
    expect(occAt(w, 111, 61)).toBe(c0.id);
    expect(victim.hp).toBe(750 - RELAUNCH.impactDamage);
    expect(occAt(w, Math.floor(victim.x / SUB), Math.floor(victim.y / SUB))).not.toBe(c0.id);
    expect(p0.relaunchReadyTick).toBe(w.tick + RELAUNCH.cooldownSec * T);
    // The Build Area moved with it.
    expect(inBuildArea(w, 0, 112, 62)).toBe(true);
    expect(inBuildArea(w, 0, ox, oy)).toBe(false);
    // Cooldown.
    expect(relaunch(sim, 110, 100)).toContain('Unable to relaunch.');
    w.tick = p0.relaunchReadyTick;
    expect(relaunch(sim, 110, 100)).toContain('Core relaunch initiated.');
  });

  it('only from 10:00, with the money, onto explored land ≥ 30 tiles from enemy Cores', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    w.touchdownTick = w.tick - (RELAUNCH.availableSec - 5) * T;
    expect(relaunch(sim, 110, 60)).toContain('Unable to relaunch.');
    w.touchdownTick -= 10 * T;
    const c1 = core(sim, 1);
    relaunch(sim, c1.tx - 20, c1.ty); // 20 tiles from P1's Core
    expect(p0.relaunch).toBeNull();
    w.vision[0].explored.fill(0);
    relaunch(sim, 110, 60);
    expect(p0.relaunch).toBeNull();
    w.vision[0].explored.fill(1);
    p0.cash = 100 * MILLI;
    relaunch(sim, 110, 60);
    expect(p0.relaunch).toBeNull();
    rich(w, 0);
    relaunch(sim, 110, 60);
    expect(p0.relaunch).not.toBeNull();
    // Retarget while under way: valid spots only.
    relaunch(sim, 110, 100);
    expect(p0.relaunch).toMatchObject({ tx: 110, ty: 100 });
    relaunch(sim, c1.tx - 20, c1.ty);
    expect(p0.relaunch).toMatchObject({ tx: 110, ty: 100 });
  });

  it('the spot moves until the pod starts down, 2.5 s before touchdown; whoever sees it then sees the pod coming', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    relaunch(sim, 110, 60);
    run(sim, RELAUNCH.prepSec * T);
    expect(p0.relaunch!.stage).toBe('flight');
    const falls: { x: number; y: number; owner?: number }[] = [];
    const step = (n: number) => {
      for (let i = 0; i < n; i++) for (const e of sim.step()) if (e.t === 'fx' && e.id === 'core_fall') falls.push(e);
    };
    // Still in the air: it can be moved, as often as you like.
    step(p0.relaunch!.untilTick - POD_DESCENT_TICKS - w.tick - 2);
    expect(relaunchDescending(p0.relaunch!, w.tick)).toBe(false);
    sim.command(0, { t: 'relaunch', ...centre(110, 100) });
    step(1);
    expect(p0.relaunch).toMatchObject({ tx: 110, ty: 100 });
    expect(falls).toEqual([]);
    // Coming down: announced at the spot, which is final now.
    step(1);
    expect(relaunchDescending(p0.relaunch!, w.tick)).toBe(true);
    expect(falls).toEqual([expect.objectContaining({ ...centre(110, 100), owner: 0 })]);
    sim.command(0, { t: 'relaunch', ...centre(110, 60) });
    step(1);
    expect(p0.relaunch).toMatchObject({ tx: 110, ty: 100 });
    step(POD_DESCENT_TICKS);
    expect(p0.relaunch).toBeNull();
    expect([core(sim, 0).tx, core(sim, 0).ty]).toEqual([110, 100]);
    expect(falls).toHaveLength(1);
  });

  it('a spot taken before the descent: the pod comes down on the nearest valid ground, announced there', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    relaunch(sim, 110, 60);
    run(sim, RELAUNCH.prepSec * T);
    placeBuilt(w, 'barracks', 1, 111, 61);
    let fall: { x: number; y: number } | null = null;
    while (!fall && p0.relaunch) for (const e of sim.step()) if (e.t === 'fx' && e.id === 'core_fall') fall = e;
    const r = p0.relaunch!;
    expect([r.tx, r.ty]).not.toEqual([110, 60]);
    expect(fall).toMatchObject(centre(r.tx, r.ty));
    const spot = [r.tx, r.ty];
    run(sim, POD_DESCENT_TICKS + 1);
    expect([core(sim, 0).tx, core(sim, 0).ty]).toEqual(spot);
  });

  it('the Grid is wired from where the Core lands (§9.1): links out of node range are cut, a node in reach takes it', () => {
    const { sim, w } = setup();
    const c0 = core(sim, 0);
    const home = placeBuilt(w, 'power_node', 0, c0.tx + 6, c0.ty);
    const outpost = placeBuilt(w, 'power_node', 0, 116, 60);
    expect(c0.links).toEqual([home.id]);
    expect([onMainGrid(w, home), onMainGrid(w, outpost)]).toEqual([true, false]);
    relaunch(sim, 110, 60);
    run(sim, (RELAUNCH.prepSec + RELAUNCH.flightSec) * T);
    expect([c0.tx, c0.ty]).toEqual([110, 60]);
    expect([c0.links, home.links, outpost.links]).toEqual([[outpost.id], [], [c0.id]]);
    expect([onMainGrid(w, home), onMainGrid(w, outpost)]).toEqual([false, true]);
    // A short hop keeps every link still in reach, as it was.
    const second = placeBuilt(w, 'power_node', 0, 110, 66);
    expect(c0.links).toEqual([outpost.id, second.id]);
    w.tick = player(sim, 0).relaunchReadyTick;
    relaunch(sim, 114, 64);
    run(sim, (RELAUNCH.prepSec + RELAUNCH.flightSec) * T);
    expect([c0.tx, c0.ty]).toEqual([114, 64]);
    expect(c0.links).toEqual([outpost.id, second.id]);
  });

  it('production and the Core upgrade hold from the prep to the landing', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    rich(w, 0);
    const c0 = core(sim, 0);
    const bar = placeBuilt(w, 'barracks', 0, c0.tx + 6, c0.ty);
    wire(w, bar);
    placeBuilt(w, 'wind_turbine', 0, c0.tx + 8, c0.ty); // its own power, for when the Core has left
    sim.command(0, { t: 'produce', def: 'rifleman', count: 1 });
    run(sim, 20);
    const q = Object.values(p0.queues).find((k) => k.items.length)!;
    const before = q.items[0].progress;
    expect(before).toBeGreaterThan(0);
    relaunch(sim, 110, 60);
    run(sim, (RELAUNCH.prepSec + 5) * T);
    expect(q.items[0].progress).toBe(before);
    run(sim, (RELAUNCH.flightSec + 1) * T);
    // Landed: the barracks left behind goes on, on a Grid of its own.
    expect(p0.relaunch).toBeNull();
    expect(onMainGrid(w, bar)).toBe(false);
    expect(q.items.length === 0 || q.items[0].progress > before).toBe(true);
  });

  it("Starfall's first Relaunch is free; the Iron Caravan can't Relaunch", () => {
    const { sim, w } = setup({ factions: ['starfall', 'iron_caravan'] });
    const p0 = player(sim, 0);
    const cash = p0.cash;
    relaunch(sim, 110, 60);
    expect(p0.relaunch).toMatchObject({ free: true });
    expect(p0.cash).toBeGreaterThanOrEqual(cash);
    expect(p0.materials.steel).toBe(1_000 * MILLI);
    run(sim, (RELAUNCH.prepSec + RELAUNCH.flightSec) * T + 1);
    expect(p0.fx.relaunched).toBe(1);
    w.tick = p0.relaunchReadyTick;
    relaunch(sim, 110, 100);
    expect(p0.relaunch).toMatchObject({ free: false });
    expect(relaunch(sim, 150, 150, 1)).toContain('Unable to relaunch.');
    expect(player(sim, 1).relaunch).toBeNull();
  });

  it('a Core destroyed during the prep cancels the Relaunch', () => {
    const { sim, w } = setup({ factions: ['bulwark', 'voltwrights', 'bulwark'] });
    const p0 = player(sim, 0);
    relaunch(sim, 110, 60);
    core(sim, 0).hp = 0;
    run(sim, 2);
    expect(p0.relaunch).toBeNull();
    expect(w.structures.has(p0.coreId)).toBe(false);
  });

  it('a spot taken during the flight: the Core lands on the nearest valid ground instead', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    relaunch(sim, 110, 60);
    run(sim, RELAUNCH.prepSec * T + 1);
    expect(p0.relaunch!.stage).toBe('flight');
    const blocker = placeBuilt(w, 'barracks', 1, 111, 61);
    run(sim, RELAUNCH.flightSec * T);
    const c0 = core(sim, 0);
    expect(p0.relaunch).toBeNull();
    expect(w.structures.has(blocker.id)).toBe(true);
    const overlap = c0.tx < blocker.tx + blocker.w && blocker.tx < c0.tx + 4 && c0.ty < blocker.ty + blocker.h && blocker.ty < c0.ty + 4;
    expect(overlap).toBe(false);
    expect(Math.abs(c0.tx - 110) + Math.abs(c0.ty - 60)).toBeLessThan(12);
  });
});
