// Whoever can't hit what the others fight stays with them (D-BEHAV-18): anti-air behind the tanks, tanks with the
// anti-air, Engineers and Linesmen behind both.
import { beforeEach, describe, expect, it } from 'vitest';
import { registerFaction, unitDef } from '../../data/registry';
import { weapon } from '../../data/weapons';
import { SUB_PER_TILE } from '../../math/fixed';
import { isMoving, stopMoving } from '../nav';
import type { Entity, Unit, World } from '../types';
import { addStructure, spawnUnit } from '../world';
import { PLAIN, commander, madeUp, placeUnit, run, see, testSim, weaponsFree } from './helpers';

const TILE = SUB_PER_TILE;
const X = 100;
const Y = 120;
const AWAY = X + 30;

/** Anti-air on wheels that sees 9 tiles and reaches 8; it can't shoot at the ground. */
registerFaction({
  faction: madeUp('xcorps', {}),
  units: [{ ...unitDef('gun_buggy'), id: 'xflak', vision: 9, speed: 2, weapons: [weapon('xflak_gun', 'flak', 20, 8, { air: true, ground: false })] }],
});

let sim: ReturnType<typeof testSim>;
let w: World;

beforeEach(() => {
  sim = testSim({ factions: [PLAIN, PLAIN, PLAIN] });
  w = sim.world;
  w.map.elevation.fill(0);
  w.map.version++;
  weaponsFree(w);
});

function put(def: string, dx: number, dy = 0, pid = 0): Unit {
  const u = spawnUnit(w, def, pid, 0, 0);
  placeUnit(u, X + dx, Y + dy);
  return u;
}

/** Somebody to shoot at for a long time, who does nothing. */
function foe(def: string, dx: number, dy = 0): Unit {
  const u = put(def, dx, dy, 1);
  u.fx.scripted = true;
  u.hp = u.maxHp = 50_000;
  see(w);
  return u;
}

const apart = (u: Unit, e: Entity) => Math.hypot(u.x - e.x, u.y - e.y) / TILE;
const ids = (us: Unit[]) => us.map((u) => u.id);
const advance = (us: Unit[], more = {}) => sim.command(0, { t: 'move', units: ids(us), x: (AWAY + 0.5) * TILE, y: (Y + 0.5) * TILE, attackMove: true, ...more });
const there = (u: Unit) => Math.abs(u.x / TILE - AWAY) < 2.5 && !u.order;

/** Steps n ticks; how close did it get to that meanwhile? */
function nearest(u: Unit, e: Entity, n: number): number {
  let min = Infinity;
  for (let i = 0; i < n; i++) {
    sim.step();
    min = Math.min(min, apart(u, e));
  }
  return min;
}

/** It stays where it is, with the order it has. */
function halt(u: Unit): void {
  u.fx.scripted = true;
  stopMoving(w, u);
}

/** It dies at the next hit. */
const weaken = (u: Unit) => void (u.hp = 1);

describe('on an attack-move (D-BEHAV-18)', () => {
  it('anti-air stops where it sees what the tanks fight, and goes on with them', () => {
    const tank = put('battle_tank', 0);
    const flak = put('xflak', -3);
    const man = foe('rifleman', 15);
    advance([tank, flak]);
    expect(nearest(flak, man, 300)).toBeGreaterThan(8.2); // (it looks four times a second)
    expect(tank.targetId).toBe(man.id);
    expect(apart(flak, man)).toBeLessThan(9.1);
    expect(isMoving(flak)).toBe(false);
    expect(flak.order?.k).toBe('move');
    weaken(man);
    run(sim, 500);
    expect([tank, flak].map(there)).toEqual([true, true]);
  });

  it('alone it drives on', () => {
    const flak = put('xflak', -3);
    foe('rifleman', 15);
    advance([flak]);
    run(sim, 500);
    expect(there(flak)).toBe(true);
  });

  it('tanks wait where they see the aircraft the anti-air is shooting at', () => {
    const tank = put('battle_tank', 0);
    const flak = put('xflak', -1, 2);
    const ship = foe('gunship', 15);
    advance([tank, flak]);
    expect(nearest(tank, ship, 300)).toBeGreaterThan(7.5);
    expect(flak.targetId).toBe(ship.id);
    expect(apart(tank, ship)).toBeLessThan(8.1);
    weaken(ship);
    run(sim, 500);
    expect([tank, flak].map(there)).toEqual([true, true]);
  });

  it.each(['engineer', 'linesman', 'harvester'])('the unarmed stay behind as well: %s', (def) => {
    const tank = put('battle_tank', 0);
    const other = put(def, -3);
    const man = foe('rifleman', 15);
    advance([tank, other]);
    const sight = unitDef(def).vision;
    expect(nearest(other, man, 400)).toBeGreaterThan(sight - 0.5);
    expect(tank.targetId).toBe(man.id);
    expect(apart(other, man)).toBeLessThan(sight + 0.1);
    expect(other.order?.k).toBe('move');
  });

  it('on a patrol as well', () => {
    const tank = put('battle_tank', 0);
    const flak = put('xflak', -3);
    const man = foe('rifleman', 15);
    sim.command(0, { t: 'patrol', units: ids([tank, flak]), x: AWAY * TILE, y: Y * TILE });
    expect(nearest(flak, man, 300)).toBeGreaterThan(8.2);
    expect(apart(flak, man)).toBeLessThan(9.1);
    weaken(man);
    const far = Math.max(...Array.from({ length: 400 }, () => (sim.step(), flak.x / TILE)));
    expect(far).toBeGreaterThan(AWAY - 2);
    expect(flak.order?.k).toBe('patrol');
  });

  it('on a plain move it just drives on', () => {
    const tank = put('battle_tank', 0);
    const flak = put('xflak', -3);
    foe('rifleman', 15);
    advance([tank, flak], { attackMove: false });
    run(sim, 400);
    expect(there(flak)).toBe(true);
  });

  it('a fight out of its sight is none of its business', () => {
    const tank = put('battle_tank', 8);
    foe('rifleman', 15);
    const flak = put('xflak', 0, 9);
    sim.command(0, { t: 'move', units: [tank.id], x: AWAY * TILE, y: Y * TILE, attackMove: true });
    sim.command(0, { t: 'move', units: [flak.id], x: AWAY * TILE, y: (Y + 9) * TILE, attackMove: true });
    run(sim, 400);
    expect(tank.targetId).not.toBe(0);
    expect(flak.x / TILE).toBeGreaterThan(AWAY - 2);
  });

  /** A unit of the player's that stays where it is and shoots at that, whatever happens; the flak drives by. */
  const pass = (by: Unit, at: Entity, us = [put('xflak', -3)]) => {
    by.fx.scripted = true;
    advance(us);
    for (let i = 0; i < 500; i++) {
      by.targetId = at.id;
      sim.step();
    }
    return us[0]!;
  };

  it('a few tiles from those who fight it waits', () => {
    expect(pass(put('battle_tank', 11, -4), foe('rifleman', 15)).x / TILE).toBeCloseTo(X + 6.5, 0);
  });

  it('far away from them it drives on', () => {
    expect(there(pass(put('artillery_truck', 15, -14), foe('rifleman', 15)))).toBe(true);
  });

  it('a fight that it could join but has nothing to do with holds nobody up', () => {
    const s = addStructure(w, 'derrick', -1, X + 15, Y - 2, 0, 'active');
    see(w);
    // Sent to attack what nobody would shoot at otherwise: the others have somewhere else to go.
    expect(there(pass(put('battle_tank', 11, -4), s, [put('battle_tank', -3, 1)]))).toBe(true);
  });

  it('artillery waits as far away as it shoots, behind the anti-air', () => {
    const gun = put('artillery_truck', 0);
    const ship = foe('gunship', 20);
    const flak = put('xflak', 12);
    pass(flak, ship, [gun]);
    expect(isMoving(gun)).toBe(false);
    expect(gun.order?.k).toBe('move');
    expect(apart(gun, ship)).toBeGreaterThan(14);
    expect(apart(gun, ship)).toBeLessThan(16.1);
  });

  it('once it can shoot itself it goes from one target to the next at once, as anybody does', () => {
    const flak = pass(put('battle_tank', 11, -4), foe('rifleman', 15));
    const ships = [-4, -2, 0, 2, 4].map((dy) => foe('gunship', 13, dy));
    ships.forEach(weaken);
    let idle = 0;
    let most = 0;
    let busy = 0;
    while (ships.some((s) => w.units.has(s.id)) && busy++ < 200) {
      sim.step();
      idle = flak.targetId ? 0 : idle + 1;
      if (busy > 10) most = Math.max(most, idle);
    }
    expect(busy).toBeGreaterThan(40); // one shot each
    expect(busy).toBeLessThan(200);
    expect(most).toBeLessThanOrEqual(1);
  });

  it('with its next order it has forgotten what it waited for', () => {
    const tank = put('battle_tank', 11, -4);
    const flak = pass(tank, foe('rifleman', 15));
    expect(isMoving(flak)).toBe(false);
    sim.command(0, { t: 'move', units: [flak.id], x: X * TILE, y: (Y + 30) * TILE });
    run(sim, 200);
    for (let i = 0; i < 5; i++) {
      sim.command(0, { t: 'move', units: [flak.id], x: (X - 20 - i) * TILE, y: (Y + 30) * TILE, attackMove: true });
      run(sim, 1);
      expect(isMoving(flak), `tick ${i}`).toBe(true);
    }
  });

  it('an ally counts like one of its own', () => {
    w.players[2].team = 0;
    const tank = put('battle_tank', 0, 0, 2);
    const flak = put('xflak', -3);
    const man = foe('rifleman', 15);
    advance([flak]);
    sim.command(2, { t: 'move', units: [tank.id], x: AWAY * TILE, y: Y * TILE, attackMove: true });
    expect(nearest(flak, man, 300)).toBeGreaterThan(8.2);
  });

  it("an enemy's fight with a third side holds nobody up", () => {
    const tank = put('battle_tank', 3, 4, 2);
    const flak = put('xflak', -3);
    const man = foe('rifleman', 15);
    tank.fx.scripted = true;
    advance([flak]);
    for (let i = 0; i < 400; i++) {
      tank.targetId = man.id;
      tank.hp = tank.maxHp;
      flak.hp = flak.maxHp;
      placeUnit(tank, 11 + X, Y + 3);
      sim.step();
    }
    expect(there(flak)).toBe(true);
  });

  it('nor does somebody who just stands there without getting at it', () => {
    const tank = put('battle_tank', 2, 3);
    const flak = put('xflak', -3);
    const man = foe('rifleman', 11);
    tank.fx.scripted = true; // 9 tiles away from it, and it doesn't move
    advance([flak]);
    for (let i = 0; i < 400; i++) {
      tank.targetId = man.id;
      sim.step();
    }
    expect(there(flak)).toBe(true);
  });

  it('nor does the ship', () => {
    const flak = put('xflak', -3, 2);
    const man = foe('rifleman', 15);
    const ship = commander(sim);
    advance([flak]);
    for (let i = 0; i < 400; i++) {
      placeUnit(ship, X + 11, Y + 2);
      ship.targetId = man.id;
      sim.step();
    }
    expect(there(flak)).toBe(true);
  });

  describe('to a place behind walls', () => {
    /** Walls all round the place they are sent to. */
    const fort = () => {
      for (let d = -3; d <= 3; d++) {
        for (const [x, y] of [[d, -3], [d, 3], [-3, d], [3, d]]) if (!w.occ[(Y + y!) * w.map.width + X + 20 + x!]) addStructure(w, 'copper_wall', 1, X + 20 + x!, Y + y!, 0, 'active');
      }
      see(w);
    };
    const storm = (us: Unit[]) => sim.command(0, { t: 'move', units: ids(us), x: (X + 20.5) * TILE, y: (Y + 0.5) * TILE, attackMove: true });

    it('anti-air alone stops at the wall: it has nothing to break it with', () => {
      const flak = put('xflak', 0);
      fort();
      storm([flak]);
      run(sim, 400);
      expect(flak.order).toBeNull();
      expect(flak.targetId).toBe(0);
      const off = Math.max(Math.abs(flak.x / TILE - X - 20.5), Math.abs(flak.y / TILE - Y - 0.5));
      expect(off).toBeGreaterThan(3.5); // outside, right at the wall
      expect(off).toBeLessThan(5);
    });

    it('it waits while the tanks make a way, and comes in with them', () => {
      const tank = put('battle_tank', 2);
      const flak = put('xflak', 0);
      fort();
      storm([tank, flak]);
      run(sim, 900);
      for (const u of [tank, flak]) {
        expect(u.order).toBeNull();
        expect(Math.hypot(u.x / TILE - X - 20.5, u.y / TILE - Y - 0.5)).toBeLessThan(2.6);
      }
    });
  });
});

describe('an attack order for a mixed group (D-BEHAV-18)', () => {
  const attack = (us: Unit[], t: Entity, more = {}) => sim.command(0, { t: 'attack', units: ids(us), target: t.id, ...more });
  /** An enemy's building that the player has in sight. */
  const base = (dy = 0) => {
    const spy = put('engineer', 20, dy - 4);
    spy.fx.scripted = true;
    const s = addStructure(w, 'barracks', 1, X + 20, Y + dy, 0, 'active');
    see(w);
    return s;
  };

  it('anti-air comes along by the side of those who attack, and is done when they are', () => {
    const tank = put('battle_tank', 0);
    const flak = put('xflak', 0, 5);
    const s = base();
    attack([tank, flak], s);
    sim.command(0, { t: 'move', units: [flak.id], x: X * TILE, y: (Y + 8) * TILE, queue: true });
    run(sim, 300);
    expect(tank.targetId).toBe(s.id);
    expect(flak.order).toMatchObject({ k: 'attack', target: s.id });
    expect(isMoving(flak)).toBe(false);
    expect(apart(flak, tank)).toBeLessThan(2.5);
    s.hp = 1;
    run(sim, 30);
    expect(w.structures.has(s.id)).toBe(false);
    expect(flak.order?.k).toBe('move');
  });

  it('by the side of artillery it stays as far away as that does', () => {
    const gun = put('artillery_truck', 0);
    const flak = put('xflak', -2, 2);
    const s = base();
    attack([gun, flak], s);
    run(sim, 300);
    expect(gun.targetId).toBe(s.id);
    expect(apart(flak, gun)).toBeLessThan(2.5);
    expect(apart(flak, s)).toBeGreaterThan(14);
  });

  it('meanwhile it shoots at aircraft within its reach, and stays with the others', () => {
    const tank = put('battle_tank', 0);
    const flak = put('xflak', 0, 2);
    const s = base();
    const ship = foe('gunship', 17, 5);
    attack([tank, flak], s);
    run(sim, 300);
    expect(flak.targetId).toBe(ship.id);
    expect(ship.hp).toBeLessThan(ship.maxHp);
    const x = flak.x;
    placeUnit(ship, X + 6, Y + 14); // off it goes: nobody runs after it
    run(sim, 60);
    expect(flak.targetId).toBe(0);
    expect(Math.abs(flak.x - x)).toBeLessThan(TILE / 2);
    expect(flak.order).toMatchObject({ k: 'attack', target: s.id });
  });

  it('whoever mends comes along and mends', () => {
    const tank = put('battle_tank', 0);
    const man = put('linesman', -2);
    const s = base();
    attack([tank, man], s);
    run(sim, 300);
    expect(tank.targetId).toBe(s.id);
    expect(man.order).toMatchObject({ k: 'attack', target: s.id });
    expect(apart(man, tank)).toBeLessThan(2.5);
    tank.hp -= 100;
    run(sim, 100);
    expect(tank.hp).toBeGreaterThan(tank.maxHp - 100);
  });

  it.each(['engineer', 'harvester', 'skylifter', 'constructor_drone'])('%ss have no business there', (def) => {
    const tank = put('battle_tank', 0);
    const other = put(def, -2);
    attack([tank, other], base());
    run(sim, 1);
    expect(tank.order?.k).toBe('attack');
    expect(other.order?.k).not.toBe('attack');
  });

  it('nobody goes if none of them can hit it', () => {
    const flak = put('xflak', 0);
    const man = put('linesman', -2);
    attack([flak, man], base());
    run(sim, 1);
    expect([flak.order, man.order]).toEqual([null, null]);
  });

  it('on an aircraft only those go who can hit it', () => {
    const tank = put('battle_tank', 0);
    const flak = put('xflak', 0, 2);
    attack([tank, flak], foe('gunship', 8));
    run(sim, 1);
    expect(tank.order).toBeNull();
    expect(flak.order?.k).toBe('attack');
  });

  it('it is over when nobody attacks it any more', () => {
    const tank = put('battle_tank', 0);
    const flak = put('xflak', 0, 2);
    attack([tank, flak], base());
    run(sim, 200);
    expect(flak.order?.k).toBe('attack');
    sim.command(0, { t: 'stop', units: [tank.id] });
    run(sim, 20);
    expect(flak.order).toBeNull();
  });

  it('those who attack it may have something else to do first: it waits for them', () => {
    const tank = put('battle_tank', -14);
    const flak = put('xflak', 0, 2);
    const s = base();
    sim.command(0, { t: 'move', units: [tank.id], x: (X - 20) * TILE, y: Y * TILE });
    attack([tank, flak], s, { queue: true });
    run(sim, 60);
    expect(tank.order?.k).toBe('move');
    expect(flak.order?.k).toBe('attack');
    expect(flak.x / TILE).toBeLessThan(X);
  });

  it('it goes along with its own, not with an ally or with somebody who attacks something else', () => {
    w.players[2].team = 0;
    const [tank, other, ally] = [put('battle_tank', 3, 4), put('battle_tank', 1, 1), put('battle_tank', 1, 5, 2)];
    const flak = put('xflak', 0, 3);
    const s = base();
    attack([tank, flak], s);
    attack([other], base(12));
    sim.command(2, { t: 'attack', units: [ally.id], target: s.id });
    run(sim, 1);
    for (const u of [other, ally]) {
      expect(u.order?.k).toBe('attack');
      halt(u); // there they stand, nearer to it than the tank
    }
    run(sim, 300);
    expect(apart(tank, s)).toBeLessThan(8);
    expect(apart(flak, tank)).toBeLessThan(2.5);
  });

  it('two of them go along with those who attack, not with each other', () => {
    const tank = put('battle_tank', 0, -6);
    const flaks = [put('xflak', -2, 6), put('xflak', -2, 7)];
    const s = base();
    attack([tank, ...flaks], s);
    run(sim, 300);
    expect(tank.targetId).toBe(s.id);
    for (const u of flaks) expect(apart(u, tank)).toBeLessThan(3);
    sim.command(0, { t: 'stop', units: [tank.id] });
    run(sim, 20);
    expect(flaks.map((u) => u.order)).toEqual([null, null]);
  });

  it('it goes along with the nearest of several', () => {
    const [a, b] = [put('battle_tank', 1, -6), put('battle_tank', 1, 6)];
    const flaks = [put('xflak', 0, -4), put('xflak', 0, 4)];
    attack([a, b, ...flaks], base());
    run(sim, 1);
    halt(a);
    halt(b);
    run(sim, 60);
    expect(apart(flaks[0]!, a)).toBeLessThan(2.1);
    expect(apart(flaks[1]!, b)).toBeLessThan(2.1);
  });
});
