// Infantry in buildings (§11.9): on walls, in towers and Keeps they look out, fire out and are hard to hit. The buildings
// are Bulwark's (§15.6), the rules are the same for everybody.
import { describe, expect, it } from 'vitest';
import { MOVEMENT } from '../../data/constants';
import type { FactionId } from '../../data/types';
import { dist, SUB_PER_TILE } from '../../math/fixed';
import { damageArea, damageEntity } from '../damage';
import type { Sim } from '../sim';
import { canBoard, canCaptureStructure } from '../systems/behavior';
import { placeBuilt } from '../systems/construction';
import type { Structure, Unit } from '../types';
import { defineTrait } from '../traits';
import { addRevealer, teamCanSee, tileVisible } from '../visibility';
import { addStructure, spawnUnit } from '../world';
import { PLAIN, benchCommander, madeUp, placeUnit, player, run, see, testSim, weaponsFree } from './helpers';

const SEC = 20;
const X = 120;
const Y = 120;

/** Players without traits, weapons free, no ships about: a wall, tower or Keep at (120,120) with these men inside. */
function post(def: string, men: string[], o: { factions?: FactionId[]; owner?: number } = {}): { sim: Sim; s: Structure; men: Unit[] } {
  const sim = testSim({ factions: o.factions ?? [PLAIN, PLAIN] });
  const w = sim.world;
  weaponsFree(w);
  for (const p of w.players) benchCommander(w, p.id);
  const s = placeBuilt(w, def, 0, X, Y);
  const inside = men.map((d) => spawnUnit(w, d, 0, (X - 1) * SUB_PER_TILE, Y * SUB_PER_TILE));
  sim.command(0, { t: 'enter', units: inside.map((u) => u.id), target: s.id });
  for (let i = 0; i < 5 * SEC && inside.some((u) => !u.inside); i++) sim.step();
  expect(inside.map((u) => u.inside)).toEqual(inside.map(() => s.id));
  s.owner = o.owner ?? 0;
  for (const u of inside) u.stance = 'hold_fire';
  return { sim, s, men: inside };
}

const at = (sim: Sim, def: string, pid: number, tx: number, ty: number): Unit => {
  const u = spawnUnit(sim.world, def, pid, 0, 0);
  placeUnit(u, tx, ty);
  return u;
};
/** A hit by something of player 1's. */
const by = { attackerId: 999_999, attackerOwner: 1 };

describe('men in a building look out of it', () => {
  const seen = (sim: Sim, tx: number, ty: number, pid = 0) => {
    see(sim.world);
    return tileVisible(sim.world, player(sim, pid).team, ty * sim.world.map.width + tx);
  };

  it('with their own eyes, from where it stands', () => {
    // A wall sees 6 tiles far by itself, an Engineer's 8 are more.
    const empty = post('bastion_large_steel_wall', []);
    const manned = post('bastion_large_steel_wall', ['engineer']);
    expect([seen(empty.sim, X + 1 + 6, Y + 1), seen(empty.sim, X + 1 + 8, Y + 1)]).toEqual([true, false]);
    expect([seen(manned.sim, X + 1 + 8, Y + 1), seen(manned.sim, X + 1 + 9, Y + 1)]).toEqual([true, false]);
  });

  it('from one that is nobody\'s too, and past it', () => {
    const { sim } = post('bastion_large_steel_wall', ['engineer'], { owner: -1 });
    expect([seen(sim, X + 1 + 8, Y + 1), seen(sim, X + 1 - 8, Y + 1), seen(sim, X + 1, Y + 1 - 8)]).toEqual([true, true, true]);
  });

  it('not out of a transport', () => {
    const sim = testSim();
    const w = sim.world;
    const lifter = at(sim, 'skylifter', 0, X, Y);
    const sees = () => {
      see(w);
      return w.vision[0].visCount.reduce((n, v) => n + v, 0);
    };
    const alone = sees();
    const u = at(sim, 'engineer', 0, X + 1, Y);
    expect(sees()).toBeGreaterThan(alone);
    sim.command(0, { t: 'enter', units: [u.id], target: lifter.id });
    for (let i = 0; i < 5 * SEC && !u.inside; i++) sim.step();
    expect(u.inside).toBe(lifter.id);
    expect(sees()).toBe(alone);
  });
});

describe('a group sent into a building', () => {
  const WALL = 'bastion_large_steel_wall';
  /** Large Walls at these x (room for two each), and units 8 tiles below them in a row. */
  function line(xs: number[], units: string[], owners: number[] = []) {
    const sim = testSim();
    const w = sim.world;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    const walls = xs.map((x, i) => addStructure(w, WALL, owners[i] ?? 0, x, Y, 0, 'active'));
    const men = units.map((d, i) => at(sim, d, 0, X + i, Y + 10));
    const enter = (s: Structure, ...us: Unit[]) => sim.command(0, { t: 'enter', units: us.map((u) => u.id), target: s.id });
    return { sim, w, walls, men, enter, inside: () => walls.map((s) => s.garrison.length) };
  }
  const riflemen = (n: number) => new Array<string>(n).fill('rifleman');

  it('fills the ones beside it as well, the nearest first', () => {
    const { sim, walls, men, enter, inside } = line([120, 122, 124, 126, 128], riflemen(7));
    enter(walls[2], ...men);
    run(sim, 20 * SEC);
    expect(inside()).toEqual([1, 2, 2, 2, 0]);
  });

  it('leaves room for those who are on their way there', () => {
    const { sim, walls, men, enter, inside } = line([120, 124], riflemen(4));
    enter(walls[0], men[0], men[1]);
    run(sim, SEC);
    enter(walls[0], men[2], men[3]);
    run(sim, 20 * SEC);
    expect(inside()).toEqual([2, 2]);
    expect(walls[0].garrison).toEqual(expect.arrayContaining([men[0].id, men[1].id]));
  });

  it('comes along where there is no room, vehicles too', () => {
    // The wall beside it is an enemy's, the next of their own is too far away.
    const { sim, walls, men, enter, inside } = line([120, 123, 140], [...riflemen(4), 'battle_tank'], [0, 1, 0]);
    for (const u of men) u.stance = 'hold_fire';
    enter(walls[0], ...men);
    run(sim, 20 * SEC);
    expect(inside()).toEqual([2, 0, 0]);
    const rest = men.filter((u) => !u.inside);
    expect(rest.length).toBe(3);
    for (const u of rest) expect(dist(u.x, u.y, walls[0].x, walls[0].y)).toBeLessThan(4 * SUB_PER_TILE);
  });

  it('stays where it is when the building is on another side', () => {
    const { sim, walls, men, enter } = line([120, 124], riflemen(2), [1, -1]);
    enter(walls[0], ...men);
    sim.step();
    expect(men.map((u) => u.order)).toEqual([null, null]);
  });

  it('only counts on what it can see: whether somebody is in a ruin out of sight stays a secret', () => {
    const { sim, w, walls, men, enter, inside } = line([120, 129], riflemen(3), [0, -1]);
    const [post, ruin] = walls;
    const seesRuin = () => teamCanSee(w, player(sim).team, ruin);
    for (const u of men) placeUnit(u, 100 + men.indexOf(u), Y);
    see(w);
    expect(seesRuin()).toBe(false);
    enter(post, ...men);
    run(sim, 1);
    expect(men.map((u) => u.order?.k)).toEqual(['move', 'enter', 'enter']);
    run(sim, 25 * SEC);
    expect(inside()).toEqual([2, 0]);
    // From the wall they see it.
    expect(seesRuin()).toBe(true);
    enter(post, men[0]);
    run(sim, 10 * SEC);
    expect(inside()).toEqual([2, 1]);
  });
});

describe('a hit on the building', () => {
  it('hurts one of those inside, half as much as out in the open; fire twice that', () => {
    const { sim, s, men } = post('keep', ['rifleman', 'rifleman']);
    const [w, first, second] = [sim.world, men[0], men[1]];
    first.hp = first.maxHp = 1000;
    const wall = s.hp;
    expect(damageEntity(w, s, 40, { type: 'bullet', ...by })).toBe(10);
    expect(wall - s.hp).toBe(10);
    expect(first.hp).toBe(1000 - 20);
    damageEntity(w, s, 100, { type: 'explosive', ...by });
    expect(first.hp).toBe(1000 - 20 - 20);
    damageEntity(w, s, 10, { type: 'fire', ...by });
    expect(first.hp).toBe(1000 - 20 - 20 - 14);
    // A shell that bursts there is one hit like any other.
    damageArea(w, s.x, s.y, 2 * SUB_PER_TILE, 100, { type: 'explosive', ...by });
    expect(first.hp).toBe(1000 - 20 - 20 - 14 - 20);
    expect(second.hp).toBe(second.maxHp);
  });

  it('finds no shield in its way: behind walls everybody is hit alike', () => {
    const { sim, s, men } = post('keep', ['shieldwall']);
    men[0].hp = 1000;
    men[0].facing = 0;
    for (const x of [-9, 9]) damageEntity(sim.world, s, 40, { type: 'bullet', ...by, from: { x: s.x + x * SUB_PER_TILE, y: s.y } });
    expect(men[0].hp).toBe(1000 - 2 * 20);
  });

  it('takes them one after the other; whoever falls is a kill like any other and leaves room', () => {
    const { sim, s, men } = post('keep_tower', ['rifleman', 'rifleman']);
    const w = sim.world;
    const foe = player(sim, 1);
    const [kills, earned] = [foe.stats.kills, foe.stats.cashEarned];
    // 100 HP, and 60 a shot.
    for (let i = 0; i < 2; i++) damageEntity(w, s, 120, { type: 'bullet', ...by });
    sim.step();
    expect(w.units.has(men[0].id)).toBe(false);
    expect(s.garrison).toEqual([men[1].id]);
    expect(men[1].hp).toBe(100);
    expect(foe.stats.kills - kills).toBe(1);
    expect(foe.stats.cashEarned - earned).toBeGreaterThan(20_000);
  });

  it('that comes from their own side does them no harm, and neither does what ignores armor', () => {
    const { sim, s, men } = post('keep', ['rifleman'], { owner: -1 });
    const w = sim.world;
    damageArea(w, s.x, s.y, 2 * SUB_PER_TILE, 100, { type: 'explosive', attackerId: 999_999, attackerOwner: 0 });
    damageEntity(w, s, 50, { type: 'fire', trueDamage: true, ...by });
    expect(s.hp).toBe(s.maxHp - 80 - 50);
    expect(men[0].hp).toBe(100);
  });

  it('does them no harm during the Grace Period, even in a ruin that is nobody\'s', () => {
    const { sim, s, men } = post('keep', ['rifleman'], { owner: -1 });
    sim.world.phase = 'grace';
    sim.world.graceEndTick = sim.world.tick + 1000;
    damageEntity(sim.world, s, 40, { type: 'bullet', ...by });
    expect(men[0].hp).toBe(100);
  });
});

describe('a manned building', () => {
  /** What a tank of player 1's 4 tiles to the right picks as its target by itself. */
  const picks = (sim: Sim) => {
    const tank = at(sim, 'battle_tank', 1, X + 5, Y + 1);
    run(sim, 10);
    return tank.targetId;
  };

  it('is shot at like a turret, walls as well; an empty wall is left alone', () => {
    const manned = post('bastion_large_steel_wall', ['rifleman']);
    expect(picks(manned.sim)).toBe(manned.s.id);
    const empty = post('bastion_large_steel_wall', []);
    expect(picks(empty.sim)).toBe(0);
    // Before anything else that doesn't shoot, even when that is closer.
    const both = post('keep_tower', ['rifleman']);
    placeBuilt(both.sim.world, 'depot', 0, X + 6, Y);
    expect(picks(both.sim)).toBe(both.s.id);
    const none = post('keep_tower', []);
    const depot = placeBuilt(none.sim.world, 'depot', 0, X + 6, Y);
    expect(picks(none.sim)).toBe(depot.id);
  });

  it('that is nobody\'s is on the side of whoever is in it', () => {
    const theirs = post('bastion_large_steel_wall', ['rifleman'], { owner: -1 });
    expect(picks(theirs.sim)).toBe(theirs.s.id);
    const empty = post('bastion_large_steel_wall', [], { owner: -1 });
    expect(picks(empty.sim)).toBe(0);
    // Their own friends leave it alone, and so does everybody while the Grace Period lasts.
    const ours = post('keep', ['rifleman'], { owner: -1 });
    const mate = at(ours.sim, 'battle_tank', 0, X + 5, Y + 1);
    run(ours.sim, 10);
    expect(mate.targetId).toBe(0);
    const early = post('keep', ['rifleman'], { owner: -1 });
    early.sim.world.phase = 'grace';
    early.sim.world.graceEndTick = early.sim.world.tick + 1000;
    expect(picks(early.sim)).toBe(0);
  });

  it('takes in nobody from another side, whoever it belongs to', () => {
    for (const owner of [0, -1]) {
      const { sim, s, men } = post('keep', ['rifleman'], { owner });
      const [mate, foe] = [at(sim, 'engineer', 0, X - 1, Y), at(sim, 'engineer', 1, X - 1, Y)];
      expect([canBoard(sim.world, mate, s), canBoard(sim.world, foe, s)]).toEqual([true, false]);
      sim.command(0, { t: 'unload', unit: s.id, x: s.x, y: s.y });
      sim.step();
      expect(men[0].inside).toBe(0);
      expect(canBoard(sim.world, foe, s)).toBe(owner < 0);
    }
  });

  it("that is nobody's can only be taken from whoever is in it like an enemy's", () => {
    const { sim, s } = post('keep', ['rifleman'], { owner: -1 });
    const w = sim.world;
    expect([canCaptureStructure(w, 0, s), canCaptureStructure(w, 1, s)]).toEqual([true, false]);
    s.hp = Math.floor(s.maxHp * 0.4);
    expect(canCaptureStructure(w, 1, s)).toBe(true);
    w.phase = 'grace';
    w.graceEndTick = w.tick + 1000;
    expect([canCaptureStructure(w, 0, s), canCaptureStructure(w, 1, s)]).toEqual([true, false]);
  });

  it('lets everybody out when it is sold, each to a place of its own', () => {
    const { sim, s, men } = post('keep', new Array<string>(10).fill('rifleman'));
    sim.command(0, { t: 'sell', ids: [s.id] });
    run(sim, 4 * SEC);
    expect(sim.world.structures.has(s.id)).toBe(false);
    expect(men.map((u) => [u.inside, u.hp])).toEqual(men.map(() => [0, 100]));
    const side = 1.5 * MOVEMENT.radiusTiles.infantry * SUB_PER_TILE;
    for (const a of men) for (const b of men) if (a !== b) expect(dist(a.x, a.y, b.x, b.y)).toBeGreaterThan(side);
  });

  it('gets the answer when somebody shoots out of it', () => {
    // From 10 tiles away. A tank on guard doesn't look for enemies that far away by itself.
    defineTrait('t_far', { stats: { range: (_w, _p, _q, _kind, _def, tiles) => tiles + 5 } });
    const far = madeUp('t_snipers', { traits: [{ id: 't_far', name: 'Far', desc: '', params: {} }] });
    const { sim, s, men } = post('bastion_large_steel_wall', ['rocket_trooper'], { factions: [far, PLAIN] });
    const w = sim.world;
    s.hp = s.maxHp = 50_000;
    const tank = at(sim, 'battle_tank', 1, X + 2 + 10, Y + 1);
    addRevealer(w, player(sim, 0).team, tank.x, tank.y, 3, 60 * SEC, false);
    addRevealer(w, player(sim, 1).team, s.x, s.y, 3, 60 * SEC, false);
    const from = tank.x;
    run(sim, 3 * SEC);
    expect([tank.hp, tank.x]).toEqual([tank.maxHp, from]);
    men[0].stance = 'guard';
    run(sim, 10 * SEC);
    expect(tank.hp).toBeLessThan(tank.maxHp);
    expect(from - tank.x).toBeGreaterThan(2 * SUB_PER_TILE);
    expect(s.hp).toBeLessThan(s.maxHp);
  });
});
