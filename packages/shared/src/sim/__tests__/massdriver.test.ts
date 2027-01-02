// Mass Drivers (§8.5.7, §9.4, D-ECON-11): bundles from an isolated Grid to the Bank, relays, and what brings them down.
import { describe, expect, it } from 'vitest';
import { ECON, MASS_DRIVER } from '../../data/constants';
import type { FactionId, MaterialId } from '../../data/types';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { driverRoutes, type DriverNode } from '../drivers';
import type { Sim } from '../sim';
import { placeBuilt } from '../systems/construction';
import type { Projectile, SimEvent, Structure, World } from '../types';
import { removeStructure, spawnUnit } from '../world';
import { benchCommander, collect, player, run, testSim, weaponsFree, wire } from './helpers';

/** A bundle's load. */
const LOAD = MASS_DRIVER.bundle * MILLI;
const EVERY = MASS_DRIVER.everySec * 20;

const load = (s: Structure, mat: MaterialId, items: number) => {
  s.buffer[mat] = items * MILLI;
};
const has = (s: Structure, mat: MaterialId) => (s.buffer[mat] ?? 0) / MILLI;
const air = (w: World): Projectile[] => w.projectiles.filter((p) => p.cargo);
/** Items of `mat` that came into P0's Bank since `from`. */
const banked = (sim: Sim, mat: MaterialId, from = 0) => player(sim).materials[mat] / MILLI - from;

/** P0's Core at (60,60) with a driver beside it, on the Main Grid. */
function base(factions: FactionId[] = ['bulwark', 'voltwrights']) {
  const sim = testSim({ factions });
  const w = sim.world;
  weaponsFree(w);
  for (const p of w.players) benchCommander(w, p.id);
  const home = placeBuilt(w, 'mass_driver', 0, 64, 60);
  return { sim, w, home };
}

/** An outpost of `pid`: a driver with a Depot and its own power, not linked to anything. */
function outpost(w: World, tx: number, ty = 60, pid = 0) {
  const driver = placeBuilt(w, 'mass_driver', pid, tx, ty);
  const tap = placeBuilt(w, 'geothermal_tap', pid, tx + 3, ty);
  const depot = placeBuilt(w, 'depot', pid, tx, ty + 3);
  return { driver, tap, depot };
}

/** Someone else's gun with its own power. */
function gun(w: World, def: string, tx: number, ty: number, pid = 1) {
  const s = placeBuilt(w, def, pid, tx, ty);
  placeBuilt(w, 'geothermal_tap', pid, tx, ty + s.h);
  return s;
}

describe('Mass Driver: from an isolated Grid to the Bank', () => {
  it('fires 40 items of one material every 2 s, and they reach the Bank', () => {
    const { sim, w } = base();
    const { depot, driver } = outpost(w, 110);
    load(depot, 'iron', 100);
    const from = banked(sim, 'iron');
    run(sim, 1);
    expect(air(w)).toHaveLength(1);
    expect(air(w)[0]).toMatchObject({ owner: 0, src: driver.id, cargo: { mat: 'iron', milli: LOAD }, hp: MASS_DRIVER.bundleHp, interceptable: true });
    expect(has(depot, 'iron')).toBe(60);
    run(sim, EVERY - 1);
    expect(air(w)).toHaveLength(1);
    run(sim, 1);
    expect(air(w)).toHaveLength(2);
    // 46 tiles at 10 tiles/s; the 20 items left over are no bundle.
    run(sim, 200);
    expect(air(w)).toHaveLength(0);
    expect(banked(sim, 'iron', from)).toBe(80);
    expect(has(depot, 'iron')).toBe(20);
  });

  it('fires at × power satisfaction, and not at all without power', () => {
    const { sim, w } = base();
    // A Wind Turbine makes 5.5 PU/s; the driver (5) and a Tech Lab (6) want 11: half power.
    placeBuilt(w, 'mass_driver', 0, 110, 60);
    const wind = placeBuilt(w, 'wind_turbine', 0, 113, 60);
    placeBuilt(w, 'tech_lab', 0, 107, 60);
    const depot = placeBuilt(w, 'depot', 0, 110, 63);
    load(depot, 'iron', 300);
    run(sim, 2 * EVERY * 3);
    expect(has(depot, 'iron')).toBe(300 - 3 * 40);
    removeStructure(w, wind);
    const left = has(depot, 'iron');
    run(sim, 4 * EVERY);
    expect(has(depot, 'iron')).toBe(left);
  });

  it('holds its fire while the other driver is switched off, stunned or gone', () => {
    const { sim, w, home } = base();
    const { depot } = outpost(w, 110);
    load(depot, 'iron', 300);
    home.on = false;
    run(sim, 100);
    expect(has(depot, 'iron')).toBe(300);
    home.on = true;
    run(sim, 1);
    expect(has(depot, 'iron')).toBe(260);
    // What is in the air by then still lands.
    const from = banked(sim, 'iron');
    home.on = false;
    run(sim, 200);
    expect(has(depot, 'iron')).toBe(260);
    expect(banked(sim, 'iron', from)).toBe(40);
    home.on = true;
    removeStructure(w, home);
    run(sim, 200);
    expect(has(depot, 'iron')).toBe(260);
  });

  it('reaches 60 tiles, no farther', () => {
    for (const [tx, sends] of [[124, true], [125, false]] as const) {
      const { sim, w } = base();
      const { depot } = outpost(w, tx);
      load(depot, 'iron', 100);
      run(sim, 5);
      expect(air(w).length > 0, `driver at ${tx}`).toBe(sends);
    }
  });

  it('passes bundles on through a driver in between', () => {
    const { sim, w } = base();
    const between = placeBuilt(w, 'mass_driver', 0, 115, 60);
    placeBuilt(w, 'geothermal_tap', 0, 118, 60);
    const far = outpost(w, 166);
    load(far.depot, 'titanium', 120);
    run(sim, 1);
    expect(air(w)[0].target).toBe(between.id);
    run(sim, 900);
    expect(has(far.depot, 'titanium')).toBe(0);
    expect(banked(sim, 'titanium')).toBe(120);
  });

  it('is quiet on the Main Grid, and when both stand on one Grid', () => {
    const { sim, w } = base();
    const { depot, driver } = outpost(w, 110);
    wire(w, driver);
    load(depot, 'iron', 100);
    run(sim, 100); // flushed into the Bank by the laser instead (§8.5.3)
    expect(air(w)).toHaveLength(0);
    expect(has(depot, 'iron')).toBe(0);
  });
});

describe('Mass Driver: what goes first', () => {
  it('sends the most plentiful material, and nothing the Bank has no room for', () => {
    const { sim, w } = base();
    const p = player(sim);
    const { depot } = outpost(w, 110);
    load(depot, 'copper', 200);
    load(depot, 'iron', 100);
    run(sim, 1);
    expect(air(w).map((b) => b.cargo!.mat)).toEqual(['copper']);
    // Room for one more bundle of copper, counting the one in the air.
    p.materials.copper = p.storageCap - 90 * MILLI;
    run(sim, EVERY);
    p.materials.copper = p.storageCap - 90 * MILLI;
    run(sim, EVERY);
    expect(air(w).map((b) => b.cargo!.mat)).toEqual(['copper', 'copper', 'iron']);
  });

  it('never sends water', () => {
    const { sim, w } = base();
    const { driver } = outpost(w, 110);
    const tank = placeBuilt(w, 'water_tank', 0, driver.tx, driver.ty - 2);
    load(tank, 'water', 500);
    run(sim, 100);
    expect(air(w)).toHaveLength(0);
  });

  it('leaves its own Grid a bundle of what its generators burn', () => {
    const { sim, w } = base();
    const { driver, depot, tap } = outpost(w, 110);
    removeStructure(w, tap);
    placeBuilt(w, 'combustion_generator', 0, driver.tx + 3, driver.ty);
    load(depot, 'coal', 130);
    const from = banked(sim, 'coal');
    run(sim, 8 * 20);
    expect(air(w).length + banked(sim, 'coal', from) / 40).toBe(2);
    expect(has(depot, 'coal')).toBeGreaterThan(40);
    run(sim, 200);
    expect(banked(sim, 'coal', from)).toBe(80);
  });

  it('takes the gold of gold drills along: $1 each', () => {
    const { sim, w } = base();
    const { driver } = outpost(w, 110);
    const drills = [0, 1].map((i) => placeBuilt(w, 'mechanical_drill', 0, driver.tx - 2, driver.ty + i * 2));
    for (const d of drills) d.fx.goldBuf = 30 * MILLI;
    run(sim, 1);
    expect(air(w)[0].cargo).toEqual({ mat: 'gold', milli: LOAD });
    expect(drills.map((d) => d.fx.goldBuf / MILLI)).toEqual([0, 20]);
    const p = player(sim);
    const earned = p.stats.cashEarned;
    let cash = p.cash;
    run(sim, 200);
    cash = p.cash - cash - 200 * 150; // less the stipend
    expect(cash).toBe(40 * ECON.coreGoldValue * MILLI);
    expect(p.stats.cashEarned - earned).toBe(200 * 150); // earned when it was mined (D-ECON-7)
  });
});

describe('Mass Driver: bundles on the way', () => {
  const of = (id: string) => (e: SimEvent) => e.t === 'fx' && e.id === id;

  it('are shot down by Flak, and whoever does it keeps half', () => {
    const { sim, w } = base();
    const { depot } = outpost(w, 110);
    load(depot, 'iron', 280);
    const foe = player(sim, 1);
    const iron = foe.materials.iron;
    const mine = banked(sim, 'iron');
    gun(w, 'flak_array', 86, 57);
    gun(w, 'flak_array', 90, 57);
    const seen = collect(sim, 7 * EVERY + 200, (e) => of('bundle_down')(e) || e.t === 'alert' || (e.t === 'vox' && e.to === 0));
    const downs = seen.filter(of('bundle_down'));
    expect(downs).toHaveLength(7);
    expect(foe.materials.iron - iron).toBe((7 * LOAD) / 2);
    expect(banked(sim, 'iron', mine)).toBe(0);
    // The owner hears about it, but not every time.
    const alerts = seen.filter((e) => e.t === 'alert' && e.kind === 'bundle_lost');
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    expect(alerts.length).toBeLessThan(4);
    expect(seen.some((e) => e.t === 'vox' && e.line === 'Supply bundle lost.')).toBe(true);
    // And so does the pirate.
    const taken = seen.filter((e) => e.t === 'alert' && e.kind === 'bundle_taken');
    expect(taken.map((e) => e.t === 'alert' && [e.to, e.x, e.y])).toEqual(alerts.map((e) => e.t === 'alert' && [1, e.x, e.y]));
  });

  it('leave Flak for aircraft as long as there are any', () => {
    const { sim, w } = base();
    const { depot } = outpost(w, 110);
    load(depot, 'iron', 40);
    const flak = gun(w, 'flak_array', 88, 57);
    const jet = spawnUnit(w, 'gunship', 0, 89 * SUB_PER_TILE, 55 * SUB_PER_TILE);
    jet.fx.scripted = true;
    jet.maxHp = jet.hp = 90_000;
    run(sim, 200);
    expect(flak.targetId).toBe(jet.id);
    expect(banked(sim, 'iron')).toBeGreaterThanOrEqual(40);
  });

  it('are shot down by Point Defense, after shells and rockets', () => {
    const { sim, w } = base();
    const { depot } = outpost(w, 110);
    load(depot, 'iron', 40);
    const pd = gun(w, 'point_defense', 87, 57);
    const iron = player(sim, 1).materials.iron;
    run(sim, 1);
    const bundle = air(w)[0];
    // Bring the bundle into range together with a shell that is a little farther from the gun.
    bundle.ttl = Math.round(bundle.totalTicks / 2);
    w.projectiles.push({ ...bundle, id: 9_999_999, cargo: undefined, arc: false, hp: 1, x: pd.x, y: pd.y - 5 * SUB_PER_TILE, tx: pd.x, ty: pd.y - 5 * SUB_PER_TILE + 40, speed: 1, ttl: 400, weapon: 'mortar', target: 0 });
    run(sim, 2);
    expect(w.projectiles.map((p) => p.id)).toEqual([bundle.id]);
    run(sim, 20);
    expect(w.projectiles).toHaveLength(0);
    expect(player(sim, 1).materials.iron - iron).toBe(LOAD / 2);
  });

  it("are left alone by friends, and by everyone while the grace period lasts", () => {
    const { sim, w } = base(['bulwark', 'voltwrights', 'starfall']);
    w.players[1].team = 0;
    const { depot } = outpost(w, 110);
    load(depot, 'iron', 120);
    gun(w, 'flak_array', 88, 57);
    gun(w, 'point_defense', 86, 57);
    const from = banked(sim, 'iron');
    run(sim, 300);
    expect(banked(sim, 'iron', from)).toBe(120);
    w.phase = 'grace';
    w.graceEndTick = w.tick + 6000;
    load(depot, 'iron', 120);
    gun(w, 'flak_array', 92, 57, 2);
    gun(w, 'point_defense', 92, 64, 2);
    run(sim, 300);
    expect(banked(sim, 'iron', from)).toBe(240);
  });

  it('crash when nobody is left to catch them', () => {
    const { sim, w, home } = base();
    const { depot } = outpost(w, 110);
    load(depot, 'iron', 40);
    const from = banked(sim, 'iron');
    run(sim, 20);
    removeStructure(w, home);
    expect(collect(sim, 200, of('bundle_crash'))).toHaveLength(1);
    expect(air(w)).toHaveLength(0);
    expect(banked(sim, 'iron', from)).toBe(0);
  });

  it('pass over an Energy Barrier', () => {
    const { sim, w } = base();
    const { depot } = outpost(w, 110);
    load(depot, 'iron', 40);
    const from = banked(sim, 'iron');
    for (const ty of [58, 65]) gun(w, 'energy_barrier', 88, ty);
    run(sim, 300);
    expect(banked(sim, 'iron', from)).toBe(40);
  });
});

describe('driverRoutes', () => {
  const at = (id: number, gridId: number, tx: number, ready = true): DriverNode => ({ id, gridId, x: tx * SUB_PER_TILE, y: 0, ready });
  const routes = (...list: DriverNode[]) => Object.fromEntries(driverRoutes(list, 1));

  it('leads every Grid to the Main Grid by the fewest shots, then to the nearest driver', () => {
    expect(routes(at(10, 1, 0), at(20, 2, 50), at(30, 3, 55), at(40, 4, 100))).toEqual({ 20: 10, 30: 10, 40: 30 });
  });

  it('counts materials as shared within a Grid', () => {
    // 41 can't reach the Main Grid itself, but its Grid can through 40.
    expect(routes(at(10, 1, 0), at(40, 4, 58), at(41, 4, 80), at(50, 5, 130))).toEqual({ 40: 10, 50: 41 });
  });

  it('knows when there is no way', () => {
    expect(routes(at(10, 1, 0), at(20, 2, 61))).toEqual({});
    expect(routes(at(10, 1, 0, false), at(20, 2, 30))).toEqual({});
    expect(routes(at(20, 2, 30), at(30, 3, 40))).toEqual({});
    expect([...driverRoutes([at(10, 1, 0), at(20, 2, 30)], 0)]).toEqual([]);
  });
});
