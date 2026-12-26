// Unit behavior (§11.6 orders & stances, §10.3 Guardians, §11.3 Engineers, §11.9 transports, §13.2 claims).
import { describe, expect, it } from 'vitest';
import { unitDef } from '../../data/registry';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { currentGoal, isMoving } from '../nav';
import { dist2ToRect } from '../targeting';
import type { Pickup, Unit, World } from '../types';
import { placeBuilt } from '../systems/construction';
import { addStructure, spawnUnit } from '../world';
import { collect, core, placeUnit, player, run, see, testSim, weaponsFree } from './helpers';

/** An open field far from both cores (P0 core at 60,60; P1 at 190,190). */
const FX = 120;
const FY = 120;
const TILE = SUB_PER_TILE;

function unitAt(w: World, def: string, owner: number, tx: number, ty: number): Unit {
  const u = spawnUnit(w, def, owner, 0, 0);
  placeUnit(u, tx, ty);
  return u;
}

function setup(live = true) {
  const sim = testSim();
  const w = sim.world;
  if (live) weaponsFree(w);
  return { sim, w };
}

const tileX = (u: Unit) => Math.floor(u.x / TILE);
const tileY = (u: Unit) => Math.floor(u.y / TILE);
const distTiles = (u: Unit, tx: number, ty: number) => Math.hypot(u.x / TILE - tx, u.y / TILE - ty);
const idle = (u: Unit) => !u.order && !isMoving(u);

/** Step until `done` or `max` ticks; returns ticks used. */
function until(sim: ReturnType<typeof testSim>, done: () => boolean, max: number): number {
  for (let i = 1; i <= max; i++) {
    sim.step();
    if (done()) return i;
  }
  return -1;
}

describe('orders (§11.6)', () => {
  it('move, then a queued waypoint, then idle at the last one', () => {
    const { sim, w } = setup();
    const u = unitAt(w, 'rifleman', 0, FX, FY);
    sim.command(0, { t: 'move', units: [u.id], x: (FX + 8) * TILE + TILE / 2, y: FY * TILE + TILE / 2 });
    sim.command(0, { t: 'move', units: [u.id], x: (FX + 8) * TILE + TILE / 2, y: (FY + 5) * TILE + TILE / 2, queue: true });
    run(sim, 1);
    expect(u.order?.k).toBe('move');
    expect(u.queue.length).toBe(1);
    expect(until(sim, () => idle(u), 600)).toBeGreaterThan(0);
    expect(distTiles(u, FX + 8.5, FY + 5.5)).toBeLessThan(1);
    expect(u.queue.length).toBe(0);
  });

  it('formation moves keep the layout and travel at the slowest member speed', () => {
    const { sim, w } = setup();
    const slow = unitAt(w, 'rifleman', 0, FX, FY);
    const fast = unitAt(w, 'gun_buggy', 0, FX, FY + 3);
    sim.command(0, { t: 'move', units: [slow.id, fast.id], x: (FX + 10) * TILE, y: (FY + 2) * TILE, formation: true });
    run(sim, 1);
    expect(slow.order).toMatchObject({ k: 'move', cap: slow.speed });
    expect(fast.order).toMatchObject({ k: 'move', cap: slow.speed });
    // Goals keep the 3-tile vertical spacing.
    const o1 = slow.order as { y: number };
    const o2 = fast.order as { y: number };
    expect(o2.y - o1.y).toBe(3 * TILE);
    run(sim, 40);
    // The buggy (2.8 t/s) is held to the rifleman's 1.4 t/s.
    expect(Math.abs(fast.x - slow.x)).toBeLessThan(TILE);
  });

  it('plain group moves pack the group together around the point', () => {
    const { sim, w } = setup();
    const a = unitAt(w, 'rifleman', 0, FX, FY);
    const b = unitAt(w, 'rifleman', 0, FX, FY + 12);
    sim.command(0, { t: 'move', units: [a.id, b.id], x: (FX + 6) * TILE, y: (FY + 6) * TILE });
    run(sim, 1);
    const ga = a.order as { y: number };
    const gb = b.order as { y: number };
    expect(gb.y - ga.y).toBeLessThanOrEqual(2 * TILE);
    expect(gb.y).toBeGreaterThan(ga.y); // same layout, just packed
  });

  it('attack: chases a target out of range and kills it, then idles', () => {
    const { sim, w } = setup();
    const u = unitAt(w, 'gun_buggy', 0, FX, FY);
    const t = unitAt(w, 'rifleman', 1, FX + 8, FY); // seen (vision 9), out of range (6)
    t.stance = 'hold_fire';
    see(w);
    sim.command(0, { t: 'attack', units: [u.id], target: t.id });
    expect(until(sim, () => !w.units.has(t.id), 400)).toBeGreaterThan(0);
    run(sim, 2);
    expect(u.order).toBeNull();
    expect(u.x).toBeGreaterThan((FX + 1) * TILE); // it closed in
  });

  it('force-move ignores enemies; attack-move stops to fight and then carries on', () => {
    const { sim, w } = setup();
    const forced = unitAt(w, 'gun_buggy', 0, FX, FY);
    const am = unitAt(w, 'gun_buggy', 0, FX, FY + 2);
    const foe = unitAt(w, 'rifleman', 1, FX + 8, FY + 1);
    foe.stance = 'hold_fire';
    foe.maxHp = foe.hp = 2000; // tough enough to see both behaviors
    see(w);
    const dest = (FX + 20) * TILE;
    sim.command(0, { t: 'move', units: [forced.id], x: dest, y: FY * TILE + TILE / 2, force: true });
    sim.command(0, { t: 'move', units: [am.id], x: dest, y: (FY + 2) * TILE + TILE / 2, attackMove: true });
    run(sim, 80);
    expect(forced.targetId).toBe(0);
    expect(am.targetId).toBe(foe.id);
    expect(am.x).toBeLessThan((FX + 12) * TILE); // holding to shoot
    foe.hp = 1;
    expect(until(sim, () => idle(am), 400)).toBeGreaterThan(0);
    expect(w.units.has(foe.id)).toBe(false);
    expect(distTiles(am, FX + 20, FY + 2.5)).toBeLessThan(1);
  });

  it('attack-ground fires at a point until told otherwise', () => {
    const { sim, w } = setup();
    const art = unitAt(w, 'artillery_truck', 0, FX, FY);
    const x = (FX + 10) * TILE;
    const y = FY * TILE;
    sim.command(0, { t: 'attack_ground', units: [art.id], x, y });
    const shells = collect(sim, 140, (e) => e.t === 'fx' && e.id === 'howitzer');
    expect(shells.length).toBeGreaterThanOrEqual(2);
    expect(art.fx.groundTarget).toEqual({ x, y });
    sim.command(0, { t: 'stop', units: [art.id] });
    run(sim, 1);
    expect(art.fx.groundTarget).toBeUndefined();
    expect(art.order).toBeNull();
  });

  it('patrol walks back and forth', () => {
    const { sim, w } = setup();
    const u = unitAt(w, 'gun_buggy', 0, FX, FY);
    sim.command(0, { t: 'patrol', units: [u.id], x: (FX + 8) * TILE + TILE / 2, y: FY * TILE + TILE / 2 });
    let maxX = 0;
    let backHome = false;
    for (let i = 0; i < 300; i++) {
      sim.step();
      maxX = Math.max(maxX, u.x);
      if (maxX > (FX + 7.5) * TILE && u.x < (FX + 1) * TILE) backHome = true;
    }
    expect(maxX).toBeGreaterThan((FX + 7.5) * TILE);
    expect(backHome).toBe(true);
    expect(u.order?.k).toBe('patrol');
  });

  it('guard order escorts a unit and fights near it', () => {
    const { sim, w } = setup();
    const vip = unitAt(w, 'rifleman', 0, FX, FY);
    vip.fx.scripted = true;
    const escort = unitAt(w, 'gun_buggy', 0, FX - 6, FY);
    sim.command(0, { t: 'guard', units: [escort.id], target: vip.id });
    run(sim, 60);
    expect(distTiles(escort, vip.x / TILE, vip.y / TILE)).toBeLessThanOrEqual(3);
    const foe = unitAt(w, 'rifleman', 1, FX + 7, FY);
    foe.stance = 'hold_fire';
    see(w);
    run(sim, 12);
    expect(escort.targetId).toBe(foe.id);
  });

  it('stop clears orders and the queue', () => {
    const { sim, w } = setup();
    const u = unitAt(w, 'rifleman', 0, FX, FY);
    sim.command(0, { t: 'move', units: [u.id], x: (FX + 10) * TILE, y: FY * TILE });
    sim.command(0, { t: 'move', units: [u.id], x: (FX + 10) * TILE, y: (FY + 9) * TILE, queue: true });
    run(sim, 10);
    sim.command(0, { t: 'stop', units: [u.id] });
    run(sim, 1);
    expect(u.order).toBeNull();
    expect(u.queue.length).toBe(0);
    expect(isMoving(u)).toBe(false);
  });
});

describe('a whole group gets into range (§11.6, §21.6)', () => {
  /** An enemy building that lasts, and `n` units in rows of `wide`, `gap` tiles west of it, told to attack it. */
  function siege(def: string, n: number, wide: number, gap = 14) {
    const { sim, w } = setup();
    const t = addStructure(w, 'war_factory', 1, FX + 20, FY, 0, 'active');
    t.maxHp = t.hp = 90_000;
    const units: Unit[] = [];
    for (let i = 0; i < n; i++) units.push(unitAt(w, def, 0, FX + 20 - gap - Math.floor(i / wide), FY - (wide >> 1) + (i % wide)));
    unitAt(w, 'scout_bike', 0, FX + 21, FY + 5).stance = 'hold_fire'; // sees it for them
    see(w);
    sim.command(0, { t: 'attack', units: units.map((u) => u.id), target: t.id });
    const range = unitDef(def).weapons[0].range * TILE;
    return { sim, w, t, units, inRange: () => units.filter((u) => dist2ToRect(u.x, u.y, t) <= range * range).length };
  }

  it('a column of tanks: those behind drive around the ones that already shoot', () => {
    const { sim, inRange } = siege('battle_tank', 4, 1);
    run(sim, 14 * 20);
    expect(inRange()).toBe(4);
  });

  it('thirty tanks: nobody is left standing behind the others', () => {
    const { sim, t, inRange } = siege('battle_tank', 30, 5);
    run(sim, 25 * 20);
    expect(inRange()).toBeGreaterThanOrEqual(29);
    // And they really shoot: 35 DPS × 80% against a structure each (§11.2).
    const hp = t.hp;
    run(sim, 10 * 20);
    expect((hp - t.hp) / 10).toBeGreaterThan(30 * 28 * 0.9);
  });

  it('aims for the near side of a big building, not for a place behind it', () => {
    const { sim, t, units } = siege('rifleman', 3, 3);
    run(sim, 2);
    for (const u of units) expect(currentGoal(u)!.x).toBeLessThan(t.x);
  });
});

describe('stances (§11.6)', () => {
  it('guard (default): engages within 8 tiles, then walks back to its post', () => {
    const { sim, w } = setup();
    const u = unitAt(w, 'gun_buggy', 0, FX, FY);
    expect(u.stance).toBe('guard');
    const foe = unitAt(w, 'rifleman', 1, FX + 8, FY);
    foe.stance = 'hold_fire';
    foe.fx.scripted = true;
    see(w);
    run(sim, 12);
    expect(u.targetId).toBe(foe.id);
    expect(until(sim, () => !w.units.has(foe.id), 300)).toBeGreaterThan(0);
    expect(until(sim, () => distTiles(u, FX + 0.5, FY + 0.5) < 1.5 && !isMoving(u), 300)).toBeGreaterThan(0);
  });

  it('guard gives up a chase past its leash; aggressive keeps chasing', () => {
    const { sim, w } = setup();
    const guard = unitAt(w, 'gun_buggy', 0, FX, FY);
    const aggro = unitAt(w, 'gun_buggy', 0, FX, FY + 30);
    aggro.stance = 'aggressive';
    const runA = unitAt(w, 'battle_tank', 1, FX + 7, FY);
    const runB = unitAt(w, 'battle_tank', 1, FX + 7, FY + 30);
    for (const r of [runA, runB]) {
      r.fx.scripted = true;
      r.maxHp = r.hp = 100_000;
      r.stance = 'hold_fire';
      r.order = { k: 'move', x: (FX + 60) * TILE, y: r.y, force: true };
    }
    see(w);
    // Scripted fleeing: push the runners east 0.06 tiles/tick (slower than a buggy).
    for (let i = 0; i < 400; i++) {
      runA.x += 250;
      runB.x += 250;
      sim.step();
    }
    expect(distTiles(guard, FX + 0.5, FY + 0.5)).toBeLessThan(3);
    expect(guard.targetId).toBe(0);
    expect(aggro.x).toBeGreaterThan((FX + 15) * TILE);
    expect(aggro.targetId).toBe(runB.id);
  });

  it('hold ground never moves but shoots what is in range; hold fire never auto-fires', () => {
    const { sim, w } = setup();
    const hold = unitAt(w, 'rifleman', 0, FX, FY);
    hold.stance = 'hold';
    const quiet = unitAt(w, 'rifleman', 0, FX, FY + 20);
    quiet.stance = 'hold_fire';
    const far = unitAt(w, 'battle_tank', 1, FX + 7, FY);
    const near = unitAt(w, 'battle_tank', 1, FX + 3, FY + 20);
    for (const f of [far, near]) {
      f.fx.scripted = true;
      f.stance = 'hold_fire';
    }
    see(w);
    const x0 = hold.x;
    run(sim, 40);
    expect(hold.x).toBe(x0);
    expect(hold.targetId).toBe(0); // 7 tiles: out of range, no chase
    expect(quiet.targetId).toBe(0);
    expect(near.hp).toBe(near.maxHp);
    far.x = (FX + 4) * TILE;
    run(sim, 10);
    expect(hold.targetId).toBe(far.id);
    expect(hold.x).toBe(x0);
  });

  it('units hit their attacker back even beyond their guard radius when it is in range', () => {
    const { sim, w } = setup();
    const art = unitAt(w, 'artillery_truck', 0, FX, FY);
    art.stance = 'guard';
    const shooter = unitAt(w, 'rocket_trooper', 1, FX + 5, FY);
    shooter.fx.scripted = true;
    see(w);
    shooter.targetId = art.id;
    run(sim, 40);
    // 5 tiles is past the howitzer's 4-tile minimum range, so it can answer.
    expect(art.targetId).toBe(shooter.id);
  });

  it('grace: no auto-targeting of other players', () => {
    const { sim, w } = setup(false);
    w.phase = 'grace';
    const u = unitAt(w, 'gun_buggy', 0, FX, FY);
    unitAt(w, 'rifleman', 1, FX + 4, FY).stance = 'hold_fire';
    see(w);
    run(sim, 20);
    expect(u.targetId).toBe(0);
  });
});

describe('Guardians (§10.3)', () => {
  it('move orders are clamped to 10 tiles of a powered structure', () => {
    const { sim, w } = setup();
    const c = core(sim);
    const d = unitAt(w, 'spark_drone', 0, c.tx + 2, c.ty + 6);
    run(sim, 1); // the economy has powered the Grid
    sim.command(0, { t: 'move', units: [d.id], x: (c.tx + 40) * TILE, y: (c.ty + 2) * TILE });
    run(sim, 1);
    const o = d.order as { x: number; y: number };
    const coreRight = (c.tx + c.w) * TILE;
    expect(o.x - coreRight).toBeLessThanOrEqual(10 * TILE);
    expect(o.x - coreRight).toBeGreaterThan(9 * TILE);
    run(sim, 200);
    expect(d.statuses.some((s) => s.id === 'tether_lost')).toBe(false);
  });

  it('outside the tether: Tether lost (−5% HP/s) and an automatic walk home', () => {
    const { sim, w } = setup();
    const c = core(sim);
    const m = unitAt(w, 'warden_mech', 0, c.tx + 25, c.ty + 2);
    run(sim, 6);
    expect(m.statuses.some((s) => s.id === 'tether_lost')).toBe(true);
    expect(m.order?.k).toBe('return_home');
    run(sim, 20);
    expect(m.hp).toBeLessThan(m.maxHp);
    expect(until(sim, () => !m.order, 600)).toBeGreaterThan(0);
    run(sim, 6);
    expect(m.statuses.some((s) => s.id === 'tether_lost')).toBe(false);
    const coreRight = (c.tx + c.w) * TILE;
    expect(m.x - coreRight).toBeLessThanOrEqual(10 * TILE);
  });

  it('Repair Drones fix damaged structures at 25 HP/s', () => {
    const { sim, w } = setup();
    const c = core(sim);
    const p = w.players[0];
    const cmd = w.units.get(p.commanderId)!;
    cmd.fx.scripted = true;
    cmd.x = (c.tx - 30) * TILE; // keep the commander's own repair beam away
    const bar = placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty);
    bar.hp = bar.maxHp - 200;
    const d = unitAt(w, 'repair_drone', 0, c.tx + 8, c.ty + 5);
    expect(until(sim, () => d.buildTarget === bar.id, 60)).toBeGreaterThan(0);
    const hp0 = bar.hp;
    run(sim, 40);
    expect(bar.hp - hp0).toBeGreaterThanOrEqual(48);
    expect(bar.hp - hp0).toBeLessThanOrEqual(52);
  });

  it('Warden Taunt pulls nearby enemies onto it', () => {
    const { sim, w } = setup();
    const c = core(sim);
    const warden = unitAt(w, 'warden_mech', 0, c.tx + 6, c.ty);
    const foe = unitAt(w, 'rifleman', 1, c.tx + 9, c.ty);
    const bait = unitAt(w, 'rifleman', 0, c.tx + 11, c.ty);
    bait.fx.scripted = true;
    see(w);
    foe.targetId = bait.id;
    sim.command(0, { t: 'ability', units: [warden.id], ability: 'taunt' });
    run(sim, 2);
    expect(foe.targetId).toBe(warden.id);
    expect(warden.abilityReady.taunt).toBeGreaterThan(w.tick);
  });
});

describe('Engineers (§11.3, §13.1)', () => {
  it('capture an enemy structure below 50% HP; the Engineer is consumed', () => {
    const { sim, w } = setup();
    const c1 = core(sim, 1);
    const bar = placeBuilt(w, 'barracks', 1, c1.tx - 8, c1.ty);
    const eng = unitAt(w, 'engineer', 0, c1.tx - 14, c1.ty + 1);
    see(w);
    sim.command(0, { t: 'capture', units: [eng.id], target: bar.id });
    run(sim, 1);
    expect(eng.order).toBeNull(); // 100% HP: refused
    bar.hp = Math.floor(bar.maxHp * 0.4);
    sim.command(0, { t: 'capture', units: [eng.id], target: bar.id });
    const ev = collect(sim, 200, (e) => e.t === 'vox');
    expect(bar.owner).toBe(0);
    expect(w.units.has(eng.id)).toBe(false);
    expect(ev.some((e) => e.t === 'vox' && e.to === 0 && e.line === 'Building captured.')).toBe(true);
    expect(ev.some((e) => e.t === 'vox' && e.to === 1 && e.line === 'Structure lost.')).toBe(true);
    expect(player(sim, 1).stats.structuresLost).toBe(1);
  });

  it('neutral sites: guards must be cleared first; Cores can never be captured', () => {
    const { sim, w } = setup();
    const site = addStructure(w, 'derrick', -1, FX, FY, 0, 'active');
    const sentinel = unitAt(w, 'sentinel', -1, FX + 4, FY + 4);
    sentinel.stance = 'hold_fire';
    const eng = unitAt(w, 'engineer', 0, FX - 4, FY);
    see(w);
    sim.command(0, { t: 'capture', units: [eng.id], target: site.id });
    run(sim, 1);
    expect(eng.order).toBeNull();
    sentinel.hp = 0;
    run(sim, 1);
    sim.command(0, { t: 'capture', units: [eng.id], target: site.id });
    expect(until(sim, () => site.owner === 0, 200)).toBeGreaterThan(0);
    const e2 = unitAt(w, 'engineer', 0, FX - 4, FY);
    const c1 = core(sim, 1);
    c1.hp = 10;
    sim.command(0, { t: 'capture', units: [e2.id], target: c1.id });
    run(sim, 1);
    expect(e2.order).toBeNull();
  });

  it('cracking a Bank Vault pays $3,000 and leaves it neutral', () => {
    const { sim, w } = setup();
    const vault = addStructure(w, 'bank_vault', -1, FX, FY, 0, 'active');
    const eng = unitAt(w, 'engineer', 0, FX - 3, FY + 1);
    const cash0 = player(sim).cash;
    sim.command(0, { t: 'capture', units: [eng.id], target: vault.id });
    expect(until(sim, () => !w.units.has(eng.id), 200)).toBeGreaterThan(0);
    expect(player(sim).cash - cash0).toBeGreaterThanOrEqual(3000 * MILLI);
    expect(vault.owner).toBe(-1);
    expect(vault.site?.cracked).toBe(true);
  });
});

describe('transports (§11.9)', () => {
  it('infantry board a Skylifter, fly with it and unload around the drop point', () => {
    const { sim, w } = setup();
    const sky = unitAt(w, 'skylifter', 0, FX, FY);
    const a = unitAt(w, 'rifleman', 0, FX + 2, FY);
    const b = unitAt(w, 'rifleman', 0, FX + 2, FY + 1);
    sim.command(0, { t: 'enter', units: [a.id, b.id], target: sky.id });
    expect(until(sim, () => sky.passengers.length === 2, 200)).toBeGreaterThan(0);
    expect(a.inside).toBe(sky.id);
    const tx = FX + 20;
    sim.command(0, { t: 'unload', unit: sky.id, x: tx * TILE, y: FY * TILE });
    expect(until(sim, () => sky.passengers.length === 0, 300)).toBeGreaterThan(0);
    for (const u of [a, b]) {
      expect(u.inside).toBe(0);
      expect(distTiles(u, tx, FY)).toBeLessThan(3);
    }
    expect(tileX(a) !== tileX(b) || tileY(a) !== tileY(b)).toBe(true); // spread out
  });

  it('capacity: a light vehicle fills a Skylifter; heavies and aircraft never fit', () => {
    const { sim, w } = setup();
    const sky = unitAt(w, 'skylifter', 0, FX, FY);
    const buggy = unitAt(w, 'gun_buggy', 0, FX + 2, FY);
    const tank = unitAt(w, 'battle_tank', 0, FX - 2, FY);
    const jet = unitAt(w, 'strike_jet', 0, FX, FY + 2);
    sim.command(0, { t: 'enter', units: [tank.id, jet.id], target: sky.id });
    run(sim, 1);
    expect(tank.order).toBeNull();
    expect(jet.order).toBeNull();
    sim.command(0, { t: 'enter', units: [buggy.id], target: sky.id });
    expect(until(sim, () => buggy.inside === sky.id, 200)).toBeGreaterThan(0);
    const r = unitAt(w, 'rifleman', 0, FX + 1, FY);
    sim.command(0, { t: 'enter', units: [r.id], target: sky.id });
    run(sim, 1);
    expect(r.order).toBeNull();
  });
});

describe('abilities & claims', () => {
  it('Scout Bike Flare: casts in range, walks into range otherwise, then cools down', () => {
    const { sim, w } = setup();
    const bike = unitAt(w, 'scout_bike', 0, FX, FY);
    sim.command(0, { t: 'ability', units: [bike.id], ability: 'flare', x: (FX + 30) * TILE, y: FY * TILE });
    run(sim, 1);
    expect(bike.fx.pendingCast).toBeDefined();
    const flares = collect(sim, 200, (e) => e.t === 'fx' && e.id === 'flare');
    expect(flares.length).toBe(1);
    expect(bike.abilityReady.flare).toBeGreaterThan(w.tick);
    expect(bike.x).toBeLessThan((FX + 12) * TILE); // only as far as needed (range 20)
    sim.command(0, { t: 'ability', units: [bike.id], ability: 'flare', x: bike.x, y: bike.y });
    expect(collect(sim, 2, (e) => e.t === 'fx' && e.id === 'flare').length).toBe(0); // cooling down
  });

  it('a Flare goes where it is aimed, whatever else the command names: it finds nobody by id', () => {
    const { sim, w } = setup();
    const bike = unitAt(w, 'scout_bike', 0, FX, FY);
    const hidden = unitAt(w, 'rifleman', 1, FX, FY + 40); // far beyond the Flare's 20 tiles
    sim.command(0, { t: 'ability', units: [bike.id], ability: 'flare', x: bike.x + 4 * TILE, y: bike.y, target: hidden.id });
    expect(collect(sim, 2, (e) => e.t === 'fx' && e.id === 'flare')).toEqual([expect.objectContaining({ x: bike.x + 4 * TILE, y: bike.y })]);
  });

  it('Orbital Cache claim: 4 s within a tile; damage resets it; enemies pause it', () => {
    const { sim, w } = setup();
    const pk: Pickup = { id: 900_000, kind: 'cache', x: (FX + 3) * TILE + TILE / 2, y: FY * TILE + TILE / 2, cash: 2000 * MILLI, materials: {}, beaconUntil: 0, landTick: 0, expiresTick: 0, claim: null, from: -1 };
    w.pickups.set(pk.id, pk);
    const u = unitAt(w, 'rifleman', 0, FX, FY);
    sim.command(0, { t: 'claim', units: [u.id], target: pk.id });
    expect(until(sim, () => !!pk.claim, 100)).toBeGreaterThan(0);
    run(sim, 30);
    expect(pk.claim!.progress).toBeGreaterThan(20);
    u.lastDamagedTick = w.tick + 1; // hit next tick
    run(sim, 1);
    expect(pk.claim!.progress).toBe(0);
    const foe = unitAt(w, 'rifleman', 1, FX + 3, FY + 1);
    foe.fx.scripted = true;
    foe.stance = 'hold_fire';
    foe.x = pk.x;
    foe.y = pk.y + TILE / 2;
    u.stance = 'hold_fire';
    run(sim, 3);
    const p0 = pk.claim!.progress;
    run(sim, 20);
    expect(pk.claim!.progress).toBe(p0); // contested
    w.units.delete(foe.id);
    const cash0 = player(sim).cash;
    expect(until(sim, () => !w.pickups.has(pk.id), 100)).toBeGreaterThan(0);
    expect(player(sim).cash - cash0).toBeGreaterThanOrEqual(2000 * MILLI);
    expect(u.order).toBeNull();
  });
});
