// The VOLTWRIGHTS' army (§15.5): machines that run on the Grid, and what the Grid does for them.
import { describe, expect, it } from 'vitest';
import type { FactionId } from '../../data/types';
import { TICK_RATE } from '../../math/fixed';
import { SF, UF, buildView } from '../../net/view';
import { stopMoving } from '../nav';
import { applyStatus, hasStatus } from '../status';
import { placeBuilt } from '../systems/construction';
import type { Sim } from '../sim';
import type { Structure, Unit, World } from '../types';
import { PLAIN, core, run, see, wire } from './helpers';
import { FX, FY, TILE, apart, at, dummy, openField, unit } from './plunder_helpers';

const VOLT: FactionId = 'voltwrights';
const T = TICK_RATE;

/** The Voltwrights (P0) in the open field, far from their Grid, against a faction without traits. */
const field = (factions: FactionId[] = [VOLT, PLAIN]) => openField(factions);
/** How full its battery is, as its owner sees it: 0..100, or −1 for what has none. */
const charge = (w: World, u: Unit, pid = 0) => buildView(w, pid).units.find((v) => v.id === u.id)!.charge;
const drained = (u: Unit) => hasStatus(u, 'drained');
/** Use up what is left in its battery. */
const empty = (u: Unit) => void (u.fx.charge = 0);
/** Tiles a second on a straight road to the east. */
function pace(sim: Sim, u: Unit): number {
  sim.command(u.owner, { t: 'move', units: [u.id], x: u.x + 30 * TILE, y: u.y });
  run(sim, T);
  const from = { x: u.x, y: u.y };
  run(sim, 2 * T);
  return apart(u, from) / 2;
}

describe('Electric Army', () => {
  it('runs for 120 seconds of driving away from a power field', () => {
    const { sim, w } = field();
    const tank = unit(w, 'tesla_tank', 0);
    expect(charge(w, tank)).toBe(100);
    sim.command(0, { t: 'patrol', units: [tank.id], x: tank.x + 20 * TILE, y: tank.y });
    run(sim, 60 * T);
    expect(Math.abs(charge(w, tank) - 50)).toBeLessThanOrEqual(1);
    run(sim, 58 * T);
    expect(drained(tank)).toBe(false);
    run(sim, 4 * T);
    expect([drained(tank), charge(w, tank)]).toEqual([true, 0]);
  });

  it('or of shooting; standing still costs nothing, nor does a ride', () => {
    const { sim, w } = field();
    const [gun, idle, rider] = [unit(w, 'tesla_tank', 0), unit(w, 'tesla_tank', 0, 0, 20), unit(w, 'coil_rover', 0, 0, 30)];
    gun.stance = 'hold';
    dummy(w, 'battle_tank', 4);
    const lifter = unit(w, 'skylifter', 0, 1, 30);
    sim.command(0, { t: 'enter', units: [rider.id], target: lifter.id });
    run(sim, 2 * T);
    expect(rider.inside).toBe(lifter.id);
    rider.cooldowns = [10]; // it had just fired
    const had = [idle, rider].map((u) => charge(w, u));
    sim.command(0, { t: 'patrol', units: [lifter.id], x: lifter.x + 20 * TILE, y: lifter.y });
    run(sim, 60 * T);
    expect(Math.abs(charge(w, gun) - 50)).toBeLessThanOrEqual(3);
    expect([idle, rider].map((u) => charge(w, u))).toEqual(had);
    expect(charge(w, lifter)).toBeLessThan(55);
  });

  it('with an empty battery they drive and fire at half the rate', () => {
    const { sim, w } = field();
    const [full, out] = [unit(w, 'tesla_tank', 0, 0, -10), unit(w, 'tesla_tank', 0, 0, 10)];
    empty(out);
    expect(pace(sim, full)).toBeCloseTo(1.6, 1);
    expect(pace(sim, out)).toBeCloseTo(0.8, 1);
    const shots = (u: Unit) => {
      stopMoving(w, u);
      u.fx.scripted = true;
      const t = dummy(w, 'gun_buggy', at(u)[0] + 4, at(u)[1]);
      see(w);
      u.targetId = t.id;
      run(sim, 30 * T);
      u.targetId = 0;
      return (t.maxHp - t.hp) / u.fx.perShot;
    };
    for (const u of [full, out]) u.fx.perShot = 53;
    expect(Math.abs(shots(full) - 20)).toBeLessThanOrEqual(1);
    empty(out);
    expect(Math.abs(shots(out) - 10)).toBeLessThanOrEqual(1);
  });

  it('is full again after 10 seconds in a power field, and never short of anything in there', () => {
    const { sim, w } = field();
    wire(w, placeBuilt(w, 'power_node', 0, FX, FY - 2));
    const tank = unit(w, 'tesla_tank', 0);
    empty(tank);
    run(sim, 1);
    expect(drained(tank)).toBe(false);
    run(sim, 5 * T - 1);
    expect(charge(w, tank)).toBe(50);
    run(sim, 5 * T);
    expect(charge(w, tank)).toBe(100);
  });

  /** Does a vehicle get power this many tiles east of `from`? */
  const gets = (sim: Sim, from: { x: number; y: number }, tiles: number) => {
    const u = unit(sim.world, 'scout_bike', 0, from.x / TILE - FX + tiles, from.y / TILE - FY);
    u.fx.scripted = true;
    empty(u);
    run(sim, T);
    return u.fx.charge > 0;
  };

  it('a field reaches as far as its nodes do, the Core counting as a Power Node', () => {
    const { sim, w } = field();
    const lit = (def: string, dx: number) => wire(w, placeBuilt(w, def, 0, FX + dx, FY));
    const reaches = (s: Structure, r: number) => [gets(sim, s, r - 0.1), gets(sim, s, r + 0.1)];
    expect(reaches(lit('power_node', 0), 11.2)).toEqual([true, false]);
    const [n, m] = [core(sim), { x: 0, y: 0 }];
    m.x = (n.tx + 2) * TILE;
    m.y = (n.ty + 2) * TILE;
    expect([gets(sim, m, 11.1), gets(sim, m, 11.3)]).toEqual([true, false]);
    expect(reaches(lit('conductor_tower', -100), 25.6)).toEqual([true, false]);
    expect(gets(sim, lit('depot', 60), 2)).toBe(false); // just a building
  });

  it('only with power on them', () => {
    const { sim, w } = field();
    const n = placeBuilt(w, 'power_node', 0, FX, FY);
    expect(gets(sim, n, 3)).toBe(false);
    wire(w, n);
    expect(gets(sim, n, 3)).toBe(true);
    applyStatus(w, n, 'emp', 1, 10 * T);
    expect(gets(sim, n, 3)).toBe(false);
  });

  it('a Coil Rover makes one of 8 tiles once it has been parked for a second', () => {
    const { sim, w } = field();
    const rover = unit(w, 'coil_rover', 0);
    run(sim, T);
    expect([gets(sim, rover, 7.9), gets(sim, rover, 8.1)]).toEqual([true, false]);
    sim.command(0, { t: 'move', units: [rover.id], x: rover.x, y: rover.y + 25 * TILE });
    run(sim, T);
    const beside = unit(w, 'scout_bike', 0, 1);
    beside.fx.scripted = true;
    empty(beside);
    run(sim, T);
    expect(beside.fx.charge).toBe(0);
    // An EMP puts it out like everything else.
    const other = unit(w, 'coil_rover', 0, -30);
    run(sim, 2 * T);
    applyStatus(w, other, 'emp', 1, 5 * T);
    expect(gets(sim, other, 3)).toBe(false);
  });

  it('allies run each other\'s, enemies don\'t', () => {
    const { sim, w } = field([VOLT, VOLT, VOLT]);
    w.players[2].team = 0;
    const nodes = [1, 2].map((pid) => wire(w, placeBuilt(w, 'power_node', pid, FX + 40 * (pid - 1), FY)));
    const rovers = [1, 2].map((pid) => unit(w, 'coil_rover', pid, 40 * (pid - 1), 30));
    for (const r of rovers) r.stance = 'hold_fire';
    run(sim, T);
    expect([...nodes, ...rovers].map((e) => gets(sim, e, 5))).toEqual([false, true, false, true]);
  });

  it('is what a War Factory and an Airpad make: no infantry, no Harvesters, no Guardians, no ship; and nobody else\'s', () => {
    const { w } = field();
    const on = (def: string, pid = 0) => charge(w, unit(w, def, pid), pid) >= 0;
    for (const def of ['tesla_tank', 'coil_rover', 'scout_bike', 'skylifter', 'stormcrow', 'thunder_walker']) expect(on(def), def).toBe(true);
    for (const def of ['arc_trooper', 'linesman', 'harvester', 'constructor_drone', 'warden_mech', 'commander_t1']) expect(on(def), def).toBe(false);
    expect(on('battle_tank', 1)).toBe(false);
  });

  it('how much is left only their own side is told', () => {
    const { w } = field([VOLT, PLAIN, PLAIN]);
    w.players[2].team = 0;
    const tank = unit(w, 'tesla_tank', 0);
    for (const pid of [1, 2]) unit(w, 'rifleman', pid, 2);
    see(w);
    expect([0, 1, 2].map((pid) => charge(w, tank, pid))).toEqual([100, -1, 100]);
  });
});

describe('where there is power, for whoever looks', () => {
  const live = (w: World, s: Structure, pid = 0) => {
    const o = buildView(w, pid).structures.find((x) => x.id === s.id);
    return o && (o.flags & SF.LIVE) !== 0;
  };
  const pylon = (w: World, u: Unit, pid = 0) => (buildView(w, pid).units.find((x) => x.id === u.id)!.flags & UF.PYLON) !== 0;

  it('a node is live while there is power on it, and so is the Core: what a field goes out from', () => {
    const { sim, w } = field();
    const n = placeBuilt(w, 'power_node', 0, FX, FY);
    const depot = placeBuilt(w, 'depot', 0, FX + 3, FY);
    const now = () => [core(sim), n, depot].map((s) => live(w, s));
    run(sim, 1);
    expect(now()).toEqual([true, false, false]);
    for (const s of [n, depot]) wire(w, s);
    run(sim, 1);
    expect(now()).toEqual([true, true, false]);
    applyStatus(w, n, 'emp', 1, 10 * T);
    expect(now()).toEqual([true, false, false]);
  });

  it('whoever sees the node sees that; other factions\' have no such fields', () => {
    const { sim, w } = field([VOLT, PLAIN]);
    const nodes = [0, 1].map((pid) => wire(w, placeBuilt(w, 'power_node', pid, FX + 4 * pid, FY)));
    run(sim, 1);
    expect(nodes.map((n) => live(w, n, 1))).toEqual([undefined, false]);
    for (const pid of [0, 1]) unit(w, 'rifleman', pid, 2, 3);
    see(w);
    expect([0, 1].map((pid) => nodes.map((n) => live(w, n, pid)))).toEqual([[true, false], [true, false]]);
  });

  it('a Coil Rover is a pylon once it is parked, for everybody', () => {
    const { sim, w } = field();
    const rover = unit(w, 'coil_rover', 0);
    const foe = unit(w, 'rifleman', 1, 3);
    foe.stance = rover.stance = 'hold_fire';
    see(w);
    const now = () => [0, 1].map((pid) => pylon(w, rover, pid));
    run(sim, T);
    expect([now(), pylon(w, foe, 1)]).toEqual([[true, true], false]);
    sim.command(0, { t: 'move', units: [rover.id], x: rover.x + 6 * TILE, y: rover.y });
    run(sim, 5);
    expect(now()).toEqual([false, false]);
  });
});

describe('Brownouts', () => {
  it('its troops slow down as far as the Main Grid is short of power', () => {
    const { sim, w } = field();
    const at0 = (['arc_trooper', 'tesla_tank', 'skylifter', 'harvester'] as const).map((def, i) => unit(w, def, 0, 0, 5 * i));
    const paces = () => at0.map((u) => Math.round(pace(sim, u) * 10) / 10);
    expect(paces()).toEqual([1.4, 1.6, 3, 1.4]);
    // 20 PU/s wanted, the Core gives 10.
    for (let i = 0; i < 10; i++) wire(w, placeBuilt(w, 'barracks', 0, 30 + 3 * i, 30));
    expect(paces()).toEqual([0.7, 0.8, 1.5, 1.4]);
    const theirs = unit(w, 'battle_tank', 1, 0, 40);
    theirs.stance = 'hold_fire';
    expect(pace(sim, theirs)).toBeCloseTo(1.6, 1);
  });
});
