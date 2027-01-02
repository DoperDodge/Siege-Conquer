// Auto-buy (§8.8, D-ECON-13): with it on and an Exchange of your own, whatever you order buys the materials you lack.
import { describe, expect, it } from 'vitest';
import { MATERIALS, RELAUNCH } from '../../data/constants';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { buildView, createViewerState } from '../../net/view';
import { canAfford, spend } from '../resources';
import type { Sim } from '../sim';
import { placeBuilt } from '../systems/construction';
import type { Structure } from '../types';
import { spawnUnit } from '../world';
import { commander, core, placeUnit, player, run, testSim, weaponsFree, wire } from './helpers';

const SEC = 20;

interface Setup {
  /** An Exchange stands (default yes). */
  exchange?: boolean;
  /** Auto-buy is switched on (default yes). */
  on?: boolean;
}

/** A player with $10,000 and nothing in store. */
function buyer(o: Setup = {}) {
  const sim = testSim();
  const w = sim.world;
  const c = core(sim);
  if (o.exchange ?? true) placeBuilt(w, 'exchange', 0, c.tx - 4, c.ty);
  if (o.on ?? true) sim.command(0, { t: 'auto_buy', on: true });
  sim.step();
  const p = player(sim);
  for (const m of MATERIALS) p.materials[m] = 0;
  p.cash = 10_000 * MILLI;
  return { sim, w, p, c };
}

/** Player 0 orders one of these beside the Core; `said` gets what VOX says in that very tick. */
function plan(sim: Sim, def: string, said: string[] = []): Structure {
  const c = core(sim);
  sim.command(0, { t: 'plan_add', plans: [{ def, tx: c.tx + 6, ty: c.ty, rot: 0 }] });
  said.push(...run(sim, 1));
  const s = [...sim.world.structures.values()].find((x) => x.owner === 0 && x.def === def);
  if (!s) throw new Error(`no plan for ${def}`);
  return s;
}

/** Barracks ($500 + 40 Cu, 15 s) ordered with this much copper in store, 20 s later. */
function barracks(copper: number, o?: Setup) {
  const b = buyer(o);
  b.p.materials.copper = copper * MILLI;
  const s = plan(b.sim, 'barracks');
  const said = run(b.sim, 20 * SEC);
  return { ...b, s, said };
}

/** How much more (whole $) `b` paid than `a` in the same time. */
const more = (a: { p: { cash: number } }, b: { p: { cash: number } }) => Math.floor((a.p.cash - b.p.cash) / MILLI);

describe('auto-buy (D-ECON-13)', () => {
  it('is off until you switch it on', () => {
    expect(player(testSim()).autoBuy).toBe(false);
  });

  it('takes what is in store and buys the rest at 150%', () => {
    const own = barracks(40);
    const short = barracks(10);
    expect([own.s.state, short.s.state]).toEqual(['active', 'active']);
    expect([own.p.materials.copper, short.p.materials.copper]).toEqual([0, 0]);
    expect(short.s.spentMat.copper).toBe(40 * MILLI); // they count as paid like any others
    expect(more(own, short)).toBe(45); // 30 Cu at $1.50
    expect(more(barracks(40, { on: false }), own)).toBe(0); // nothing to buy, nothing to pay
  });

  it('waits for the materials without it, or without an Exchange', () => {
    for (const o of [{ on: false }, { exchange: false }]) {
      const { s, p, said } = barracks(10, o);
      expect(s.state).toBe('building');
      expect(p.materials.copper).toBeLessThan(200);
      expect(said).toContain('Insufficient materials.');
    }
  });

  it('can be switched off again', () => {
    const { sim, p } = buyer();
    sim.command(0, { t: 'auto_buy', on: false });
    const s = plan(sim, 'copper_wall');
    run(sim, 5 * SEC);
    expect([p.autoBuy, s.state]).toEqual([false, 'plan']);
  });

  it('says that the money is missing when the cash does not reach for the materials', () => {
    const { sim, p } = buyer();
    p.cash = -10_000 * MILLI;
    const said: string[] = [];
    const s = plan(sim, 'copper_wall', said); // 6 Cu, no cash
    expect(said).toContain('Insufficient funds.');
    run(sim, 2 * SEC);
    expect(s.state).toBe('plan');
    p.cash = 100 * MILLI;
    run(sim, 5 * SEC);
    expect(s.state).toBe('active');
  });

  it('pays back materials for a cancelled plan, not the cash they cost', () => {
    const { sim, p } = buyer();
    const s = plan(sim, 'barracks');
    run(sim, 7 * SEC);
    const paid = { cash: s.spentCash, copper: s.spentMat.copper! };
    expect(paid.copper).toBeGreaterThan(10 * MILLI);
    const cash = p.cash;
    sim.command(0, { t: 'plan_remove', ids: [s.id] });
    sim.step();
    expect(p.materials.copper).toBe(paid.copper);
    expect(p.cash - cash - paid.cash).toBeLessThan(1 * MILLI); // the Core's stipend of a tick
  });

  it('never buys Aetherite: then nothing is bought at all', () => {
    const { p } = buyer();
    const price = { cash: 0, mats: { steel: 10 * MILLI, aetherite: 1 * MILLI } };
    expect(canAfford(p, price)).toBe(false);
    p.materials.aetherite = 1 * MILLI;
    expect(canAfford(p, price)).toBe(true);
    const cash = p.cash;
    spend(p, price);
    expect([p.materials.aetherite, p.materials.steel, cash - p.cash]).toEqual([0, 0, 75 * MILLI]); // 10 steel at $7.50
  });

  it('counts the price itself and the materials together', () => {
    const { p } = buyer();
    const price = { cash: 100 * MILLI, mats: { iron: 10 * MILLI } }; // + 10 Fe at $2.25
    p.cash = 122 * MILLI;
    expect(canAfford(p, price)).toBe(false);
    p.cash = 122.5 * MILLI;
    expect(canAfford(p, price)).toBe(true);
    spend(p, price);
    expect(p.cash).toBe(0);
  });

  it('works for Guardians, for research and for a Core Relaunch', () => {
    const a = buyer();
    wire(a.w, placeBuilt(a.w, 'barracks', 0, a.c.tx + 6, a.c.ty));
    wire(a.w, placeBuilt(a.w, 'guardian_bay', 0, a.c.tx + 10, a.c.ty));
    wire(a.w, placeBuilt(a.w, 'tech_lab', 0, a.c.tx + 6, a.c.ty + 5));
    wire(a.w, placeBuilt(a.w, 'comms_array', 0, a.c.tx + 10, a.c.ty + 5));
    a.sim.command(0, { t: 'maintain', def: 'spark_drone', count: 1 });
    run(a.sim, 16 * SEC);
    expect([...a.w.units.values()].filter((u) => u.def === 'spark_drone').length).toBe(1);
    a.sim.command(0, { t: 'upgrade', upgrade: 'sweep' }); // $1,000 + 30 Si
    a.sim.step();
    expect(a.p.upgrades.has('sweep')).toBe(true);

    const b = buyer();
    weaponsFree(b.w);
    b.w.touchdownTick = b.w.tick - RELAUNCH.availableSec * SEC;
    const cash = b.p.cash;
    b.sim.command(0, { t: 'relaunch', x: 112 * SUB_PER_TILE, y: 62 * SUB_PER_TILE }); // $2,500 + 150 steel
    b.sim.step();
    expect(b.p.relaunch).toMatchObject({ stage: 'prep' });
    expect(Math.round((cash - b.p.cash) / MILLI)).toBe(2500 + 150 * 7.5);
  });

  it('never buys for repairs, which nobody ordered', () => {
    const { sim, w, p, c } = buyer();
    const s = placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty);
    s.hp = 600;
    sim.command(0, { t: 'config', ids: [s.id], key: 'repairing', value: true });
    const depot = wire(w, placeBuilt(w, 'repair_depot', 0, c.tx + 6, c.ty + 6));
    const mech = spawnUnit(w, 'warden_mech', 0, 0, 0);
    placeUnit(mech, depot.tx + 4, depot.ty + 1);
    mech.hp = 400;
    commander(sim).fx.scripted = true;
    expect(run(sim, 3 * SEC)).toContain('Insufficient materials.');
    expect([s.hp, mech.hp]).toEqual([600, 400]);
    p.materials.copper = p.materials.iron = p.materials.rubber = 100 * MILLI;
    run(sim, 3 * SEC);
    expect([s.hp > 600, mech.hp > 400]).toEqual([true, true]);
  });

  it('is no action of yours (APM), and the view says what is on and what you can afford with it', () => {
    const { sim, w, p } = buyer({ on: false });
    const look = () => buildView(w, 0, createViewerState(w, 0)).you;
    const affords = (id: string) => look().buildables.find((b) => b.id === id)!.afford;
    expect([look().autoBuy, affords('barracks')]).toEqual([false, false]);
    const actions = p.stats.commands;
    sim.command(0, { t: 'auto_buy', on: true });
    sim.step();
    expect(p.stats.commands).toBe(actions);
    expect([look().autoBuy, affords('barracks')]).toEqual([true, true]);
  });
});
