import { describe, expect, it } from 'vitest';
import { serialize } from 'node:v8';
import '@fallpoint/shared'; // registers maps, factions and content
import { attachBotInstances, attachBots } from '@fallpoint/shared/ai/runner';
import { SUB_PER_TILE } from '@fallpoint/shared';
import { benchCommander, placeUnit, run, testSim, weaponsFree, wire } from '@fallpoint/shared/sim/__tests__/helpers';
import { beams } from '@fallpoint/shared/sim/beams';
import { issueMove } from '@fallpoint/shared/sim/nav';
import { Sim } from '@fallpoint/shared/sim/sim';
import { defaultSettings } from '@fallpoint/shared/sim/settings';
import { placeBuilt } from '@fallpoint/shared/sim/systems/construction';
import { spawnUnit, WORLD_FORMAT } from '@fallpoint/shared/sim/world';
import { compressMatch, makeSnapshot, restoreMatch, serializeMatch, SNAPSHOT_FORMAT, SnapshotError } from '../persistence';
import { firstDifference } from './harness';

function botMatch(seed: number): { sim: Sim; bots: ReturnType<typeof attachBots>['bots'] } {
  const sim = new Sim({
    seed,
    mapId: 'scrapyard_bowl',
    settings: defaultSettings({ skipDrop: true, mapId: 'scrapyard_bowl', maxPlayers: 4, graceSec: 30 }),
    players: [
      { id: 0, name: 'Red', faction: 'bulwark', team: 0, color: 0, isBot: true, botLevel: 'hard' },
      { id: 1, name: 'Blue', faction: 'voltwrights', team: 1, color: 1, isBot: true, botLevel: 'normal' },
      { id: 2, name: 'Green', faction: 'plunder', team: 2, color: 2, isBot: true, botLevel: 'easy' },
      { id: 3, name: 'Gold', faction: 'brood', team: 3, color: 3, isBot: true, botLevel: 'brutal' },
    ],
  });
  const { bots } = attachBots(sim);
  return { sim, bots };
}

describe('match snapshots', () => {
  it('restores a running bot match that continues identically', async () => {
    const { sim, bots } = botMatch(77);
    for (let i = 0; i < 8200; i++) sim.step();
    const w = sim.world;
    expect(w.units.size).toBeGreaterThan(10);

    const t0 = performance.now();
    const raw = serializeMatch(makeSnapshot('m1', w, bots, { note: 'extra' }, 123), (b) => b.rebind((c) => sim.command(b.pid, c)));
    const t1 = performance.now();
    const gz = await compressMatch(raw);
    const t2 = performance.now();
    const snap = restoreMatch<{ note: string }>(gz);
    const t3 = performance.now();
    console.log(
      `[snapshot] tick ${w.tick}: ${w.units.size} units, ${w.structures.size} structures; raw ${(raw.length / 1e6).toFixed(2)} MB, ` +
        `gz ${(gz.length / 1e6).toFixed(2)} MB; serialize ${(t1 - t0).toFixed(0)} ms, gzip ${(t2 - t1).toFixed(0)} ms, restore ${(t3 - t2).toFixed(0)} ms`,
    );
    expect(snap.tick).toBe(w.tick);
    expect(snap.worldFormat).toBe(WORLD_FORMAT);
    expect(snap.extra.note).toBe('extra');
    expect(snap.bots.length).toBe(4);

    const restored = Sim.fromWorld(snap.world);
    attachBotInstances(restored, snap.bots);
    expect(restored.checksum()).toBe(sim.checksum());
    let fights = 0;
    expect(w.tick).toBe(8200);
    for (let i = 0; i < 2400; i++) {
      const a = sim.step();
      const b = restored.step();
      expect(b.length).toBe(a.length);
      fights += a.filter((e) => e.t === 'kill' || (e.t === 'fx' && e.id === 'impact')).length;
      if (i % 100 === 99) expect(restored.checksum()).toBe(sim.checksum());
    }
    console.log(`[snapshot] continued 2400 ticks with ${fights} impact/kill events`);
    expect(fights).toBeGreaterThan(50);
    // The strongest check: the whole worlds, caches included, are structurally identical.
    expect(firstDifference(restored.world, sim.world)).toBe(null);
  });

  it('keeps Energy Barriers standing, and rising ones rise on time', async () => {
    const sim = testSim({ factions: ['bulwark', 'voltwrights'] });
    const w = sim.world;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    wire(w, placeBuilt(w, 'geothermal_tap', 0, 72, 60));
    const fence = (tx: number) => [100, 107].forEach((ty) => wire(w, placeBuilt(w, 'energy_barrier', 0, tx, ty)));
    fence(100);
    run(sim, 30);
    fence(90);
    // A tank that has to go around both, and a trooper whose rocket ends in the first.
    const tank = spawnUnit(w, 'battle_tank', 1, 0, 0);
    placeUnit(tank, 112, 103);
    tank.fx.scripted = true;
    issueMove(w, tank, 84 * SUB_PER_TILE, 103 * SUB_PER_TILE);
    const trooper = spawnUnit(w, 'rocket_trooper', 1, 0, 0);
    placeUnit(trooper, 104, 104);
    sim.command(1, { t: 'attack_ground', units: [trooper.id], x: 98.5 * SUB_PER_TILE, y: 104.5 * SUB_PER_TILE });
    run(sim, 5);
    expect(beams(w)).toHaveLength(1);

    const raw = serializeMatch(makeSnapshot('m4', w, [], null, 0), () => {});
    const restored = Sim.fromWorld(restoreMatch(await compressMatch(raw)).world);
    expect(beams(restored.world)).toEqual(beams(w));
    let swallowed = 0;
    for (let i = 0; i < 500; i++) {
      const a = sim.step();
      const b = restored.step();
      expect(b).toEqual(a);
      swallowed += a.filter((e) => e.t === 'fx' && e.id === 'shield_hit').length;
      if (i % 20 === 19) expect(restored.checksum()).toBe(sim.checksum());
    }
    expect(beams(restored.world)).toHaveLength(2);
    expect(swallowed).toBeGreaterThan(3);
    expect(tank.x).toBeLessThan(90 * SUB_PER_TILE);
    expect(firstDifference(restored.world, w)).toBe(null);
  });

  it('keeps the live bots working after a save', () => {
    const { sim, bots } = botMatch(5);
    for (let i = 0; i < 400; i++) sim.step();
    const twin = botMatch(5);
    for (let i = 0; i < 400; i++) twin.sim.step();
    serializeMatch(makeSnapshot('m2', sim.world, bots, null, 0), (b) => b.rebind((c) => sim.command(b.pid, c)));
    for (let i = 0; i < 400; i++) {
      sim.step();
      twin.sim.step();
    }
    expect(sim.checksum()).toBe(twin.sim.checksum());
  });

  it('refuses unknown classes, functions and corrupt data', async () => {
    const { sim, bots } = botMatch(9);
    class Stranger {
      x = 1;
    }
    (sim.world.cache as Record<string, unknown>).stranger = { inner: [new Stranger()] };
    expect(() => serializeMatch(makeSnapshot('m3', sim.world, bots, null, 0), () => {})).toThrow(/Unregistered class Stranger .*cache\.stranger\.inner\.0/);
    (sim.world.cache as Record<string, unknown>).stranger = () => 1;
    expect(() => serializeMatch(makeSnapshot('m3', sim.world, bots, null, 0), () => {})).toThrow(SnapshotError);
    delete (sim.world.cache as Record<string, unknown>).stranger;

    const good = await compressMatch(serializeMatch(makeSnapshot('m3', sim.world, bots, null, 0), () => {}));
    expect(() => restoreMatch(good.subarray(0, good.length >> 1))).toThrow(SnapshotError);
    expect(() => restoreMatch(new Uint8Array([1, 2, 3]))).toThrow(SnapshotError);
    const old = await compressMatch(serialize({ snap: { format: SNAPSHOT_FORMAT, worldFormat: WORLD_FORMAT - 1 }, instances: [], classes: [] }));
    expect(() => restoreMatch(old)).toThrow(/World format/);
    const older = await compressMatch(serialize({ snap: { format: SNAPSHOT_FORMAT - 1, worldFormat: WORLD_FORMAT }, instances: [], classes: [] }));
    expect(() => restoreMatch(older)).toThrow(/Snapshot format/);
  });
});
