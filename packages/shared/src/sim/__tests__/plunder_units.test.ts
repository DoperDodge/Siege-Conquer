// PLUNDER's six units (§15.1): Deckhand, Scrapjack, Cutthroat, Broadside, Magpie, Kraken.
import { describe, expect, it } from 'vitest';
import { BEHAVIOR, CACHES, COMMANDER, VAULT } from '../../data/constants';
import { COMMON_ROSTER, GENERIC_ROSTER, GUARDIAN_ROSTER, factionUnitId, ownRoster, rosterFor, unitDef } from '../../data/registry';
import { Ore, T } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { ARCHETYPES, type ArchetypeId } from '../../data/units';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { angleDiff, atan2Int, polar } from '../../math/trig';
import { UF, buildView } from '../../net/view';
import { abilityCooldownLeft, castAbility, hasAbilityHandler } from '../abilities';
import { isMoving } from '../nav';
import { spawnCache, spawnLoot, spawnRelicPickup, spawnVault, spawnWreck } from '../pickups';
import type { Sim } from '../sim';
import { applyStatus, hasStatus, statusSpeedPct } from '../status';
import { placeBuilt } from '../systems/construction';
import { coreRadius } from '../systems/matchflow';
import type { Pickup, SimEvent, Structure, Unit, World } from '../types';
import { isStealthed, teamSeesUnit } from '../vision/query';
import { addStructure, removeUnit, spawnUnit } from '../world';
import { PLAIN, benchCommander, collect, core, player, run, see, testSim, weaponsFree } from './helpers';

const PLUNDER: FactionId = 'plunder';
const HOARD = 1.75;
const TILE = SUB_PER_TILE;
/** An open field far from both cores (P0's at 60,60; P1's at 190,190). */
const FX = 120;
const FY = 120;

/** Plunder (P0) against a faction without traits (P1), the weapons free, the commanders at home. */
function raid(live = true): { sim: Sim; w: World } {
  const sim = testSim({ factions: [PLUNDER, PLAIN] });
  if (live) weaponsFree(sim.world);
  benchCommander(sim.world, 0);
  benchCommander(sim.world, 1);
  return { sim, w: sim.world };
}
/** A unit this many tiles from the middle of the field. */
const unit = (w: World, def: string, pid: number, dx = 0, dy = 0): Unit => spawnUnit(w, def, pid, Math.round((FX + dx) * TILE), Math.round((FY + dy) * TILE));
/** One that stands where it is, does nothing by itself and survives all of this. */
function dummy(w: World, def: string, dx: number, dy = 0, pid = 1): Unit {
  const u = unit(w, def, pid, dx, dy);
  u.fx.scripted = true;
  u.hp = u.maxHp = 50_000;
  return u;
}
/** Where a unit is, in tiles from the middle of the field. */
const at = (u: Unit): [number, number] => [u.x / TILE - FX, u.y / TILE - FY];
const apart = (a: Unit, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) / TILE;
/** Steps until `done`; how many ticks that took (−1: it never was). */
function until(sim: Sim, done: () => boolean, max: number): number {
  for (let i = 1; i <= max; i++) {
    sim.step();
    if (done()) return i;
  }
  return -1;
}
/** What `n` ticks after this bring P0 beyond the stipend, in milli-$. */
function gain(sim: Sim, n: number, act: () => void): number {
  const p = player(sim);
  const was = p.cash;
  sim.step();
  const stipend = p.cash - was;
  const from = p.cash;
  act();
  run(sim, n);
  return p.cash - from - n * stipend;
}
/** Has this unit been moved from where it stood? */
const moved = (u: Unit, dx: number, dy = 0) => Math.hypot(at(u)[0] - dx, at(u)[1] - dy) > 0.3;
const said = (events: SimEvent[], line: string, to = 0) => events.some((e) => e.t === 'vox' && e.to === to && e.line === line);

describe('the crew', () => {
  it('is the six of the plan, in their factories, at their prices', () => {
    const TABLE: [string, ArchetypeId, number, number, string, string][] = [
      ['deckhand', 'light_inf', 1, 90, 'barracks', 'foot'],
      ['scrapjack', 'light_veh', 1, 450, 'war_factory', 'wheeled'],
      ['cutthroat', 'special_inf', 2, 600, 'barracks', 'foot'],
      ['broadside', 'main', 2, 1000, 'war_factory', 'hover'],
      ['magpie', 'light_air', 2, 900, 'airpad', 'air'],
      ['kraken', 't3', 3, 3400, 'war_factory', 'hover'],
    ];
    expect(ownRoster(PLUNDER)).toEqual(TABLE.map(([id]) => id));
    for (const [id, archetype, tier, cash, producedAt, move] of TABLE) {
      const d = unitDef(id);
      expect(d, id).toMatchObject({ faction: 'plunder', archetype, tier, cost: { cash }, producedAt, move });
      // Whatever the plan doesn't say about it is what its archetype has.
      const base = ARCHETYPES[archetype];
      expect([d.armor, d.hp, d.vision, d.supply, d.buildTimeSec], id).toEqual([base.armor, base.hp, base.vision, base.supply, base.build]);
      if (id !== 'scrapjack') expect(d.speed, id).toBe(base.speed);
      for (const a of d.abilities) expect(hasAbilityHandler(a.id), `${id} ${a.id}`).toBe(true);
    }
    expect(unitDef('scrapjack').speed).toBe(2.9);
  });

  it('takes the place of the common army; Engineers, Harvesters and the like stay', () => {
    const roster = rosterFor(PLUNDER);
    for (const id of GENERIC_ROSTER) expect(roster, id).not.toContain(id);
    for (const id of [...COMMON_ROSTER, ...GUARDIAN_ROSTER]) expect(roster, id).toContain(id);
    expect(['rifleman', 'gun_buggy', 'battle_tank', 'strike_jet', 'titan_walker'].map((id) => factionUnitId(PLUNDER, id))).toEqual(['deckhand', 'scrapjack', 'broadside', 'magpie', 'kraken']);
    expect(rosterFor(PLAIN)).not.toContain('deckhand');
  });

  it('can be picked from the build list, each with a letter of its own', () => {
    const { w } = raid();
    const mine = buildView(w, 0).you.buildables.filter((b) => ownRoster(PLUNDER).includes(b.id));
    expect(mine).toHaveLength(6);
    for (const b of mine) expect(b.hotkey, b.id).toMatch(/^[A-Z]$/);
  });
});

/** What the next shot `u` fires at `t` takes off it (both stand still, whatever else is near). */
function shot(sim: Sim, u: Unit, t: Unit): number {
  u.fx.scripted = true;
  u.cooldowns.fill(0);
  see(sim.world);
  u.targetId = t.id;
  const hp = t.hp;
  expect(until(sim, () => t.hp < hp, 30)).toBeGreaterThan(0);
  u.targetId = 0;
  run(sim, 20); // whatever is still in the air
  return hp - t.hp;
}

describe('Deckhand', () => {
  it('fires a scattergun: range 4, 10 damage a second, half as much again at infantry within 2 tiles', () => {
    const { sim, w } = raid();
    const gun = unitDef('deckhand').weapons[0];
    expect([gun.damageType, gun.range, (gun.damage * 20) / gun.cooldownTicks]).toEqual(['bullet', 4, 10]);
    const hand = unit(w, 'deckhand', 0);
    const far = shot(sim, hand, dummy(w, 'rifleman', 3));
    expect(far).toBe(gun.damage);
    expect(shot(sim, hand, dummy(w, 'rifleman', 0, 2))).toBe(Math.round(far * 1.5));
    expect(shot(sim, hand, dummy(w, 'rifleman', 0, -2.2))).toBe(far);
    // Vehicles feel no difference.
    expect(shot(sim, hand, dummy(w, 'gun_buggy', -1.5))).toBe(shot(sim, hand, dummy(w, 'gun_buggy', -3.5)));
  });

  it('brings $10 more for every unit it kills', () => {
    /** What this unit of P0's earns by killing a Rifleman. */
    const kill = (def: string) => {
      const { sim, w } = raid();
      const u = unit(w, def, 0);
      const foe = dummy(w, 'rifleman', 1.5);
      u.fx.scripted = true;
      foe.hp = 1;
      see(w);
      const got = gain(sim, 30, () => (u.targetId = foe.id));
      expect(w.units.has(foe.id)).toBe(false);
      return got;
    };
    expect(kill('scout_bike')).toBe(20 * MILLI * HOARD);
    expect(kill('deckhand')).toBe((20 + 10) * MILLI * HOARD);
  });

  it('gets nothing for walls and buildings', () => {
    const { sim, w } = raid();
    const u = unit(w, 'deckhand', 0);
    u.fx.scripted = true;
    const wall = placeBuilt(w, 'copper_wall', 1, FX + 1, FY);
    wall.hp = 1;
    see(w);
    expect(gain(sim, 30, () => (u.targetId = wall.id))).toBe(0);
    expect(w.structures.has(wall.id)).toBe(false);
  });
});

describe('Broadside', () => {
  /** What a shot does to a tank 5 tiles away, this far round from the ship's nose. */
  const bearing = (off: number) => {
    const { sim, w } = raid();
    const ship = unit(w, 'broadside', 0);
    ship.facing = 300;
    const p = polar(300 + off, 5 * TILE);
    return shot(sim, ship, dummy(w, 'battle_tank', p.x / TILE, p.y / TILE));
  };

  it('hits 60% harder what is on its flanks and 40% softer what is right ahead', () => {
    const plain = bearing(512); // astern
    expect(plain).toBeGreaterThan(50);
    for (const off of [0, 100, -100]) expect(Math.abs(bearing(off) - plain * 0.6), `${off}`).toBeLessThanOrEqual(1);
    for (const off of [160, 256, 350, -160, -256, -350]) expect(Math.abs(bearing(off) - plain * 1.6), `${off}`).toBeLessThanOrEqual(1);
    expect(bearing(420)).toBe(plain);
    expect(bearing(-420)).toBe(plain);
  });

  it('turns its side to the enemy when it stops to fight: the nearer one, and slowly', () => {
    for (const [from, side] of [[40, 256], [-40, -256]]) {
      const { sim, w } = raid();
      const ship = unit(w, 'broadside', 0);
      const foe = dummy(w, 'battle_tank', 4);
      ship.facing = from & 1023;
      see(w);
      sim.command(0, { t: 'attack', units: [ship.id], target: foe.id });
      const off = () => angleDiff(atan2Int(foe.y - ship.y, foe.x - ship.x), ship.facing);
      run(sim, 10);
      expect(Math.abs(off()), 'half a second').toBeLessThan(128);
      run(sim, 20);
      expect(Math.abs(off()), 'a second and a half').toBeGreaterThan(128);
      run(sim, 30);
      expect(off(), 'three seconds').toBe(side);
      expect(at(ship)[0]).toBeCloseTo(0, 1); // it stands
    }
  });

  it('does so on guard and holding its ground too; a tank faces the enemy', () => {
    for (const stance of ['guard', 'hold'] as const) {
      const { sim, w } = raid();
      const [ship, tank] = [unit(w, 'broadside', 0), unit(w, 'battle_tank', 0, 0, 3)];
      const foe = dummy(w, 'battle_tank', 4, 1.5);
      ship.stance = tank.stance = stance;
      run(sim, 100);
      const off = (u: Unit) => Math.abs(angleDiff(atan2Int(foe.y - u.y, foe.x - u.x), u.facing));
      expect(off(ship), stance).toBeGreaterThan(240);
      expect(off(tank), stance).toBeLessThan(10);
    }
  });

  it('crosses deep water', () => {
    const { sim, w } = raid();
    for (let y = 0; y < w.map.height; y++) for (let x = FX + 4; x < FX + 9; x++) w.map.terrain[y * w.map.width + x] = T.DeepWater;
    w.map.version++;
    const [ship, tank] = [unit(w, 'broadside', 0, 0.5, 0.5), unit(w, 'battle_tank', 0, 0.5, 6.5)];
    sim.command(0, { t: 'move', units: [ship.id], x: (FX + 14) * TILE, y: FY * TILE });
    sim.command(0, { t: 'move', units: [tank.id], x: (FX + 14) * TILE, y: (FY + 6) * TILE });
    run(sim, 300);
    expect(at(ship)[0]).toBeCloseTo(14, 0);
    expect(at(tank)[0]).toBeLessThan(4);
  });
});

describe('Scrapjack: the Harpoon', () => {
  /** A Scrapjack in the middle of the field and something for it to hook. */
  function hunt(prey: (w: World) => Unit | Structure, live = true) {
    const { sim, w } = raid(live);
    const jack = unit(w, 'scrapjack', 0);
    jack.stance = 'hold_fire';
    const t = prey(w);
    see(w);
    const hook = () => sim.command(0, { t: 'ability', units: [jack.id], ability: 'harpoon', target: t.id });
    const spent = () => abilityCooldownLeft(w, jack, 'harpoon') > 0;
    return { sim, w, jack, t: t as Unit, hook, spent };
  }

  it('halves the speed of a vehicle or a Harvester for 6 s and drags it 2 tiles closer', () => {
    expect(unitDef('scrapjack').abilities[0]).toMatchObject({ id: 'harpoon', targeting: 'unit', range: 6, hostile: true });
    for (const def of ['battle_tank', 'gun_buggy', 'harvester', 'warden_mech', 'broadside']) {
      const { sim, jack, t, hook, spent } = hunt((w) => dummy(w, def, 5, 2));
      const was = apart(jack, t);
      hook();
      run(sim, 1);
      expect(spent(), def).toBe(true);
      expect(statusSpeedPct(t), def).toBe(50);
      run(sim, 20);
      expect(was - apart(jack, t), def).toBeCloseTo(2, 1);
      run(sim, 98);
      expect(hasStatus(t, 'slow'), def).toBe(true);
      expect(was - apart(jack, t), def).toBeCloseTo(2, 1);
      run(sim, 3);
      expect(hasStatus(t, 'slow'), def).toBe(false);
    }
  });

  it('is a hook on a rope everybody around sees', () => {
    const { sim, jack, t, hook } = hunt((w) => dummy(w, 'battle_tank', 5, 2));
    const ends = { x: jack.x, y: jack.y, x2: t.x, y2: t.y };
    hook();
    expect(collect(sim, 3, (e) => e.t === 'fx' && e.id === 'hook')).toEqual([{ t: 'fx', id: 'hook', ...ends, owner: 0 }]);
  });

  it('can\'t be cast at what is out of sight or out of range, whoever asks', () => {
    const { sim, w, jack, t } = hunt((v) => dummy(v, 'battle_tank', 5));
    const a = unitDef('scrapjack').abilities[0];
    const [far, hidden] = [dummy(w, 'battle_tank', 6.5), dummy(w, 'cutthroat', 5, 1)];
    run(sim, 25); // out of sight after a second of standing still
    expect([far, hidden].map((u) => teamSeesUnit(w, 0, u, PLUNDER))).toEqual([true, false]);
    for (const u of [far, hidden]) expect(castAbility(w, jack, { ...a, on: undefined }, u.x, u.y, u.id), u.def).toBe(false);
    expect(castAbility(w, jack, { ...a, on: undefined }, 0, 0, t.id)).toBe(true);
  });

  it('is not for infantry, aircraft, buildings or friends, nor for what nobody sees', () => {
    const CASES: [string, (w: World) => Unit | Structure][] = [
      ['infantry', (w) => dummy(w, 'rifleman', 4)],
      ['aircraft', (w) => dummy(w, 'gunship', 4)],
      ['a building', (w) => placeBuilt(w, 'spark', 1, FX + 4, FY)],
      ['a friend', (w) => dummy(w, 'battle_tank', 4, 0, 0)],
      ['out of sight', (w) => dummy(w, 'battle_tank', 25)],
    ];
    for (const [what, prey] of CASES) {
      const { sim, jack, t, hook, spent } = hunt(prey);
      const [jx, tx] = [jack.x, t.x];
      hook();
      expect(said(collect(sim, 40, () => true), 'Invalid target.'), what).toBe(true);
      expect(spent(), what).toBe(false);
      expect([jack.x, t.x], what).toEqual([jx, tx]);
      expect(t.statuses, what).toEqual([]);
    }
  });

  it('is not thrown before the weapons are free', () => {
    const { sim, t, hook, spent } = hunt((w) => dummy(w, 'battle_tank', 4), false);
    hook();
    run(sim, 20);
    expect(spent()).toBe(false);
    expect(at(t)[0]).toBeCloseTo(4, 2);
  });

  it('drives up to a vehicle it can\'t reach yet; one that gets out of sight is let go', () => {
    const near = hunt((w) => dummy(w, 'battle_tank', 8.5));
    near.hook();
    run(near.sim, 5);
    expect(near.spent()).toBe(false);
    expect(until(near.sim, near.spent, 60)).toBeGreaterThan(0);
    expect(apart(near.jack, near.t)).toBeLessThanOrEqual(6);
    expect(at(near.jack)[0]).toBeLessThan(4);

    const gone = hunt((w) => dummy(w, 'battle_tank', 8.5));
    // One that drives on is followed, as long as somebody sees it.
    const away = hunt((w) => {
      const buggy = unit(w, 'gun_buggy', 1, 10);
      buggy.stance = 'hold_fire';
      for (const dy of [0, 15, 30]) dummy(w, 'scout_bike', 18, dy, 0).stance = 'hold_fire';
      return buggy;
    });
    away.sim.command(1, { t: 'move', units: [away.t.id], x: (FX + 10) * TILE, y: (FY + 45) * TILE });
    away.hook();
    expect(until(away.sim, away.spent, 300)).toBeGreaterThan(40);

    gone.hook();
    run(gone.sim, 5);
    gone.t.x += 30 * TILE;
    run(gone.sim, 60);
    expect(gone.spent()).toBe(false);
    expect(at(gone.jack)[0]).toBeLessThan(6);
    expect(isMoving(gone.jack)).toBe(false);
  });

  it('only slows a T3 unit, and one that has dug itself in', () => {
    const titan = hunt((w) => dummy(w, 'titan_walker', 4));
    const dug = hunt((w) => dummy(w, 'artillery_truck', 4));
    dug.t.deployed = true;
    for (const { sim, t, hook, spent } of [titan, dug]) {
      hook();
      run(sim, 20);
      expect(spent()).toBe(true);
      expect(statusSpeedPct(t)).toBe(50);
      expect(at(t)[0]).toBeCloseTo(4, 2);
    }
  });

  it('drags nothing through a wall, and the rope is off after a moment', () => {
    const { sim, w, t, hook } = hunt((v) => {
      for (let y = -3; y <= 3; y++) placeBuilt(v, 'copper_wall', 1, FX + 3, FY + y);
      return dummy(v, 'battle_tank', 5, 0.5);
    });
    hook();
    run(sim, 30);
    expect(at(t)[0]).toBeGreaterThanOrEqual(4);
    expect(at(t)[0]).toBeLessThan(5);
    for (let y = -3; y <= 3; y++) {
      const s = w.structures.get(w.occ[(FY + y) * w.map.width + FX + 3])!;
      s.hp = 0;
    }
    run(sim, 30);
    expect(at(t)[0]).toBeGreaterThanOrEqual(4); // the way is open now: too late
  });

  it('lets go when the Scrapjack is gone', () => {
    const { sim, w, jack, t, hook } = hunt((v) => dummy(v, 'battle_tank', 5));
    hook();
    run(sim, 3);
    const x = at(t)[0];
    expect(x).toBeLessThan(5);
    removeUnit(w, jack);
    run(sim, 20);
    expect(at(t)[0]).toBeGreaterThan(x - 0.3);
  });

  it('holds nobody up for good: a dragged tank goes on where it was sent, around whatever is in between', () => {
    const { sim, w, t, hook } = hunt((v) => {
      const tank = unit(v, 'battle_tank', 1, 4.5, 0.5);
      tank.stance = 'hold_fire';
      return tank;
    });
    sim.command(1, { t: 'move', units: [t.id], x: (FX + 20) * TILE, y: FY * TILE });
    run(sim, 5);
    const x = at(t)[0];
    hook();
    run(sim, 9);
    expect(at(t)[0]).toBeLessThan(x - 1);
    // A wall goes up right where its old way was. It drives around it, not against it first.
    for (let y = -6; y <= 6; y++) placeBuilt(w, 'copper_wall', 1, FX + 4, FY + y);
    let still = 0;
    let last = at(t);
    const arrived = () => {
      const now = at(t);
      if (Math.hypot(now[0] - last[0], now[1] - last[1]) < 0.01) still++;
      last = now;
      return now[0] > 19;
    };
    expect(until(sim, arrived, 900)).toBeGreaterThan(0);
    expect(still).toBeLessThan(20); // (it has to turn around)
  });
});

describe('a dragged Harvester', () => {
  it('goes back to its gold and mines on', () => {
    const { sim, w } = raid();
    const tile = FY * w.map.width + FX + 5;
    w.map.ore[tile] = Ore.Gold;
    w.map.oreAmount[tile] = w.map.oreCap[tile] = 5_000 * MILLI;
    w.map.version++;
    const jack = unit(w, 'scrapjack', 0);
    jack.stance = 'hold_fire';
    const digger = unit(w, 'harvester', 1, 5.5, 0.5);
    digger.hp = digger.maxHp = 50_000;
    sim.command(1, { t: 'harvest', units: [digger.id], tile });
    run(sim, 20);
    const aboard = digger.gold;
    expect(aboard).toBeGreaterThan(0);
    sim.command(0, { t: 'ability', units: [jack.id], ability: 'harpoon', target: digger.id });
    run(sim, 11);
    expect(at(digger)[0]).toBeLessThan(4);
    run(sim, 120);
    expect(digger.gold).toBeGreaterThan(aboard + 60 * MILLI);
  });
});

describe('Cutthroat', () => {
  it('is out of sight as soon as it stands still, and holds its fire by itself', () => {
    const { sim, w } = raid();
    const thief = unit(w, 'cutthroat', 0);
    dummy(w, 'rifleman', 4);
    expect(thief.stance).toBe('hold_fire');
    const mine = () => (buildView(w, 0).units.find((u) => u.id === thief.id)!.flags & UF.STEALTHED) !== 0;
    const theirs = () => teamSeesUnit(w, 1, thief);
    sim.command(0, { t: 'move', units: [thief.id], x: thief.x, y: thief.y + 3 * TILE });
    run(sim, 20);
    expect([isMoving(thief), theirs(), mine()]).toEqual([true, true, false]);
    until(sim, () => !isMoving(thief), 100);
    // What the owner reads is what the enemy sees, tick by tick.
    let hidden = -1;
    for (let i = 0; i < 60; i++) {
      sim.step();
      expect(theirs(), `tick ${i}`).toBe(!mine());
      if (hidden < 0 && mine()) hidden = i;
    }
    expect(hidden).toBeGreaterThan(10);
    expect(hidden).toBeLessThan(30);
    thief.lastFiredTick = w.tick;
    expect([theirs(), mine()]).toEqual([true, false]);
  });

  /** A Cutthroat, a building of P1's 6 tiles east of it, and this much in P1's Bank. */
  function job(def: string | ((w: World) => Structure), cash: number, live = true) {
    const { sim, w } = raid(live);
    const thief = unit(w, 'cutthroat', 0, 0, 0.5);
    const s = typeof def === 'string' ? placeBuilt(w, def, 1, FX + 6, FY - 1) : def(w);
    see(w);
    const foe = player(sim, 1);
    foe.cash = cash;
    const go = () => sim.command(0, { t: 'ability', units: [thief.id], ability: 'heist', target: s.id });
    return { sim, w, thief, s, foe, go };
  }

  /** Until the thief is gone: how long that took, and what its last tick moved, in $ (a tick's stipend is $0.15). */
  function done({ sim, w, thief, foe }: ReturnType<typeof job>): { ticks: number; had: number; lost: number; got: number } {
    const me = player(sim);
    for (let ticks = 1; ticks <= 500; ticks++) {
      const [had, mine] = [foe.cash, me.cash];
      sim.step();
      if (!w.units.has(thief.id)) return { ticks, had: had / MILLI, lost: (had - foe.cash) / MILLI, got: (me.cash - mine) / MILLI };
    }
    throw new Error('it never got there');
  }

  it('walks into an enemy Refinery, Exchange or Core and takes a quarter of its owner\'s cash; that is its last job', () => {
    expect(unitDef('cutthroat').abilities[0]).toMatchObject({ id: 'heist', targeting: 'structure', hostile: true });
    for (const def of ['refinery', 'exchange', 'black_market']) {
      const j = job(def, 8_000 * MILLI);
      j.go();
      const { ticks, had, lost, got } = done(j);
      expect(ticks, def).toBeGreaterThan(40);
      expect(lost, def).toBeCloseTo(had / 4, 0);
      expect(got, def).toBeCloseTo((had / 4) * HOARD, 0);
      expect(j.s.hp, def).toBe(j.s.maxHp);
    }
  });

  it('gets away with $4,000 at most, before the hoard makes more of it', () => {
    const j = job('refinery', 100_000 * MILLI);
    j.go();
    const { lost, got } = done(j);
    expect(lost).toBeCloseTo(4_000, 0);
    expect(got).toBeCloseTo(4_000 * HOARD, 0);
  });

  it('does a Core from its edge, and tells the owner where it hurts', () => {
    const { sim, w } = raid();
    const c = core(sim, 1);
    const thief = spawnUnit(w, 'cutthroat', 0, (c.tx - 1) * TILE, (c.ty + 1) * TILE);
    player(sim, 1).cash = 4_000 * MILLI;
    see(w);
    sim.command(0, { t: 'ability', units: [thief.id], ability: 'heist', target: c.id });
    const events = sim.step();
    expect(w.units.has(thief.id)).toBe(false);
    expect(events).toContainEqual({ t: 'alert', to: 1, kind: 'theft', x: c.x, y: c.y });
    expect(events).toContainEqual(expect.objectContaining({ t: 'fx', id: 'heist', owner: 0 }));
    expect(said(events, 'Cash stolen.', 1)).toBe(true);
    expect(player(sim, 0).stats.unitsLost).toBe(0); // spent, not lost
  });

  it('has no business anywhere else', () => {
    const CASES: [string, (w: World) => Structure][] = [
      ['a Barracks', (w) => placeBuilt(w, 'barracks', 1, FX + 4, FY)],
      ['a Depot', (w) => placeBuilt(w, 'depot', 1, FX + 4, FY)],
      ['its own Refinery', (w) => placeBuilt(w, 'refinery', 0, FX + 4, FY)],
      ['one still being built', (w) => addStructure(w, 'refinery', 1, FX + 4, FY, 0, 'building')],
      ['a derelict one', (w) => {
        const s = placeBuilt(w, 'refinery', 1, FX + 4, FY);
        s.owner = -1;
        s.derelict = true;
        return s;
      }],
    ];
    for (const [what, make] of CASES) {
      const { sim, w, thief, go } = job(make, 8_000 * MILLI);
      const x = thief.x;
      go();
      expect(said(collect(sim, 60, () => true), 'Invalid target.'), what).toBe(true);
      expect(w.units.has(thief.id), what).toBe(true);
      expect(thief.x, what).toBe(x);
    }
  });

  it('leaves everybody alone in the Grace Period', () => {
    const { sim, w, thief, foe, go } = job('refinery', 8_000 * MILLI, false);
    const x = thief.x;
    go();
    run(sim, 200);
    expect(w.units.has(thief.id)).toBe(true);
    expect(thief.x).toBe(x); // it doesn't even set out
    expect(foe.cash).toBeGreaterThanOrEqual(8_000 * MILLI);
  });

  it('can be sent to a building the team only remembers', () => {
    const { sim, w, thief, go } = job((v) => placeBuilt(v, 'refinery', 1, FX + 20, FY), 8_000 * MILLI);
    const spy = unit(w, 'scout_bike', 0, 14);
    spy.stance = 'hold_fire';
    run(sim, 4);
    removeUnit(w, spy);
    run(sim, 4);
    const s = [...w.structures.values()].find((e) => e.def === 'refinery')!;
    expect(w.vision[0].ghosts.has(s.id)).toBe(true);
    go();
    expect(until(sim, () => !w.units.has(thief.id), 500)).toBeGreaterThan(200);
  });
});

describe('Magpie', () => {
  const WRECK = { scrap: 40 * MILLI };
  /** A Magpie on its post in the middle of the field. */
  function nest(more: (w: World) => void = () => {}) {
    const { sim, w } = raid();
    const bird = unit(w, 'magpie', 0);
    more(w);
    return { sim, w, bird };
  }
  const place = (dx: number, dy = 0): [number, number] => [(FX + dx) * TILE, (FY + dy) * TILE];
  const cache = (w: World, dx: number, dy = 0): Pickup => {
    const pk = spawnCache(w, ...place(dx, dy), 'cash', w.tick);
    pk.cash = 1_000 * MILLI;
    return pk;
  };

  it('brings in by itself what lies within 10 tiles, and goes back to its post', () => {
    const FINDS: [string, (w: World) => Pickup][] = [
      ['a wreck', (w) => spawnWreck(w, ...place(8), WRECK, 9_999, 1)!],
      ['a cash drop', (w) => spawnLoot(w, ...place(0, -8), 500 * MILLI, {}, 1)!],
      ['a Core Vault', (w) => spawnVault(w, ...place(-8), 500 * MILLI, {}, 1)!],
      ['a cache', (w) => cache(w, 6, 6)],
    ];
    for (const [what, find] of FINDS) {
      const { sim, w, bird } = nest();
      const pk = find(w);
      const way = apart(bird, pk);
      expect(until(sim, () => !w.pickups.has(pk.id), 200), what).toBeGreaterThan(0);
      expect(apart(bird, pk), what).toBeLessThanOrEqual(CACHES.claimRange + 0.2);
      run(sim, 100);
      expect(Math.hypot(...at(bird)), what).toBeLessThan(BEHAVIOR.anchorSlackTiles);
      expect(way).toBeGreaterThan(5);
    }
  });

  it('leaves alone what is farther away, what no one of its side sees, what hasn\'t landed, and relics', () => {
    const { sim, w, bird } = nest((v) => {
      spawnWreck(v, ...place(10.5), WRECK, 9_999, 1);
      spawnRelicPickup(v, ...place(0, 5), 'cloak_field', -1);
      spawnWreck(v, ...place(-9), WRECK, 9_999, 1);
    });
    const late = spawnCache(w, ...place(0, -9), 'cash', w.tick + 100);
    applyStatus(w, bird, 'clouded', 1, 9_999); // half the vision
    run(sim, 98);
    expect(at(bird)).toEqual([0, 0]);
    expect(w.pickups.size).toBe(4);
    // Everybody sees a cache's beacon, wherever it stands.
    expect(until(sim, () => !w.pickups.has(late.id), 200)).toBeGreaterThan(0);
    expect(w.pickups.size).toBe(3);
  });

  it('is the only one that goes by itself', () => {
    for (const def of ['deckhand', 'scrapjack', 'harvester', 'strike_jet']) {
      const { sim, w } = raid();
      const u = unit(w, def, 0);
      const pk = cache(w, 4);
      run(sim, 60);
      expect([w.pickups.has(pk.id), at(u)], def).toEqual([true, [0, 0]]);
    }
  });

  it('shoots at enemies on its way, unless it is told not to', () => {
    for (const [stance, hurt] of [['guard', true], ['hold_fire', false]] as const) {
      const { sim, w, bird } = nest((v) => spawnWreck(v, ...place(9), WRECK, 9_999, 1));
      bird.stance = stance;
      const foe = dummy(w, 'rifleman', 11.5, 2.5); // out of reach from its post
      expect(until(sim, () => foe.hp < foe.maxHp, 100) > 0, stance).toBe(hurt);
      expect(w.pickups.size, stance).toBe(hurt ? 1 : 0); // it is still at it when the first shot falls
    }
  });

  it('claims twice as fast as anybody else', () => {
    /** Ticks this unit takes over a find it is right on top of. */
    const time = (def: string, find: (w: World) => Pickup) => {
      const { sim, w } = raid();
      const u = unit(w, def, 0);
      const pk = find(w);
      u.stance = 'hold';
      sim.command(0, { t: 'claim', units: [u.id], target: pk.id });
      return until(sim, () => !w.pickups.has(pk.id), 200);
    };
    const vault = (w: World) => spawnVault(w, ...place(0), 500 * MILLI, {}, 1)!;
    const wreck = (w: World) => spawnWreck(w, ...place(0), WRECK, 9_999, 1)!;
    expect(time('harvester', vault)).toBe(VAULT.claimSec * 20);
    expect(time('magpie', vault)).toBe((VAULT.claimSec * 20) / 2);
    expect(time('scout_bike', (w) => cache(w, 0))).toBe(CACHES.claimSec * 20);
    expect(time('magpie', (w) => cache(w, 0))).toBe((CACHES.claimSec * 20) / 2);
    // Wrecks and cash drops: half the time a commander hovers over them.
    expect(time('magpie', wreck)).toBe((COMMANDER.wreckHoverSec * 20) / 2);
  });

  it('is only kept from a wreck by getting there second; a Vault takes being left alone', () => {
    for (const [vault, takes] of [[false, true], [true, false]] as const) {
      const { sim, w, bird } = nest();
      const pk = vault ? spawnVault(w, ...place(0), 500 * MILLI, {}, 1)! : spawnWreck(w, ...place(0), WRECK, 9_999, 1)!;
      dummy(w, 'harvester', 0.5); // in the way
      bird.stance = 'hold_fire';
      expect(until(sim, () => !w.pickups.has(pk.id), 100) > 0, pk.kind).toBe(takes);
    }
  });

  it('gives up on what it can\'t get to, and brings in the rest', () => {
    // A cache on its way down behind an enemy's Grace Veil: everybody sees the beacon, nobody gets in.
    const { sim, w } = raid(false);
    const c = core(sim, 1);
    const [y, edge] = [c.y, c.x + coreRadius(w) * TILE];
    const bird = spawnUnit(w, 'magpie', 0, edge + 2 * TILE, y);
    const locked = spawnCache(w, edge - 4 * TILE, y, 'cash', w.tick);
    const free = spawnWreck(w, edge + 9 * TILE, y, WRECK, 9_999, 1)!;
    expect(until(sim, () => !w.pickups.has(free.id), 400)).toBeGreaterThan(0);
    expect(w.pickups.has(locked.id)).toBe(true);
    run(sim, 100);
    expect(Math.abs(bird.x - edge - 2 * TILE)).toBeLessThan(BEHAVIOR.anchorSlackTiles * TILE);
  });

  it('picks a wreck up under fire too', () => {
    const { sim, w, bird } = nest();
    const pk = spawnWreck(w, ...place(0), WRECK, 9_999, 1)!;
    const vault = spawnVault(w, ...place(0, 6), 500 * MILLI, {}, 1)!;
    expect(until(sim, () => ((bird.lastDamagedTick = w.tick), w.pickups.size < 2), 40)).toBeGreaterThan(0);
    expect(w.pickups.has(pk.id)).toBe(false);
    expect(until(sim, () => ((bird.lastDamagedTick = w.tick), w.pickups.size < 1), 200)).toBe(-1);
    expect(apart(bird, vault)).toBeLessThanOrEqual(CACHES.claimRange + 0.2);
  });

  it('roams from one find to the next when it is told to be aggressive', () => {
    /** How many of the wrecks on a trail leading away it brings in. */
    const trail = (stance: 'aggressive' | 'guard' | 'hold_fire') => {
      const { sim, w, bird } = nest((v) => {
        for (const dx of [8, 16, 24]) spawnWreck(v, ...place(dx), WRECK, 9_999, 1);
      });
      bird.stance = stance;
      run(sim, 500);
      return [3 - w.pickups.size, Math.round(at(bird)[0])];
    };
    expect(trail('guard')).toEqual([1, 0]);
    expect(trail('hold_fire')).toEqual([1, 0]);
    const [got, x] = trail('aggressive');
    expect(got).toBe(3);
    expect(x).toBeGreaterThan(20);
  });

  it('shares the work with other Magpies', () => {
    /** How long it takes to bring in two wrecks, one on either side. */
    const time = (birds: number) => {
      const { sim, w } = nest((v) => {
        for (let i = 1; i < birds; i++) unit(v, 'magpie', 0, 0.8);
        for (const dx of [8, -8]) spawnWreck(v, ...place(dx), WRECK, 9_999, 1);
      });
      return until(sim, () => w.pickups.size === 0, 400);
    };
    expect(time(1)).toBeGreaterThan(120);
    expect(time(2)).toBeGreaterThan(0);
    expect(time(2)).toBeLessThan(80);
  });

  it('goes itself when it is the nearest, whoever looked first', () => {
    for (const first of [true, false]) {
      const { sim, w } = raid();
      const birds = first ? [0, -6].map((dx) => unit(w, 'magpie', 0, dx)) : [-6, 0].map((dx) => unit(w, 'magpie', 0, dx)).reverse();
      const pk = spawnVault(w, ...place(0), 500 * MILLI, {}, 1)!;
      run(sim, 25);
      expect(pk.claim, `${first}`).toMatchObject({ by: birds[0].id });
      expect(isMoving(birds[1]), `${first}`).toBe(false);
    }
  });

  it('takes along what drops on its way', () => {
    const { sim, w, bird } = nest((v) => spawnWreck(v, ...place(9), WRECK, 9_999, 1));
    run(sim, 20);
    const x = at(bird)[0];
    const pk = spawnLoot(w, ...place(x, 0.5), 100 * MILLI, {}, 1)!;
    expect(until(sim, () => !w.pickups.has(pk.id), 40)).toBeGreaterThan(0);
    expect(at(bird)[0]).toBeLessThan(x + 2);
    expect(until(sim, () => !w.pickups.size, 100)).toBeGreaterThan(0);
  });

  it('stays put on Hold Ground, and does what it is told first', () => {
    const { sim, w, bird } = nest((v) => spawnWreck(v, ...place(5), WRECK, 9_999, 1));
    bird.stance = 'hold';
    run(sim, 60);
    expect(at(bird)).toEqual([0, 0]);
    bird.stance = 'guard';
    sim.command(0, { t: 'move', units: [bird.id], x: (FX - 6) * TILE, y: FY * TILE });
    run(sim, 120);
    expect(at(bird)[0]).toBeCloseTo(-6, 0);
    expect(w.pickups.size).toBe(1); // 11 tiles from its new post
  });

  it('doesn\'t mind an enemy\'s Magpie that is nearer', () => {
    const { sim, w, bird } = nest((v) => unit(v, 'magpie', 1, 12).fx.fetch = spawnWreck(v, ...place(9), WRECK, 9_999, 1)!.id);
    run(sim, 10);
    expect(w.pickups.size).toBe(1);
    expect(isMoving(bird)).toBe(true);
  });

  it('drops everything for Hold Ground: it stops where it is, and another one goes', () => {
    const { sim, w, bird } = nest((v) => spawnWreck(v, ...place(9), WRECK, 9_999, 1));
    run(sim, 20);
    sim.command(0, { t: 'stance', units: [bird.id], stance: 'hold' });
    run(sim, 5);
    const x = at(bird)[0];
    expect(x).toBeLessThan(6);
    const other = unit(w, 'magpie', 0, 9, 9);
    expect(until(sim, () => !w.pickups.size, 200)).toBeGreaterThan(0);
    expect(at(bird)[0]).toBeCloseTo(x, 1);
    expect(at(other)[1]).toBeLessThan(2);
  });

  it('leaves its find to the others when it has something else to do close by', () => {
    const { sim, w, bird } = nest();
    const pk = spawnVault(w, ...place(0), 500 * MILLI, {}, 1)!;
    unit(w, 'magpie', 0, -9);
    run(sim, 20);
    sim.command(0, { t: 'patrol', units: [bird.id], x: FX * TILE, y: (FY + 3) * TILE });
    expect(until(sim, () => !w.pickups.has(pk.id), 200)).toBeGreaterThan(0);
  });

  it('leaves its find to the others when it is ordered away', () => {
    const { sim, w, bird } = nest();
    const other = unit(w, 'magpie', 0, -6);
    const pk = spawnVault(w, ...place(0), 500 * MILLI, {}, 1)!;
    run(sim, 20);
    expect(pk.claim).toMatchObject({ by: bird.id });
    expect(at(other)[0]).toBeLessThan(-6 + BEHAVIOR.anchorSlackTiles);
    sim.command(0, { t: 'move', units: [bird.id], x: (FX + 60) * TILE, y: FY * TILE });
    run(sim, 2);
    expect(pk.claim).toBe(null);
    expect(until(sim, () => !w.pickups.has(pk.id), 200)).toBeGreaterThan(0);
    expect(isMoving(bird)).toBe(true);
  });

  it('clears a whole heap of wrecks with several Magpies, though they get in each other\'s way', () => {
    const { sim, w } = nest((v) => {
      for (let i = 1; i < 6; i++) unit(v, 'magpie', 0, -1 - i, i % 3);
      for (let i = 0; i < 12; i++) spawnWreck(v, ...place(5 + (i % 4) * 0.3, Math.floor(i / 4) * 0.3), WRECK, 9_999, 1);
    });
    expect(until(sim, () => w.pickups.size === 0, 400)).toBeGreaterThan(0);
  });

  it('comes round again: whatever is dropped later is fetched too', () => {
    const { sim, w } = nest();
    for (const dx of [7, -7, 4]) {
      const pk = spawnLoot(w, ...place(dx), 100 * MILLI, {}, 1)!;
      expect(until(sim, () => !w.pickups.has(pk.id), 200), `${dx}`).toBeGreaterThan(0);
    }
  });
});

describe('Kraken', () => {
  /** A Kraken in the middle of the field that throws its hooks at a spot. */
  function deep(live = true) {
    const { sim, w } = raid(live);
    const beast = unit(w, 'kraken', 0);
    beast.stance = 'hold_fire';
    const grab = (dx: number, dy = 0) => sim.command(0, { t: 'ability', units: [beast.id], ability: 'grapple', x: (FX + dx) * TILE, y: (FY + dy) * TILE });
    const spent = () => abilityCooldownLeft(w, beast, 'grapple') > 0;
    return { sim, w, beast, grab, spent };
  }

  it('crosses deep water with six infantry on board', () => {
    const { sim, w, beast } = deep();
    const crew = Array.from({ length: 7 }, (_, i) => unit(w, 'deckhand', 0, -2, i / 2 - 1));
    const bike = unit(w, 'scout_bike', 0, -2, -3);
    sim.command(0, { t: 'enter', units: [...crew, bike].map((u) => u.id), target: beast.id });
    run(sim, 100);
    expect(beast.passengers).toHaveLength(6);
    expect(bike.inside).toBe(0);
    for (let y = 0; y < w.map.height; y++) for (let x = FX + 4; x < FX + 9; x++) w.map.terrain[y * w.map.width + x] = T.DeepWater;
    w.map.version++;
    sim.command(0, { t: 'unload', unit: beast.id, x: (FX + 13) * TILE, y: FY * TILE });
    expect(until(sim, () => !beast.passengers.length, 600)).toBeGreaterThan(0);
    expect(crew.filter((u) => at(u)[0] > 9)).toHaveLength(6);
  });

  it('rolls over infantry and small walls like every T3 unit', () => {
    expect(unitDef('kraken').flags).toEqual(expect.arrayContaining(['crushes', 'crushesWalls']));
  });

  it('pulls the three enemies nearest to where the hooks land right up to it', () => {
    expect(unitDef('kraken').abilities[0]).toMatchObject({ id: 'grapple', targeting: 'point', range: 8, cooldownSec: 20, hostile: true });
    const { sim, w, beast, grab, spent } = deep();
    const near = [dummy(w, 'rifleman', 7), dummy(w, 'battle_tank', 6, 1), dummy(w, 'artillery_truck', 7, -1)];
    const fourth = dummy(w, 'rifleman', 5.2, -1.8);
    const behind = dummy(w, 'rifleman', -4);
    const own = dummy(w, 'deckhand', 6.5, 0.5, 0);
    see(w);
    grab(7);
    run(sim, 40);
    expect(spent()).toBe(true);
    for (const u of near) {
      expect(apart(beast, u), u.def).toBeLessThan(2.8);
      expect(apart(beast, u), u.def).toBeGreaterThan(1.8);
    }
    expect([moved(fourth, 5.2, -1.8), moved(behind, -4), moved(own, 6.5, 0.5)]).toEqual([false, false, false]);
  });

  it('shows up whoever hid nearby once it is hooked', () => {
    const { sim, w, grab } = deep();
    const lurker = dummy(w, 'cutthroat', 6);
    applyStatus(w, lurker, 'revealed', 1, 25);
    run(sim, 21);
    grab(6);
    run(sim, 8);
    expect([hasStatus(lurker, 'revealed'), moved(lurker, 6), isStealthed(w, lurker)]).toEqual([false, true, false]);
  });

  it('leaves T3 units and aircraft where they are, and isn\'t wasted on an empty spot', () => {
    const { sim, w, grab, spent } = deep();
    // (Nobody sees the Cutthroat, so that hooking it doesn't tell where it is.)
    const [titan, plane, hidden] = [dummy(w, 'titan_walker', 6), dummy(w, 'gunship', 6, 2), dummy(w, 'cutthroat', 6, -1)];
    run(sim, 25);
    grab(6);
    expect(said(collect(sim, 30, () => true), 'Invalid target.')).toBe(true);
    expect(spent()).toBe(false);
    expect([moved(titan, 6), moved(plane, 6, 2), moved(hidden, 6, -1)]).toEqual([false, false, false]);
  });

  it('reaches 8 tiles, no farther, and waits for the weapons to be free', () => {
    const far = deep();
    const u = dummy(far.w, 'rifleman', 9.5);
    see(far.w);
    far.grab(7.5); // its spot is in reach, the Rifleman isn't
    run(far.sim, 30);
    expect(far.spent()).toBe(false);
    expect(moved(u, 9.5)).toBe(false);
    const grace = deep(false);
    const v = dummy(grace.w, 'rifleman', 5);
    see(grace.w);
    grace.grab(5);
    run(grace.sim, 30);
    expect(grace.spent()).toBe(false);
    expect(moved(v, 5)).toBe(false);
  });
});
