// VOLTWRIGHTS (§15.5): power that reaches farther, pays in cash, and hurts whoever crosses its lines.
import { describe, expect, it } from 'vitest';
import { factionStructureId, structureDef } from '../../data/registry';
import type { FactionId } from '../../data/types';
import { MILLI, SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { previewPlacement } from '../../net/placement';
import { buildMatchInfo, buildView } from '../../net/view';
import { inBuildArea, touchesGrid, towerRadiusSub } from '../buildarea';
import { linkLimit, mainGrid, nodeRange, onMainGrid } from '../grid';
import type { Sim } from '../sim';
import { applyStatus, hasStatus } from '../status';
import { placeBuilt } from '../systems/construction';
import type { Entity, Unit, World } from '../types';
import { removeStructure, spawnUnit } from '../world';
import { PLAIN, benchCommander, collect, placeUnit, player, rich, run, see, testSim, weaponsFree, wire } from './helpers';

const VOLT: FactionId = 'voltwrights';
const S = SUB_PER_TILE;
const T = TICK_RATE;

/** The Voltwrights (P0) and a faction without traits (P1), the weapons free, both rich, no ships about. */
function guild(factions: FactionId[] = [VOLT, PLAIN]): Sim {
  const sim = testSim({ factions });
  weaponsFree(sim.world);
  for (const p of sim.world.players) {
    rich(sim.world, p.id);
    benchCommander(sim.world, p.id);
  }
  return sim;
}

describe('Overcurrent', () => {
  it('gets half as much again out of every generator, not out of the Core', () => {
    const gen = (faction: FactionId, def?: string) => {
      const sim = guild([faction, PLAIN]);
      if (def) wire(sim.world, placeBuilt(sim.world, def, 0, 70, 60));
      run(sim, 1);
      return mainGrid(sim.world, 0)!.gen;
    };
    const core = gen(PLAIN);
    expect(core).toBe(10 * MILLI);
    expect(gen(VOLT)).toBe(core);
    for (const def of ['wind_turbine', 'combustion_generator', 'solar_panel', 'steam_turbine', 'large_solar', 'geothermal_tap']) {
      expect(gen(PLAIN, def), def).toBeGreaterThan(core);
      expect(gen(VOLT, def) - core, def).toBe((gen(PLAIN, def) - core) * 1.5);
    }
  });

  it('gives Power Nodes 60% more range, for whatever is built', () => {
    for (const def of ['power_node', 'large_node']) {
      const w = guild().world;
      const [mine, theirs] = [0, 1].map((pid) => nodeRange(w, placeBuilt(w, def, pid, 100 + 30 * pid, 100)));
      expect(mine, def).toBeCloseTo(theirs * 1.6);
    }
    /** How far to the east of a node beside the Core a building can stand and still be on the Grid (x of its first tile). */
    const last = (faction: FactionId, def: string, node: boolean) => {
      const { world: w } = guild([faction, PLAIN]);
      if (node) placeBuilt(w, 'power_node', 0, 64, 61);
      const [info, view] = [buildMatchInfo(w, 0), buildView(w, 0)];
      const [bw, bh] = structureDef(def).size;
      let far = 0;
      for (let tx = 66; tx < 90; tx++) {
        const on = touchesGrid(w, 0, structureDef(def), tx, 61, bw, bh);
        if (on) far = tx;
        if (def !== 'power_node') expect(previewPlacement(info, view, def, tx, 61, 0).grid, `${faction} ${def} ${tx}`).toBe(on); // (nodes stand anywhere)
      }
      return far;
    };
    // From the node's middle at 64.5 to the building's edge: 7 tiles, or 11.2.
    expect(last(PLAIN, 'depot', true)).toBe(71);
    expect(last(VOLT, 'depot', true)).toBe(75);
    // And a new node reaches back as far: from its own middle to the Core's edge at 64.
    expect(last(PLAIN, 'power_node', false)).toBe(70);
    expect(last(VOLT, 'power_node', false)).toBe(74);
  });

  it('links them at that distance', () => {
    const w = guild().world;
    const node = placeBuilt(w, 'power_node', 0, 74, 61);
    expect(onMainGrid(w, node)).toBe(true);
    expect(onMainGrid(w, placeBuilt(w, 'depot', 0, 85, 61))).toBe(true);
    expect(onMainGrid(w, placeBuilt(w, 'depot', 0, 74, 73))).toBe(false);
  });
});

describe('Sell the Surplus', () => {
  /** What the next second brings beyond the stipend of $3, in $. */
  const earned = (sim: Sim) => {
    const was = player(sim).cash;
    run(sim, T);
    return (player(sim).cash - was) / MILLI - 3;
  };

  it('pays $1 a second for every 10 PU/s left over, $15 at most', () => {
    const sim = guild();
    const w = sim.world;
    expect(earned(sim)).toBeCloseTo(1); // the Core's 10
    wire(w, placeBuilt(w, 'barracks', 0, 70, 50)); // 2 PU/s
    run(sim, 1);
    expect(earned(sim)).toBeCloseTo(0.8);
    wire(w, placeBuilt(w, 'geothermal_tap', 0, 70, 60)); // 60 PU/s
    run(sim, 1);
    expect(earned(sim)).toBeCloseTo(6.8);
    for (const ty of [64, 68]) wire(w, placeBuilt(w, 'geothermal_tap', 0, 70, ty));
    run(sim, 1);
    expect(earned(sim)).toBeCloseTo(15);
    expect(earned(guild([PLAIN, PLAIN]))).toBeCloseTo(0);
  });

  it('loses nothing to rounding', () => {
    const sim = guild();
    const w = sim.world;
    wire(w, placeBuilt(w, 'wind_turbine', 0, 70, 60)); // 8.25 PU/s here, 912 thousandths of a PU a tick: worth 91.2 of a dollar
    run(sim, 1);
    const was = player(sim).cash;
    run(sim, 100 * T);
    expect((player(sim).cash - was) / MILLI - 300).toBeCloseTo(182.4, 1);
  });

  it('only once the batteries are full, and not while they are needed', () => {
    const sim = guild();
    const w = sim.world;
    const bat = wire(w, placeBuilt(w, 'battery', 0, 70, 60));
    run(sim, 1);
    expect(earned(sim)).toBeCloseTo(0);
    bat.batteryStored = 995 * MILLI + 250; // half a tick's worth more, too: what doesn't fit any more is sold
    expect(earned(sim)).toBeCloseTo(0.525, 4);
    expect(earned(sim)).toBeCloseTo(1);
    // Four War Factories want 24 PU/s: the battery helps out, and there is nothing to sell.
    for (let i = 0; i < 4; i++) wire(w, placeBuilt(w, 'war_factory', 0, 70 + 4 * i, 50));
    run(sim, 1);
    expect(earned(sim)).toBeCloseTo(0);
    expect(mainGrid(w, 0)!.satisfaction).toBe(1_000_000);
  });

  it('only what the Main Grid has left', () => {
    const sim = guild();
    placeBuilt(sim.world, 'geothermal_tap', 0, 100, 100);
    run(sim, 1);
    expect(earned(sim)).toBeCloseTo(1);
  });
});

describe('Live Wires', () => {
  /** Two of P0's Power Nodes 8 tiles apart, on the Grid: the line between them runs along y = 100.5. */
  const line = (factions?: FactionId[], powered = true) => {
    const sim = guild(factions);
    const w = sim.world;
    const a = placeBuilt(w, 'power_node', 0, 110, 100);
    const b = placeBuilt(w, 'power_node', 0, 117, 100);
    if (powered) wire(w, a);
    expect(a.links).toContain(b.id);
    const put = (def: string, pid: number, tx: number, ty: number): Unit => {
      const u = spawnUnit(w, def, pid, 0, 0);
      placeUnit(u, tx, ty);
      u.fx.scripted = true;
      return u;
    };
    /** Send one across the middle of the line, from north to south. */
    const cross = (def: string, pid = 1, sec = 6) => {
      const u = put(def, pid, 114, 97);
      u.fx.scripted = false;
      u.stance = 'hold_fire';
      sim.command(pid, { t: 'move', units: [u.id], x: u.x, y: 103.5 * S, force: true });
      const fx = collect(sim, sec * T, (e) => e.t === 'fx' && e.id === 'live_wire');
      expect(u.y / S).toBeGreaterThan(102);
      return { lost: u.maxHp - u.hp, fx };
    };
    return { sim, w, a, b, put, cross };
  };

  it('30 electric damage to enemies on the ground who cross a line between two nodes', () => {
    const l = line();
    const man = l.cross('rifleman');
    expect(man.lost).toBe(36); // electric does a fifth more to infantry...
    expect(man.fx).toHaveLength(1);
    expect(man.fx[0]).toMatchObject({ owner: 0 });
    expect(Math.abs((man.fx[0] as { y: number }).y / S - 100.5)).toBeLessThan(0.5);
    expect(l.cross('battle_tank').lost).toBe(18); // ...and two fifths less to heavy armor
    expect(l.cross('gun_buggy').lost).toBe(30);
  });

  it('once a second for whoever stays on it, wherever it lies on the line', () => {
    const { sim, put } = line();
    const [on, near, off] = [put('battle_tank', 1, 113, 100), put('battle_tank', 1, 115, 101), put('battle_tank', 1, 113, 102)];
    near.y = 100.9 * S;
    run(sim, 5 * T);
    expect(on.maxHp - on.hp).toBe(5 * 18);
    expect(near.maxHp - near.hp).toBe(5 * 18);
    expect(off.hp).toBe(off.maxHp);
  });

  it('spares its own side, whoever flies, and whoever sits in a transport', () => {
    const l = line([VOLT, PLAIN, PLAIN]);
    l.w.players[2].team = 0;
    expect(l.cross('rifleman', 0).lost).toBe(0);
    expect(l.cross('rifleman', 2).lost).toBe(0);
    expect(l.cross('skylifter', 1).lost).toBe(0);
    const lifter = l.put('skylifter', 1, 113, 100);
    const man = l.put('rifleman', 1, 113, 100);
    man.inside = lifter.id;
    lifter.passengers.push(man.id);
    expect(collect(l.sim, 2 * T, (e) => e.t === 'fx' && e.id === 'live_wire')).toEqual([]);
    expect(man.hp).toBe(man.maxHp);
  });

  it('only with power on them', () => {
    expect(line(undefined, false).cross('rifleman').lost).toBe(0);
    const l = line();
    l.w.structures.get(player(l.sim).coreId)!.links = []; // cut off from the Core
    for (const n of [l.a, l.b]) n.links = n.links.filter((id) => id === l.a.id || id === l.b.id);
    l.w.cache.gridsDirty = true;
    expect(l.cross('rifleman').lost).toBe(0);
    for (const end of ['a', 'b'] as const) {
      const lit = line();
      applyStatus(lit.w, lit[end], 'emp', 1, 10 * T);
      expect(lit.cross('rifleman').lost, end).toBe(0);
    }
  });

  it('only between two nodes, and only as long as both stand', () => {
    const { sim, w, a, b, put } = line();
    const depot = placeBuilt(w, 'depot', 0, 110, 106); // hangs on the first node
    expect(a.links).toContain(depot.id);
    const u = put('battle_tank', 1, 110, 103);
    run(sim, 2 * T);
    expect(u.hp).toBe(u.maxHp);
    removeStructure(w, b);
    const v = put('battle_tank', 1, 113, 100);
    run(sim, 2 * T);
    expect(v.hp).toBe(v.maxHp);
  });

  it('not during the Grace Period, and nobody else\'s', () => {
    const l = line();
    l.w.phase = 'grace';
    l.w.graceEndTick = l.w.tick + 60 * T;
    expect(l.cross('rifleman')).toEqual({ lost: 0, fx: [] });
    expect(line([PLAIN, VOLT]).cross('rifleman').lost).toBe(0);
    // Whoever has no such wires stands safely on their own.
    const { sim, w, put } = line();
    const a = wire(w, placeBuilt(w, 'power_node', 1, 140, 100));
    expect(a.links).toContain(placeBuilt(w, 'power_node', 1, 146, 100).id);
    const man = put('rifleman', 1, 143, 100);
    run(sim, 2 * T);
    expect(man.hp).toBe(man.maxHp);
  });

  it('from one node to the other and no farther, whichever way they run', () => {
    for (const [dx, dy, n] of [[1, 0, 7], [0, 1, 7], [1, 1, 5], [-1, 1, 5]] as const) {
      const sim = guild();
      const w = sim.world;
      const a = wire(w, placeBuilt(w, 'power_node', 0, 110, 100));
      expect(a.links).toContain(placeBuilt(w, 'power_node', 0, 110 + n * dx, 100 + n * dy).id);
      const men = [-1, 1, 3, n - 1, n + 1].map((k) => {
        const u = spawnUnit(w, 'battle_tank', 1, 0, 0);
        placeUnit(u, 110 + k * dx, 100 + k * dy);
        u.fx.scripted = true;
        return u;
      });
      run(sim, 5);
      expect(men.map((u) => u.maxHp - u.hp), `${dx} ${dy}`).toEqual([0, 18, 18, 18, 0]);
    }
  });

  it('count as its owner\'s work', () => {
    const l = line();
    const kills = player(l.sim).stats.kills;
    const man = l.put('rifleman', 1, 113, 100);
    man.hp = 20;
    run(l.sim, 2);
    expect(l.w.units.has(man.id)).toBe(false);
    expect(player(l.sim).stats.kills).toBe(kills + 1);
  });
});

describe('Conductor Towers', () => {
  const TOWER = 'conductor_tower';
  const tower = (w: World, tx: number, ty: number) => placeBuilt(w, TOWER, 0, tx, ty);

  it('are its Core Towers, and Large Nodes as well', () => {
    const w = guild().world;
    expect(factionStructureId(VOLT, 'core_tower')).toBe(TOWER);
    const [d, common] = [structureDef(TOWER), structureDef('core_tower')];
    expect({ cost: d.cost, hp: d.hp, size: d.size, area: d.buildArea }).toEqual({ cost: common.cost, hp: common.hp, size: common.size, area: common.buildArea });
    const [t, node] = [tower(w, 80, 60), placeBuilt(w, 'large_node', 0, 60, 90)];
    expect(nodeRange(w, t)).toBe(nodeRange(w, node));
    expect(linkLimit(w, t)).toBe(linkLimit(w, node));
    // Power and materials ride along: 23 tiles from the first tower to the next, and on to a Depot.
    expect(onMainGrid(w, t)).toBe(true);
    const next = tower(w, 104, 60);
    expect(onMainGrid(w, next)).toBe(true);
    expect(onMainGrid(w, placeBuilt(w, 'depot', 0, 124, 60))).toBe(true);
  });

  it('claim a fifth more ground while the Main Grid has all the power it needs', () => {
    const sim = guild();
    const w = sim.world;
    const t = tower(w, 80, 60);
    run(sim, 1);
    const lit = towerRadiusSub(w, t);
    const edge = 81 + Math.floor(lit / S) - 1;
    expect(inBuildArea(w, 0, edge, 61)).toBe(true);
    const factories = [0, 1, 2, 3].map((i) => wire(w, placeBuilt(w, 'war_factory', 0, 40 + 4 * i, 50))); // 24 PU/s on 10
    run(sim, 2);
    expect(mainGrid(w, 0)!.satisfaction).toBeLessThan(1_000_000);
    expect(towerRadiusSub(w, t) * 1.2).toBeCloseTo(lit, -1);
    expect(inBuildArea(w, 0, edge, 61)).toBe(false);
    for (const f of factories) removeStructure(w, f);
    run(sim, 2);
    expect(towerRadiusSub(w, t)).toBe(lit);
    expect(inBuildArea(w, 0, edge, 61)).toBe(true);
    // A tower of somebody else's isn't touched by it.
    const theirs = guild([PLAIN, VOLT]).world;
    expect(towerRadiusSub(theirs, placeBuilt(theirs, 'core_tower', 0, 80, 60)) * 1.2).toBeCloseTo(lit, -1);
  });
});

describe('Drawbacks', () => {
  it('an EMP lasts twice as long on its units and buildings, nothing else does', () => {
    const sim = guild();
    const w = sim.world;
    const things = [0, 1].map((pid) => [spawnUnit(w, 'battle_tank', pid, (100 + 20 * pid) * S, 100 * S), placeBuilt(w, 'spark', pid, 100 + 20 * pid, 110)]);
    for (const e of things.flat()) for (const id of ['emp', 'slow'] as const) applyStatus(w, e, id, 1, 2 * T, 50);
    see(w);
    const has = () => things.map((of) => of.map((e) => [hasStatus(e, 'emp'), hasStatus(e, 'slow')]));
    const [YES, EMP, NO] = [[true, true], [true, false], [false, false]];
    run(sim, 2 * T);
    expect(has()).toEqual([[YES, YES], [YES, YES]]);
    run(sim, 1);
    expect(has()).toEqual([[EMP, EMP], [NO, NO]]);
    run(sim, 2 * T - 1);
    expect(has()).toEqual([[EMP, EMP], [NO, NO]]);
    run(sim, 1);
    expect(has()).toEqual([[NO, NO], [NO, NO]]);
  });
});

describe('Tesla Coil', () => {
  it('chains to 4 enemies on the ground, 50 a second for the first', () => {
    const d = structureDef('tesla_coil');
    expect(d).toMatchObject({ faction: VOLT, size: [2, 2], cost: { materials: { copper: 60, rubber: 40 } }, powerUse: 5 });
    expect(d.turret).toMatchObject({ damageType: 'electric', range: 7, targetsAir: false, targetsGround: true });
    const sim = guild();
    const w = sim.world;
    wire(w, placeBuilt(w, 'tesla_coil', 0, 100, 100));
    // Five in a row away from it, a tile apart.
    const row = [0, 1, 2, 3, 4].map((i) => {
      const u = spawnUnit(w, 'gun_buggy', 1, (105 + i) * S, 101 * S); // light armor: electric does what it says
      u.fx.scripted = true;
      u.hp = u.maxHp = 50_000;
      return u;
    });
    const flier = spawnUnit(w, 'skylifter', 1, 103 * S, 101 * S);
    flier.fx.scripted = true;
    see(w);
    run(sim, 20 * T);
    const lost = row.map((u) => u.maxHp - u.hp);
    expect(lost[0] / 20).toBeGreaterThan(48);
    expect(lost[0] / 20).toBeLessThan(52);
    for (const i of [1, 2, 3]) expect(lost[i] / lost[i - 1]).toBeCloseTo(0.75, 1);
    expect(lost[4]).toBe(0);
    expect(flier.hp).toBe(flier.maxHp);
  });
});

describe('Capacitor Bank', () => {
  /** One at (100, 100) with `pu` PU in it, and somebody of everybody's around it. */
  const bank = (pu: number, factions?: FactionId[]) => {
    const sim = guild(factions);
    const w = sim.world;
    const s = placeBuilt(w, 'capacitor_bank', 0, 100, 100);
    s.batteryStored = pu * MILLI;
    const unit = (def: string, pid: number, dx: number) => {
      const u = spawnUnit(w, def, pid, s.x + dx * S, s.y);
      u.fx.scripted = true;
      return u;
    };
    const go = (pid = 0) => {
      sim.command(pid, { t: 'struct_ability', id: s.id });
      return sim.step().some((e) => e.t === 'fx' && e.id === 'discharge');
    };
    return { sim, w, s, unit, go };
  };
  const out = (...es: Entity[]) => es.map((e) => hasStatus(e, 'emp'));

  it('stores 20,000 PU', () => {
    expect(structureDef('capacitor_bank')).toMatchObject({ faction: VOLT, size: [3, 3], cost: { materials: { steel: 60, rubber: 60 } }, batteryPU: 20_000 });
    const { sim, w, s } = bank(0);
    wire(w, s);
    run(sim, 1);
    expect(mainGrid(w, 0)!.cap).toBe(20_000 * MILLI);
    s.batteryStored = 19_999 * MILLI;
    run(sim, 10 * T);
    expect(s.batteryStored).toBe(20_000 * MILLI);
  });

  it('empties itself into a pulse that puts out the enemies\' vehicles and buildings around it for 5 seconds', () => {
    const b = bank(20_000);
    const [tank, far, man, gunship, mine] = [b.unit('battle_tank', 1, 7.5), b.unit('battle_tank', 1, 8.5), b.unit('rifleman', 1, 3), b.unit('gunship', 1, -4), b.unit('battle_tank', 0, 4)];
    const [near, off] = [placeBuilt(b.w, 'spark', 1, 109, 101), placeBuilt(b.w, 'spark', 1, 110, 101)]; // their edges 7.5 and 8.5 tiles from its middle
    const nobodys = placeBuilt(b.w, 'derrick', 1, 98, 95);
    nobodys.owner = -1;
    expect(b.go()).toBe(true);
    expect(out(tank, gunship, near)).toEqual([true, true, true]);
    expect(out(far, man, mine, off, b.s, nobodys)).toEqual([false, false, false, false, false, false]);
    expect(b.s.batteryStored).toBe(0);
    run(b.sim, 5 * T);
    expect(out(tank, gunship, near)).toEqual([true, true, true]);
    run(b.sim, 1);
    expect(out(tank, gunship, near)).toEqual([false, false, false]);
  });

  it('needs 5,000 PU in it and a minute in between', () => {
    const b = bank(4_999);
    expect(b.go()).toBe(false);
    b.s.batteryStored = 5_000 * MILLI;
    expect(b.go()).toBe(true);
    b.s.batteryStored = 20_000 * MILLI;
    run(b.sim, 58 * T);
    expect(b.go()).toBe(false);
    expect(b.s.batteryStored).toBe(20_000 * MILLI);
    run(b.sim, 2 * T);
    expect(b.go()).toBe(true);
  });

  it('is its owner\'s to use, once it stands and as long as it has no EMP itself, and not during the Grace Period', () => {
    const b = bank(20_000);
    expect(b.go(1)).toBe(false);
    b.s.state = 'building';
    expect(b.go()).toBe(false);
    b.s.state = 'active';
    applyStatus(b.w, b.s, 'emp', 1, 5);
    expect(b.go()).toBe(false);
    run(b.sim, 20);
    b.w.phase = 'grace';
    b.w.graceEndTick = b.w.tick + 60 * T;
    expect(b.go()).toBe(false);
    weaponsFree(b.w);
    expect(b.go()).toBe(true);
  });

  it('tells its owner how much is in it, by the hundred, and when it can do it again', () => {
    const b = bank(7_350);
    const told = (pid: number) => {
      const { charge, abilityReady } = buildView(b.w, pid).you;
      return [charge[b.s.id], abilityReady[b.s.id]];
    };
    expect(told(0)).toEqual([7_300, undefined]);
    b.go();
    expect(told(0)).toEqual([0, { discharge: b.w.tick + 60 * T }]);
    expect(told(1)).toEqual([undefined, undefined]);
    run(b.sim, 60 * T);
    expect(told(0)).toEqual([0, undefined]);
  });

  it('leaves its allies alone', () => {
    const b = bank(20_000, [VOLT, PLAIN, PLAIN]);
    b.w.players[2].team = 0;
    const friend = b.unit('battle_tank', 2, 4);
    expect(b.go()).toBe(true);
    expect(out(friend)).toEqual([false]);
  });
});
