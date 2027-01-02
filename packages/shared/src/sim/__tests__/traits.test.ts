// The faction framework (§15, §23): traits are data (names, numbers) plus, where a rule is more than a number, code
// registered under the trait's id.
import { describe, expect, it } from 'vitest';
import { ECON } from '../../data/constants';
import { structureDef, unitDef } from '../../data/registry';
import { SUB_PER_TILE } from '../../math/fixed';
import { buildView } from '../../net/view';
import { castAbility, defineAbility } from '../abilities';
import { damageEntity } from '../damage';
import { addCash, costFor } from '../resources';
import { applyStatus, hasStatus } from '../status';
import { placeBuilt } from '../systems/construction';
import { captureStructure } from '../systems/behavior';
import { unitBuildTicks } from '../systems/production';
import { defineTrait, modifyStat } from '../traits';
import { spawnUnit, structureMaxHp } from '../world';
import { PLAIN, commander, core, madeUp, placeUnit, player, rich, run, testSim, weaponsFree, wire } from './helpers';

const trait = (id: string, o: object = {}) => ({ id, name: id, desc: '', params: {}, ...o });

describe('traits that are only numbers', () => {
  const HEAVY = madeUp('t_heavy', {
    traits: [
      trait('thick_walls', { mods: [{ of: ['walls', 'turrets'], pct: { hp: 150, materials: 75 } }] }),
      trait('quick_towers', { mods: [{ of: ['role:core_tower'], pct: { cash: 50, materials: 50, buildTimeSec: 50, hp: 60 } }] }),
    ],
    drawbacks: [trait('slow_troops', { mods: [{ of: ['troops'], pct: { hp: 85, speed: 80, cash: 110 } }] })],
  });

  it('change the HP, speed and price of troops: whatever Barracks, War Factory and Airpad make except Harvesters', () => {
    const sim = testSim({ factions: [HEAVY, PLAIN] });
    const w = sim.world;
    const p = player(sim);
    for (const id of ['rifleman', 'engineer', 'battle_tank', 'gunship', 'skylifter']) {
      const mine = spawnUnit(w, id, 0, 0, 0);
      const theirs = spawnUnit(w, id, 1, 0, 0);
      expect(mine.maxHp, id).toBe(Math.round(theirs.maxHp * 0.85));
      expect(mine.hp, id).toBe(mine.maxHp);
      expect(Math.abs(mine.speed - theirs.speed * 0.8), id).toBeLessThan(1);
      expect(costFor(w, p, 'unit', unitDef(id)).cash, id).toBe(unitDef(id).cost.cash! * 1100);
    }
    for (const id of ['harvester', 'constructor_drone', 'spark_drone', 'warden_mech', 'commander_t1', 'merc_rifle']) {
      const mine = spawnUnit(w, id, 0, 0, 0);
      const theirs = spawnUnit(w, id, 1, 0, 0);
      expect([mine.maxHp, mine.speed], id).toEqual([theirs.maxHp, theirs.speed]);
    }
  });

  it('change the HP, price and build time of the buildings they name, and of no others', () => {
    const sim = testSim({ factions: [HEAVY, PLAIN] });
    const w = sim.world;
    const p = player(sim);
    expect(structureMaxHp(w, 'copper_wall', 0)).toBe(525);
    expect(structureMaxHp(w, 'gate', 0)).toBe(1800);
    expect(structureMaxHp(w, 'spark', 0)).toBe(450);
    expect(structureMaxHp(w, 'core_tower', 0)).toBe(2400);
    expect(structureMaxHp(w, 'barracks', 0)).toBe(1200);
    expect(structureMaxHp(w, 'copper_wall', 1)).toBe(350);
    expect(costFor(w, p, 'structure', structureDef('copper_wall')).mats.copper).toBe(4500);
    expect(costFor(w, p, 'structure', structureDef('core_tower'))).toEqual({ cash: 250_000, mats: { copper: 30_000 } });
    expect(costFor(w, p, 'structure', structureDef('barracks'))).toEqual({ cash: 500_000, mats: { copper: 40_000 } });
    expect(modifyStat(w, p, 'structure', structureDef('core_tower'), 'buildTimeSec', 20)).toBe(10);
  });

  it('two traits about the same thing multiply', () => {
    const twice = madeUp('t_twice', {
      traits: [trait('a', { mods: [{ of: ['structures'], pct: { hp: 150 } }] }), trait('b', { mods: [{ of: ['walls'], pct: { hp: 200 } }] })],
    });
    const w = testSim({ factions: [twice, PLAIN] }).world;
    expect(structureMaxHp(w, 'copper_wall', 0)).toBe(1050);
    expect(structureMaxHp(w, 'barracks', 0)).toBe(1800);
  });

  it('the sidebar shows what the player really pays', () => {
    const sim = testSim({ factions: [HEAVY, PLAIN] });
    const cost = (pid: number, id: string) => buildView(sim.world, pid).you.buildables.find((b) => b.id === id)!.cost;
    expect(cost(0, 'rifleman')).toEqual({ cash: 110 });
    expect(cost(0, 'copper_wall')).toEqual({ materials: { copper: 4.5 } });
    expect(cost(0, 'core_tower')).toEqual({ cash: 250, materials: { copper: 30 } });
    expect(cost(1, 'rifleman')).toEqual({ cash: 100 });
    // "Can I afford it" goes by the same price.
    const p = player(sim);
    p.cash = 105_000;
    const row = () => buildView(sim.world, 0).you.buildables.find((b) => b.id === 'rifleman')!;
    expect(row().afford).toBe(false);
    p.cash = 110_000;
    expect(row().afford).toBe(true);
  });
});

describe('traits with code', () => {
  it('run the code registered under their id with the numbers from the data', () => {
    defineTrait('t_tithe', { income: (_w, _p, q, amount, source) => (source === 'bounty' ? (amount * (q.pct as number)) / 100 : amount) });
    const rich3 = madeUp('t_tithe3', { traits: [trait('t_tithe', { params: { pct: 300 } })] });
    const rich5 = madeUp('t_tithe5', { traits: [trait('t_tithe', { params: { pct: 500 } })] });
    const sim = testSim({ factions: [rich3, rich5] });
    const got = (pid: number, source: 'bounty' | 'gold') => {
      const p = player(sim, pid);
      const was = p.cash;
      addCash(sim.world, p, 1000, source);
      return p.cash - was;
    };
    expect([got(0, 'bounty'), got(1, 'bounty'), got(0, 'gold')]).toEqual([3000, 5000, 1000]);
  });

  it('do something of their own every tick, for whoever has them and is still in the match', () => {
    const seen: [number, number, number][] = [];
    defineTrait('t_clock', { tick: (world, p, q) => seen.push([world.tick, p.id, q.beat as number]) });
    const CLOCK = madeUp('t_clockwork', { drawbacks: [trait('t_clock', { params: { beat: 7 } })] });
    const sim = testSim({ factions: [CLOCK, PLAIN, CLOCK] });
    const w = sim.world;
    sim.step();
    sim.step();
    expect(seen).toEqual([w.tick - 1, w.tick].flatMap((t) => [[t, 0, 7], [t, 2, 7]]));
    player(sim, 2).alive = false;
    seen.length = 0;
    sim.step();
    expect(seen).toEqual([[w.tick, 0, 7]]);
  });

  it('are asked for a stat by its name', () => {
    defineTrait('t_eyes', { stats: { vision: (_w, _p, q, _kind, _def, v) => v + (q.more as number) } });
    const eyes = madeUp('t_eyes', { traits: [trait('t_eyes', { params: { more: 2 } })] });
    const sim = testSim({ factions: [eyes, PLAIN] });
    const d = unitDef('rifleman');
    expect(modifyStat(sim.world, player(sim), 'unit', d, 'vision', 7)).toBe(9);
    expect(modifyStat(sim.world, player(sim), 'unit', d, 'range', 7)).toBe(7);
    expect(modifyStat(sim.world, player(sim, 1), 'unit', d, 'vision', 7)).toBe(7);
  });

  it('set the bounty enemies get for a kill, on top of Most Wanted', () => {
    defineTrait('t_prize', { bounty: (_w, _p, q, milli) => (milli * (q.pct as number)) / 100 });
    const prize = madeUp('t_prize', { drawbacks: [trait('t_prize', { params: { pct: 200 } })] });
    const bounty = (wanted: boolean, victim = prize) => {
      const sim = testSim({ factions: [PLAIN, victim] });
      const w = sim.world;
      weaponsFree(w);
      if (wanted) player(sim, 1).mostWantedUntil = 1e9;
      const p = player(sim);
      const tank = spawnUnit(w, 'battle_tank', 1, 100 * SUB_PER_TILE, 100 * SUB_PER_TILE);
      const earned = p.stats.cashEarned;
      damageEntity(w, tank, 99_999, { type: 'explosive', trueDamage: true, attackerId: 999_999, attackerOwner: 0 });
      sim.step();
      return p.stats.cashEarned - earned;
    };
    const income = bounty(false, PLAIN) - 900_000 * ECON.killBountyFrac; // what the Core pays in a tick
    expect(bounty(false) - income).toBe(900_000 * ECON.killBountyFrac * 2);
    expect(bounty(true) - income).toBe(900_000 * ECON.killBountyFrac * 3);
  });

  it('change how long a status lasts on their things', () => {
    defineTrait('t_fuses', { status: (_w, _p, q, _e, id, ticks) => (id === 'emp' ? ticks * (q.emp as number) : ticks) });
    const fuses = madeUp('t_fuses', { drawbacks: [trait('t_fuses', { params: { emp: 2 } })] });
    const sim = testSim({ factions: [fuses, PLAIN] });
    const w = sim.world;
    const mine = spawnUnit(w, 'battle_tank', 0, 100 * SUB_PER_TILE, 100 * SUB_PER_TILE);
    const theirs = spawnUnit(w, 'battle_tank', 1, 140 * SUB_PER_TILE, 100 * SUB_PER_TILE);
    for (const u of [mine, theirs]) {
      applyStatus(w, u, 'emp', 1, 40);
      applyStatus(w, u, 'revealed', 1, 40);
    }
    run(sim, 41);
    expect([hasStatus(mine, 'emp'), hasStatus(theirs, 'emp')]).toEqual([true, false]);
    expect(hasStatus(mine, 'revealed')).toBe(false);
    run(sim, 40);
    expect(hasStatus(mine, 'emp')).toBe(false);
  });
});

describe('abilities that hurt (§15: "disabled during grace")', () => {
  it('can only be used once the Grace Period is over, and cost nothing before', () => {
    let casts = 0;
    defineAbility('t_zap', () => !!++casts);
    const sim = testSim();
    const w = sim.world;
    const u = commander(sim);
    const zap = { id: 't_zap', hotkeySlot: 'Q' as const, cooldownSec: 10, targeting: 'none' as const, params: {}, hostile: true };
    expect(w.phase).toBe('grace');
    expect(castAbility(w, u, zap)).toBe(false);
    expect(u.abilityReady.t_zap).toBe(undefined);
    expect(castAbility(w, u, { ...zap, hostile: undefined })).toBe(true);
    u.abilityReady = {};
    weaponsFree(w);
    expect(castAbility(w, u, zap)).toBe(true);
    expect(casts).toBe(2);
  });
});

describe('a captured factory (§11.3: "lets you build that faction\'s T1 units from it")', () => {
  // The victim's Barracks trains Riflemen and Rocket Troopers (T1); the thief's own faction has other infantry.
  const thief = madeUp('t_thief', { roster: ['merc_rifle', 'battle_tank'] });
  function captured(def = 'barracks') {
    const sim = testSim({ factions: [thief, PLAIN] });
    const w = sim.world;
    rich(w);
    weaponsFree(w);
    const at = core(sim, 1);
    const s = placeBuilt(w, def, 1, at.tx + 20, at.ty);
    const eng = spawnUnit(w, 'engineer', 0, 0, 0);
    captureStructure(w, eng, s);
    placeBuilt(w, 'geothermal_tap', 0, s.tx + 6, s.ty);
    wire(w, s);
    run(sim, 21);
    return { sim, w, s };
  }
  const offers = (sim: ReturnType<typeof testSim>, pid = 0) => buildView(sim.world, pid).you.buildables.filter((b) => b.kind === 'unit').map((b) => b.id);
  const troops = (sim: ReturnType<typeof testSim>, def: string) => [...sim.world.units.values()].filter((u) => u.owner === 0 && u.def === def);

  it('offers them in the sidebar and builds them, out of that building', () => {
    const { sim, s } = captured();
    expect(offers(sim)).toEqual(expect.arrayContaining(['merc_rifle', 'rifleman', 'rocket_trooper']));
    expect(offers(sim)).not.toContain('gun_buggy'); // that one comes from a War Factory
    sim.command(0, { t: 'produce', def: 'rocket_trooper', count: 1 });
    run(sim, unitBuildTicks(sim.world, player(sim), unitDef('rocket_trooper')) + 3);
    const [u] = troops(sim, 'rocket_trooper');
    expect(u).toBeDefined();
    expect(Math.hypot(u.x - s.x, u.y - s.y)).toBeLessThan(6 * SUB_PER_TILE);
  });

  it("doesn't offer that faction's higher tiers", () => {
    const { sim } = captured('war_factory');
    expect(offers(sim)).toEqual(expect.arrayContaining(['gun_buggy', 'battle_tank']));
    expect(offers(sim)).not.toContain('artillery_truck');
    expect(offers(sim)).not.toContain('titan_walker');
  });

  it('takes the offer back with the building: what was in the queue is paid back', () => {
    const { sim, s } = captured();
    const p = player(sim);
    sim.command(0, { t: 'produce', def: 'rocket_trooper', count: 2 });
    run(sim, 60);
    expect(p.queues.infantry.items.length).toBe(2);
    expect(p.queues.infantry.items[0].paidCash).toBeGreaterThan(0);
    s.hp = 0;
    run(sim, 2);
    run(sim, 21);
    expect(offers(sim)).not.toContain('rocket_trooper');
    expect(p.queues.infantry.items).toEqual([]);
  });

  it('is an ordinary building again for its own faction when it is taken back', () => {
    const { sim, w, s } = captured();
    const eng = spawnUnit(w, 'engineer', 1, 0, 0);
    placeUnit(eng, s.tx, s.ty + 5);
    captureStructure(w, eng, s);
    run(sim, 21);
    expect(offers(sim, 1).filter((id) => id === 'rifleman')).toEqual(['rifleman']);
    expect(offers(sim)).not.toContain('rifleman');
  });
});
