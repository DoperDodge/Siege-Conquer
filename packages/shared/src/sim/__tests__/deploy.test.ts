// Units that set themselves up where they stand (§11.6 Deploy): BULWARK's Rampart Walker, which makes a wall of itself, and
// its Bastion Colossus, a fortress with four guns (§15.6).
import { describe, expect, it } from 'vitest';
import { TICK_RATE } from '../../math/fixed';
import { weaponById } from '../../data/registry';
import { T } from '../../data/terrain';
import { breachOf } from '../breach';
import { armorOf, damageEntity } from '../damage';
import { isSetUp } from '../deploy';
import { isMoving } from '../nav';
import { ramparts } from '../ramparts';
import type { Sim } from '../sim';
import { applyStatus } from '../status';
import { placeBuilt, progressStructure } from '../systems/construction';
import type { Unit, World } from '../types';
import { teamSeesUnit } from '../vision/query';
import { visionState } from '../vision/state';
import { tileVisible } from '../visibility';
import { addStructure, removeUnit } from '../world';
import { collect, rich, run, see } from './helpers';
import { FX, FY, TILE, at, dummy, openField as field, shot, unit, until } from './plunder_helpers';

const SEC = TICK_RATE;

const send = (sim: Sim, t: 'deploy' | 'ability', ...us: Unit[]) => {
  const units = us.map((u) => u.id);
  sim.command(us[0].owner, t === 'deploy' ? { t, units } : { t, units, ability: 'deploy' });
  sim.step();
};
/** Steps until it is set up (or not any more): how many that takes. */
const steps = (sim: Sim, u: Unit, up: boolean) => until(sim, () => isSetUp(u) === up && u.deployed === up, 10 * SEC);
/** Player 0's unit, set up in the middle of the field (or this far from it), looking this way. */
function setUp(sim: Sim, def: string, facing = 0, dx = 0.5, dy = 0.5): Unit {
  const u = unit(sim.world, def, 0, dx, dy);
  u.facing = facing;
  send(sim, 'deploy', u);
  expect(steps(sim, u, true)).toBeGreaterThan(0);
  sim.step();
  return u;
}

describe('Deploying', () => {
  const walk = (sim: Sim, u: Unit) => sim.command(0, { t: 'move', units: [u.id], x: u.x + 4 * TILE, y: u.y });

  it('takes its time both ways, and it stays where it is until it is packed up', () => {
    for (const [def, setup, pack] of [['rampart_walker', 1, 2], ['bastion_colossus', 2.5, 5]] as const) {
      const { sim, w } = field();
      const u = unit(w, def, 0, 0.5, 0.5);
      walk(sim, u);
      run(sim, 5);
      expect(isMoving(u), def).toBe(true);
      send(sim, 'deploy', u);
      expect([isSetUp(u), isMoving(u), u.order], def).toEqual([false, false, null]);
      expect(steps(sim, u, true), def).toBe(setup * SEC);
      const [x, y] = [u.x, u.y];
      // Set up it doesn't take a step, whoever orders it to.
      walk(sim, u);
      run(sim, SEC);
      expect([u.x, u.y, u.order], def).toEqual([x, y, null]);
      send(sim, 'deploy', u);
      expect(isSetUp(u), def).toBe(false);
      // Whoever is packing up can be told already where to go.
      walk(sim, u);
      expect(steps(sim, u, false), def).toBe(pack * SEC);
      expect(u.x - x, def).toBeLessThan(TILE / 10); // (it leaves in the same tick)
      run(sim, SEC);
      expect(u.x - x, def).toBeGreaterThan(TILE / 2);
    }
  });

  it('turns round half way: what is done has to be undone, no more', () => {
    const { sim, w } = field();
    const u = unit(w, 'rampart_walker', 0, 0.5, 0.5);
    send(sim, 'deploy', u);
    run(sim, SEC / 2);
    send(sim, 'deploy', u);
    expect(steps(sim, u, false)).toBe(SEC + 2); // (half a second and a tick of the one, twice that of the other)
    send(sim, 'deploy', u);
    expect(steps(sim, u, true)).toBe(SEC);
    send(sim, 'deploy', u);
    run(sim, SEC / 2);
    send(sim, 'deploy', u);
    expect(steps(sim, u, true)).toBe(SEC / 4 + 1);
  });

  it('is heard when it begins, and once it stands', () => {
    const { sim, w } = field();
    const u = unit(w, 'rampart_walker', 0, 0.2, 0.7);
    const heard = (n: number) => {
      sim.command(0, { t: 'deploy', units: [u.id] });
      const out: unknown[][] = [];
      for (let i = 1; i <= n; i++) for (const e of sim.step()) if (e.t === 'fx') out.push([i, e.id, e.x, e.y, e.owner]);
      return out;
    };
    const [x, y] = [u.x, u.y];
    // On the middle of its tile by then.
    const [mx, my] = [x + 0.3 * TILE, y - 0.2 * TILE].map(Math.round);
    expect(heard(2 * SEC)).toEqual([[1, 'deploy', x, y, 0], [SEC + 1, 'set_up', mx, my, 0]]);
    // Nothing once it's a vehicle again, nor when it never came to stand.
    expect(heard(3 * SEC)).toEqual([[1, 'undeploy', mx, my, 0]]);
    expect(heard(SEC / 2)).toEqual([[1, 'deploy', mx, my, 0]]);
    expect(heard(3 * SEC)).toEqual([[1, 'undeploy', mx, my, 0]]);
  });

  it('is one order for the whole group: up, unless all of them are', () => {
    const { sim, w } = field();
    const us = [0, 4, 8].map((y) => unit(w, 'rampart_walker', 0, 0.5, y + 0.5));
    const gun = unit(w, 'shieldwall', 0, 4);
    const up = () => us.map(isSetUp);
    send(sim, 'ability', us[0]);
    run(sim, SEC);
    expect(up()).toEqual([true, false, false]);
    send(sim, 'ability', gun, ...us);
    run(sim, SEC);
    expect(up()).toEqual([true, true, true]);
    send(sim, 'deploy', gun, ...us);
    expect(up()).toEqual([false, false, false]);
    // Those who can't don't.
    run(sim, 3 * SEC);
    expect([...us, gun].map((u) => u.deployed)).toEqual([false, false, false, false]);
  });

  it('waits its turn when it is queued', () => {
    const { sim, w } = field();
    const u = unit(w, 'rampart_walker', 0, 0.5, 0.5);
    walk(sim, u);
    sim.command(0, { t: 'deploy', units: [u.id], queue: true });
    run(sim, SEC);
    expect([u.deployed, isMoving(u)]).toEqual([false, true]);
    expect(until(sim, () => isSetUp(u), 5 * SEC)).toBeGreaterThan(0);
    expect(at(u)[0]).toBeCloseTo(4.5, 0);
  });

  it('takes no orders to go anywhere, and shoots at what it is told to from where it is', () => {
    const { sim, w } = field();
    const u = setUp(sim, 'rampart_walker');
    const near = dummy(w, 'battle_tank', -5);
    const nearer = dummy(w, 'battle_tank', 4);
    const far = dummy(w, 'battle_tank', 12);
    const eye = dummy(w, 'gyro_observer', 8, 0, 0);
    const friend = dummy(w, 'battle_tank', 0, 10, 0);
    see(w);
    const units = [u.id];
    sim.command(0, { t: 'patrol', units, x: u.x + 5 * TILE, y: u.y });
    sim.command(0, { t: 'guard', units, target: friend.id });
    sim.step();
    expect(u.order).toBeNull();
    sim.command(0, { t: 'attack', units, target: near.id });
    run(sim, SEC);
    for (const t of [near, nearer]) t.hp = t.maxHp;
    run(sim, 2 * SEC);
    expect([near.hp < near.maxHp, nearer.hp < nearer.maxHp]).toEqual([true, false]);
    // What is out of reach it waits for as long as it is in sight.
    sim.command(0, { t: 'attack', units, target: far.id });
    run(sim, 2 * SEC);
    expect([far.hp, u.order?.k, isMoving(u)]).toEqual([far.maxHp, 'attack', false]);
    eye.y -= 60 * TILE;
    run(sim, SEC);
    expect([u.order, isMoving(u)]).toEqual([null, false]);
  });

  it('holds its fire if it has been told to', () => {
    for (const def of ['rampart_walker', 'bastion_colossus']) {
      const { sim, w } = field();
      const foe = dummy(w, 'battle_tank', 4);
      const u = unit(w, def, 0, 0.5, 0.5);
      u.stance = 'hold_fire';
      send(sim, 'deploy', u);
      run(sim, 5 * SEC);
      expect([isSetUp(u), foe.hp], def).toEqual([true, foe.maxHp]);
      u.stance = 'guard';
      run(sim, 2 * SEC);
      expect(foe.hp, def).toBeLessThan(foe.maxHp);
    }
  });

  it("isn't pushed aside, whoever wants to get past does", () => {
    for (const def of ['rampart_walker', 'bastion_colossus']) {
      const { sim, w } = field();
      const u = setUp(sim, def);
      const [x, y] = [u.x, u.y];
      const other = unit(w, 'battle_tank', 0, 0.8, 0.5);
      run(sim, SEC);
      expect([u.x, u.y], def).toEqual([x, y]);
      expect(at(other)[0], def).toBeGreaterThan(1.2);
    }
  });
});

describe('Rampart Walker', () => {
  /** The tiles it has closed, from the middle of the field. */
  const closed = (w: World) => ramparts(w).map((r) => r.tiles.map((t) => [(t % w.map.width) - FX, Math.floor(t / w.map.width) - FY]));
  /** A ridge from the north end of the map to the south, with one pass in the middle, three tiles wide. */
  const ridge = (w: World) => {
    for (let y = 0; y < w.map.height; y++) if (Math.abs(y - FY) > 1) w.map.terrain[y * w.map.width + FX] = T.Cliff;
    w.map.version++;
  };
  const go = (sim: Sim, u: Unit, dx: number, dy = 0.5) => sim.command(u.owner, { t: 'move', units: [u.id], x: (FX + dx) * TILE, y: (FY + dy) * TILE, force: true });

  it('lines up with the tiles and closes three of them across the way it looks', () => {
    for (const [facing, to, tiles] of [
      [100, 0, [[0, -1], [0, 0], [0, 1]]],
      [300, 256, [[-1, 0], [0, 0], [1, 0]]],
      [500, 512, [[0, -1], [0, 0], [0, 1]]],
      [900, 0, [[0, -1], [0, 0], [0, 1]]],
    ] as const) {
      const { sim, w } = field();
      const u = setUp(sim, 'rampart_walker', facing, 0.2, 0.8);
      expect([at(u), u.facing], String(facing)).toEqual([[0.5, 0.5], to]);
      expect(closed(w), String(facing)).toEqual([tiles]);
    }
  });

  it('settles into place bit by bit', () => {
    const { sim, w } = field();
    const u = unit(w, 'rampart_walker', 0, 0.1, 0.5);
    u.facing = 100;
    send(sim, 'deploy', u);
    run(sim, SEC / 2);
    expect(at(u)[0]).toBeCloseTo(0.3, 1);
    expect(u.facing).toBeGreaterThan(40);
    expect(u.facing).toBeLessThan(60);
  });

  it('is shorter at the edge of the map', () => {
    const { sim, w } = field();
    setUp(sim, 'rampart_walker', 256, 0.5 - FX);
    expect(closed(w)).toEqual([[[-FX, 0], [1 - FX, 0]]]);
  });

  it('keeps enemies out, not its own side, until it packs up', () => {
    const { sim, w } = field();
    ridge(w);
    const u = setUp(sim, 'rampart_walker');
    const foes = ['rifleman', 'battle_tank', 'broadside'].map((def, i) => unit(w, def, 1, 6.5, i));
    const friends = ['rifleman', 'battle_tank'].map((def, i) => unit(w, def, 0, 5.5, i));
    for (const v of [u, ...foes]) v.cooldowns.fill(1e6);
    for (const v of [...foes, ...friends]) go(sim, v, -6);
    run(sim, 12 * SEC);
    // (They crowd right in front of it.)
    expect(foes.map((v) => at(v)[0] >= 1 && at(v)[0] < 2)).toEqual([true, true, true]);
    expect(friends.map((v) => at(v)[0] < -3)).toEqual([true, true]);
    send(sim, 'deploy', u);
    expect(closed(w)).toEqual([]);
    for (const v of foes) go(sim, v, -6);
    run(sim, 15 * SEC);
    expect(foes.map((v) => at(v)[0] < -3)).toEqual([true, true, true]);
  });

  it('leaves a tile open while an enemy stands on it, and whatever is closed already', () => {
    const { sim, w } = field();
    const foe = dummy(w, 'rifleman', 0.5, 1.5);
    dummy(w, 'strike_jet', 0.5, 0.5); // (whoever flies is in nobody's way)
    placeBuilt(w, 'copper_wall', 0, FX, FY - 1);
    const u = setUp(sim, 'rampart_walker');
    expect(closed(w)).toEqual([[[0, 0]]]);
    foe.x += 3 * TILE;
    sim.step();
    expect(closed(w)).toEqual([[[0, 0], [0, 1]]]);
    // It stays closed then: nobody gets onto it again.
    foe.x -= 3 * TILE;
    sim.step();
    expect(closed(w)).toEqual([[[0, 0], [0, 1]]]);
    // Somebody of its own side builds there.
    placeBuilt(w, 'copper_wall', 0, FX, FY + 1);
    sim.step();
    expect(closed(w)).toEqual([[[0, 0]]]);
    damageEntity(w, u, 99_999, { type: 'explosive', trueDamage: true, attackerOwner: 1 });
    sim.step();
    expect([w.units.has(u.id), closed(w)]).toEqual([false, []]);
  });

  it('hides what is behind it from enemies on the ground', () => {
    const { sim, w } = field();
    const u = unit(w, 'rampart_walker', 0, 0.5, 0.5);
    u.facing = 0;
    dummy(w, 'rifleman', -3.5, 0.5);
    /** Which of the tiles east of it does this side see? */
    const row = (pid: number) => {
      see(w);
      return [-1, 0, 1, 2].map((dx) => (tileVisible(w, w.players[pid].team, FY * w.map.width + FX + dx) ? 'x' : '.')).join('');
    };
    expect(row(1)).toBe('xxxx');
    send(sim, 'deploy', u);
    run(sim, SEC / 2);
    expect(row(1)).toBe('xxxx');
    run(sim, SEC);
    expect([row(0), row(1)]).toEqual(['xxxx', 'xx..']);
    // (It is painted once, not again and again.)
    const painted = visionState(w)!.bastions.get(u.id);
    run(sim, 4);
    expect(painted).toBeDefined();
    expect(visionState(w)!.bastions.get(u.id)).toBe(painted);
    const jet = dummy(w, 'strike_jet', -3.5, 0.5);
    expect(row(1)).toBe('xxxx');
    jet.y -= 60 * TILE;
    expect(row(1)).toBe('xx..');
    send(sim, 'deploy', u);
    expect(row(1)).toBe('xxxx');
  });

  it('goes over to whoever takes the unit over', () => {
    const { sim, w } = field();
    const u = setUp(sim, 'rampart_walker');
    for (const pid of [0, 1]) dummy(w, 'rifleman', -3.5, 0.5, pid);
    const behind = () => {
      see(w);
      return [0, 1].map((pid) => tileVisible(w, w.players[pid].team, FY * w.map.width + FX + 2));
    };
    expect([ramparts(w)[0].owner, ...behind()]).toEqual([0, true, false]);
    u.owner = 1;
    run(sim, 3);
    expect([ramparts(w)[0].owner, ...behind()]).toEqual([1, false, true]);
  });

  it.each([-4.5, 5.5])('can be seen from its ends as well, where the nearest tile hides the rest (%d)', (y) => {
    const { sim, w } = field();
    const u = setUp(sim, 'rampart_walker');
    dummy(w, 'rifleman', 0.5, y);
    see(w);
    const seen = [-1, 0, 1].map((dy) => tileVisible(w, w.players[1].team, (FY + dy) * w.map.width + FX));
    expect(seen).toEqual(y < 0 ? [true, false, false] : [false, false, true]);
    expect(teamSeesUnit(w, w.players[1].team, u)).toBe(true);
  });

  it('is as hard as a wall for as long, and goes on shooting without turning', () => {
    const { sim, w } = field();
    const u = dummy(w, 'rampart_walker', 0.5, 0.5, 0);
    u.facing = 0;
    const foe = unit(w, 'rocket_trooper', 1, 0.5, -3.5);
    const soft = shot(sim, foe, u);
    delete u.fx.scripted;
    u.cooldowns.fill(1e6);
    send(sim, 'deploy', u);
    run(sim, 2 * SEC);
    expect([armorOf(u), shot(sim, foe, u)]).toEqual(['wall', Math.floor(soft / 2)]);
    const target = dummy(w, 'battle_tank', 0.5, 5);
    removeUnit(w, foe);
    u.cooldowns.fill(0);
    run(sim, 3 * SEC);
    expect(target.hp).toBeLessThan(target.maxHp);
    expect([u.facing, u.turretFacing]).toEqual([0, 256]);
    send(sim, 'deploy', u);
    expect(armorOf(u)).toBe('heavy');
  });

  /** The pass closed, and three tanks of player 1's sent at a Refinery this many tiles behind it, which `eye` watches. */
  const siege = (behind: number) => {
    const { sim, w } = field();
    ridge(w);
    const prize = placeBuilt(w, 'refinery', 0, FX - behind - 2, FY - 1);
    const eye = dummy(w, 'strike_jet', -behind, 0);
    const u = setUp(sim, 'rampart_walker');
    u.cooldowns.fill(1e6);
    see(w);
    const tanks = [-1, 0, 1].map((dy) => unit(w, 'battle_tank', 1, 12, dy));
    sim.command(1, { t: 'attack', units: tanks.map((v) => v.id), target: prize.id });
    return { sim, w, prize, eye, u, tanks };
  };

  it('is what enemies have to break who want to get past', () => {
    const { sim, w, prize, u } = siege(12);
    expect(until(sim, () => !w.units.has(u.id), 40 * SEC)).toBeGreaterThan(0);
    expect(prize.hp).toBe(prize.maxHp);
    expect(until(sim, () => prize.hp < prize.maxHp, 30 * SEC)).toBeGreaterThan(0);
  });

  it('is left alone as soon as it makes way', () => {
    const { sim, prize, u, tanks } = siege(12);
    expect(until(sim, () => tanks.every((v) => breachOf(v)?.at === u.id) && u.hp < u.maxHp, 40 * SEC)).toBeGreaterThan(0);
    send(sim, 'deploy', u);
    run(sim, 2);
    expect(tanks.map((v) => breachOf(v)?.at ?? 0)).toEqual([0, 0, 0]);
    expect(until(sim, () => prize.hp < prize.maxHp, 30 * SEC)).toBeGreaterThan(0);
    expect(u.hp).toBeGreaterThan(0);
  });

  it('is shot over at what somebody watches behind it, and has to go where nobody does', () => {
    const seen = siege(3);
    expect(until(seen.sim, () => seen.prize.hp < seen.prize.maxHp, 20 * SEC)).toBeGreaterThan(0);
    expect(seen.u.hp).toBe(seen.u.maxHp);
    const unseen = siege(3);
    unseen.sim.step();
    unseen.eye.y -= 60 * TILE;
    expect(until(unseen.sim, () => unseen.prize.hp < unseen.prize.maxHp, 60 * SEC)).toBeGreaterThan(0);
    expect(unseen.w.units.has(unseen.u.id)).toBe(false);
  });

  it('is in the way of whoever wants to build there', () => {
    const { sim, w } = field();
    const u = setUp(sim, 'rampart_walker');
    /** Does work on a mine there get going (those can be laid anywhere)? */
    const begins = (pid: number, dy: number) => {
      rich(w, pid);
      const s = addStructure(w, 'landmine', pid, FX, FY + dy, 0, 'plan');
      return progressStructure(w, s, 100);
    };
    // Its own side can lay one beside it, not where it stands; the others neither.
    expect([begins(0, 1), begins(0, 0), begins(1, 0), begins(1, -1)]).toEqual([true, false, false, false]);
    expect(at(u)).toEqual([0.5, 0.5]);
    send(sim, 'deploy', u);
    expect(begins(1, -1)).toBe(true);
    // A mine lies in the ground: the wall closes the tile all the same.
    send(sim, 'deploy', u);
    run(sim, 3 * SEC);
    expect(closed(w)).toEqual([[[0, -1], [0, 0], [0, 1]]]);
  });
});

describe('Bastion Colossus', () => {
  it('takes half the damage once it is set up', () => {
    const { sim, w } = field();
    const u = dummy(w, 'bastion_colossus', 0.5, 0.5, 0);
    const foe = dummy(w, 'battle_tank', 5);
    const full = shot(sim, foe, u);
    delete u.fx.scripted;
    send(sim, 'deploy', u);
    expect(shot(sim, foe, u)).toBe(full); // (not while it unfolds)
    run(sim, 2 * SEC);
    expect(shot(sim, foe, u)).toBe(Math.floor(full / 2));
    // Dug in as well (§15.6 Entrench) it adds up: 100% and 30%.
    applyStatus(w, u, 'entrenched', 1, 40);
    expect(shot(sim, foe, u)).toBe(Math.floor(full / 2.3));
    send(sim, 'deploy', u);
    run(sim, 40);
    expect(shot(sim, foe, u)).toBe(full);
  });

  it('has four more guns then, each with a target of its own', () => {
    const { sim, w } = field();
    const u = unit(w, 'bastion_colossus', 0, 0.5, 0.5);
    u.cooldowns.fill(1e6);
    const foes = [[4, 4], [-4, 4], [-4, -4], [4, -4]].map(([dx, dy], i) => dummy(w, i ? 'rifleman' : 'strike_jet', 0.5 + dx, 0.5 + dy));
    const shotAt = () => foes.map((f) => f.hp < f.maxHp);
    run(sim, SEC);
    expect(shotAt()).toEqual([false, false, false, false]);
    u.facing = 0; // one in front of each corner
    send(sim, 'deploy', u);
    run(sim, 2 * SEC);
    expect(shotAt()).toEqual([false, false, false, false]);
    const far = dummy(w, 'rifleman', 0.5, 9);
    const shots = collect(sim, 2 * SEC, (e) => e.t === 'fx' && e.id === 'bastion_gun') as { x: number; y: number }[];
    expect(shotAt()).toEqual([true, true, true, true]);
    expect(far.hp).toBe(far.maxHp);
    // They stand at its corners, and what they fire is a weapon like others.
    const corners = new Set(shots.map((e) => `${(e.x - u.x) / TILE} ${(e.y - u.y) / TILE}`));
    expect([...corners].sort()).toEqual(['-0.75 -0.75', '-0.75 0.75', '0.75 -0.75', '0.75 0.75']);
    expect(weaponById('bastion_gun')?.range).toBe(7);
    // Stunned it doesn't fire at all.
    applyStatus(w, u, 'stun', 1, 2 * SEC);
    sim.step();
    for (const f of foes) f.hp = f.maxHp;
    run(sim, SEC);
    expect(shotAt()).toEqual([false, false, false, false]);
    run(sim, 2 * SEC);
    expect(shotAt()).toEqual([true, true, true, true]);
    send(sim, 'deploy', u);
    for (const f of foes) f.hp = f.maxHp;
    run(sim, 2 * SEC);
    expect(shotAt()).toEqual([false, false, false, false]);
  });
});
