import { describe, expect, it } from 'vitest';
import { structureDef } from '../../data/registry';
import { Ore, T } from '../../data/terrain';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { mainGrid, onMainGrid } from '../grid';
import { placeBuilt } from '../systems/construction';
import { exchangePrice } from '../exchange';
import type { World } from '../types';
import { removeStructure, spawnUnit } from '../world';
import { core, player, run, testSim, wire } from './helpers';

/** Stipend per tick at T1 ($3/s). */
const STIPEND = 150;

function ore(w: World, tx: number, ty: number, wdt: number, hgt: number, kind: Ore, amount = -1): void {
  for (let y = ty; y < ty + hgt; y++) {
    for (let x = tx; x < tx + wdt; x++) {
      const i = y * w.map.width + x;
      w.map.ore[i] = kind;
      w.map.oreAmount[i] = amount;
      w.map.oreCap[i] = Math.max(0, amount);
    }
  }
  w.map.version++;
}

describe('economy (§8)', () => {
  it('pays the Core stipend every tick', () => {
    const sim = testSim();
    const p = player(sim);
    const cash0 = p.cash;
    run(sim, 20);
    expect(p.cash - cash0).toBe(20 * STIPEND);
  });

  it('drills on the Main Grid feed the Bank; gold drills pay cash at $1.00', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const c = core(sim);
    ore(w, c.tx + 4, c.ty, 2, 2, Ore.Copper);
    const drill = placeBuilt(w, 'mechanical_drill', 0, c.tx + 4, c.ty); // touches the Core's east edge
    ore(w, c.tx + 4, c.ty + 2, 2, 2, Ore.Gold, 100 * MILLI);
    placeBuilt(w, 'mechanical_drill', 0, c.tx + 4, c.ty + 2); // touches the first drill
    const cu0 = p.materials.copper;
    const cash0 = p.cash;
    run(sim, 100); // 0.4/s × 4 tiles ÷ 4 = 0.4/s → 2 items in 5 s
    expect(onMainGrid(w, drill)).toBe(true);
    expect(p.materials.copper - cu0).toBe(2 * MILLI);
    expect(p.cash - cash0).toBe(100 * STIPEND + 2 * MILLI);
    // The vein under the gold drill depleted by exactly what was paid.
    let left = 0;
    for (let y = c.ty + 2; y < c.ty + 4; y++) for (let x = c.tx + 4; x < c.tx + 6; x++) left += w.map.oreAmount[y * w.map.width + x];
    expect(left).toBe(400 * MILLI - 2 * MILLI);
  });

  it('isolated extractors buffer locally (50 items), Depots store more; reconnecting flushes at 50/s', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const c = core(sim);
    ore(w, c.tx + 10, c.ty, 2, 2, Ore.Iron);
    const drill = placeBuilt(w, 'mechanical_drill', 0, c.tx + 10, c.ty);
    const fe0 = p.materials.iron;
    run(sim, 200);
    expect(onMainGrid(w, drill)).toBe(false);
    expect(p.materials.iron).toBe(fe0);
    expect(drill.buffer.iron).toBe(4 * MILLI);
    // A Depot on the isolated Grid takes new output instead.
    const depot = placeBuilt(w, 'depot', 0, c.tx + 12, c.ty);
    run(sim, 100);
    expect(depot.buffer.iron).toBe(2 * MILLI);
    expect(drill.buffer.iron).toBe(4 * MILLI);
    // The Depot is not on the Main Grid: no extra Bank capacity.
    expect(p.storageCap).toBe(1500 * MILLI);
    wire(w, drill);
    const vox = run(sim, 2);
    expect(vox).toContain('Grid restored.');
    expect(drill.buffer.iron ?? 0).toBe(0);
    expect(depot.buffer.iron ?? 0).toBe(0);
    expect(p.materials.iron - fe0).toBeGreaterThanOrEqual(6 * MILLI);
    expect(p.storageCap).toBe(1800 * MILLI);
  });

  it('cutting a link isolates an outpost with a VOX line', () => {
    const sim = testSim();
    const w = sim.world;
    const c = core(sim);
    const node = placeBuilt(w, 'power_node', 0, c.tx + 4, c.ty); // touches the Core
    const far = placeBuilt(w, 'depot', 0, c.tx + 9, c.ty); // in node range (7): auto-linked by the node
    expect(node.links).toContain(far.id);
    run(sim, 1);
    expect(onMainGrid(w, far)).toBe(true);
    sim.command(0, { t: 'link', a: node.id, b: far.id, unlink: true });
    const vox = run(sim, 2);
    expect(onMainGrid(w, far)).toBe(false);
    expect(vox).toContain('Outpost isolated.');
  });

  it('a Core Tower that loses touch with the Grid is no news: it needs none', () => {
    const sim = testSim();
    const w = sim.world;
    const c = core(sim);
    const depot = placeBuilt(w, 'depot', 0, c.tx + 4, c.ty); // touches the Core
    const tower = placeBuilt(w, 'core_tower', 0, c.tx + 6, c.ty); // touches the depot
    run(sim, 1);
    expect(onMainGrid(w, tower)).toBe(true);
    removeStructure(w, depot);
    expect(run(sim, 2)).not.toContain('Outpost isolated.');
    expect(onMainGrid(w, tower)).toBe(false);
    placeBuilt(w, 'depot', 0, c.tx + 4, c.ty);
    expect(run(sim, 2)).not.toContain('Grid restored.');
    expect(onMainGrid(w, tower)).toBe(true);
  });

  it('satisfaction = (generation + discharge) / demand; batteries buffer; VOX on low power', () => {
    const sim = testSim();
    const w = sim.world;
    const c = core(sim);
    // Core: 10 PU/s. Two War Factories: 6 + 6 = 12 PU/s demand.
    wire(w, placeBuilt(w, 'war_factory', 0, c.tx + 6, c.ty));
    const wf2 = wire(w, placeBuilt(w, 'war_factory', 0, c.tx + 10, c.ty));
    let vox = run(sim, 61);
    const g = mainGrid(w, 0)!;
    expect(g.gen).toBe(10 * MILLI);
    expect(g.demand).toBe(12 * MILLI);
    expect(g.satisfaction).toBe(833_333);
    expect(wf2.satisfaction).toBe(833_333);
    expect(vox).toContain('Low power.');
    // A charged battery covers the deficit.
    const bat = wire(w, placeBuilt(w, 'battery', 0, c.tx - 1, c.ty - 1));
    bat.batteryStored = 1000 * MILLI;
    vox = run(sim, 20);
    expect(mainGrid(w, 0)!.satisfaction).toBe(1_000_000);
    expect(vox).toContain('Power restored.');
    expect(bat.batteryStored).toBe(1000 * MILLI - 2 * MILLI); // 2 PU/s for 1 s
    // Switching a factory off leaves a surplus that recharges it.
    sim.command(0, { t: 'config', ids: [wf2.id], key: 'on', value: false });
    run(sim, 21);
    expect(mainGrid(w, 0)!.demand).toBe(6 * MILLI);
    expect(bat.batteryStored).toBeGreaterThan(1000 * MILLI - 2 * MILLI);
  });

  it('low power slows production in proportion', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const c = core(sim);
    wire(w, placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty));
    // 2 (barracks) + 6 + 6 + 6 = 20 PU/s demand on 10 PU/s → 50%.
    for (let i = 0; i < 3; i++) wire(w, placeBuilt(w, 'war_factory', 0, c.tx + 9 + i * 4, c.ty));
    run(sim, 1);
    sim.command(0, { t: 'produce', def: 'rifleman', count: 1 });
    run(sim, 40);
    expect(mainGrid(w, 0)!.satisfaction).toBe(500_000);
    expect(p.queues.infantry.items[0].progress).toBe(20_000);
  });

  it('crafters pull inputs from the Bank and push outputs to it (by priority when scarce)', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const c = core(sim);
    const f1 = wire(w, placeBuilt(w, 'foundry', 0, c.tx + 6, c.ty)); // 2 iron + 1 coal → 1 steel / 2 s, 3 PU/s
    const f2 = wire(w, placeBuilt(w, 'foundry', 0, c.tx + 9, c.ty));
    p.materials.iron = 2 * MILLI;
    p.materials.coal = 10 * MILLI;
    p.materials.steel = 0;
    sim.command(0, { t: 'config', ids: [f2.id], key: 'priority', value: 2 });
    run(sim, 2);
    // The high-priority foundry got the scarce iron (inputs are taken when a cycle starts).
    expect(f2.fx.loaded).toBe(1);
    expect(f1.fx.loaded ?? 0).toBe(0);
    expect(p.materials.iron).toBe(0);
    expect(p.materials.coal).toBe(9 * MILLI);
    run(sim, 38); // 2 s cycle = 40 ticks at full power
    expect(p.materials.steel).toBe(MILLI);
    expect(f2.fx.loaded).toBe(0);
  });

  it('Harvesters loop vein → Refinery for $1.15 per gold, and fall back to the Core at $1.00', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const c = core(sim);
    const ref = wire(w, placeBuilt(w, 'refinery', 0, c.tx + 6, c.ty));
    ore(w, c.tx + 6, c.ty + 14, 2, 2, Ore.Gold, 100 * MILLI); // 400 gold, ~14 tiles from the Refinery
    const h = spawnUnit(w, 'harvester', 0, ref.x, ref.y + 3 * SUB_PER_TILE);
    h.order = { k: 'harvest', tile: -1 };
    const cash0 = p.cash;
    let n = 0;
    while (n < 2400 && (h.gold > 0 || n < 200 || (h.fx.hv && h.fx.hv.s !== 'seek'))) {
      run(sim, 20);
      n += 20;
    }
    expect(h.gold).toBe(0);
    expect(p.cash - cash0).toBe(n * STIPEND + 460 * MILLI);
    let left = 0;
    for (let y = c.ty + 14; y < c.ty + 16; y++) for (let x = c.tx + 6; x < c.tx + 8; x++) left += w.map.oreAmount[y * w.map.width + x];
    expect(left).toBe(0);
    // No Refinery: the Core takes it at $1.00.
    removeStructure(w, ref);
    h.gold = 100 * MILLI;
    h.fx.hv.s = 'seek';
    const cash1 = p.cash;
    let m = 0;
    while (m < 2400 && h.gold > 0) {
      run(sim, 20);
      m += 20;
    }
    expect(h.gold).toBe(0);
    expect(p.cash - cash1).toBe(m * STIPEND + 100 * MILLI);
  });

  it('Vein Hearts regrow nearby gold tiles +20 per 10 s up to the cap', () => {
    const sim = testSim();
    const w = sim.world;
    const W = w.map.width;
    ore(w, 120, 120, 5, 1, Ore.Gold, 400 * MILLI);
    w.map.veinHeart[120 * W + 120] = 1;
    w.map.version++;
    w.map.oreAmount[120 * W + 123] = 0; // within 3 → regrows
    w.map.oreAmount[120 * W + 124] = 0; // 4 away → doesn't
    w.map.oreAmount[120 * W + 121] = 395 * MILLI; // capped at 400
    run(sim, 200 - (w.tick % 200));
    expect(w.map.oreAmount[120 * W + 123]).toBe(20 * MILLI);
    expect(w.map.oreAmount[120 * W + 124]).toBe(0);
    expect(w.map.oreAmount[120 * W + 121]).toBe(400 * MILLI);
  });

  it('pumps, tappers and Water Tanks: water rides the Grid', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const c = core(sim);
    const W = w.map.width;
    // A pump on a water tile touching the Core.
    w.map.terrain[c.ty * W + c.tx + 4] = T.ShallowWater;
    w.map.version++;
    placeBuilt(w, 'mechanical_pump', 0, c.tx + 4, c.ty);
    // A tapper next to 2 rubber trees.
    w.map.terrain[(c.ty + 1) * W + c.tx + 6] = T.RubberTree;
    w.map.terrain[(c.ty + 2) * W + c.tx + 6] = T.RubberTree;
    w.map.version++;
    placeBuilt(w, 'latex_tapper', 0, c.tx + 4, c.ty + 1); // touches the Core and the pump
    const water0 = p.materials.water;
    const latex0 = p.materials.latex;
    run(sim, 20);
    expect(p.materials.water - water0).toBe(4 * MILLI);
    expect(p.materials.latex - latex0).toBe(400); // 0.2/s × 2 trees
    expect(p.waterCap).toBe(500 * MILLI);
    wire(w, placeBuilt(w, 'water_tank', 0, c.tx - 2, c.ty));
    run(sim, 1);
    expect(p.waterCap).toBe(1500 * MILLI);
  });

  it('Exchange sells at 60% and buys at 150%; no Aetherite purchases, no water trades', () => {
    const market = structureDef('exchange').market!;
    expect(exchangePrice(market, 'copper', false)).toBe(600);
    expect(exchangePrice(market, 'iron', true)).toBe(2250);
    expect(exchangePrice(market, 'aetherite', true)).toBeNull();
    expect(exchangePrice(market, 'aetherite', false)).toBe(15_000);
    expect(exchangePrice(market, 'water', false)).toBeNull();
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const c = core(sim);
    // Without an Exchange nothing happens.
    const cu0 = p.materials.copper;
    sim.command(0, { t: 'exchange', material: 'copper', amount: 10, buy: false });
    run(sim, 1);
    expect(p.materials.copper).toBe(cu0);
    placeBuilt(w, 'exchange', 0, c.tx + 6, c.ty);
    let cash0 = p.cash;
    sim.command(0, { t: 'exchange', material: 'copper', amount: 10, buy: false });
    run(sim, 1);
    expect(p.materials.copper).toBe(cu0 - 10 * MILLI);
    expect(p.cash - cash0).toBe(6000 + STIPEND);
    cash0 = p.cash;
    const fe0 = p.materials.iron;
    sim.command(0, { t: 'exchange', material: 'iron', amount: 10, buy: true });
    run(sim, 1);
    expect(p.materials.iron).toBe(fe0 + 10 * MILLI);
    expect(p.cash - cash0).toBe(-22_500 + STIPEND);
    // Selling more than you have sells what you have.
    sim.command(0, { t: 'exchange', material: 'sand', amount: 100_000, buy: false });
    run(sim, 1);
    expect(p.materials.sand).toBe(0);
  });
});
