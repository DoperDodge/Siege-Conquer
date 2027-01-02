// Relics (§13.3): the ten one-use effects, RELIC_USE validation, and Relic Sites (Sentinels, drop, re-arm).
import { describe, expect, it } from 'vitest';
import { RELIC_EFFECTS, RELIC_SITE } from '../../data/constants';
import { Ore } from '../../data/terrain';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { mainGrid } from '../grid';
import { prototypeDef } from '../royale/relics';
import { placeBuilt } from '../systems/construction';
import type { Structure, World } from '../types';
import { NEUTRAL } from '../types';
import { teamSeesStructure } from '../vision/query';
import { spawnUnit } from '../world';
import { benchCommander, collect, commander, core, placeUnit, player, run, see, testSim, weaponsFree, wire, type TestSimOptions } from './helpers';

const SUB = SUB_PER_TILE;
const T = 20;

function setup(opts: TestSimOptions = {}) {
  const sim = testSim(opts);
  weaponsFree(sim.world);
  return { sim, w: sim.world };
}

/** Give P0 a relic in slot 0 and use it. */
function use(sim: ReturnType<typeof testSim>, relic: string, target: { x?: number; y?: number; player?: number } = {}, pid = 0): string[] {
  sim.world.players[pid].relics = [relic];
  sim.command(pid, { t: 'relic_use', slot: 0, ...target });
  return run(sim, 1, pid);
}

const at = (tx: number, ty: number) => ({ x: tx * SUB + SUB / 2, y: ty * SUB + SUB / 2 });

describe('Relics (§13.3)', () => {
  it('Orbital Strike: 1,500 true damage in radius 3 where you see; a blind target keeps the relic', () => {
    const { sim, w } = setup();
    benchCommander(w, 0);
    const c0 = core(sim, 0);
    const titan = spawnUnit(w, 'titan_walker', 1, 0, 0);
    titan.stance = 'hold_fire';
    placeUnit(titan, c0.tx + 8, c0.ty + 1);
    const far = spawnUnit(w, 'titan_walker', 1, 0, 0);
    far.stance = 'hold_fire';
    placeUnit(far, c0.tx + 12, c0.ty + 1); // 4 tiles away: outside the blast
    see(w);
    const lines = use(sim, 'orbital_strike', { x: titan.x, y: titan.y });
    expect(titan.hp).toBe(3200 - 1500);
    expect(far.hp).toBe(3200);
    expect(player(sim, 0).relics).toEqual([]);
    expect(lines).not.toContain('Invalid target.');

    const blind = use(sim, 'orbital_strike', at(200, 200));
    expect(blind).toContain('Invalid target.');
    expect(player(sim, 0).relics).toEqual(['orbital_strike']);
  });

  it('Cloak Field: own structures within 10 tiles vanish for 90 s, even from a unit standing next to them', () => {
    const { sim, w } = setup();
    benchCommander(w, 0);
    const c0 = core(sim, 0);
    const bar = placeBuilt(w, 'barracks', 0, c0.tx + 8, c0.ty);
    const farBar = placeBuilt(w, 'barracks', 0, c0.tx + 30, c0.ty);
    const scout = spawnUnit(w, 'rifleman', 1, 0, 0);
    scout.stance = 'hold_fire';
    placeUnit(scout, bar.tx - 1, bar.ty + 1);
    const scout2 = spawnUnit(w, 'rifleman', 1, 0, 0);
    scout2.stance = 'hold_fire';
    placeUnit(scout2, farBar.tx - 1, farBar.ty + 1);
    see(w);
    run(sim, 2);
    expect(teamSeesStructure(w, 1, bar)).toBe(true);
    expect(w.vision[1].ghosts.has(bar.id)).toBe(true);
    use(sim, 'cloak_field', { x: c0.x, y: c0.y });
    expect(teamSeesStructure(w, 1, bar)).toBe(false);
    expect(teamSeesStructure(w, 1, c0)).toBe(false); // the Core is within 10 tiles too
    expect(teamSeesStructure(w, 1, farBar)).toBe(true); // 30 tiles away
    run(sim, 2);
    expect(w.vision[1].ghosts.has(bar.id)).toBe(false); // looking at it shows nothing there
    run(sim, RELIC_EFFECTS.cloakField.sec * T);
    expect(teamSeesStructure(w, 1, bar)).toBe(true);
    // Nothing of yours in range: the relic is kept.
    expect(use(sim, 'cloak_field', at(220, 20))).toContain('Invalid target.');
  });

  it('Exposure still shows a cloaked Core', () => {
    const { sim, w } = setup();
    const c0 = core(sim, 0);
    use(sim, 'cloak_field', { x: c0.x, y: c0.y });
    expect(teamSeesStructure(w, 1, c0)).toBe(false);
    w.exposure = true;
    expect(teamSeesStructure(w, 1, c0)).toBe(true);
  });

  it('Chrono Battery: Main Grid held at 100% for 60 s without draining, batteries filled', () => {
    const { sim, w } = setup();
    const c0 = core(sim, 0);
    const bat = wire(w, placeBuilt(w, 'battery', 0, c0.tx + 6, c0.ty));
    // Twice the 10 PU/s the Core supplies.
    for (let i = 0; i < 2; i++) wire(w, placeBuilt(w, 'advanced_lab', 0, c0.tx + 8 + i * 4, c0.ty + 8));
    run(sim, 40);
    expect(mainGrid(w, 0)!.satisfaction).toBeLessThan(1_000_000);
    use(sim, 'chrono_battery');
    expect(bat.batteryStored).toBe(1000 * MILLI);
    run(sim, 20 * T);
    expect(mainGrid(w, 0)!.satisfaction).toBe(1_000_000);
    expect(bat.batteryStored).toBe(1000 * MILLI);
    // Then the deficit (10 PU/s) drains the batteries again.
    run(sim, 41 * T);
    expect(bat.batteryStored).toBeLessThan(1000 * MILLI);
    expect(bat.batteryStored).toBeGreaterThan(980 * MILLI);
  });

  it('Prototype Walker: the faction T3 at the commander, without T3 tech; Phase Scanner arms the next pulse', () => {
    const { sim, w } = setup();
    const cmdr = commander(sim, 0);
    const def = prototypeDef(player(sim, 0))!;
    expect(def).toBeTruthy();
    const before = [...w.units.keys()];
    use(sim, 'prototype_walker');
    const walker = [...w.units.values()].find((u) => !before.includes(u.id) && u.def === def)!;
    expect(walker.owner).toBe(0);
    expect(Math.hypot(walker.x - cmdr.x, walker.y - cmdr.y)).toBeLessThan(4 * SUB);
    use(sim, 'phase_scanner');
    expect(player(sim, 0).phaseScannerArmed).toBe(true);
  });

  it('Nanite Cloud: every structure heals 30% of max HP over 10 s', () => {
    const { sim, w } = setup();
    benchCommander(w, 0);
    const c0 = core(sim, 0);
    const bar = placeBuilt(w, 'barracks', 0, c0.tx + 8, c0.ty);
    bar.hp = Math.floor(bar.maxHp / 4);
    const hp0 = bar.hp;
    use(sim, 'nanite_cloud');
    run(sim, 11 * T);
    expect(bar.hp - hp0).toBe(10 * Math.floor((bar.maxHp * 30) / 1000));
  });

  it('Signal Scrambler: needs a ping on the target, then knocks its Locator out for 5 min', () => {
    const { sim, w } = setup();
    const p1 = player(sim, 1);
    expect(use(sim, 'signal_scrambler', { player: 1 })).toContain('Invalid target.');
    player(sim, 0).pings.push({ target: 1, x: 0, y: 0, r: SUB, tick: w.tick, kind: 'locator' } as never);
    const ev = collect(sim, 0, () => true);
    expect(ev).toEqual([]);
    player(sim, 0).relics = ['signal_scrambler'];
    sim.command(0, { t: 'relic_use', slot: 0, player: 1 });
    const lines = run(sim, 1, 1);
    expect(p1.locatorOfflineUntil).toBe(w.tick + RELIC_EFFECTS.signalScrambler.sec * T);
    expect(lines).toContain('Locator offline.');
    expect(player(sim, 0).relics).toEqual([]);
  });

  it('Gold Seeder: a 16-tile gold vein with one Vein Heart on explored open ground', () => {
    const { sim, w } = setup();
    const c0 = core(sim, 0);
    const tx = c0.tx + 20;
    const ty = c0.ty + 20;
    const v0 = w.map.version;
    const hearts = () => w.map.veinHeart.reduce((a, v) => a + (v ? 1 : 0), 0);
    const hearts0 = hearts();
    use(sim, 'gold_seeder', at(tx, ty));
    const gold = () => w.map.ore.reduce((a, v) => a + (v === Ore.Gold ? 1 : 0), 0);
    expect(gold()).toBe(RELIC_EFFECTS.goldSeeder.tiles);
    expect(hearts()).toBe(hearts0 + 1);
    expect(w.map.ore[ty * w.map.width + tx]).toBe(Ore.Gold);
    expect(w.map.version).toBeGreaterThan(v0);
    // On ore, on a building or unexplored: refused, the relic stays.
    expect(use(sim, 'gold_seeder', at(tx, ty))).toContain('Invalid target.');
    use(sim, 'gold_seeder', at(c0.tx + 1, c0.ty + 1));
    expect(player(sim, 0).relics).toEqual(['gold_seeder']);
    w.vision[0].explored.fill(0);
    use(sim, 'gold_seeder', at(tx + 30, ty));
    expect(player(sim, 0).relics).toEqual(['gold_seeder']);
    expect(gold()).toBe(RELIC_EFFECTS.goldSeeder.tiles);
  });

  it('Mercenary Contract: a rifle squad and 2 gun jeeps fight for you for 3 min', () => {
    const { sim, w } = setup();
    use(sim, 'mercenary_contract');
    const mercs = () => [...w.units.values()].filter((u) => u.def === 'merc_rifle' || u.def === 'merc_jeep');
    expect(mercs().map((u) => u.def).sort()).toEqual(['merc_jeep', 'merc_jeep', 'merc_rifle', 'merc_rifle', 'merc_rifle', 'merc_rifle']);
    for (const u of mercs()) expect(u.owner).toBe(0);
    const supply = player(sim, 0).supplyUsed;
    run(sim, RELIC_EFFECTS.mercenaryContract.sec * T);
    expect(mercs()).toHaveLength(0);
    expect(player(sim, 0).supplyUsed).toBeLessThanOrEqual(supply);
  });

  it('Emergency Thrusters: a free Relaunch with a 5 s prep that ignores the 10:00 clock', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    const cash = p0.cash;
    const c0 = core(sim, 0);
    use(sim, 'emergency_thrusters', at(c0.tx + 2, c0.ty + 60));
    expect(p0.relaunch).toMatchObject({ stage: 'prep', untilTick: w.tick + RELIC_EFFECTS.emergencyThrusters.prepSec * T, free: true });
    expect(p0.cash).toBeGreaterThanOrEqual(cash);
  });

  it('relics only work in play, and only for the living', () => {
    const { sim, w } = setup();
    w.phase = 'landing';
    use(sim, 'phase_scanner');
    expect(player(sim, 0).relics).toEqual(['phase_scanner']);
    w.phase = 'live';
    w.players[0].alive = false;
    use(sim, 'phase_scanner');
    expect(player(sim, 0).relics).toEqual(['phase_scanner']);
    expect(player(sim, 0).phaseScannerArmed).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------ Relic Sites
function site(w: World): Structure {
  return [...w.structures.values()].find((s) => s.site?.type === 'relic_site')!;
}

describe('Relic Sites (§13.3)', () => {
  it('Sentinels (~1,500 HP) guard the site; clearing them drops a Relic; it re-arms 8 min later', () => {
    const { sim, w } = setup({ keepNeutrals: true });
    run(sim, 1);
    const s = site(w);
    const guards = (s.fx.sentinels as number[]).map((id) => w.units.get(id)!);
    expect(guards).toHaveLength(3);
    expect(guards.reduce((a, u) => a + u.maxHp, 0)).toBe(RELIC_SITE.sentinelHp);
    for (const u of guards) {
      expect(u.owner).toBe(NEUTRAL);
      expect(Math.hypot(u.x - s.x, u.y - s.y)).toBeLessThan(6 * SUB);
    }
    for (const u of guards) u.hp = 0;
    const dropped = collect(sim, 2, (e) => e.t === 'fx' && e.id === 'relic_site_cleared');
    expect(dropped).toHaveLength(1);
    const relic = [...w.pickups.values()].find((k) => k.kind === 'relic')!;
    expect(relic).toBeTruthy();
    // At the foot of the site, on ground every vehicle can stand on.
    expect(relic.y - s.y).toBe((s.h * SUB) / 2 + SUB / 2);
    expect(relic.x).toBe(s.x);
    expect(w.occ[Math.floor(relic.y / SUB) * w.map.width + Math.floor(relic.x / SUB)]).toBe(0);
    expect(s.fx.sentinels).toBeUndefined();
    run(sim, RELIC_SITE.rearmSec * T - 10);
    expect(s.fx.sentinels).toBeUndefined();
    run(sim, 20);
    expect(s.fx.sentinels).toHaveLength(3);
  });

  it('any ground unit can take the Relic of a cleared site', () => {
    for (const def of ['rifleman', 'battle_tank', 'gun_buggy']) {
      const { sim, w } = setup({ keepNeutrals: true });
      run(sim, 1);
      const s = site(w);
      for (const id of s.fx.sentinels as number[]) w.units.get(id)!.hp = 0;
      run(sim, 2);
      const relic = [...w.pickups.values()].find((k) => k.kind === 'relic')!;
      const u = spawnUnit(w, def, 0, s.x, s.y + 8 * SUB);
      sim.command(0, { t: 'claim', units: [u.id], target: relic.id });
      run(sim, 14 * T);
      expect(w.pickups.has(relic.id), def).toBe(false);
      expect(w.players[0].relics, def).toEqual([relic.relic]);
    }
  });

  it('Classic has no Relics: the sites stay empty', () => {
    const { sim, w } = setup({ keepNeutrals: true, settings: { mode: 'classic' } });
    run(sim, 2);
    expect(site(w).fx.sentinels).toBeUndefined();
    expect([...w.units.values()].some((u) => u.def === 'sentinel')).toBe(false);
  });
});
