// PLUNDER (§15.1): what the faction earns, steals, builds and pays for being the richest one around.
import { describe, expect, it } from 'vitest';
import { ECON, MATERIALS } from '../../data/constants';
import { structureDef, structureRole, structuresFor, unitDef } from '../../data/registry';
import type { FactionId } from '../../data/types';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { buildView } from '../../net/view';
import { validatePlacement } from '../buildarea';
import type { Command } from '../commands';
import { damageEntity } from '../damage';
import { exchangePrice, marketOf } from '../exchange';
import { costFor } from '../resources';
import type { Sim } from '../sim';
import { captureStructure } from '../systems/behavior';
import { placeBuilt } from '../systems/construction';
import type { Entity, Structure, Unit } from '../types';
import { spawnUnit, structureMaxHp } from '../world';
import { PLAIN, core, nearCore, player, run, testSim, weaponsFree } from './helpers';

const PLUNDER: FactionId = 'plunder';
const HOARD = 1.75;

/** Plunder (P0) against a faction without traits (P1), the weapons free. */
function raid(factions: FactionId[] = [PLUNDER, PLAIN]): Sim {
  const sim = testSim({ factions });
  weaponsFree(sim.world);
  return sim;
}
/** P1 owns this, out in the field. */
const theirs = (sim: Sim, def: string, i = 0): Structure => placeBuilt(sim.world, def, 1, 120 + 5 * i, 120);
const unitOf = (sim: Sim, def: string, pid: number, tx = 100, ty = 100): Unit => spawnUnit(sim.world, def, pid, tx * SUB_PER_TILE, ty * SUB_PER_TILE);
/** `amount` of true damage by something of `by`'s; what was really dealt. */
const hit = (sim: Sim, e: Entity, amount: number, by = 0) => damageEntity(sim.world, e, amount, { type: 'explosive', trueDamage: true, attackerId: 999_999, attackerOwner: by });

describe('Plunder Rights', () => {
  const ECONOMY = ['refinery', 'mechanical_drill', 'pneumatic_drill', 'laser_drill', 'aether_extractor', 'depot', 'exchange', 'black_market'];

  it('hurt what feeds an enemy 20% more: Harvesters, Refineries, drills, Depots and Exchanges, and nothing else', () => {
    const sim = raid();
    ECONOMY.forEach((def, i) => expect(hit(sim, theirs(sim, def, i), 100), def).toBe(120));
    expect(hit(sim, unitOf(sim, 'harvester', 1), 100)).toBe(120);
    ['barracks', 'copper_wall', 'spark', 'combustion_generator', 'war_factory'].forEach((def, i) => expect(hit(sim, theirs(sim, def, 10 + i), 100), def).toBe(100));
    expect(hit(sim, unitOf(sim, 'battle_tank', 1), 100)).toBe(100);
    expect(hit(sim, core(sim, 1), 100)).toBe(100);
  });

  it('are Plunder\'s alone', () => {
    const sim = raid([PLAIN, PLAIN]);
    player(sim, 1).cash = 1_000_000;
    expect(hit(sim, theirs(sim, 'refinery'), 100)).toBe(100);
    expect(player(sim, 1).cash).toBe(1_000_000);
  });

  it("take 10% of that damage in dollars out of the owner's cash; it is income like any other", () => {
    const sim = raid();
    const [me, foe] = sim.world.players;
    foe.cash = 1_000_000;
    const [was, earned] = [me.cash, me.stats.cashEarned];
    expect(hit(sim, theirs(sim, 'refinery'), 500)).toBe(600);
    expect(foe.cash).toBe(1_000_000 - 60_000);
    expect(me.cash - was).toBe(60_000 * HOARD);
    expect(me.stats.cashEarned - earned).toBe(60_000 * HOARD);
    // Other targets are only shot at.
    hit(sim, theirs(sim, 'barracks', 1), 500);
    expect(foe.cash).toBe(1_000_000 - 60_000);
  });

  it('take no more than the owner has, and nothing from what is nobody\'s', () => {
    const sim = raid();
    const [me, foe] = sim.world.players;
    foe.cash = 10_000;
    const was = me.cash;
    hit(sim, theirs(sim, 'refinery'), 500);
    expect(foe.cash).toBe(0);
    expect(me.cash - was).toBe(10_000 * HOARD);
    const ruin = theirs(sim, 'refinery', 1);
    ruin.owner = -1;
    ruin.derelict = true;
    const now = me.cash;
    hit(sim, ruin, 500);
    expect(me.cash).toBe(now);
  });
});

describe('Claim Flags: Plunder\'s Core Towers', () => {
  it('cost half, are up twice as fast and have 40% less HP', () => {
    const [flag, tower] = [structureDef('claim_flag'), structureDef('core_tower')];
    expect(structureRole('claim_flag')).toBe('core_tower');
    expect(flag.cost).toEqual({ cash: tower.cost.cash! / 2, materials: { copper: tower.cost.materials!.copper! / 2 } });
    expect(flag.buildTimeSec).toBe(tower.buildTimeSec / 2);
    expect(flag.hp).toBe(tower.hp * 0.6);
    expect([flag.size, flag.buildArea, flag.tab, flag.hotkey]).toEqual([tower.size, tower.buildArea, tower.tab, tower.hotkey]);
  });

  it('are what Plunder builds instead', () => {
    expect(structuresFor(PLUNDER)).toContain('claim_flag');
    expect(structuresFor(PLUNDER)).not.toContain('core_tower');
    expect(structuresFor(PLAIN)).not.toContain('claim_flag');
    const sim = raid();
    expect(costFor(sim.world, player(sim), 'structure', structureDef('claim_flag'))).toEqual({ cash: 250_000, mats: { copper: 30_000 } });
    expect(structureMaxHp(sim.world, 'claim_flag', 0)).toBe(2400);
  });

  it('claim ground like a Core Tower and keep the same distance from each other', () => {
    const sim = raid();
    const w = sim.world;
    const { tx, ty } = nearCore(sim, 26, 0);
    placeBuilt(w, 'claim_flag', 0, tx, ty);
    run(sim, 1);
    expect(validatePlacement(w, 0, 'barracks', tx + 10, ty, 0).ok).toBe(true);
    expect(validatePlacement(w, 0, 'claim_flag', tx + 4, ty, 0).reason).toBe('Too close to another Core Tower');
  });

  it('are missed like a Core Tower: VOX says so and everybody reads it', () => {
    const sim = raid();
    const { tx, ty } = nearCore(sim, 14, 0);
    const flag = placeBuilt(sim.world, 'claim_flag', 0, tx, ty);
    hit(sim, flag, 99_000, 1);
    const events = sim.step();
    expect(events).toContainEqual(expect.objectContaining({ t: 'vox', to: 0, line: 'Core Tower lost.' }));
    expect(events).toContainEqual(expect.objectContaining({ t: 'kill', what: 'claim_flag', big: true }));
  });
});

describe('the price of being Plunder', () => {
  it('Wanted: their units and buildings bring twice the bounty', () => {
    /** What killing this thing of P1's brings P0. */
    const bounty = (victim: FactionId, kill: (sim: Sim) => Entity) => {
      const sim = raid([PLAIN, victim]);
      const e = kill(sim);
      const p = player(sim);
      const income = () => {
        const was = p.stats.cashEarned;
        sim.step();
        return p.stats.cashEarned - was;
      };
      const stipend = income();
      hit(sim, e, 99_000);
      return income() - stipend;
    };
    const buggy = (sim: Sim) => unitOf(sim, 'scout_bike', 1);
    const plant = (sim: Sim) => theirs(sim, 'refinery');
    expect(bounty(PLAIN, buggy)).toBe(300_000 * ECON.killBountyFrac);
    expect(bounty(PLUNDER, buggy)).toBe(2 * 300_000 * ECON.killBountyFrac);
    expect(bounty(PLUNDER, plant)).toBe(2 * bounty(PLAIN, plant));
  });

  it('Glass cannons: troops have 15% less HP; Harvesters and Constructor Drones are no troops', () => {
    const sim = raid();
    const hp = (def: string) => [unitOf(sim, def, 0).maxHp, unitOf(sim, def, 1).maxHp];
    for (const def of ['engineer', 'scout_bike', 'skylifter']) expect(hp(def), def).toEqual([Math.round(unitDef(def).hp * 0.85), unitDef(def).hp]);
    for (const def of ['harvester', 'constructor_drone']) expect(hp(def), def).toEqual([unitDef(def).hp, unitDef(def).hp]);
  });
});

describe('the Black Market', () => {
  /** What one unit of everything brings and costs there. */
  const prices = (sim: Sim, pid = 0) => buildView(sim.world, pid).you.trade;
  function trader(faction: FactionId = PLUNDER, def = 'black_market', owner = 0): { sim: Sim; market: Structure } {
    const sim = raid([faction, PLAIN]);
    const at = nearCore(sim, 6, 0, owner);
    const market = placeBuilt(sim.world, def, owner, at.tx, at.ty);
    sim.step();
    return { sim, market };
  }
  /** What a tick with this order moves, beyond what the Core pays anyway. */
  function trade(sim: Sim, order: Command): number {
    const p = player(sim);
    const tick = () => {
      const was = p.cash;
      sim.step();
      return p.cash - was;
    };
    const stipend = tick();
    sim.command(0, order);
    return tick() - stipend;
  }

  it('stands in the place of the Exchange, for Plunder only', () => {
    expect(structuresFor(PLUNDER)).toContain('black_market');
    expect(structuresFor(PLUNDER)).not.toContain('exchange');
    expect(structuresFor(PLAIN)).not.toContain('black_market');
    const [mine, common] = [structureDef('black_market'), structureDef('exchange')];
    expect([mine.size, mine.cost, mine.hp, mine.powerUse, mine.tab, mine.hotkey]).toEqual([common.size, common.cost, common.hp, common.powerUse, common.tab, common.hotkey]);
  });

  it('pays 85% of the value and asks 120%', () => {
    const market = structureDef('black_market').market!;
    expect([exchangePrice(market, 'copper', false), exchangePrice(market, 'copper', true)]).toEqual([850, 1200]);
    expect([exchangePrice(market, 'circuits', false), exchangePrice(market, 'circuits', true)]).toEqual([10_200, 14_400]);
    expect([exchangePrice(market, 'aetherite', true), exchangePrice(market, 'water', false)]).toEqual([null, null]);
    expect(marketOf(player(trader(PLAIN, 'exchange').sim))).toEqual({ sellPct: 60, buyPct: 150 });
  });

  it('never pays more for a thing than it asks for it: Plunder\'s ×1.75 would make money out of buying and selling back', () => {
    const t = prices(trader().sim)!;
    expect(850 * HOARD).toBeGreaterThan(1200);
    for (const m of MATERIALS) if (t.buy[m] !== undefined) expect(t.sell[m], m).toBe(t.buy[m]);
    // What it doesn't sell has no such limit.
    expect(t.sell.aetherite).toBe(Math.floor(25 * 850 * HOARD)); // (whole milli-$)
  });

  it('trades at the prices the player reads', () => {
    const { sim } = trader();
    const p = player(sim);
    p.materials.copper = 500 * MILLI;
    const t = prices(sim)!;
    expect(trade(sim, { t: 'exchange', material: 'copper', amount: 100, buy: false })).toBe(100 * t.sell.copper!);
    expect(p.materials.copper).toBe(400 * MILLI);
    expect(trade(sim, { t: 'exchange', material: 'copper', amount: 100, buy: true })).toBe(-100 * t.buy.copper!);
    expect(p.materials.copper).toBe(500 * MILLI);
    p.materials.aetherite = 10 * MILLI;
    expect(trade(sim, { t: 'exchange', material: 'aetherite', amount: 10, buy: false })).toBe(10 * t.sell.aetherite!);
  });

  it('serves whoever holds it: its prices beat the ones of an Exchange', () => {
    const { sim, market } = trader(PLUNDER, 'black_market', 1);
    const w = sim.world;
    placeBuilt(w, 'exchange', 1, market.tx, market.ty + 4);
    run(sim, 1);
    expect(prices(sim, 1)).toMatchObject({ at: 'black_market', sell: { copper: 850 }, buy: { copper: 1200 } });
    captureStructure(w, unitOf(sim, 'engineer', 0), market);
    run(sim, 1);
    expect(prices(sim, 1)).toMatchObject({ at: 'exchange', sell: { copper: 600 }, buy: { copper: 1500 } });
    expect(prices(sim, 0)).toMatchObject({ at: 'black_market', buy: { copper: 1200 } });
  });
});
