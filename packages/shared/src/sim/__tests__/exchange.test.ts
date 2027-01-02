// The Exchange (§8.8) as its owner sees it: the prices in the view are what a trade really moves (D-ECON-12).
import { describe, expect, it } from 'vitest';
import '../../index';
import { MATERIALS } from '../../data/constants';
import type { FactionId } from '../../data/types';
import { buildView, createViewerState } from '../../net/view';
import type { Command } from '../commands';
import type { Sim } from '../sim';
import { placeBuilt } from '../systems/construction';
import type { Structure } from '../types';
import { addStructure, removeStructure } from '../world';
import { PLAIN, core, player, testSim } from './helpers';

const prices = (sim: Sim, pid = 0) => buildView(sim.world, pid, createViewerState(sim.world, pid)).you.trade;

/** A player with an Exchange beside the Core, one tick later. */
function trader(faction: FactionId = PLAIN): { sim: Sim; exchange: Structure } {
  const sim = testSim({ factions: [faction, PLAIN] });
  const c = core(sim);
  const exchange = placeBuilt(sim.world, 'exchange', 0, c.tx + 6, c.ty);
  sim.step();
  return { sim, exchange };
}

describe('the prices of your Exchange', () => {
  it('are 60% of the value to sell and 150% to buy; Aetherite is only sold, water not traded', () => {
    const t = prices(trader().sim)!;
    expect([t.sell.copper, t.buy.copper]).toEqual([600, 1500]);
    expect([t.sell.circuits, t.buy.circuits]).toEqual([7200, 18_000]);
    expect([t.sell.aetherite, t.buy.aetherite]).toEqual([15_000, undefined]);
    expect(Object.keys(t.sell)).toEqual(MATERIALS.filter((m) => m !== 'water'));
    expect(Object.keys(t.buy)).toEqual(MATERIALS.filter((m) => m !== 'water' && m !== 'aetherite'));
  });

  it('are there while one of your own stands finished', () => {
    const { sim, exchange } = trader();
    expect(prices(sim, 1)).toBeNull(); // the other player has none
    removeStructure(sim.world, exchange);
    addStructure(sim.world, 'exchange', 0, exchange.tx, exchange.ty, 0, 'plan');
    sim.step();
    expect(prices(sim)).toBeNull();
  });

  it('are what a trade moves, whatever the faction earns on its income', () => {
    const { sim } = trader('plunder');
    const p = player(sim);
    const t = prices(sim)!;
    expect([t.sell.copper, t.buy.copper]).toEqual([1050, 1500]); // ×1.75 on what it earns, not on what it pays
    /** The cash one tick brings, with this order given. */
    const tick = (order?: Command) => {
      const cash = p.cash;
      if (order) sim.command(0, order);
      sim.step();
      return p.cash - cash;
    };
    const stipend = tick();
    expect(tick({ t: 'exchange', material: 'copper', amount: 10, buy: false }) - stipend).toBe(10 * t.sell.copper!);
    expect(tick({ t: 'exchange', material: 'iron', amount: 10, buy: true }) - stipend).toBe(-10 * t.buy.iron!);
  });
});
