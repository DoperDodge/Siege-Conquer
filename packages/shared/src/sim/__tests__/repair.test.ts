// Repair Depots and Airpads (§9.2): 3% HP/s for a quarter of the unit's price, out of combat only, and the order that
// sends hurt units there.
import { describe, expect, it } from 'vitest';
import { SUB_PER_TILE } from '../../math/fixed';
import { UF, buildView } from '../../net/view';
import type { Sim } from '../sim';
import type { Structure, Unit } from '../types';
import { addStructure, spawnUnit } from '../world';
import { commander, core, placeUnit, player, rich, run, testSim, wire } from './helpers';

const SEC = 20;

/** A powered Depot (or other structure) 8 tiles right of player 0's Core, in a match where everybody is rich. */
function base(def = 'repair_depot', opts: Parameters<typeof testSim>[0] = {}) {
  const sim = testSim(opts);
  for (const p of sim.world.players) rich(sim.world, p.id);
  const at = core(sim);
  const depot = wire(sim.world, addStructure(sim.world, def, 0, at.tx + 8, at.ty, 0, 'active'));
  return { sim, depot };
}

/** A unit `dx` tiles right of the Depot's right edge, at `pct` % of its HP. */
function hurt(sim: Sim, depot: Structure, def: string, dx = 2, pct = 50, owner = 0, dy = 1): Unit {
  const u = spawnUnit(sim.world, def, owner, 0, 0);
  placeUnit(u, depot.tx + depot.w - 1 + dx, depot.ty + dy);
  u.hp = Math.floor((u.maxHp * pct) / 100);
  u.stance = 'hold_fire';
  return u;
}

describe('Repair Depot (§9.2)', () => {
  it('mends vehicles, aircraft and infantry 3% a second, for a quarter of their price per full repair', () => {
    const { sim, depot } = base();
    const tank = hurt(sim, depot, 'battle_tank', 2, 1);
    const jet = hurt(sim, depot, 'strike_jet', 3, 50, 0, 0);
    const rifle = hurt(sim, depot, 'rifleman', 1, 50, 0, 2);
    // Money only moves for the repairs in this measurement.
    const p = player(sim);
    const income = () => p.stats.cashEarned as number;
    const cash = p.cash - income();
    run(sim, 10 * SEC);
    expect(tank.hp).toBe(7 + 10 * 22);
    expect(jet.hp).toBe(125 + 10 * 7);
    expect(rifle.hp).toBe(50 + 10 * 3);
    run(sim, 40 * SEC);
    expect([tank, jet, rifle].map((u) => u.hp === u.maxHp)).toEqual([true, true, true]);
    // 25% of $900 × 743/750, $1,000 × 1/2 and $100 × 1/2, rounded down step by step.
    const paid = cash - (p.cash - income());
    expect(paid / 1000).toBeGreaterThan(360.3);
    expect(paid / 1000).toBeLessThanOrEqual(360.4);
  });

  it('waits until a unit is out of the fight: neither hit nor firing for 5 s', () => {
    const { sim, depot } = base();
    const u = hurt(sim, depot, 'battle_tank');
    const v = hurt(sim, depot, 'battle_tank', 3, 50, 0, 0);
    u.lastDamagedTick = sim.world.tick;
    v.lastFiredTick = sim.world.tick;
    run(sim, 4 * SEC);
    expect([u.hp, v.hp]).toEqual([375, 375]);
    run(sim, 3 * SEC);
    expect(u.hp).toBeGreaterThan(375);
    expect(v.hp).toBeGreaterThan(375);
  });

  it('reaches 4 tiles from its edge, and only its own side', () => {
    const { sim, depot } = base('repair_depot', { factions: ['bulwark', 'voltwrights', 'plunder'] });
    sim.world.players[1].team = 0; // an ally
    const near = hurt(sim, depot, 'gun_buggy', 4);
    const far = hurt(sim, depot, 'gun_buggy', 6);
    const ally = hurt(sim, depot, 'gun_buggy', 2, 50, 1, 0);
    const foe = hurt(sim, depot, 'gun_buggy', 2, 50, 2, 2);
    const [mine, theirs] = [player(sim, 0), player(sim, 1)].map((p) => p.cash - (p.stats.cashEarned as number));
    run(sim, 3 * SEC);
    expect(near.hp).toBeGreaterThan(140);
    expect(ally.hp).toBe(near.hp);
    expect([far.hp, foe.hp]).toEqual([140, 140]);
    // Everyone who sees them sees who is being mended (the sparkles).
    const mending = (u: Unit) => (buildView(sim.world, 0).units.find((v) => v.id === u.id)!.flags & UF.MENDING) !== 0;
    expect([near, ally, far, foe].map(mending)).toEqual([true, true, false, false]);
    // An ally pays for its own repairs.
    const spent = (pid: number, before: number) => before - (player(sim, pid).cash - (player(sim, pid).stats.cashEarned as number));
    expect(spent(1, theirs)).toBeGreaterThan(0);
    expect(spent(0, mine)).toBe(spent(1, theirs));
  });

  it('mends the commander for free while it hovers there', () => {
    const { sim, depot } = base();
    const u = commander(sim);
    placeUnit(u, depot.tx + depot.w + 1, depot.ty);
    u.hp = 200;
    const p = player(sim);
    const before = p.cash - (p.stats.cashEarned as number);
    run(sim, 5 * SEC);
    expect(u.hp).toBe(200 + 5 * Math.floor(u.maxHp * 0.03));
    expect(p.cash - (p.stats.cashEarned as number)).toBe(before);
  });

  it('works slower on low power and not at all when off, and two of them are no faster than one', () => {
    const { sim, depot } = base();
    const w = sim.world;
    const u = hurt(sim, depot, 'battle_tank');
    const second = wire(w, addStructure(w, 'repair_depot', 0, depot.tx + 6, depot.ty, 0, 'active'));
    run(sim, 10 * SEC);
    expect(u.hp).toBe(375 + 10 * 22);
    second.on = false;
    depot.on = false;
    const hp = u.hp;
    run(sim, 3 * SEC);
    expect(u.hp).toBe(hp);
    // A Core makes 10 PU; this much more demand leaves the Grid well short.
    depot.on = true;
    for (let i = 0; i < 4; i++) wire(w, addStructure(w, 'locator_array', 0, depot.tx, depot.ty + 5 + i * 4, 0, 'active'));
    run(sim, 10 * SEC);
    expect(u.hp).toBeGreaterThan(hp);
    expect(u.hp).toBeLessThan(hp + 6 * 22);
  });

  it('stops when the money runs out, and says so', () => {
    const { sim, depot } = base();
    const u = hurt(sim, depot, 'battle_tank');
    const p = player(sim);
    p.cash = 0;
    // The Core's stipend trickles in every tick.
    const lines = run(sim, 1).concat(run(sim, SEC));
    expect(u.hp - 375).toBeLessThanOrEqual(22);
    p.cash = -10_000_000;
    lines.push(...run(sim, 2 * SEC));
    expect(lines).toContain('Insufficient funds.');
    const hp = u.hp;
    p.cash = 1_000_000;
    run(sim, 2 * SEC);
    expect(u.hp).toBeGreaterThan(hp);
  });
});

describe('Airpad repairs (§9.2)', () => {
  it('takes aircraft only, 4 at a time', () => {
    const { sim, depot } = base('airpad');
    const jets = Array.from({ length: 6 }, (_, i) => hurt(sim, depot, 'strike_jet', 1 + (i % 3), 50, 0, i < 3 ? 0 : 2));
    const tank = hurt(sim, depot, 'battle_tank', 4, 50, 0, 1);
    run(sim, 3 * SEC);
    expect(jets.map((j) => j.hp > 125)).toEqual([true, true, true, true, false, false]);
    expect(tank.hp).toBe(375);
    // The others get their turn once the first four are whole.
    run(sim, 40 * SEC);
    expect(jets.every((j) => j.hp === j.maxHp)).toBe(true);
  });
});

describe('the repair order', () => {
  const send = (sim: Sim, units: Unit[], target: Structure, queue = false) => sim.command(0, { t: 'repair', units: units.map((u) => u.id), target: target.id, queue });

  it('a hurt platoon walks to the Depot, finds room and stays until it is whole', () => {
    const { sim, depot } = base();
    const tanks = Array.from({ length: 16 }, (_, i) => hurt(sim, depot, 'battle_tank', 24 + (i % 4) * 1.5, 40, 0, Math.floor(i / 4) * 2 - 3));
    const whole = hurt(sim, depot, 'battle_tank', 30, 100, 0, 12);
    const at = { x: whole.x, y: whole.y };
    send(sim, [...tanks, whole], depot);
    run(sim, 30 * SEC);
    const reach = (u: Unit) => Math.max(Math.abs(u.x - depot.x), Math.abs(u.y - depot.y)) / SUB_PER_TILE;
    expect(tanks.filter((u) => reach(u) > 1.5 + 4).length).toBe(0);
    expect(tanks.every((u) => u.hp > 300 && u.order?.k === 'repair')).toBe(true);
    run(sim, 25 * SEC);
    expect(tanks.every((u) => u.hp === u.maxHp && u.order === null)).toBe(true);
    // Whole units don't go.
    expect({ x: whole.x, y: whole.y }).toEqual(at);
  });

  it('goes on to the next waypoint once whole, and gives up when the Depot falls', () => {
    const { sim, depot } = base();
    const u = hurt(sim, depot, 'gun_buggy', 10, 80);
    const v = hurt(sim, depot, 'gun_buggy', 10, 20, 0, 3);
    send(sim, [u, v], depot);
    const goal = { x: u.x + 12 * SUB_PER_TILE, y: u.y };
    sim.command(0, { t: 'move', units: [u.id], x: goal.x, y: goal.y, queue: true });
    run(sim, 25 * SEC);
    expect(u.hp).toBe(u.maxHp);
    expect(Math.abs(u.x - goal.x)).toBeLessThan(SUB_PER_TILE);
    expect(v.order?.k).toBe('repair');
    depot.hp = 0;
    run(sim, 2);
    expect(v.order).toBeNull();
    expect(v.hp).toBeLessThan(v.maxHp);
  });

  it('is refused at structures that mend nothing, at unfinished ones and at an enemy’s', () => {
    const { sim, depot } = base();
    const w = sim.world;
    const u = hurt(sim, depot, 'battle_tank', 8);
    const theirs = addStructure(w, 'repair_depot', 1, depot.tx, depot.ty + 10, 0, 'active');
    const pad = addStructure(w, 'airpad', 0, depot.tx, depot.ty + 20, 0, 'active');
    const plan = addStructure(w, 'repair_depot', 0, depot.tx, depot.ty - 10, 0, 'plan');
    for (const s of [theirs, pad, plan, core(sim)]) {
      send(sim, [u], s);
      run(sim, 2);
      expect(u.order, s.def).toBeNull();
    }
    send(sim, [u], depot);
    run(sim, 2);
    expect(u.order?.k).toBe('repair');
  });
});
