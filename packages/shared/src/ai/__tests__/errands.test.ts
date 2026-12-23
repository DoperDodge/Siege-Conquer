// Bot errands (ai/errands.ts): what a bot knows of prizes, squads for caches and Relics, Relic Sites, Engineers and
// Derricks, and the commander's own trips to Core Vaults.
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS } from '../../data/ai';
import { CACHES, RELIC_SITE, SURGE } from '../../data/constants';
import type { FactionId } from '../../data/types';
import { MILLI, SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { spawnCache, spawnRelicPickup, spawnVault, VAULT_BEACON_SEC } from '../../sim/pickups';
import type { Sim } from '../../sim/sim';
import { placeBuilt } from '../../sim/systems/construction';
import type { SimEvent, Structure, World } from '../../sim/types';
import { removeStructure, spawnUnit } from '../../sim/world';
import { benchCommander, collect, commander, core, moveCore, placeUnit, player, rich, run, see, testSim, weaponsFree, wire } from '../../sim/__tests__/helpers';
import { armyValue } from '../army';
import { newErrands, updateKnown, type Errands } from '../errands';
import { army, botSim, peek } from './helpers';

const S = SUB_PER_TILE;
const T = TICK_RATE;
const at = (tx: number, ty: number) => ({ x: tx * S + S / 2, y: ty * S + S / 2 });
const tiles = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) / S;
const takenBy = (pid: number) => (e: SimEvent) => e.t === 'fx' && e.id === 'pickup' && e.owner === pid;
const errands = (b: Parameters<typeof peek>[0]): Errands => peek(b).errands;

/** Two rivals and P2, who shares its sight with P0's bot (so that the bot has eyes it doesn't move). */
const ALLY = 2;
const three = { factions: ['bulwark', 'voltwrights', 'cipher'] as FactionId[], setup: (w: World) => void (w.players[ALLY].team = 0) };

/** A lookout on tile (tx, ty) that starts no fights. */
function eye(w: World, tx: number, ty: number, pid = 0) {
  const u = spawnUnit(w, 'scout_bike', pid, 0, 0);
  placeUnit(u, tx, ty);
  u.stance = 'hold_fire';
  see(w);
  return u;
}

describe('what a bot knows of prizes', () => {
  function dark() {
    const sim = testSim();
    const w = sim.world;
    weaponsFree(w);
    benchCommander(w, 0);
    benchCommander(w, 1);
    const st = newErrands(w);
    return { sim, w, st, look: () => updateKnown(w, w.players[0], st) };
  }

  it('a cache is on everyone\'s map until somebody claims it', () => {
    const { w, st, look } = dark();
    const pk = spawnCache(w, 150 * S, 120 * S, 'relic', w.tick + 45 * T);
    look();
    expect(st.pickups.get(pk.id)).toMatchObject({ kind: 'cache', x: pk.x, y: pk.y, landTick: pk.landTick });
    expect(st.pickups.get(pk.id)).not.toHaveProperty('roll'); // what is inside shows when it is opened
    w.pickups.delete(pk.id);
    look();
    expect(st.pickups.has(pk.id)).toBe(false);
  });

  it('a Core Vault shows for 30 s, then only to those who look; it stays remembered until somebody finds it gone', () => {
    const { sim, w, st, look } = dark();
    const pk = spawnVault(w, 150 * S, 120 * S, 1000 * MILLI, {}, 1)!;
    look();
    expect(st.pickups.has(pk.id)).toBe(true);
    run(sim, VAULT_BEACON_SEC * T + 1);
    const late = newErrands(w);
    updateKnown(w, w.players[0], late);
    expect(late.pickups.has(pk.id)).toBe(false); // came too late to see it
    w.pickups.delete(pk.id); // somebody took it out of sight
    look();
    expect(st.pickups.has(pk.id)).toBe(true);
    eye(w, 148, 120);
    look();
    expect(st.pickups.has(pk.id)).toBe(false);
  });

  it('a Relic on the ground takes eyes to find, and a site is struck off once it is seen gone', () => {
    const { w, st, look } = dark();
    const pk = spawnRelicPickup(w, 150 * S, 120 * S, 'nanite_cloud', -1);
    look();
    expect(st.pickups.has(pk.id)).toBe(false);
    const u = eye(w, 148, 120);
    look();
    expect(st.pickups.has(pk.id)).toBe(true);

    const neutral = testSim({ keepNeutrals: true });
    const nw = neutral.world;
    const known = newErrands(nw);
    const derrick = known.sites.find((s) => s.type === 'derrick')!;
    expect(nw.structures.get(derrick.id)?.def).toBe('derrick');
    removeStructure(nw, nw.structures.get(derrick.id)!);
    updateKnown(nw, nw.players[0], known);
    expect(known.sites).toContain(derrick);
    eye(nw, derrick.tx - 3, derrick.ty);
    updateKnown(nw, nw.players[0], known);
    expect(known.sites).not.toContain(derrick);
    expect(u.hp).toBeGreaterThan(0);
  });
});

describe('caches', () => {
  /** P0's bot with 8 riflemen and 2 tanks at home (too few for a wave), and a cache coming down 26 tiles away. */
  function race(roll = 'cash') {
    const s = botSim('normal', 0, three);
    const w = s.sim.world;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    const c = core(s.sim, 0);
    const units = [...army(s.sim, 0, 'rifleman', 8, c.tx + 8, c.ty + 6), ...army(s.sim, 0, 'battle_tank', 2, c.tx + 8, c.ty + 9)];
    const pk = spawnCache(w, c.x + 26 * S, c.y + S / 2, roll, w.tick + CACHES.announceSec * T);
    return { ...s, w, c, units, pk };
  }

  it('sends part of the army, which waits clear of the landing spot, claims the cache and comes home', () => {
    const { sim, bot, w, c, units, pk } = race();
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    const [e] = errands(bot).list;
    expect(e).toMatchObject({ kind: 'pickup', target: pk.id });
    const squad = units.filter((u) => e.units.includes(u.id));
    expect(squad.length).toBe(e.units.length);
    expect(squad.length).toBeLessThan(units.length);
    expect(armyValue(w, w.players[0], squad)).toBeGreaterThanOrEqual(AI.squadMin);
    run(sim, pk.landTick - w.tick + 1);
    for (const u of squad) {
      expect(u.hp, u.def).toBe(u.maxHp); // nobody stood under it
      expect(tiles(u, pk), u.def).toBeLessThan(10);
    }
    expect(collect(sim, 15 * T, takenBy(0))).toHaveLength(1);
    expect(w.pickups.has(pk.id)).toBe(false);
    expect(errands(bot).list.some((q) => q.target === pk.id)).toBe(false);
    run(sim, 30 * T);
    for (const u of squad) expect(tiles(u, c), u.def).toBeLessThan(AI.musterTiles + AI.gatherTiles + 2);
  });

  it('drives off a weaker squad before it claims', () => {
    const { sim, w, pk } = race();
    const foes = army(sim, 1, 'rifleman', 2, Math.floor(pk.x / S) + 5, Math.floor(pk.y / S));
    const got = collect(sim, pk.landTick - w.tick + 40 * T, takenBy(0));
    expect(got).toHaveLength(1);
    expect(foes.every((u) => u.hp <= 0)).toBe(true);
  });

  it('leaves it to a clearly stronger force, whether it sees them before leaving or on arrival', () => {
    const seen = race();
    army(seen.sim, 1, 'battle_tank', 6, Math.floor(seen.pk.x / S) + 3, Math.floor(seen.pk.y / S));
    eye(seen.w, Math.floor(seen.pk.x / S) - 6, Math.floor(seen.pk.y / S), ALLY).stance = 'hold';
    for (let i = 0; i < 20; i++) {
      run(seen.sim, 10);
      expect(errands(seen.bot).list).toHaveLength(0);
    }

    const { sim, bot, units, pk, w } = race();
    army(sim, 1, 'battle_tank', 6, Math.floor(pk.x / S) + 3, Math.floor(pk.y / S)).forEach((u) => (u.stance = 'hold'));
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    expect(errands(bot).list).toHaveLength(1);
    run(sim, 30 * T);
    expect(errands(bot).list).toHaveLength(0);
    expect(errands(bot).skip.has(pk.id)).toBe(true);
    expect(units.filter((u) => u.hp > 0).length).toBeGreaterThanOrEqual(units.length - 3);
    expect(w.pickups.has(pk.id)).toBe(true);
  });

  it('turns the squad around when home needs it, and keeps it there until the fight is over', () => {
    const { sim, bot, sent, c, pk, w } = race();
    run(sim, 6 * T);
    expect(errands(bot).list).toHaveLength(1);
    const raiders = army(sim, 1, 'battle_tank', 4, c.tx - 9, c.ty + 1);
    see(w);
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    expect(errands(bot).list).toHaveLength(0);
    const from = sent.length;
    for (let i = 0; i < 20 * T && raiders.some((u) => u.hp > 0) && peek(bot).threat; i++) {
      sim.step();
      expect(errands(bot).list, `${i}`).toHaveLength(0);
    }
    expect(sent.slice(from).some((q) => q.t === 'claim')).toBe(false);
    expect(w.pickups.has(pk.id)).toBe(true);
  });

  it('takes a Relic only with a hand free for it', () => {
    const { sim, bot, w, pk } = race();
    w.pickups.delete(pk.id);
    const relic = spawnRelicPickup(w, pk.x, pk.y, 'nanite_cloud', -1);
    eye(w, Math.floor(pk.x / S) - 6, Math.floor(pk.y / S), ALLY);
    player(sim, 0).relics = ['cloak_field', 'phase_scanner'];
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    expect(errands(bot).list).toHaveLength(0);
    player(sim, 0).relics = ['cloak_field'];
    run(sim, 30 * T);
    expect(player(sim, 0).relics).toEqual(['cloak_field', 'nanite_cloud']);
    expect(w.pickups.has(relic.id)).toBe(false);
  });
});

describe('Relic Sites', () => {
  /** P0's base 27 tiles from the sandbox's Relic Site during the grace period, with an army at home. */
  function near(level: 'easy' | 'normal') {
    const s = botSim(level, 0, { keepNeutrals: true, cores: [[90, 110], [190, 190]] });
    benchCommander(s.sim.world, 0);
    const c = core(s.sim, 0);
    army(s.sim, 0, 'battle_tank', 2, c.tx + 6, c.ty - 4);
    army(s.sim, 0, 'rocket_trooper', 4, c.tx + 6, c.ty - 2);
    return s;
  }

  it('the army clears a site near home during the grace period and takes the Relic', () => {
    const { sim, bot } = near('normal');
    const cleared = collect(sim, 75 * T, (e) => e.t === 'fx' && e.id === 'relic_site_cleared');
    expect(cleared).toHaveLength(1);
    expect(player(sim, 0).relics).toHaveLength(1);
    const site = errands(bot).sites.find((q) => q.type === 'relic_site')!;
    // Its Sentinels are back in 8 minutes: no use coming earlier.
    expect(errands(bot).skip.get(site.id)! - sim.world.tick).toBeGreaterThan((RELIC_SITE.rearmSec - 60) * T);
  });

  it('stays home when the grace period would end on the way, and always at Easy', () => {
    const late = near('normal');
    late.sim.world.graceEndTick = late.sim.world.tick + 50 * T;
    run(late.sim, 5 * T);
    expect(errands(late.bot).list).toHaveLength(0);
    const easy = near('easy');
    run(easy.sim, 5 * T);
    expect(errands(easy.bot).list).toHaveLength(0);
  });
});

describe('Engineers', () => {
  /** P0's base 20 tiles from a Derrick, with a Barracks. */
  function derrick() {
    const s = botSim('normal', 0, { keepNeutrals: true, cores: [[52, 112], [190, 190]] });
    const w = s.sim.world;
    benchCommander(w, 0);
    benchCommander(w, 1);
    rich(w, 0);
    const c = core(s.sim, 0);
    wire(w, placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty));
    const d = errands(s.bot).sites.filter((q) => q.type === 'derrick').sort((a, b) => tiles(a, c) - tiles(b, c))[0];
    return { ...s, w, c, d, well: () => w.structures.get(d.id) as Structure };
  }

  it('trains one and takes the Derrick near home', () => {
    const { sim, w, well } = derrick();
    expect(well().owner).toBe(-1);
    for (let i = 0; i < 90 * T && well().owner !== 0; i++) sim.step();
    expect(well().owner).toBe(0);
    expect([...w.units.values()].some((u) => u.owner === 0 && u.def === 'engineer')).toBe(false); // spent on it
  });

  it('gives up a Derrick somebody else has taken and waits at home', () => {
    const { sim, bot, w, c, d, well } = derrick();
    const eng = spawnUnit(w, 'engineer', 0, 0, 0);
    placeUnit(eng, c.tx + 2, c.ty + 7);
    // The other Derricks are out of this test.
    for (const s of [...errands(bot).sites]) if (s.type !== 'relic_site' && s.id !== d.id) removeStructure(w, w.structures.get(s.id)!);
    errands(bot).sites = errands(bot).sites.filter((s) => s.id === d.id);
    run(sim, 2 * T);
    expect(errands(bot).list).toMatchObject([{ kind: 'capture', target: d.id, units: [eng.id] }]);
    well().owner = 1; // faster
    run(sim, 25 * T);
    expect(errands(bot).list).toHaveLength(0);
    expect(errands(bot).skip.has(d.id)).toBe(true);
    expect(well().owner).toBe(1);
    run(sim, 20 * T);
    expect(eng.hp).toBeGreaterThan(0);
    expect(tiles(eng, c)).toBeLessThan(AI.gatherTiles + 2);
  });
});

describe('Overcharge Surges', () => {
  /** P0's bot with 8 riflemen and 2 tanks at home (too few for a wave), 20 tiles from a Derrick that is about to surge. */
  function surge(owner = -1, engineer = true) {
    const s = botSim('normal', 0, { ...three, keepNeutrals: true, cores: [[52, 112], [190, 190], [190, 60]] });
    const w = s.sim.world;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    const c = core(s.sim, 0);
    const wells = errands(s.bot).sites.filter((q) => q.type === 'derrick').sort((a, b) => tiles(a, c) - tiles(b, c));
    for (const d of wells.slice(1)) removeStructure(w, w.structures.get(d.id)!); // the others are out of this test
    errands(s.bot).sites = [wells[0]];
    const well = w.structures.get(wells[0].id)!;
    well.owner = owner;
    const units = [...army(s.sim, 0, 'rifleman', 8, c.tx + 8, c.ty + 6), ...army(s.sim, 0, 'battle_tank', 2, c.tx + 8, c.ty + 9)];
    const eng = engineer ? spawnUnit(w, 'engineer', 0, 0, 0) : null;
    if (eng) placeUnit(eng, c.tx + 2, c.ty + 7);
    w.timers.surgeNext = 1e9;
    w.surge = { site: well.id, from: w.tick + SURGE.warnSec * T, until: w.tick + (SURGE.warnSec + SURGE.lastSec) * T };
    return { ...s, w, c, well, units, eng, end: w.surge.until, squad: () => errands(s.bot).list.find((e) => e.kind === 'surge') };
  }

  it('part of the army and an Engineer go for a free one, hold it while it pays and come home', () => {
    const { sim, w, c, well, units, eng, end, squad } = surge();
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    const e = squad()!;
    expect(e).toMatchObject({ target: well.id });
    expect(e.units).toContain(eng!.id);
    const troops = units.filter((u) => e.units.includes(u.id));
    expect(armyValue(w, w.players[0], troops)).toBeGreaterThanOrEqual(AI.squadMin);
    expect(troops.length).toBeLessThan(units.length);
    run(sim, SURGE.warnSec * T);
    expect(well.owner).toBe(0);
    expect(w.units.has(eng!.id)).toBe(false); // spent on it
    while (w.tick < end - 2) {
      sim.step();
      if (w.tick % T === 0) for (const u of troops) expect(tiles(u, well), u.def).toBeLessThan(9);
    }
    run(sim, 10 * T);
    expect(squad()).toBeUndefined();
    for (const u of troops) expect(tiles(u, c), u.def).toBeLessThan(AI.musterTiles);
  });

  it('they shoot up an enemy\'s until the Engineer can take it; he keeps out of the fight', () => {
    const { sim, w, well, eng, end } = surge(1);
    const guards = army(sim, 1, 'rifleman', 2, well.tx - 4, well.ty);
    while (w.tick < end && well.owner !== 0) {
      sim.step();
      if (guards.some((u) => u.hp > 0)) expect(tiles(eng!, well)).toBeGreaterThan(5);
    }
    expect(well.owner).toBe(0);
    expect(guards.every((u) => u.hp <= 0)).toBe(true);
    expect((end - w.tick) / T).toBeGreaterThan(20);
    expect(well.hp * 100).toBeGreaterThan(well.maxHp * 30); // not shot to pieces
  });

  it('they guard their own, without the Engineer', () => {
    const { sim, w, well, units, end, squad } = surge(0);
    run(sim, SURGE.warnSec * T);
    const e = squad()!;
    const troops = units.filter((u) => e.units.includes(u.id));
    expect(e.units).toEqual(troops.map((u) => u.id));
    for (const u of troops) expect(tiles(u, well), u.def).toBeLessThan(9);
    const raid = army(sim, 1, 'rifleman', 2, well.tx + 8, well.ty + 6);
    sim.command(1, { t: 'move', units: raid.map((u) => u.id), x: well.x, y: well.y, attackMove: true });
    run(sim, 20 * T);
    expect(raid.every((u) => u.hp <= 0)).toBe(true);
    expect([well.owner, w.tick < end]).toEqual([0, true]);
  });

  it('trains an Engineer for it if there is none', () => {
    const { sim, w, c, well, end } = surge(1, false);
    rich(w, 0);
    wire(w, placeBuilt(w, 'barracks', 0, c.tx + 6, c.ty));
    while (w.tick < end && well.owner !== 0) sim.step();
    expect(well.owner).toBe(0);
  });

  it('gives this one up for good when it meets a clearly stronger force', () => {
    const { sim, bot, w, well, units, end, squad } = surge(1);
    army(sim, 1, 'battle_tank', 6, well.tx - 3, well.ty + 3).forEach((u) => (u.stance = 'hold'));
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    expect(squad()).toBeDefined();
    while (w.tick < end && squad()) sim.step();
    expect(w.tick).toBeLessThan(end - 60 * T);
    while (w.tick < end) {
      sim.step();
      expect(squad()).toBeUndefined();
    }
    expect(units.filter((u) => u.hp > 0).length).toBeGreaterThanOrEqual(units.length - 3);
    expect(errands(bot).list).toHaveLength(0);
  });

  it('leaves one far from home alone, and one that is nearly over', () => {
    const far = surge();
    const site = errands(far.bot).sites[0];
    const { w, well, c } = far;
    for (const u of far.units) u.stance = 'hold';
    moveCore(w, 0, site.tx + AI.surgeTiles, site.ty);
    expect(tiles(c, well)).toBeGreaterThan(AI.surgeTiles);
    const late = surge();
    late.w.surge!.until = late.w.tick + 35 * T;
    for (const s of [far, late]) {
      for (let i = 0; i < 10; i++) {
        run(s.sim, 10);
        expect(s.squad()).toBeUndefined();
      }
    }
  });

  it('runs home when the base needs it', () => {
    const { sim, w, c, squad } = surge(0);
    run(sim, 10 * T);
    expect(squad()).toBeDefined();
    army(sim, 1, 'battle_tank', 4, c.tx - 9, c.ty + 1);
    see(w);
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    expect(squad()).toBeUndefined();
  });
});

describe('the commander', () => {
  function fly(from: number, foes = 0): { sim: Sim; w: World; job: () => number; vault: number } {
    const s = botSim('normal', 0, three);
    const w = s.sim.world;
    weaponsFree(w);
    benchCommander(w, 1);
    benchCommander(w, ALLY);
    const c = core(s.sim, 0);
    const pk = spawnVault(w, c.x + 40 * S, c.y, 3000 * MILLI, { steel: 100 * MILLI }, from)!;
    if (foes) {
      army(s.sim, 1, 'rocket_trooper', foes, Math.floor(pk.x / S) + 2, Math.floor(pk.y / S)).forEach((u) => (u.stance = 'hold'));
      eye(w, Math.floor(pk.x / S) - 7, Math.floor(pk.y / S), ALLY).stance = 'hold';
    }
    return { sim: s.sim, w, job: () => errands(s.bot).job, vault: pk.id };
  }

  it('fetches a Core Vault as soon as it sees the beacon', () => {
    const { sim, w, vault } = fly(1);
    const steel = player(sim, 0).materials.steel;
    expect(collect(sim, 25 * T, takenBy(0))).toHaveLength(1);
    expect(w.pickups.has(vault)).toBe(false);
    expect(player(sim, 0).materials.steel).toBe(steel + 100 * MILLI);
  });

  it('knows it cannot take its own', () => {
    const { sim, job } = fly(0);
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    expect(job()).toBe(0);
  });

  it('waits until nobody there can shoot it down', () => {
    const { sim, w, job, vault } = fly(1, 3);
    run(sim, 10 * T);
    expect(job()).toBe(0);
    expect(commander(sim, 0).hp).toBe(commander(sim, 0).maxHp);
    for (const u of w.units.values()) if (u.owner === 1) u.hp = 0;
    expect(collect(sim, 30 * T, takenBy(0))).toHaveLength(1);
    expect(w.pickups.has(vault)).toBe(false);
  });

  it('is covered by the wave, which holds the ground around the vault until it has it', () => {
    const { sim, bot } = botSim('normal');
    const w = sim.world;
    weaponsFree(w);
    benchCommander(w, 1);
    const far = core(sim, 1);
    const tanks = army(sim, 0, 'battle_tank', 8, far.tx - 22, far.ty);
    peek(bot).launch(w, w.players[0], tanks);
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    expect(peek(bot).mode).toBe('attack');
    const spot = at(far.tx - 26, far.ty - 8);
    const pk = spawnVault(w, spot.x, spot.y, 3000 * MILLI, {}, 2)!;
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    expect(errands(bot).job).toBe(pk.id);
    expect(peek(bot).attackGoal(w, w.players[0], tanks)).toEqual({ x: pk.x, y: pk.y });
  });
});
