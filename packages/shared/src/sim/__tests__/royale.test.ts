// Battle royale systems (§6, §9.2, §13): Locator math and pulses, Sweep, Orbital Caches, Battle Smoke,
// Most Wanted and Exposure.
import { describe, expect, it } from 'vitest';
import { CACHES, LOCATOR, MOST_WANTED, RELICS_MAX_HELD } from '../../data/constants';
import { UPGRADES } from '../../data/structures';
import { T as Terrain } from '../../data/terrain';
import { MILLI, SUB_PER_TILE, dist } from '../../math/fixed';
import { Rng } from '../../math/prng';
import { grantPickup, spawnCache } from '../pickups';
import { announceWave, cacheCashMilli, cacheIntervalTicks, cachesPerWave, nextCacheLandingTick, pickCacheSpots } from '../royale/caches';
import { exposureAtSec, exposureSec } from '../royale/exposure';
import { baseErrorSub, discOffset, intelPings, makePing, modifiedErrorSub, pulse } from '../royale/locator';
import { battleSmokeTick } from '../royale/smoke';
import { netWorthMilli, worths } from '../royale/wanted';
import { placeBuilt } from '../systems/construction';
import type { Ping, Structure, World } from '../types';
import { teamSeesStructure } from '../vision/query';
import { spawnUnit } from '../world';
import { collect, commander, core, moveCore, placeUnit, player, run, testSim, weaponsFree, wire, type TestSimOptions } from './helpers';

const SUB = SUB_PER_TILE;
const T = 20;

function setup(opts: TestSimOptions = {}) {
  const sim = testSim(opts);
  weaponsFree(sim.world);
  return { sim, w: sim.world };
}

/** A powered Locator for `pid` next to its core. */
function locator(w: World, pid = 0): Structure {
  const c = w.structures.get(w.players[pid].coreId)!;
  return wire(w, placeBuilt(w, 'locator_array', pid, c.tx + 6, c.ty));
}

function coreInside(ping: Ping, c: Structure): boolean {
  const dx = c.x - ping.x;
  const dy = c.y - ping.y;
  return dx * dx + dy * dy <= ping.r * ping.r;
}

// ------------------------------------------------------------------------------------------ error math
describe('Locator error math (§6.2, §6.3)', () => {
  it('E = 10 + 0.08 d tiles, clamped to [10, 48]', () => {
    expect(baseErrorSub(0)).toBe(10 * SUB);
    expect(baseErrorSub(100 * SUB)).toBe(18 * SUB);
    expect(baseErrorSub(250 * SUB)).toBe(30 * SUB);
    expect(baseErrorSub(475 * SUB)).toBe(48 * SUB);
    expect(baseErrorSub(2000 * SUB)).toBe(48 * SUB);
    // Fractions of a tile stay exact in sub-units: d = 37 tiles → 12.96 tiles.
    expect(baseErrorSub(37 * SUB)).toBe(10 * SUB + Math.floor((37 * SUB * 80) / 1000));
  });

  it('modifiers multiply and the result is clamped to [6, 64]', () => {
    expect(modifiedErrorSub(18 * SUB, [150, 200])).toBe(54 * SUB); // Jammer × Fog Disciples
    expect(modifiedErrorSub(48 * SUB, [150, 200])).toBe(64 * SUB);
    expect(modifiedErrorSub(10 * SUB, [50, 70])).toBe(6 * SUB); // Plunder × Phased Array → 3.5, clamped
    expect(modifiedErrorSub(20 * SUB, [70])).toBe(14 * SUB);
    expect(modifiedErrorSub(30 * SUB, [])).toBe(30 * SUB);
  });

  it('offsets are uniform over the disc and never leave it', () => {
    const rng = new Rng(7);
    const r = 20 * SUB;
    let sum2 = 0;
    const n = 4000;
    for (let i = 0; i < n; i++) {
      const [dx, dy] = discOffset(rng, r);
      expect(dx * dx + dy * dy).toBeLessThanOrEqual(r * r);
      sum2 += dx * dx + dy * dy;
    }
    // Uniform over a disc: E[ρ²] = r²/2.
    expect(sum2 / n / (r * r)).toBeGreaterThan(0.46);
    expect(sum2 / n / (r * r)).toBeLessThan(0.54);
  });

  it('the pinged core is always inside the drawn circle, and E follows the distance', () => {
    const { w } = setup();
    const target = w.players[1];
    const c = w.structures.get(target.coreId)!;
    const rng = new Rng(3);
    for (let i = 0; i < 300; i++) {
      const fx = rng.int(w.map.width) * SUB;
      const fy = rng.int(w.map.height) * SUB;
      const ping = makePing(w, rng, target, c, { kind: 'locator', fromX: fx, fromY: fy, mults: [] });
      expect(ping.r).toBe(baseErrorSub(dist(fx, fy, c.x, c.y)));
      expect(coreInside(ping, c)).toBe(true);
    }
    const scan = makePing(w, rng, target, c, { kind: 'locator', fromX: 0, fromY: 0, mults: [70], scanner: true });
    expect(scan.r).toBe(LOCATOR.phaseScannerError * SUB);
    expect(coreInside(scan, c)).toBe(true);
  });

  it('faction modifiers: Fog Disciples ×2, Plunder ×0.5', () => {
    const { w } = setup({ factions: ['bulwark', 'fog_disciples', 'plunder'] });
    const rng = new Rng(1);
    const from = { x: 60 * SUB, y: 60 * SUB };
    for (const pid of [1, 2]) {
      const q = w.players[pid];
      const c = w.structures.get(q.coreId)!;
      const ping = makePing(w, rng, q, c, { kind: 'locator', fromX: from.x, fromY: from.y, mults: [] });
      const base = baseErrorSub(dist(from.x, from.y, c.x, c.y));
      expect(ping.r).toBe(modifiedErrorSub(base, [pid === 1 ? 200 : 50]));
    }
  });
});

// ------------------------------------------------------------------------------------------ pulses
describe('Locator pulses (§6.2)', () => {
  it('first pulse 30 s after completion, then every Locator interval; the pinged player is warned', () => {
    const { sim, w } = setup();
    const loc = locator(w);
    const p = player(sim, 0);
    run(sim, 1);
    expect(p.locatorNextTick).toBe(w.tick + 30 * T);
    const warned = run(sim, 30 * T, 1);
    expect(p.pings).toHaveLength(1);
    const ping = p.pings[0];
    expect(ping).toMatchObject({ target: 1, kind: 'locator', tick: w.tick });
    expect(ping.r).toBe(baseErrorSub(dist(loc.x, loc.y, core(sim, 1).x, core(sim, 1).y)));
    expect(coreInside(ping, core(sim, 1))).toBe(true);
    expect(warned).toContain('Locator sweep detected.');
    expect(p.locatorNextTick).toBe(w.tick + w.settings.locatorIntervalSec * T);
    run(sim, w.settings.locatorIntervalSec * T);
    expect(p.pings).toHaveLength(1); // the new ping replaced the old one
    expect(p.pings[0].tick).toBe(w.tick);
  });

  it('tells its owner once a pulse, and leads to the nearest of those it found', () => {
    const { sim, w } = setup({ factions: ['bulwark', 'voltwrights', 'brood', 'rimebound'] });
    const loc = locator(w);
    const events = (n: number) => { const out = []; for (let i = 0; i < n; i++) out.push(...sim.step().filter((e) => (e.t === 'vox' && e.line === 'Enemy located.') || (e.t === 'alert' && e.kind === 'located'))); return out; };
    expect(events(30 * T)).toEqual([]);
    const now = events(2);
    const { pings } = player(sim, 0);
    expect(pings).toHaveLength(3);
    const near = [...pings].sort((a, b) => dist(a.x, a.y, loc.x, loc.y) - dist(b.x, b.y, loc.x, loc.y))[0];
    expect(now).toEqual([
      expect.objectContaining({ t: 'vox', to: 0 }),
      { t: 'alert', to: 0, kind: 'located', x: near.x, y: near.y },
    ]);
    // A pulse that finds nobody says nothing: here everybody else's Core is in the air.
    for (const pid of [1, 2, 3]) core(sim, pid).fx.flying = true;
    expect(events(w.settings.locatorIntervalSec * T)).toEqual([]);
  });

  it('pauses below 50% Grid satisfaction (switched off here) and stops without a Locator', () => {
    const { sim, w } = setup();
    const loc = locator(w);
    const p = player(sim, 0);
    run(sim, 10 * T);
    const due = p.locatorNextTick;
    sim.command(0, { t: 'config', ids: [loc.id], key: 'on', value: false });
    run(sim, 60 * T);
    expect(p.locatorNextTick).toBe(due + 60 * T);
    expect(p.pings).toHaveLength(0);
    sim.command(0, { t: 'config', ids: [loc.id], key: 'on', value: true });
    run(sim, due + 60 * T - w.tick + 1);
    expect(p.pings).toHaveLength(1);
    loc.hp = 0;
    run(sim, 2);
    expect(p.locatorNextTick).toBe(-1);
  });

  it('Signal Scrambler offline time pauses the countdown', () => {
    const { sim, w } = setup();
    locator(w);
    const p = player(sim, 0);
    run(sim, 5 * T);
    const due = p.locatorNextTick;
    p.locatorOfflineUntil = w.tick + 1 + 100 * T; // offline for the next 100 s
    run(sim, 100 * T);
    expect(p.locatorNextTick).toBe(due + 100 * T);
  });

  it('Phased Array ×0.7, Deep Scan army bucket, Phase Scanner E = 2 for one pulse', () => {
    const { sim, w } = setup();
    const loc = locator(w);
    const p = player(sim, 0);
    const c1 = core(sim, 1);
    for (let i = 0; i < 12; i++) {
      const u = spawnUnit(w, 'battle_tank', 1, 0, 0); // supply 3 each → 36: Large
      placeUnit(u, c1.tx + 6 + (i % 4), c1.ty + 6 + Math.floor(i / 4));
    }
    p.upgrades.add('phased_array');
    p.upgrades.add('deep_scan');
    pulse(w, p, loc);
    const base = baseErrorSub(dist(loc.x, loc.y, c1.x, c1.y));
    expect(p.pings[0].r).toBe(modifiedErrorSub(base, [70]));
    expect(p.pings[0].army).toBe('Large');
    p.phaseScannerArmed = true;
    pulse(w, p, loc);
    expect(p.pings[0].r).toBe(2 * SUB);
    expect(p.phaseScannerArmed).toBe(false);
    pulse(w, p, loc);
    expect(p.pings[0].r).toBe(modifiedErrorSub(base, [70]));
  });

  it('a Signal Jammer within 30 tiles widens E ×1.5 and hides the core 25% of the time', () => {
    const { sim, w } = setup();
    const loc = locator(w);
    const p = player(sim, 0);
    const c1 = core(sim, 1);
    wire(w, placeBuilt(w, 'signal_jammer', 1, c1.tx + 6, c1.ty));
    run(sim, 2);
    const base = baseErrorSub(dist(loc.x, loc.y, c1.x, c1.y));
    let hits = 0;
    const n = 400;
    for (let i = 0; i < n; i++) {
      p.pings = [];
      pulse(w, p, loc);
      if (p.pings.length) {
        hits++;
        expect(p.pings[0].r).toBe(modifiedErrorSub(base, [150]));
      }
    }
    expect(hits / n).toBeGreaterThan(0.68);
    expect(hits / n).toBeLessThan(0.82);
  });

  it('Iron Caravan pings show where the core was 60 s ago', () => {
    const { sim, w } = setup({ factions: ['bulwark', 'iron_caravan'] });
    const loc = locator(w);
    const p = player(sim, 0);
    run(sim, 20 * T);
    const old = { x: core(sim, 1).x, y: core(sim, 1).y };
    moveCore(w, 1, 150, 60);
    run(sim, 30 * T);
    pulse(w, p, loc);
    const g = p.pings[0];
    expect((old.x - g.x) ** 2 + (old.y - g.y) ** 2).toBeLessThanOrEqual(g.r * g.r);
    run(sim, 70 * T);
    pulse(w, p, loc);
    expect(coreInside(p.pings[0], core(sim, 1))).toBe(true);
  });

  it('eliminated targets lose their pings; enemies only, allies are never pinged', () => {
    const { sim, w } = setup({ factions: ['bulwark', 'voltwrights', 'brood'] });
    w.players[2].team = 0;
    const loc = locator(w);
    const p = player(sim, 0);
    pulse(w, p, loc);
    expect(p.pings.map((g) => g.target)).toEqual([1]);
    w.players[1].alive = false;
    run(sim, 1);
    expect(p.pings).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------------ intel & sweep
describe('Intel and Sweep', () => {
  it('Intel pings the 2 enemy cores nearest the claimer at E ×0.5', () => {
    const { w } = setup({ factions: ['bulwark', 'voltwrights', 'brood', 'rimebound'] });
    const n = intelPings(w, 0, 0, 0);
    expect(n).toBe(2);
    const p = w.players[0];
    const own = w.structures.get(p.coreId)!;
    const targets = p.pings.map((g) => g.target).sort();
    expect(targets).toEqual([2, 3]); // (190,60) and (60,190) are nearer than (190,190)
    for (const g of p.pings) {
      const c = w.structures.get(w.players[g.target].coreId)!;
      expect(g.kind).toBe('intel');
      expect(g.r).toBe(modifiedErrorSub(baseErrorSub(dist(own.x, own.y, c.x, c.y)), [50]));
      expect(coreInside(g, c)).toBe(true);
    }
  });

  it('an Intel cache says what came of it: an enemy located, or only that it is yours', () => {
    const { sim, w } = setup();
    const lines = () => {
      w.events = [];
      grantPickup(w, spawnCache(w, 100 * SUB, 100 * SUB, 'intel', w.tick), 0);
      return w.events.flatMap((e) => (e.t === 'vox' && e.to === 0 ? [e.line] : []));
    };
    expect(lines()).toEqual(['Enemy located.']);
    core(sim, 1).fx.flying = true; // nobody else is left to find
    expect(lines()).toEqual(['Cache secured.']);
  });

  it('an Intel cache leads to the nearer of the two', () => {
    const { w } = setup({ factions: ['bulwark', 'voltwrights', 'brood', 'rimebound'] });
    w.events = [];
    intelPings(w, 0, 0, 0);
    const p = w.players[0];
    const own = w.structures.get(p.coreId)!;
    const near = [...p.pings].sort((a, b) => dist(a.x, a.y, own.x, own.y) - dist(b.x, b.y, own.x, own.y))[0];
    expect(w.events.filter((e) => e.t === 'alert' && e.to === 0)).toEqual([{ t: 'alert', to: 0, kind: 'located', x: near.x, y: near.y }]);
  });

  it('Sweep reveals radius 10 with detection at an explored point; 60 s cooldown; needs the upgrade and a Comms Array', () => {
    const { sim, w } = setup();
    const p = player(sim, 0);
    const c = core(sim, 0);
    const x = 120 * SUB + SUB / 2;
    const y = 120 * SUB + SUB / 2;
    sim.command(0, { t: 'sweep', x, y });
    run(sim, 1);
    expect(w.vision[0].revealers ?? []).toHaveLength(0); // no upgrade
    p.upgrades.add('sweep');
    sim.command(0, { t: 'sweep', x, y });
    run(sim, 1);
    expect(w.vision[0].revealers ?? []).toHaveLength(0); // no Comms Array
    wire(w, placeBuilt(w, 'comms_array', 0, c.tx + 6, c.ty));
    sim.command(0, { t: 'sweep', x, y });
    run(sim, 1);
    const rv = w.vision[0].revealers!;
    expect(rv).toHaveLength(1);
    expect(rv[0]).toMatchObject({ r: UPGRADES.sweep.radius, detect: true, untilTick: w.tick + UPGRADES.sweep.durationSec * T });
    sim.command(0, { t: 'sweep', x: x + 20 * SUB, y });
    run(sim, 1);
    expect(w.vision[0].revealers!.filter((r) => r.untilTick > w.tick)).toHaveLength(1);
    expect(p.abilityReady.sweep).toBe(w.tick - 1 + UPGRADES.sweep.cooldownSec * T);
  });
});

// ------------------------------------------------------------------------------------------ caches
describe('Orbital Caches (§13.2)', () => {
  it('waves: first announced at 6:00, landing 45 s later, then every interval (Large: 3:30, 2 per wave)', () => {
    const { sim, w } = setup();
    expect(cacheIntervalTicks(w)).toBe(210 * T);
    expect(cachesPerWave(w)).toBe(2);
    run(sim, 6 * 60 * T - w.tick - 1 + w.touchdownTick);
    expect([...w.pickups.values()].filter((p) => p.kind === 'cache')).toHaveLength(0);
    const lines = run(sim, 1);
    const caches = [...w.pickups.values()].filter((p) => p.kind === 'cache');
    expect(lines).toContain('Orbital cache inbound.');
    expect(caches).toHaveLength(2);
    for (const pk of caches) {
      expect(pk.landTick).toBe(w.tick + CACHES.announceSec * T);
      expect(pk.beaconUntil).toBeGreaterThan(w.tick + 1_000_000);
      for (const q of w.players) {
        const c = w.structures.get(q.coreId)!;
        expect(dist(c.x, c.y, pk.x, pk.y)).toBeGreaterThanOrEqual(CACHES.minDistFromCore * SUB);
      }
    }
    // A unit standing on the landing spot takes 300 damage at touchdown.
    const u = spawnUnit(w, 'battle_tank', 1, caches[0].x, caches[0].y);
    const hp0 = u.hp;
    const impacts = collect(sim, CACHES.announceSec * T, (e) => e.t === 'fx' && e.id === 'cache_impact');
    expect(impacts).toHaveLength(2);
    expect(hp0 - u.hp).toBe(CACHES.impactDamage);
    const wave2 = collect(sim, 210 * T - CACHES.announceSec * T, (e) => e.t === 'vox' && e.line === 'Orbital cache inbound.');
    expect(wave2).toHaveLength(1);
  });

  it('built over after its announcement, a cache slides off to open ground', () => {
    const { sim, w } = setup();
    run(sim, 6 * 60 * T - w.tick + w.touchdownTick);
    const pk = [...w.pickups.values()].find((p) => p.kind === 'cache')!;
    const [tx, ty] = [Math.floor(pk.x / SUB), Math.floor(pk.y / SUB)];
    const s = placeBuilt(w, 'exchange', 0, tx - 1, ty - 1);
    expect(w.occ[ty * w.map.width + tx]).toBe(s.id);
    const hp = s.hp;
    run(sim, CACHES.announceSec * T);
    expect(hp - s.hp).toBe(CACHES.impactDamage);
    const [nx, ny] = [Math.floor(pk.x / SUB), Math.floor(pk.y / SUB)];
    expect(w.occ[ny * w.map.width + nx]).toBe(0);
    expect(Math.max(Math.abs(nx - tx), Math.abs(ny - ty))).toBeLessThanOrEqual(3);
    // So a rifleman can still take it.
    const u = spawnUnit(w, 'rifleman', 1, pk.x + 4 * SUB, pk.y);
    sim.command(1, { t: 'claim', units: [u.id], target: pk.id });
    run(sim, 14 * T);
    expect(w.pickups.has(pk.id)).toBe(false);
  });

  it('the HUD countdown (nextCacheLandingTick) names the tick each wave really lands', () => {
    for (const orbitalCaches of ['normal', 'high'] as const) {
      const { sim, w } = setup({ settings: { orbitalCaches } });
      const next = () => nextCacheLandingTick(w.settings, w.mapDef, w.touchdownTick, w.tick);
      const landed: number[] = [];
      const predicted: number[] = [];
      let want = next();
      const end = w.touchdownTick + (6 * 60 + 45) * T + 2 * cacheIntervalTicks(w) + 5;
      while (w.tick < end) {
        if (w.tick === want) predicted.push(want);
        const before = landed.length;
        for (const e of collect(sim, 1, (ev) => ev.t === 'fx' && ev.id === 'cache_impact')) if (e) landed.push(w.tick);
        if (landed.length > before) landed.splice(before + 1); // one entry per wave
        const n = next();
        expect(n).toBeGreaterThanOrEqual(w.tick);
        if (n !== want) {
          expect(landed.at(-1)).toBe(want); // the countdown only moves on once its wave is down
          want = n;
        }
      }
      expect(landed).toEqual(predicted);
      expect(landed).toHaveLength(3);
      expect(landed[0]).toBe(w.touchdownTick + (6 * 60 + 45) * T);
    }
    const off = setup({ settings: { orbitalCaches: 'off' } }).w;
    expect(nextCacheLandingTick(off.settings, off.mapDef, off.touchdownTick, off.tick)).toBe(-1);
    const classic = setup({ settings: { mode: 'classic' } }).w;
    expect(nextCacheLandingTick(classic.settings, classic.mapDef, classic.touchdownTick, classic.tick)).toBe(-1);
  });

  it('Exposure time comes from the map alone', () => {
    const { w } = setup();
    expect(exposureAtSec(w.mapDef)).toBe(exposureSec(w));
    expect(exposureAtSec({ ...w.mapDef, sizeClass: 'S', isWorldscar: false })).toBe(1800);
    expect(exposureAtSec({ ...w.mapDef, sizeClass: 'XL', isWorldscar: true })).toBe(5400);
  });

  it('Low/High frequency and Off; Classic has no caches', () => {
    expect(cacheIntervalTicks(setup({ settings: { orbitalCaches: 'low' } }).w)).toBe(315 * T);
    const hi = setup({ settings: { orbitalCaches: 'high' } }).w;
    expect(cacheIntervalTicks(hi)).toBe(157 * T);
    expect(cachesPerWave(hi)).toBe(3);
    for (const settings of [{ orbitalCaches: 'off' as const }, { mode: 'classic' as const }]) {
      const { sim, w } = setup({ settings });
      run(sim, 6 * 60 * T + 10);
      expect([...w.pickups.values()].filter((p) => p.kind === 'cache')).toHaveLength(0);
    }
  });

  it('spots lean toward the ground between players', () => {
    const { w } = setup({ cores: [[40, 120], [200, 120]] });
    const cores = w.players.map((q) => w.structures.get(q.coreId)!);
    // d1/d2 to the two cores: 1 = exactly between them, near 0 = in one player's backyard.
    const ratio = (x: number, y: number) => {
      const [a, b] = cores.map((c) => dist(c.x, c.y, x, y)).sort((m, n) => m - n);
      return a / b;
    };
    const n = 120;
    let picked = 0;
    for (let i = 0; i < n; i++) {
      const [s] = pickCacheSpots(w, 1);
      picked += ratio(s.x, s.y);
    }
    // Baseline: uniform valid ground (≥ 25 tiles from both cores).
    const rng = new Rng(11);
    let uniform = 0;
    for (let k = 0; k < n; ) {
      const x = (4 + rng.int(248)) * SUB + SUB / 2;
      const y = (4 + rng.int(248)) * SUB + SUB / 2;
      if (cores.some((c) => dist(c.x, c.y, x, y) < CACHES.minDistFromCore * SUB)) continue;
      uniform += ratio(x, y);
      k++;
    }
    expect(picked / n).toBeGreaterThan(uniform / n + 0.1);
  });

  it('cash scales from $1,500 at 6:00 to $4,000 at 30:00; crates scale with it', () => {
    const { sim, w } = setup();
    w.touchdownTick = w.tick - 360 * T;
    expect(cacheCashMilli(w)).toBe(1500 * MILLI);
    w.touchdownTick = w.tick - 1080 * T;
    expect(cacheCashMilli(w)).toBe(2750 * MILLI);
    w.touchdownTick = w.tick - 3000 * T;
    expect(cacheCashMilli(w)).toBe(4000 * MILLI);
    w.touchdownTick = w.tick - 360 * T;
    const p = player(sim, 0);
    const steel0 = p.materials.steel;
    const pk = spawnCache(w, 100 * SUB, 100 * SUB, 'materials', w.tick);
    grantPickup(w, pk, 0);
    expect(p.materials.steel - steel0).toBe(100 * MILLI);
    expect(w.pickups.has(pk.id)).toBe(false);
  });

  it('rolls: cash, relic (or a ground relic when both slots are full), reinforcements, intel', () => {
    const { sim, w } = setup({ factions: ['bulwark', 'voltwrights', 'brood'] });
    const p = player(sim, 0);
    w.touchdownTick = w.tick - 360 * T;
    const cash0 = p.cash;
    grantPickup(w, spawnCache(w, 100 * SUB, 100 * SUB, 'cash', w.tick), 0);
    expect(p.cash - cash0).toBe(1500 * MILLI);

    for (let i = 0; i < RELICS_MAX_HELD; i++) grantPickup(w, spawnCache(w, 100 * SUB, 100 * SUB, 'relic', w.tick), 0);
    expect(p.relics).toHaveLength(RELICS_MAX_HELD);
    const full = spawnCache(w, 100 * SUB, 100 * SUB, 'relic', w.tick);
    grantPickup(w, full, 0);
    expect(p.relics).toHaveLength(RELICS_MAX_HELD);
    expect(w.pickups.get(full.id)).toMatchObject({ kind: 'relic' });
    const relic = w.pickups.get(full.id)!.relic!;
    grantPickup(w, full, 1);
    expect(w.players[1].relics).toEqual([relic]);
    expect(w.pickups.has(full.id)).toBe(false);

    const firstNew = w.nextId;
    grantPickup(w, spawnCache(w, 100 * SUB, 100 * SUB, 'reinforcements', w.tick), 0);
    const units = [...w.units.values()].filter((u) => u.owner === 0 && u.id > firstNew);
    expect(units).toHaveLength(CACHES.reinforcements);
    for (const u of units) {
      expect(u.rank).toBe(1);
      expect(u.hp).toBe(u.maxHp);
    }

    grantPickup(w, spawnCache(w, 100 * SUB, 100 * SUB, 'intel', w.tick), 0);
    expect(p.pings.filter((g) => g.kind === 'intel').map((g) => g.target).sort()).toEqual([1, 2]);
  });

  it('a commander claims a landed cache in 4 s; an enemy in range pauses it', () => {
    const { sim, w } = setup();
    // Grace: nobody can hurt anybody, so only the contest rule holds the channel.
    w.phase = 'grace';
    w.graceEndTick = w.tick + 100_000;
    const cmd = commander(sim, 0);
    const x = 100 * SUB + SUB / 2;
    const y = 100 * SUB + SUB / 2;
    const pk = spawnCache(w, x, y, 'cash', w.tick);
    cmd.x = x;
    cmd.y = y;
    const enemy = spawnUnit(w, 'rifleman', 1, x + SUB / 2, y);
    enemy.fx.scripted = true;
    run(sim, CACHES.claimSec * T + 10);
    expect(w.pickups.has(pk.id)).toBe(true); // contested
    enemy.hp = 0;
    run(sim, 3);
    const cash0 = player(sim, 0).cash;
    run(sim, CACHES.claimSec * T + 2);
    expect(w.pickups.has(pk.id)).toBe(false);
    expect(player(sim, 0).cash).toBeGreaterThan(cash0);
  });

  it('a unit with a claim order channels it; announcement alerts everyone with the spot', () => {
    const { sim, w } = setup();
    const alerts = (() => {
      w.touchdownTick = w.tick - 360 * T + 1;
      return collect(sim, 2, (e) => e.t === 'alert' && e.kind === 'cache');
    })();
    expect(alerts).toHaveLength(w.players.length);
    const pk = spawnCache(w, 110 * SUB + SUB / 2, 110 * SUB + SUB / 2, 'cash', w.tick);
    const u = spawnUnit(w, 'rifleman', 0, 0, 0);
    placeUnit(u, 108, 110);
    sim.command(0, { t: 'claim', units: [u.id], target: pk.id });
    run(sim, 10 * T);
    expect(w.pickups.has(pk.id)).toBe(false);
  });

  it('announceWave places nothing when no ground qualifies', () => {
    const { w } = setup({ cores: [[60, 60], [190, 190]] });
    w.map.terrain.fill(Terrain.DeepWater);
    expect(announceWave(w)).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------ battle smoke
describe('Battle Smoke (§13.7)', () => {
  function hit(w: World, tx: number, ty: number, amount: number) {
    w.damageSamples.push({ x: tx * SUB, y: ty * SUB, amount, tick: w.tick });
  }

  it('≥ 1,500 damage in a 12×12 area within 8 s raises one fuzzed marker for 20 s', () => {
    const { w } = setup();
    w.tick = 1000;
    hit(w, 100, 100, 800);
    hit(w, 103, 102, 800);
    battleSmokeTick(w);
    expect(w.smokeMarkers).toHaveLength(1);
    const m = w.smokeMarkers[0];
    expect(Math.abs(m.x - m.cx)).toBeLessThanOrEqual(5 * SUB);
    expect(Math.abs(m.y - m.cy)).toBeLessThanOrEqual(5 * SUB);
    expect(m.untilTick).toBe(1000 + 20 * T);
    // Same fight keeps going: no second marker while the first is up.
    w.tick = 1010;
    hit(w, 101, 101, 2000);
    battleSmokeTick(w);
    expect(w.smokeMarkers).toHaveLength(1);
    // Elsewhere: a second marker.
    hit(w, 30, 200, 1600);
    battleSmokeTick(w);
    expect(w.smokeMarkers).toHaveLength(2);
    w.tick = 1000 + 20 * T;
    battleSmokeTick(w);
    expect(w.smokeMarkers).toHaveLength(1);
  });

  it('spread-out or slow damage does not count; samples older than 8 s are pruned even when the toggle is off', () => {
    const { w } = setup({ settings: { battleSmoke: false } });
    w.tick = 2000;
    hit(w, 100, 100, 1499);
    battleSmokeTick(w);
    expect(w.smokeMarkers).toHaveLength(0);
    w.tick = 2000 + 8 * T + 10;
    hit(w, 100, 100, 100);
    battleSmokeTick(w);
    expect(w.damageSamples).toHaveLength(1);
    expect(w.smokeMarkers).toHaveLength(0);
    const on = setup().w;
    on.tick = 3000;
    hit(on, 10, 10, 1000);
    hit(on, 60, 60, 1000);
    battleSmokeTick(on);
    expect(on.smokeMarkers).toHaveLength(0);
  });

  it('real combat damage feeds it', () => {
    const { sim, w } = setup();
    const a = spawnUnit(w, 'battle_tank', 0, 0, 0);
    const b = spawnUnit(w, 'battle_tank', 1, 0, 0);
    placeUnit(a, 120, 120);
    placeUnit(b, 124, 120);
    b.maxHp = b.hp = 100_000;
    a.maxHp = a.hp = 100_000;
    run(sim, 30 * T);
    expect(w.smokeMarkers.length + w.damageSamples.length).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------------------------------ most wanted
describe('Most Wanted (§13.6)', () => {
  const FOUR: TestSimOptions['factions'] = ['bulwark', 'voltwrights', 'brood', 'rimebound'];

  it('from 12:00 every 8:00 with ≥ 4 alive: the richest is revealed for 15 s and pays +50% bounty for 3 min', () => {
    const { sim, w } = setup({ factions: FOUR });
    w.players[2].cash += 50_000 * MILLI;
    const ws = worths(w);
    expect(netWorthMilli(ws[2])).toBeGreaterThan(netWorthMilli(ws[0]));
    const start = w.touchdownTick + MOST_WANTED.startSec * T;
    run(sim, start - w.tick - 1);
    expect(w.players[2].mostWantedUntil).toBe(0);
    const banners = collect(sim, 1, (e) => e.t === 'banner');
    expect(banners).toEqual([{ t: 'banner', to: -1, text: 'MOST WANTED', sub: 'P2' }]);
    expect(w.players[2].mostWantedUntil).toBe(w.tick + MOST_WANTED.bountyDurationSec * T);
    expect(w.players[2].coreRevealUntil).toBe(w.tick + MOST_WANTED.revealSec * T);
    const c2 = core(sim, 2);
    expect(teamSeesStructure(w, 0, c2)).toBe(true);
    run(sim, MOST_WANTED.revealSec * T);
    expect(teamSeesStructure(w, 0, c2)).toBe(false);
    const next = collect(sim, MOST_WANTED.intervalSec * T - MOST_WANTED.revealSec * T, (e) => e.t === 'banner' && e.text === 'MOST WANTED');
    expect(next).toHaveLength(1);
  });

  it('needs 4 players alive', () => {
    const { sim, w } = setup({ factions: ['bulwark', 'voltwrights', 'brood'] });
    w.touchdownTick = w.tick - MOST_WANTED.startSec * T + 5;
    const b = collect(sim, 10, (e) => e.t === 'banner' && e.text === 'MOST WANTED');
    expect(b).toHaveLength(0);
  });

  it('bounties on the Most Wanted pay ×1.5', () => {
    const { sim, w } = setup({ factions: FOUR });
    const killer = spawnUnit(w, 'battle_tank', 0, 0, 0);
    placeUnit(killer, 120, 120);
    killer.fx.scripted = true;
    const pay = (wanted: boolean) => {
      w.players[1].mostWantedUntil = wanted ? w.tick + 100 : 0;
      const v = spawnUnit(w, 'gun_buggy', 1, 0, 0); // $450 → 20% = $90
      placeUnit(v, 124, 120);
      v.damageLog.push({ attacker: killer.id, owner: 0, amount: v.hp, tick: w.tick });
      v.hp = 0;
      const c0 = w.players[0].cash;
      run(sim, 1);
      return w.players[0].cash - c0;
    };
    const normal = pay(false);
    const wanted = pay(true);
    expect(wanted - 90 * MILLI * 1.5).toBe(normal - 90 * MILLI);
  });
});

// ------------------------------------------------------------------------------------------ exposure
describe('Exposure (§13.1)', () => {
  it('off by default; when on, warns 60 s ahead and reveals every core for good', () => {
    const off = setup();
    off.w.touchdownTick = off.w.tick - exposureSec(off.w) * T;
    run(off.sim, 2);
    expect(off.w.exposure).toBe(false);

    const { sim, w } = setup({ settings: { exposure: true } });
    expect(exposureSec(w)).toBe(3600); // Large: 60:00
    w.touchdownTick = w.tick - (exposureSec(w) - 60) * T + 1;
    const warn = collect(sim, 1, (e) => e.t === 'alert' && e.kind === 'exposure');
    expect(warn).toHaveLength(w.players.length);
    expect(w.exposure).toBe(false);
    const c1 = core(sim, 1);
    expect(teamSeesStructure(w, 0, c1)).toBe(false);
    const hit = collect(sim, 60 * T, (e) => e.t === 'banner' && e.text === 'EXPOSURE');
    expect(hit).toHaveLength(1);
    expect(w.exposure).toBe(true);
    expect(teamSeesStructure(w, 0, c1)).toBe(true);
  });
});
