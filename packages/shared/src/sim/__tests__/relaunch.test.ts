// Core Relaunch (§13.8): clock, cost, prep, flight, landing, cooldown, faction rules.
import { describe, expect, it } from 'vitest';
import { RELAUNCH } from '../../data/constants';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { inBuildArea } from '../buildarea';
import { placeBuilt } from '../systems/construction';
import type { World } from '../types';
import { teamSeesStructure } from '../vision/query';
import { spawnUnit } from '../world';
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

  it('production and the Core upgrade hold from the prep to the landing', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    rich(w, 0);
    const c0 = core(sim, 0);
    wire(w, placeBuilt(w, 'barracks', 0, c0.tx + 6, c0.ty));
    sim.command(0, { t: 'produce', def: 'rifleman', count: 1 });
    run(sim, 20);
    const q = Object.values(p0.queues).find((k) => k.items.length)!;
    const before = q.items[0].progress;
    expect(before).toBeGreaterThan(0);
    relaunch(sim, 110, 60);
    run(sim, (RELAUNCH.prepSec + 5) * T);
    expect(q.items[0].progress).toBe(before);
    run(sim, (RELAUNCH.flightSec + 1) * T);
    expect(p0.relaunch).toBeNull();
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
