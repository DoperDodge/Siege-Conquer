// Commander (§7): flight & boost, mining & deposit, Assist, auto-repair, auto-shoot, Flare, pickups, respawn.
import { describe, expect, it } from 'vitest';
import { COMMANDER, HEAL_HP_COUNTED, VAULT } from '../../data/constants';
import { Ore } from '../../data/terrain';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { isMoving } from '../nav';
import { spawnLoot, spawnVault } from '../pickups';
import { placeBuilt } from '../systems/construction';
import type { Pickup, Unit, World } from '../types';
import { spawnUnit, tileIdx, unitSpeed } from '../world';
import { commander, core, placeUnit, player, rich, run, see, testSim, weaponsFree } from './helpers';

const TILE = SUB_PER_TILE;

function setup() {
  const sim = testSim();
  const w = sim.world;
  return { sim, w, c: core(sim), u: commander(sim) };
}

function unitAt(w: World, def: string, owner: number, tx: number, ty: number): Unit {
  const u = spawnUnit(w, def, owner, 0, 0);
  placeUnit(u, tx, ty);
  u.fx.scripted = true;
  return u;
}

const fly = (fx: number, fy: number, boost = false) => ({ t: 'cmdr' as const, fx, fy, boost });

describe('flight & boost (§7.2)', () => {
  it('flies along the input vector and stops when it is released', () => {
    const { sim, u } = setup();
    const x0 = u.x;
    const y0 = u.y;
    sim.command(0, fly(1024, 0));
    run(sim, 20);
    const moved = (u.x - x0) / TILE;
    expect(moved).toBeGreaterThan(3); // 4 t/s
    expect(moved).toBeLessThanOrEqual(4.05);
    expect(Math.abs(u.y - y0)).toBeLessThan(TILE / 4);
    sim.command(0, fly(0, 0));
    run(sim, 2);
    expect(isMoving(u)).toBe(false);
  });

  it('boost: +60% speed for 2.5 s, then a 12 s cooldown', () => {
    const { sim, w, u } = setup();
    const base = unitSpeed(u.def, 0, w);
    sim.command(0, fly(0, 1024, true));
    run(sim, 1);
    expect(u.speed).toBe(Math.floor(base * COMMANDER.boostMult));
    expect(u.boostUntil).toBe(w.tick + COMMANDER.boostSec * 20);
    run(sim, COMMANDER.boostSec * 20);
    expect(u.speed).toBe(base);
    run(sim, 20);
    expect(u.speed).toBe(base); // still holding boost: cooling down
  });
});

describe('mining & deposit (§7.2)', () => {
  it('mines 1 copper/s into cargo, flies home when full, deposits at the Core and goes back', () => {
    const { sim, w, c, u } = setup();
    const tx = c.tx + 2;
    const ty = c.ty + 16;
    const t = tileIdx(w, tx, ty);
    w.map.ore[t] = Ore.Copper;
    w.map.oreAmount[t] = -1;
    u.x = tx * TILE;
    u.y = (ty - 1) * TILE;
    sim.command(0, { ...fly(0, 0), mineTile: t });
    run(sim, 21);
    expect(u.mineTile).toBe(t);
    expect(u.cargo.copper).toBeGreaterThanOrEqual(950);
    expect(u.cargo.copper).toBeLessThanOrEqual(1050);
    // Nearly full: one more second fills it.
    u.cargo.copper = 29_500;
    const bank0 = player(sim).materials.copper;
    let deposited = false;
    for (let i = 0; i < 300 && !deposited; i++) {
      sim.step();
      deposited = player(sim).materials.copper > bank0;
    }
    expect(deposited).toBe(true);
    expect(player(sim).materials.copper - bank0).toBe(30 * MILLI);
    run(sim, 120);
    expect(u.mineTile).toBe(t); // back at the ore
  });

  it('gold pays ×1.15 at a Refinery, ×1.00 at the Core', () => {
    const { sim, w, c, u } = setup();
    const ref = placeBuilt(w, 'refinery', 0, c.tx + 12, c.ty);
    u.gold = 40 * MILLI;
    u.x = ref.x;
    u.y = ref.y + 4 * TILE;
    const cash0 = player(sim).cash;
    run(sim, 6);
    expect(u.gold).toBe(0);
    const stipend = 6 * 150;
    expect(player(sim).cash - cash0 - stipend).toBe(46 * MILLI);
    u.gold = 40 * MILLI;
    u.x = c.x;
    u.y = c.y - 4 * TILE;
    const cash1 = player(sim).cash;
    run(sim, 6);
    expect(player(sim).cash - cash1 - stipend).toBe(40 * MILLI);
  });
});

describe('Assist & auto-repair (§7.2)', () => {
  it('after 3 s idle it flies to a plan within 20 tiles and builds it', () => {
    const { sim, w, c, u } = setup();
    rich(w);
    u.x = c.x;
    u.y = c.y + 3 * TILE;
    sim.command(0, { t: 'plan_add', plans: [{ def: 'barracks', tx: c.tx + 17, ty: c.ty + 1, rot: 0 }] });
    run(sim, 30);
    const plan = [...w.structures.values()].find((s) => s.def === 'barracks')!;
    expect(plan.progress).toBe(0); // out of beam range, not assisting yet
    run(sim, 60);
    expect(u.x).toBeGreaterThan(c.x + 3 * TILE);
    run(sim, 600);
    expect(plan.state).toBe('active');
    run(sim, 200);
    expect(Math.abs(u.x - c.x)).toBeLessThan(2 * TILE); // went back to where it started assisting
  });

  it('never flies off in the middle of a channel: the Vault first, then the repair', () => {
    const { sim, w, c, u } = setup();
    rich(w);
    const bar = placeBuilt(w, 'barracks', 0, c.tx + 17, c.ty + 1); // in reach of Assist, not of the beam
    bar.hp = bar.maxHp - 500;
    u.x = c.x;
    u.y = c.y + 4 * TILE;
    const [x0, y0] = [u.x, u.y];
    const vault = spawnVault(w, x0, y0, 1000 * MILLI, {}, 1)!;
    run(sim, VAULT.claimSec * 20 - 2);
    expect([u.x, u.y, w.pickups.has(vault.id)]).toEqual([x0, y0, true]);
    run(sim, 4);
    expect(w.pickups.has(vault.id)).toBe(false);
    run(sim, 100);
    expect(u.x).toBeGreaterThan(x0 + 3 * TILE);
    expect(bar.hp).toBeGreaterThan(bar.maxHp - 500);
  });

  it('Assist off: it stays put', () => {
    const { sim, w, c, u } = setup();
    rich(w);
    sim.command(0, { ...fly(0, 0), assist: false });
    sim.command(0, { t: 'plan_add', plans: [{ def: 'barracks', tx: c.tx + 17, ty: c.ty + 1, rot: 0 }] });
    const x0 = u.x;
    run(sim, 200);
    expect(u.x).toBe(x0);
  });

  it('auto-repairs damaged structures in beam range at 2%/s for 25% of their cost', () => {
    const { sim, w, c } = setup();
    const bar = placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty);
    bar.hp = bar.maxHp - 300;
    const hp0 = bar.hp;
    const cash0 = player(sim).cash;
    run(sim, 100);
    const healed = bar.hp - hp0;
    expect(healed).toBeGreaterThanOrEqual(Math.floor((bar.maxHp * 2 * 5) / 100) - Math.ceil(bar.maxHp / 100));
    expect(healed).toBeLessThanOrEqual(Math.ceil((bar.maxHp * 2 * 5) / 100) + Math.ceil(bar.maxHp / 100));
    expect(player(sim).cash - cash0).toBeLessThan(100 * 150); // the repair cost something
  });

  it('heals a Core no faster than a War Factory, so that an army can bring it down', () => {
    const { sim, c } = setup();
    c.hp = 1000;
    run(sim, 100);
    const perSec = (HEAL_HP_COUNTED * 2) / 100;
    expect(c.hp - 1000).toBeGreaterThanOrEqual(perSec * 4);
    expect(c.hp - 1000).toBeLessThanOrEqual(perSec * 5);
    // Repair mode takes the beam's place instead of adding to it.
    const hp = c.hp;
    sim.command(0, { t: 'config', ids: [c.id], key: 'repairing', value: true });
    run(sim, 100);
    expect(c.hp - hp).toBeLessThanOrEqual(perSec * 5 + perSec);
  });
});

describe('auto-shoot (§7.2)', () => {
  it('shoots the nearest enemy in range; a priority target wins; a fire point overrides', () => {
    const { sim, w, c, u } = setup();
    weaponsFree(w);
    u.x = (c.tx + 30) * TILE;
    u.y = (c.ty + 30) * TILE;
    const near = unitAt(w, 'rifleman', 1, c.tx + 33, c.ty + 30);
    const far = unitAt(w, 'rifleman', 1, c.tx + 30, c.ty + 35);
    near.maxHp = near.hp = far.maxHp = far.hp = 100_000;
    see(w);
    run(sim, 4);
    expect(u.targetId).toBe(near.id);
    sim.command(0, { ...fly(0, 0), priority: far.id });
    run(sim, 2);
    expect(u.targetId).toBe(far.id);
    const fx = u.x + 2 * TILE;
    sim.command(0, { ...fly(0, 0), priority: 0, fireX: fx, fireY: u.y });
    run(sim, 2);
    expect(u.targetId).toBe(0);
    expect(u.fx.groundTarget).toEqual({ x: fx, y: u.y });
  });
});

describe('Flare & pickups', () => {
  it('Flare (E): reveals radius 8 for 6 s within 20 tiles, 25 s cooldown', () => {
    const { sim, w, u } = setup();
    const team = player(sim).team;
    const n0 = w.vision[team].revealers?.length ?? 0;
    sim.command(0, { t: 'cmdr_ability', slot: 'E', x: u.x + 10 * TILE, y: u.y });
    run(sim, 1);
    expect((w.vision[team].revealers?.length ?? 0) - n0).toBe(1);
    expect(u.abilityReady.flare).toBe(w.tick + COMMANDER.flareCooldownSec * 20);
    sim.command(0, { t: 'cmdr_ability', slot: 'E', x: u.x + 30 * TILE, y: u.y });
    run(sim, 1);
    expect(u.abilityReady.flare).toBe(w.tick - 1 + COMMANDER.flareCooldownSec * 20);
  });

  it('Flare (E) goes as far as it reaches when the cursor is further off', () => {
    const { sim, w, u } = setup();
    const flare = (dx: number, dy: number) => {
      delete u.abilityReady.flare;
      sim.command(0, { t: 'cmdr_ability', slot: 'E', x: u.x + dx * TILE, y: u.y + dy * TILE });
      const fx = sim.step().find((e) => e.t === 'fx' && e.id === 'flare') as { x: number; y: number };
      return [(fx.x - u.x) / TILE, (fx.y - u.y) / TILE];
    };
    expect(flare(7, -3)).toEqual([7, -3]);
    expect(flare(20, 0)).toEqual([20, 0]);
    expect(flare(-30, 0)).toEqual([-20, 0]);
    const [x, y] = flare(21, 28); // 35 tiles off
    expect(x).toBeCloseTo(12, 2);
    expect(y).toBeCloseTo(16, 2);
    // A length that isn't a whole number doesn't put it a hair out of reach.
    for (const [dx, dy] of [[17, 13], [-15, 23], [1, 21], [22, -1]]) expect(Math.hypot(...(flare(dx, dy) as [number, number]))).toBeCloseTo(20, 2);
    expect(w.vision[player(sim).team].revealers!.length).toBeGreaterThan(4);
  });

  it('hovers 2 s over loot; Core Vaults need 5 s and damage restarts the channel', () => {
    const { sim, w, u } = setup();
    const loot = spawnLoot(w, u.x, u.y, 500 * MILLI, {}, 1)!;
    const cash0 = player(sim).cash;
    run(sim, 2 * 20 + 2);
    expect(w.pickups.has(loot.id)).toBe(false);
    expect(player(sim).cash - cash0).toBeGreaterThanOrEqual(500 * MILLI);
    const vault = spawnVault(w, u.x, u.y, 1000 * MILLI, {}, 1)!;
    run(sim, 60);
    u.lastDamagedTick = w.tick + 1;
    run(sim, 60);
    expect(w.pickups.has(vault.id)).toBe(true); // restarted at 60
    run(sim, 50);
    expect(w.pickups.has(vault.id)).toBe(false);
  });

  it('claims a landed Orbital Cache in 4 s', () => {
    const { sim, w, u } = setup();
    const pk: Pickup = { id: 900_001, kind: 'cache', x: u.x, y: u.y, cash: 1500 * MILLI, materials: {}, beaconUntil: 0, landTick: w.tick + 20, expiresTick: 0, claim: null, from: -1 };
    w.pickups.set(pk.id, pk);
    run(sim, 20 + 4 * 20 - 5);
    expect(w.pickups.has(pk.id)).toBe(true);
    run(sim, 10);
    expect(w.pickups.has(pk.id)).toBe(false);
  });
});

describe('respawn (§7.3)', () => {
  it('comes back at the Core 10 s after dying ("Commander online.")', () => {
    const { sim, w, c, u } = setup();
    u.hp = 0;
    run(sim, 1);
    const p = player(sim);
    expect(p.commanderId).toBe(0);
    const lines = run(sim, COMMANDER.respawnBaseSec * 20);
    expect(lines).toContain('Commander online.');
    const n = commander(sim);
    expect(n.id).not.toBe(u.id);
    expect(Math.abs(n.x - c.x)).toBeLessThan(TILE);
    expect(w.units.has(u.id)).toBe(false);
  });

  it('respawn_at an Outpost Beacon', () => {
    const { sim, w, c, u } = setup();
    rich(w);
    const beacon = placeBuilt(w, 'outpost_beacon', 0, c.tx + 14, c.ty + 2);
    sim.command(0, { t: 'respawn_at', structure: beacon.id });
    run(sim, 1);
    expect(player(sim).respawnAt).toBe(beacon.id);
    u.hp = 0;
    run(sim, 1 + COMMANDER.respawnBaseSec * 20);
    const n = commander(sim);
    expect(Math.abs(n.x - beacon.x)).toBeLessThan(TILE);
  });
});
