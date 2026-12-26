// BULWARK (§15.6): walls and turrets that hold, troops that dig in, walls nobody can see past and that infantry can man.
import { describe, expect, it } from 'vitest';
import { rosterFor, structureDef, structureRole, structuresFor, unitDef } from '../../data/registry';
import type { FactionId } from '../../data/types';
import { costFor } from '../resources';
import type { Sim } from '../sim';
import { placeBuilt, repairStep } from '../systems/construction';
import { hasStatus } from '../status';
import { damageEntity } from '../damage';
import { primaryWeapon, weaponRangeSub } from '../targeting';
import type { Command } from '../commands';
import type { Structure, Unit } from '../types';
import { tileVisible } from '../visibility';
import { removeStructure, spawnUnit, structureMaxHp } from '../world';
import { PLAIN, benchCommander, nearCore, placeUnit, player, rich, run, see, testSim, weaponsFree, wire } from './helpers';

const BULWARK: FactionId = 'bulwark';
const SEC = 20;

/** Bulwark (P0) and a faction without traits (P1), both rich, no ships about. */
function castle(factions: FactionId[] = [BULWARK, PLAIN]): Sim {
  const sim = testSim({ factions });
  weaponsFree(sim.world);
  for (const p of sim.world.players) {
    rich(sim.world, p.id);
    benchCommander(sim.world, p.id);
  }
  return sim;
}

/** Every wall of §10.1 that is one (Tank Traps and Gates stay the common ones). */
const WALLS = ['copper_wall', 'large_copper_wall', 'steel_wall', 'large_steel_wall', 'titanium_wall', 'rubber_bumper'];

describe('Fortify', () => {
  it('gives walls and turrets half as much HP again', () => {
    const w = castle().world;
    const hp = (def: string) => [structureMaxHp(w, def, 0), structureMaxHp(w, def, 1)];
    for (const def of [...WALLS, 'tank_trap', 'gate', 'spark', 'flak_array', 'point_defense', 'shield_projector', 'mender']) {
      const [mine, theirs] = hp(def);
      expect(theirs, def).toBe(structureDef(def).hp);
      expect(mine, def).toBe(theirs * 1.5);
    }
    for (const def of ['barracks', 'refinery', 'landmine', 'energy_barrier', 'core_tower']) expect(hp(def)[0], def).toBe(hp(def)[1]);
  });

  it('takes a quarter off their materials, not off anything else', () => {
    const { world: w } = castle();
    const price = (def: string, pid: number) => costFor(w, w.players[pid], 'structure', structureDef(def));
    for (const def of [...WALLS, 'tank_trap', 'gate', 'spark', 'mender']) {
      const full = price(def, 1);
      const mine = price(def, 0);
      expect(mine.cash, def).toBe(full.cash);
      for (const m of Object.keys(full.mats)) expect(mine.mats[m as 'copper'], `${def}: ${m}`).toBe(full.mats[m as 'copper']! * 0.75);
    }
    for (const def of ['barracks', 'mechanical_drill', 'landmine']) expect(price(def, 0), def).toEqual(price(def, 1));
  });

  it('repairs buildings half as fast again, at the same price per HP', () => {
    const sim = castle();
    const w = sim.world;
    const [mine, theirs] = [0, 1].map((pid) => placeBuilt(w, 'barracks', pid, 100 + 20 * pid, 100));
    const step = (s: Structure) => {
      const p = player(sim, s.owner);
      s.hp = 100;
      const was = p.cash;
      repairStep(w, s);
      return { hp: s.hp - 100, paid: was - p.cash };
    };
    const [fast, normal] = [step(mine), step(theirs)];
    expect(normal.hp).toBe(12);
    expect(fast.hp).toBe(18);
    expect(fast.paid / fast.hp).toBeCloseTo(normal.paid / normal.hp, 0);
  });

  it('is as quick with Menders, Repair Drones and Repair Depots', () => {
    const sim = castle();
    const w = sim.world;
    const built = (def: string, pid: number, dx: number, dy: number) => {
      const { tx, ty } = nearCore(sim, dx, dy, pid);
      return wire(w, placeBuilt(w, def, pid, tx, ty));
    };
    const hurt = [0, 1].map((pid) => {
      // Three corners of the base, out of each other's way.
      const mended = built('barracks', pid, 10, 0);
      built('mender', pid, 12, 0);
      const patched = built('barracks', pid, -8, 0);
      const drone = spawnUnit(w, 'repair_drone', pid, patched.x, patched.y);
      drone.fx.anchor = { x: patched.x, y: patched.y };
      built('repair_depot', pid, 0, 10);
      const tank = spawnUnit(w, 'battle_tank', pid, 0, 0);
      const by = nearCore(sim, 4, 11, pid);
      placeUnit(tank, by.tx, by.ty);
      tank.maxHp = 1000;
      mended.hp = patched.hp = tank.hp = 100;
      return { mended, patched, tank };
    });
    run(sim, 2 * SEC);
    const now = () => hurt.map((h) => [h.patched.hp, h.tank.hp]);
    // Menders: 8% of 1,200 HP, once in 3 s.
    expect(hurt.map((h) => h.mended.hp - 100)).toEqual([144, 96]);
    const was = now();
    run(sim, 4 * SEC);
    // Repair Drones: 25 HP a second. Depots: 3% a second.
    expect(now().map((h, pid) => h.map((hp, i) => hp - was[pid][i]))).toEqual([[150, 180], [100, 120]]);
  });
});

describe('Drawbacks', () => {
  it('troops are 20% slower and cost 10% more, the common ones too; Harvesters and Guardians are not troops', () => {
    const w = castle().world;
    const price = (def: string, pid: number) => costFor(w, w.players[pid], 'unit', unitDef(def)).cash;
    const speed = (def: string, pid: number) => spawnUnit(w, def, pid, 0, 0).speed;
    for (const def of ['engineer', 'scout_bike', 'skylifter']) {
      expect(price(def, 0), def).toBe(Math.round(price(def, 1) * 1.1));
      expect(Math.abs(speed(def, 0) - speed(def, 1) * 0.8), def).toBeLessThan(1);
    }
    for (const def of ['harvester', 'constructor_drone', 'warden_mech']) {
      expect(price(def, 0), def).toBe(price(def, 1));
      expect(speed(def, 0), def).toBe(speed(def, 1));
    }
  });

  it('no combat aircraft: of what flies, only the Skylifter and the Constructor Drone', () => {
    const flying = rosterFor(BULWARK).filter((id) => unitDef(id).move === 'air' && !unitDef(id).flags?.includes('guardian'));
    expect(flying.filter((id) => unitDef(id).weapons.length > 0)).toEqual([]);
    expect(flying).toEqual(expect.arrayContaining(['skylifter', 'constructor_drone']));
    expect(rosterFor(PLAIN)).toEqual(expect.arrayContaining(['strike_jet', 'gunship']));
  });
});

describe('Entrench', () => {
  const dugIn = (u: Unit) => hasStatus(u, 'entrenched');
  const order = (sim: Sim, cmd: Command, pid = 0) => sim.command(pid, cmd);

  it('troops on the ground that stay still for 3 s are Entrenched until they move', () => {
    const sim = castle();
    const w = sim.world;
    const field = (def: string, pid = 0, tx = 120) => {
      const u = spawnUnit(w, def, pid, 0, 0);
      placeUnit(u, tx, 120);
      return u;
    };
    const [rifle, tank] = [field('rifleman'), field('battle_tank', 0, 124)];
    // Aircraft, Harvesters, Guardians and everybody else's troops don't dig in.
    const others = [field('skylifter', 0, 128), field('harvester', 0, 132), field('warden_mech', 0, 136), field('rifleman', 1, 160)];
    run(sim, 3 * SEC - 1);
    expect([rifle, tank].map(dugIn)).toEqual([false, false]);
    run(sim, 1);
    expect([rifle, tank].map(dugIn)).toEqual([true, true]);
    run(sim, 2 * SEC);
    expect([rifle, tank].map(dugIn)).toEqual([true, true]);
    expect(others.map(dugIn)).toEqual([false, false, false, false]);

    order(sim, { t: 'move', units: [rifle.id], x: rifle.x + 3 * 4096, y: rifle.y });
    const from = rifle.x;
    while (rifle.x === from) sim.step();
    expect(dugIn(rifle)).toBe(false);
    expect(dugIn(tank)).toBe(true);
    while (rifle.order) sim.step();
    run(sim, 3 * SEC - 5);
    expect(dugIn(rifle)).toBe(false);
    run(sim, 6);
    expect(dugIn(rifle)).toBe(true);
  });

  it('that is worth +1 range and 30% armor', () => {
    const sim = castle();
    const w = sim.world;
    const u = spawnUnit(w, 'battle_tank', 0, 120 * 4096, 120 * 4096);
    const reach = () => weaponRangeSub(w, u, primaryWeapon(u)!) / 4096;
    const hit = () => damageEntity(w, u, 130, { type: 'explosive', attackerId: 999_999, attackerOwner: 1 });
    const [range, dealt] = [reach(), hit()];
    run(sim, 3 * SEC);
    expect(reach()).toBe(range + 1);
    expect(hit()).toBe(Math.floor(dealt / 1.3));
  });

  it('infantry digs in on a wall as well, but not in a transport, and climbing out is moving', () => {
    const sim = castle();
    const w = sim.world;
    const wall = placeBuilt(w, 'bastion_large_steel_wall', 0, 120, 120);
    const lifter = spawnUnit(w, 'skylifter', 0, 130 * 4096, 120 * 4096);
    const [guard, rider] = [0, 1].map((i) => spawnUnit(w, 'rifleman', 0, (122 + 6 * i) * 4096, 121 * 4096));
    run(sim, 3 * SEC);
    expect([guard, rider].map(dugIn)).toEqual([true, true]);
    order(sim, { t: 'enter', units: [guard.id], target: wall.id });
    order(sim, { t: 'enter', units: [rider.id], target: lifter.id });
    while (!guard.inside || !rider.inside) sim.step();
    expect(rider.inside).toBe(lifter.id);
    run(sim, 4 * SEC);
    expect([guard, rider].map(dugIn)).toEqual([true, false]);
    order(sim, { t: 'unload', unit: wall.id, x: wall.x, y: wall.y });
    order(sim, { t: 'unload', unit: lifter.id, x: lifter.x, y: lifter.y });
    run(sim, 3);
    expect([guard.inside, rider.inside]).toEqual([0, 0]);
    expect([guard, rider].map(dugIn)).toEqual([false, false]);
  });
});

describe('Bastion Walls', () => {
  /** Does this player's side see the tile right now? */
  const seen = (sim: Sim, pid: number, tx: number, ty: number) => tileVisible(sim.world, player(sim, pid).team, ty * sim.world.map.width + tx);
  /** What a unit of `pid` at (120,120) sees of the tiles from x = 122 to 126 on its own row. */
  const row = (sim: Sim, pid: number) => {
    see(sim.world);
    return [122, 123, 124, 125, 126].map((tx) => (seen(sim, pid, tx, 120) ? 'x' : '.')).join('');
  };
  const at = (sim: Sim, def: string, pid: number, tx = 120, ty = 120) => {
    const u = spawnUnit(sim.world, def, pid, 0, 0);
    placeUnit(u, tx, ty);
    return u;
  };
  /** A straight wall across that row, from y = 110 to 130. */
  const line = (sim: Sim, def: string, pid: number, tx = 124) => Array.from({ length: 21 }, (_, i) => placeBuilt(sim.world, def, pid, tx, 110 + i));

  it("hide what is behind them from enemies on the ground, not from their own side; everyone else's walls hide nothing", () => {
    const sim = castle();
    at(sim, 'rifleman', 1);
    expect(row(sim, 1)).toBe('xxxxx');
    line(sim, 'copper_wall', 0);
    expect(row(sim, 1)).toBe('xxxxx');
    const behind = castle();
    at(behind, 'rifleman', 1);
    line(behind, 'bastion_copper_wall', 0);
    // The wall itself is seen.
    expect(row(behind, 1)).toBe('xxx..');
    const inside = castle();
    at(inside, 'rifleman', 0);
    line(inside, 'bastion_copper_wall', 0);
    expect(row(inside, 0)).toBe('xxxxx');
  });

  it('whatever flies looks over them', () => {
    const sim = castle();
    line(sim, 'bastion_steel_wall', 0);
    at(sim, 'strike_jet', 1);
    expect(row(sim, 1)).toBe('xxxxx');
  });

  it('allies see past them, others on neither side do not', () => {
    const sim = castle([BULWARK, PLAIN, PLAIN]);
    sim.world.players[1].team = 0;
    line(sim, 'bastion_copper_wall', 0);
    at(sim, 'rifleman', 1);
    at(sim, 'rifleman', 2);
    expect([row(sim, 1), row(sim, 2)]).toEqual(['xxxxx', 'xxx..']);
  });

  it('hide only while they stand: not as a plan, not half built, not when they are gone', () => {
    const sim = castle();
    const w = sim.world;
    at(sim, 'rifleman', 1);
    const walls = line(sim, 'bastion_copper_wall', 0);
    expect(row(sim, 1)).toBe('xxx..');
    for (const state of ['plan', 'building'] as const) {
      for (const s of walls) s.state = state;
      expect(row(sim, 1), state).toBe('xxxxx');
      for (const s of walls) s.state = 'active';
      expect(row(sim, 1), state).toBe('xxx..');
    }
    for (const s of walls) removeStructure(w, s);
    expect(row(sim, 1)).toBe('xxxxx');
  });

  it('change sides with their owner, and hide from everybody once they are nobody\'s', () => {
    const sim = castle();
    at(sim, 'rifleman', 0);
    at(sim, 'rifleman', 1);
    const walls = line(sim, 'bastion_copper_wall', 0);
    expect([row(sim, 0), row(sim, 1)]).toEqual(['xxxxx', 'xxx..']);
    for (const s of walls) s.owner = 1;
    expect([row(sim, 0), row(sim, 1)]).toEqual(['xxx..', 'xxxxx']);
    for (const s of walls) s.owner = -1;
    expect([row(sim, 0), row(sim, 1)]).toEqual(['xxx..', 'xxx..']);
  });

  it('a new one on the spot of an old one hides as well', () => {
    const sim = castle();
    const w = sim.world;
    at(sim, 'rifleman', 1);
    const walls = line(sim, 'bastion_copper_wall', 0);
    see(w);
    for (const s of walls) removeStructure(w, s);
    line(sim, 'bastion_steel_wall', 0);
    expect(row(sim, 1)).toBe('xxx..');
  });

  it('Gatehouses and Keep Towers hide what is behind them too, Gates, Tank Traps and Keeps do not', () => {
    // From 3 tiles away, what lies right behind the middle of it.
    const hides = (def: string) => {
      const sim = castle();
      const s = placeBuilt(sim.world, def, 0, 119, 124);
      at(sim, 'rifleman', 1, 120, 121);
      see(sim.world);
      return !seen(sim, 1, 120, 124 + s.h);
    };
    expect(['gatehouse', 'keep_tower'].map(hides)).toEqual([true, true]);
    expect(['gate', 'tank_trap', 'keep', 'core_tower'].map(hides)).toEqual([false, false, false, false]);
  });
});

describe('Buildings of its own', () => {
  it('Bastion Walls instead of every wall, a Keep Tower instead of the Core Tower, and two that nobody else has', () => {
    const mine = structuresFor(BULWARK);
    const roles = (list: string[]) => list.map(structureRole);
    for (const def of [...WALLS, 'core_tower']) {
      expect(mine, def).not.toContain(def);
      expect(roles(mine), def).toContain(def);
    }
    expect(mine).toEqual(expect.arrayContaining(['tank_trap', 'gate', 'gatehouse', 'keep', 'keep_tower']));
    // Nothing else is missing, and nothing is there twice.
    expect(roles(mine).filter((id) => !['gatehouse', 'keep'].includes(id)).sort()).toEqual(roles(structuresFor(PLAIN)).sort());
    expect(structuresFor(PLAIN)).not.toContain('keep');
  });

  it('are as strong as the plan says: Keep Tower 8,000 HP, Gatehouse 2,400 and half as much again', () => {
    const w = castle().world;
    expect(structureMaxHp(w, 'keep_tower', 0)).toBe(8000);
    expect(structureMaxHp(w, 'keep_tower', 0)).toBe(2 * structureMaxHp(w, 'core_tower', 1));
    expect(structureMaxHp(w, 'gatehouse', 0)).toBe(2400 * 1.5);
    const [gatehouse, keep, tower] = ['gatehouse', 'keep', 'keep_tower'].map(structureDef);
    expect([gatehouse.size, gatehouse.cost, gatehouse.gate]).toEqual([[3, 1], { materials: { steel: 30 } }, true]);
    expect([keep.size, keep.cost]).toEqual([[3, 3], { cash: 1200, materials: { steel: 80 } }]);
    expect([tower.size, tower.cost, tower.buildArea]).toEqual([structureDef('core_tower').size, structureDef('core_tower').cost, structureDef('core_tower').buildArea]);
  });

  it('walls are the common ones in everything but what they hide and who can stand on them', () => {
    const w = castle().world;
    for (const common of WALLS) {
      const def = structuresFor(BULWARK).find((id) => structureRole(id) === common)!;
      const [mine, theirs] = [structureDef(def), structureDef(common)];
      expect([mine.name, mine.size, mine.cost, mine.tier, mine.hotkey, mine.tab, mine.armor, mine.buildTimeSec], def).toEqual([theirs.name, theirs.size, theirs.cost, theirs.tier, theirs.hotkey, theirs.tab, theirs.armor, theirs.buildTimeSec]);
      expect(structureMaxHp(w, def, 0), def).toBe(theirs.hp * 1.5);
      expect(mine.flags, def).toEqual(expect.arrayContaining(theirs.flags!));
      expect(mine.garrison, def).toBe(mine.size[0] > 1 ? 2 : undefined);
    }
  });
});
