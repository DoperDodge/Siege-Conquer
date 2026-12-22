// Exile Protocol (§13.5), Core Vaults and Derelicts (§13.4), placements (§3.3) and the conquest timelapse (§13.1).
import { describe, expect, it } from 'vitest';
import { DERELICT, EXILE, STATS } from '../../data/constants';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { decodeTimelapse } from '../royale/stats';
import { buildView, createViewerState } from '../../net/view';
import { validatePlacement } from '../buildarea';
import { placeBuilt, swapCommanderTier } from '../systems/construction';
import { produceBlocked } from '../systems/production';
import type { SimEvent, Structure, World } from '../types';
import { NEUTRAL } from '../types';
import { spawnUnit } from '../world';
import { collect, commander, core, placeUnit, player, run, testSim, weaponsFree, type TestSimOptions } from './helpers';

const SUB = SUB_PER_TILE;
const T = 20;

function setup(opts: TestSimOptions = {}) {
  const sim = testSim({ keepNeutrals: true, ...opts });
  weaponsFree(sim.world);
  return { sim, w: sim.world };
}

function derelictCore(w: World): Structure {
  return [...w.structures.values()].find((s) => s.site?.type === 'derelict_core')!;
}

/** `by` destroys `pid`'s Core this tick (last hit credited to a tank of theirs). */
function killCore(w: World, pid: number, by: number): void {
  const c = w.structures.get(w.players[pid].coreId)!;
  const tank = spawnUnit(w, 'battle_tank', by, c.x + 6 * SUB, c.y);
  tank.stance = 'hold_fire';
  c.damageLog.push({ attacker: tank.id, owner: by, amount: 99_999, tick: w.tick });
  c.hp = 0;
}

/** Park a commander on the tile left of a structure's footprint (within reach). */
function beside(u: { x: number; y: number }, s: Structure): void {
  placeUnit(u as never, s.tx - 1, s.ty + 1);
}

describe('Exile Protocol (§13.5)', () => {
  it('a fallen Core makes its owner an Exile: the killer’s cut and the Vault as usual, the base turns Derelict, the army stays', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    p0.cash = 10_000 * MILLI;
    p0.materials.copper = 400 * MILLI;
    const c0 = core(sim, 0);
    const bar = placeBuilt(w, 'barracks', 0, c0.tx + 6, c0.ty);
    const grunt = spawnUnit(w, 'rifleman', 0, c0.x, c0.y + 8 * SUB);
    const cash1 = player(sim, 1).cash;
    killCore(w, 0, 1);
    const ev = collect(sim, 1, () => true);
    expect(p0.alive).toBe(true);
    expect(p0.exileUsed).toBe(true);
    expect(p0.exile).toMatchObject({ untilTick: w.tick + EXILE.durationSec * T, by: 1, channel: -1 });
    expect(p0.coreId).toBe(0);
    expect(ev.some((e) => e.t === 'kill' && e.what === 'exile' && e.victim === 0 && e.killer === 1)).toBe(true);
    expect(ev.some((e) => e.t === 'eliminated')).toBe(false);
    expect(ev.some((e) => e.t === 'vox' && e.to === 0 && e.line === 'Exile protocol engaged.')).toBe(true);
    const atDeath = 10_000 * MILLI + 150;
    expect(player(sim, 1).cash - cash1).toBe(150 + Math.floor(atDeath / 5));
    const vault = [...w.pickups.values()].find((k) => k.kind === 'vault')!;
    expect(vault.cash).toBe(Math.floor(atDeath / 2));
    expect(vault.materials.copper).toBe(200 * MILLI);
    // The Bank went down with the Core.
    expect(p0.cash).toBeLessThan(10 * MILLI);
    expect(p0.materials.copper).toBe(0);
    expect(bar.owner).toBe(NEUTRAL);
    expect(bar.derelict).toBe(true);
    run(sim, 15 * T);
    expect(w.units.get(grunt.id)?.owner).toBe(0); // no self-destruct
    expect(w.phase).toBe('live');
  });

  it('an Exile has no Core to build from: only field works stay open, and the buttons say why until the reboot', () => {
    const { sim, w } = setup();
    const lit = () => buildView(w, 0, createViewerState(w, 0)).you.buildables.filter((b) => b.enabled).map((b) => b.id);
    const why = (id: string) => buildView(w, 0, createViewerState(w, 0)).you.buildables.find((b) => b.id === id)!.reason;
    const { tx, ty } = core(sim, 0);
    expect(lit()).toEqual(expect.arrayContaining(['constructor_drone', 'barracks', 'refinery', 'landmine']));
    killCore(w, 0, 1);
    run(sim, 1);
    player(sim, 0).cash = 5_000 * MILLI;
    expect(lit()).toEqual(['landmine']);
    expect([why('constructor_drone'), why('barracks'), why('rifleman')]).toEqual(['Requires Core', 'Requires Core', 'Requires Barracks']);
    expect(produceBlocked(w, player(sim, 0), 'constructor_drone')).toBe('Requires Core');
    expect(validatePlacement(w, 0, 'barracks', tx + 6, ty, 0)).toMatchObject({ ok: false, reason: 'Requires Core' });
    beside(commander(sim, 0), derelictCore(w));
    run(sim, EXILE.channelSec * T + 2);
    expect(player(sim, 0).exile).toBeNull();
    expect(lit()).toEqual(expect.arrayContaining(['constructor_drone', 'barracks', 'refinery', 'landmine']));
  });

  it('reboot: 10 s at a Derelict Core → a T1 Core there with $1,500 + 30% of the old materials; damage restarts it', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    p0.materials.copper = 400 * MILLI;
    p0.materials.steel = 100 * MILLI;
    p0.coreTier = 2;
    swapCommanderTier(w, commander(sim, 0), 2);
    const site = derelictCore(w);
    const { tx, ty } = site;
    killCore(w, 0, 1);
    run(sim, 1);
    expect(p0.exile).not.toBeNull();
    const u = commander(sim, 0);
    beside(u, site);
    run(sim, 5 * T);
    expect(p0.exile!.channel).toBeGreaterThan(0);
    u.lastDamagedTick = w.tick; // hit: the channel starts over
    run(sim, EXILE.channelSec * T - 2);
    expect(p0.exile).not.toBeNull();
    const lines = run(sim, 4);
    expect(lines).toContain('Core rebooted.');
    expect(p0.exile).toBeNull();
    expect(p0.alive).toBe(true);
    const c = core(sim, 0);
    expect([c.tx, c.ty, c.state, c.owner]).toEqual([tx, ty, 'active', 0]);
    expect(c.maxHp).toBe(8000);
    expect(p0.coreTier).toBe(1);
    expect(commander(sim, 0).def).toBe('commander_t1');
    expect(w.structures.has(site.id)).toBe(false);
    expect(p0.cash).toBeGreaterThanOrEqual(EXILE.rebootCash * MILLI);
    expect(p0.cash).toBeLessThan((EXILE.rebootCash + 5) * MILLI);
    expect(p0.materials.copper).toBe(120 * MILLI);
    expect(p0.materials.steel).toBe(30 * MILLI);
  });

  it('time running out or the commander dying = eliminated, credited to whoever destroyed the Core', () => {
    const late = setup();
    killCore(late.w, 0, 1);
    run(late.sim, 1);
    const ev = collect(late.sim, EXILE.durationSec * T, (e) => e.t === 'eliminated' || (e.t === 'banner' && e.to === 0));
    expect(player(late.sim, 0).alive).toBe(false);
    expect(ev).toContainEqual({ t: 'eliminated', player: 0, by: 1, placement: 2 });
    expect(ev).toContainEqual({ t: 'banner', to: 0, text: '#2 OF 2', sub: 'ELIMINATED' });
    expect(late.w.phase).toBe('ended');
    expect(late.w.winnerTeam).toBe(player(late.sim, 1).team);

    const shot = setup({ factions: ['bulwark', 'voltwrights', 'bulwark'] });
    killCore(shot.w, 0, 1);
    run(shot.sim, 1);
    commander(shot.sim, 0).hp = 0;
    const out = collect(shot.sim, 1, (e) => e.t === 'eliminated');
    expect(out).toEqual([{ t: 'eliminated', player: 0, by: 1, placement: 3 }]);
    expect(shot.w.phase).toBe('live');
  });

  it('the Vault is for everyone else: an Exile can’t take its own back', () => {
    const { sim, w } = setup();
    player(sim, 0).cash = 10_000 * MILLI;
    killCore(w, 0, 1);
    run(sim, 1);
    const vault = [...w.pickups.values()].find((k) => k.kind === 'vault')!;
    const u = commander(sim, 0);
    u.x = vault.x;
    u.y = vault.y;
    run(sim, 8 * T);
    expect(w.pickups.has(vault.id)).toBe(true);
    u.x = vault.x + 40 * SUB;
    player(sim, 1).cmdr.assist = false; // stay put
    const thief = commander(sim, 1);
    thief.x = vault.x;
    thief.y = vault.y;
    run(sim, 6 * T);
    expect(w.pickups.has(vault.id)).toBe(false);
  });

  it('a disconnected Exile’s autopilot flies to the nearest Derelict Core and reboots there', () => {
    const { sim, w } = setup({ cores: [[40, 170], [190, 190]] });
    const p0 = player(sim, 0);
    const site = derelictCore(w);
    killCore(w, 0, 1);
    run(sim, 1);
    p0.connected = false;
    p0.disconnectedTick = w.tick;
    run(sim, EXILE.durationSec * T - 2);
    expect(p0.exile).toBeNull();
    expect(p0.alive).toBe(true);
    expect(core(sim, 0).tx).toBe(site.tx);
  });

  it('surrendering is final: no Exile, and an Exile can give up too', () => {
    const { sim } = setup({ factions: ['bulwark', 'voltwrights', 'bulwark'] });
    sim.command(0, { t: 'surrender' });
    run(sim, 2);
    expect(player(sim, 0).alive).toBe(false);
    expect(player(sim, 0).exile).toBeNull();
    const other = setup({ factions: ['bulwark', 'voltwrights', 'bulwark'] });
    killCore(other.w, 0, 1);
    run(other.sim, 1);
    expect(player(other.sim, 0).exile).not.toBeNull();
    other.sim.command(0, { t: 'surrender' });
    const ev = collect(other.sim, 1, (e) => e.t === 'eliminated');
    expect(ev).toEqual([{ t: 'eliminated', player: 0, by: -1, placement: 3 }]);
  });

  it('a dead commander respawns once at the ruins', () => {
    const { sim, w } = setup();
    const p0 = player(sim, 0);
    const c0 = core(sim, 0);
    commander(sim, 0).hp = 0;
    run(sim, 1);
    expect(w.units.get(p0.commanderId)).toBeUndefined();
    killCore(w, 0, 1);
    run(sim, 1);
    const u = commander(sim, 0);
    expect(u).toBeTruthy();
    expect(Math.hypot(u.x - c0.x, u.y - c0.y)).toBeLessThanOrEqual(3 * SUB);
    expect(p0.commanderRespawnTick).toBe(-1);
  });

  it('no Exile with the toggle off, after the cutoff, a second time, or with no Derelict Core left', () => {
    const off = setup({ settings: { exileProtocol: false }, factions: ['bulwark', 'voltwrights', 'bulwark'] });
    killCore(off.w, 0, 1);
    run(off.sim, 1);
    expect(player(off.sim, 0).alive).toBe(false);

    const lateGame = setup({ factions: ['bulwark', 'voltwrights', 'bulwark'] });
    lateGame.w.touchdownTick = lateGame.w.tick - EXILE.cutoffSec.L * T; // sandbox is Large: 45:00
    killCore(lateGame.w, 0, 1);
    run(lateGame.sim, 1);
    expect(player(lateGame.sim, 0).alive).toBe(false);

    const none = setup({ keepNeutrals: false, factions: ['bulwark', 'voltwrights', 'bulwark'] });
    killCore(none.w, 0, 1);
    run(none.sim, 1);
    expect(player(none.sim, 0).alive).toBe(false);

    const twice = setup({ factions: ['bulwark', 'voltwrights', 'bulwark'] });
    const site = derelictCore(twice.w);
    killCore(twice.w, 0, 1);
    run(twice.sim, 1);
    beside(commander(twice.sim, 0), site);
    run(twice.sim, EXILE.channelSec * T + 2);
    expect(player(twice.sim, 0).exile).toBeNull();
    expect(core(twice.sim, 0)).toBeTruthy();
    killCore(twice.w, 0, 2);
    const ev = collect(twice.sim, 1, (e) => e.t === 'eliminated');
    expect(ev).toEqual([{ t: 'eliminated', player: 0, by: 2, placement: 3 }]);
  });
});

describe('Salvage (§13.4, §13.5)', () => {
  it('any commander salvages a Derelict Core site: 20 s → 300 steel + 100 circuits, and it is gone', () => {
    const { sim, w } = setup();
    const p1 = player(sim, 1);
    const site = derelictCore(w);
    const u = commander(sim, 1);
    beside(u, site);
    const steel = p1.materials.steel;
    const circuits = p1.materials.circuits;
    run(sim, 10 * T);
    u.lastDamagedTick = w.tick;
    run(sim, EXILE.salvageSec * T - 2);
    expect(w.structures.has(site.id)).toBe(true);
    const lines = run(sim, 4, 1);
    expect(lines).toContain('Derelict Core salvaged.');
    expect(w.structures.has(site.id)).toBe(false);
    expect(p1.materials.steel - steel).toBe(300 * MILLI);
    expect(p1.materials.circuits - circuits).toBe(100 * MILLI);
    // With no site left, a fallen Core means elimination.
    killCore(w, 0, 1);
    run(sim, 1);
    expect(player(sim, 0).alive).toBe(false);
  });

  it('Assist leaves a commander alone while it salvages, then sees to the damaged building nearby', () => {
    const { sim, w } = setup();
    player(sim, 0).cash = 5_000 * MILLI;
    const site = derelictCore(w);
    const bar = placeBuilt(w, 'barracks', 0, site.tx + 14, site.ty);
    bar.hp = bar.maxHp - 200;
    const u = commander(sim, 0);
    beside(u, site);
    run(sim, EXILE.salvageSec * T + 2);
    expect(w.structures.has(site.id)).toBe(false);
    run(sim, 6 * T);
    expect(bar.hp).toBeGreaterThan(bar.maxHp - 200);
  });

  it('commanders salvage Derelict structures: 4 s → 30% of the materials spent on them', () => {
    const { sim, w } = setup({ keepNeutrals: false });
    const c1 = core(sim, 1);
    const wreck = placeBuilt(w, 'refinery', 0, c1.tx - 10, c1.ty);
    const spent = { ...wreck.spentMat };
    expect(Object.keys(spent).length).toBeGreaterThan(0);
    wreck.owner = NEUTRAL;
    wreck.derelict = true;
    const p1 = player(sim, 1);
    const mats0 = { ...p1.materials };
    beside(commander(sim, 1), wreck);
    run(sim, DERELICT.salvageSec * T - 2);
    expect(w.structures.has(wreck.id)).toBe(true);
    run(sim, 4);
    expect(w.structures.has(wreck.id)).toBe(false);
    for (const [m, v] of Object.entries(spent)) {
      const k = m as keyof typeof mats0;
      expect(p1.materials[k] - mats0[k], m).toBe(Math.floor((v ?? 0) * DERELICT.salvageFrac));
    }
  });
});

describe('Core Vaults and Classic (§3.2, §13.4)', () => {
  it('Classic: the killer still takes 20%, but no Core Vault drops', () => {
    const { sim, w } = setup({ keepNeutrals: false, settings: { mode: 'classic' }, factions: ['bulwark', 'voltwrights', 'bulwark'] });
    const p0 = player(sim, 0);
    p0.cash = 10_000 * MILLI;
    const cash1 = player(sim, 1).cash;
    killCore(w, 0, 1);
    run(sim, 1);
    expect(p0.alive).toBe(false);
    expect([...w.pickups.values()].some((k) => k.kind === 'vault')).toBe(false);
    expect(player(sim, 1).cash - cash1).toBe(150 + Math.floor((10_000 * MILLI + 150) / 5));
  });
});

describe('Placement (§3.3)', () => {
  it('players falling in the same tick are ranked by net worth; if the last two fall together the richer wins', () => {
    const { sim, w } = setup({ keepNeutrals: false, factions: ['bulwark', 'voltwrights', 'bulwark', 'voltwrights'] });
    const p = w.players;
    p[1].cash = 1_000 * MILLI;
    p[2].cash = 9_000 * MILLI;
    killCore(w, 1, 0);
    killCore(w, 2, 3);
    const first = collect(sim, 1, (e) => e.t === 'eliminated') as Extract<SimEvent, { t: 'eliminated' }>[];
    expect(first.map((e) => [e.player, e.placement])).toEqual([
      [2, 3],
      [1, 4],
    ]);
    expect(w.phase).toBe('live');
    p[0].cash = 500 * MILLI;
    p[3].cash = 20_000 * MILLI;
    killCore(w, 0, 3);
    killCore(w, 3, 0);
    const last = collect(sim, 1, (e) => e.t === 'eliminated') as Extract<SimEvent, { t: 'eliminated' }>[];
    expect(last.map((e) => [e.player, e.placement])).toEqual([
      [3, 1],
      [0, 2],
    ]);
    expect(w.phase).toBe('ended');
    expect(w.winnerTeam).toBe(p[3].team);
    expect(p.map((q) => q.placement)).toEqual([2, 4, 3, 1]);
  });
});

describe('Conquest timelapse (§13.1)', () => {
  it('frames at the start, every 30 s and on eliminations; each cell shows who holds it', () => {
    const { sim, w } = setup({ keepNeutrals: false, factions: ['bulwark', 'voltwrights', 'bulwark'] });
    const tl = w.timelapse;
    expect(tl.cell).toBe(2); // 256 tiles → 128 cells a side
    expect([tl.w, tl.h]).toEqual([128, 128]);
    run(sim, 1);
    expect(tl.frames).toHaveLength(1);
    const cellOf = (s: Structure) => Math.floor(s.y / SUB / tl.cell) * tl.w + Math.floor(s.x / SUB / tl.cell);
    const f0 = decodeTimelapse(tl.frames[0].rle, tl.w * tl.h);
    expect(f0[cellOf(core(sim, 0))]).toBe(1);
    expect(f0[cellOf(core(sim, 1))]).toBe(2);
    expect(f0[0]).toBe(0);
    const c2 = core(sim, 2);
    run(sim, STATS.timelapseSec * T);
    expect(tl.frames.length).toBeGreaterThanOrEqual(2);
    const n = tl.frames.length;
    killCore(w, 2, 0);
    run(sim, 1);
    expect(tl.frames).toHaveLength(n + 1);
    const f = decodeTimelapse(tl.frames[n].rle, tl.w * tl.h);
    expect(f[cellOf(c2)]).toBe(0);
    expect(f[cellOf(core(sim, 0))]).toBe(1);
  });
});
