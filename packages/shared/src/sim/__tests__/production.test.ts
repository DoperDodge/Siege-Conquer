import { describe, expect, it } from 'vitest';
import { placeBuilt } from '../systems/construction';
import { multiFactoryPct, produceBlocked } from '../systems/production';
import { spawnUnit } from '../world';
import { core, player, rich, run, testSim, wire } from './helpers';

const units = (sim: ReturnType<typeof testSim>, def: string, pid = 0) => [...sim.world.units.values()].filter((u) => u.def === def && u.owner === pid);

describe('production queues (§9.6)', () => {
  it('trains a unit at the primary factory exit, paying progressively', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const b = wire(w, placeBuilt(w, 'barracks', 0, core(sim).tx + 6, core(sim).ty));
    sim.command(0, { t: 'produce', def: 'rifleman', count: 1 }); // $100, 8 s = 160 ticks
    run(sim, 80); // the command applies on the first tick, which already progresses
    const it = p.queues.infantry.items[0];
    expect(it.progress).toBe(80_000);
    expect(it.paidCash).toBe(50_000);
    const vox = run(sim, 80);
    expect(units(sim, 'rifleman').length).toBe(1);
    expect(p.queues.infantry.items.length).toBe(0);
    expect(vox).toContain('Unit ready.');
    const r = units(sim, 'rifleman')[0];
    expect(r.y).toBeGreaterThan(b.y); // exits south (rot 0)
    expect(p.supplyUsed).toBe(1);
  });

  it('extra factories speed the shared queue up: 1.5×, 2×, max 2.5×', () => {
    expect([1, 2, 3, 4, 5, 9].map(multiFactoryPct)).toEqual([100, 150, 200, 250, 250, 250]);
    const sim = testSim();
    const w = sim.world;
    rich(w);
    const c = core(sim);
    wire(w, placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty));
    wire(w, placeBuilt(w, 'barracks', 0, c.tx + 9, c.ty));
    sim.command(0, { t: 'produce', def: 'rifleman', count: 2 });
    run(sim, 1 + 107); // 160 / 1.5 = 106.7 ticks
    expect(units(sim, 'rifleman').length).toBe(1);
    run(sim, 107);
    expect(units(sim, 'rifleman').length).toBe(2);
  });

  it('respects supply, the Harvester cap and the drone cap', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    rich(w);
    const c = core(sim);
    wire(w, placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty));
    p.supplyUsed = p.supplyCap;
    sim.command(0, { t: 'produce', def: 'rifleman', count: 1 });
    run(sim, 200);
    expect(units(sim, 'rifleman').length).toBe(0);
    expect(p.queues.infantry.items[0].progress).toBe(0);
    p.supplyUsed = 0;
    run(sim, 162);
    expect(units(sim, 'rifleman').length).toBe(1);

    placeBuilt(w, 'refinery', 0, c.tx + 10, c.ty);
    placeBuilt(w, 'war_factory', 0, c.tx + 14, c.ty);
    run(sim, 20);
    for (let i = 0; i < 8; i++) spawnUnit(w, 'harvester', 0, c.x, c.y + 8 * 4096);
    expect(produceBlocked(w, p, 'harvester')).toBe('Max 8 Harvesters');
    sim.command(0, { t: 'produce', def: 'harvester', count: 1 });
    run(sim, 1);
    expect(p.queues.vehicles.items.length).toBe(0);

    sim.command(0, { t: 'produce', def: 'constructor_drone', count: 6 });
    run(sim, 1);
    expect(p.queues.drones.items.length).toBe(4); // T1 cap 4
  });

  it('cancelling refunds what was paid; pausing holds the queue', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    wire(w, placeBuilt(w, 'barracks', 0, core(sim).tx + 6, core(sim).ty));
    sim.command(0, { t: 'produce', def: 'engineer', count: 2 }); // $400, 15 s
    run(sim, 101);
    const paid = p.queues.infantry.items[0].paidCash;
    expect(paid).toBeGreaterThan(0);
    const cash = p.cash;
    sim.command(0, { t: 'produce_cancel', def: 'engineer', count: 2 });
    run(sim, 1);
    expect(p.queues.infantry.items.length).toBe(0);
    expect(p.cash).toBeGreaterThanOrEqual(cash + paid);

    sim.command(0, { t: 'produce', def: 'rifleman', count: 1 });
    sim.command(0, { t: 'queue_pause', cat: 'infantry', paused: true });
    run(sim, 50);
    expect(p.queues.infantry.items[0].progress).toBe(0);
    sim.command(0, { t: 'queue_pause', cat: 'infantry', paused: false });
    run(sim, 50);
    expect(p.queues.infantry.items[0].progress).toBeGreaterThan(0);
  });

  it('units exit the primary factory and head for its rally point', () => {
    const sim = testSim();
    const w = sim.world;
    rich(w);
    const c = core(sim);
    wire(w, placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty));
    const b2 = wire(w, placeBuilt(w, 'barracks', 0, c.tx + 20, c.ty));
    sim.command(0, { t: 'primary', id: b2.id });
    sim.command(0, { t: 'rally', ids: [b2.id], x: b2.x, y: b2.y + 10 * 4096 });
    sim.command(0, { t: 'produce', def: 'rifleman', count: 1 });
    run(sim, 120);
    const r = units(sim, 'rifleman')[0];
    expect(Math.abs(r.x - b2.x)).toBeLessThan(3 * 4096);
    expect(r.order).toEqual({ k: 'move', x: b2.x, y: b2.y + 10 * 4096 });
  });

  it('Guardian Bay keeps N guardians with Maintain', () => {
    const sim = testSim();
    const w = sim.world;
    rich(w);
    const c = core(sim);
    wire(w, placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty));
    wire(w, placeBuilt(w, 'guardian_bay', 0, c.tx + 10, c.ty));
    run(sim, 20);
    sim.command(0, { t: 'maintain', def: 'spark_drone', count: 2 });
    run(sim, 20 * 16);
    expect(units(sim, 'spark_drone').length).toBe(2);
    run(sim, 200);
    expect(units(sim, 'spark_drone').length).toBe(2);
  });
});
