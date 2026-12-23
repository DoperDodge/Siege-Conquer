import { describe, expect, it } from 'vitest';
import '@fallpoint/shared';
import { FOG_EXPLORED, FOG_SHROUD, FOG_VISIBLE } from '@fallpoint/shared/net/view';
import { canSee, teamCanSee, tileExplored, tileVisible, veilsSeen } from '@fallpoint/shared/sim/visibility';
import { SUB_PER_TILE } from '@fallpoint/shared/math/fixed';
import type { Unit, World } from '@fallpoint/shared/sim/types';
import { spawnUnit } from '@fallpoint/shared/sim/world';
import { MatchCore, mergeStick } from '../core';
import { compressMatch, restoreMatch, type LogBatch } from '../persistence';
import { firstDifference, Harness, humanMatchInit, subVisibleTo, type Seat } from './harness';

/** Structure ids each team has seen at any tick so far (ground truth for ghosts). */
class SeenTracker {
  readonly seen = new Map<number, Set<number>>();
  update(world: World): void {
    for (const p of world.players) {
      let set = this.seen.get(p.team);
      if (!set) this.seen.set(p.team, (set = new Set()));
      for (const s of world.structures.values()) if (teamCanSee(world, p.team, s)) set.add(s.id);
    }
  }
}

describe('MatchCore interest management', () => {
  it('never sends a client anything it cannot see (no-leak fog test, §25.1)', () => {
    const tracker = new SeenTracker();
    const stats = { frames: 0, units: 0, structures: 0, ghosts: 0, projectiles: 0, pickups: 0, enemyUnits: 0, fogChecks: 0, ownVeils: 0, enemyVeils: 0, enemyFx: 0, cutFx: 0 };
    // What the two teams saw in the last few ticks with effects: a frame brings the events of all ticks since the last one.
    const lately: { tick: number; seen: Uint8Array[] }[] = [];
    const remember = (w: World) => {
      while (lately.length && lately[0].tick <= w.tick - 4) lately.shift();
      if (!w.events.some((e) => e.t === 'fx')) return;
      const seen = [0, 1].map((team) => {
        const out = new Uint8Array(w.map.width * w.map.height);
        for (let i = 0; i < out.length; i++) if (tileVisible(w, team, i)) out[i] = 1;
        return out;
      });
      lately.push({ tick: w.tick, seen });
    };
    const sawLately = (w: World, team: number, x: number, y: number) => {
      const tile = Math.floor(y / SUB_PER_TILE) * w.map.width + Math.floor(x / SUB_PER_TILE);
      return tileVisible(w, team, tile) || lately.some((l) => l.seen[team][tile] === 1);
    };
    const check = (seat: Seat, kind: 'init' | 'full' | 'delta', w: World) => {
      const pid = seat.pid;
      const team = w.players[pid].team;
      if (kind === 'init') {
        const p = seat.init!.patches;
        for (let k = 0; k < p.length; k += 4) expect(tileExplored(w, team, p[k]), `patch on unexplored tile ${p[k]}`).toBe(true);
        expect(seat.init!.info.you).toBe(pid);
        return;
      }
      const v = seat.view!;
      stats.frames++;
      expect(v.tick).toBe(w.tick);
      for (const u of v.units) {
        const wu = w.units.get(u.id);
        expect(wu, `unit ${u.id} not in world`).toBeDefined();
        expect(canSee(w, pid, wu!), `unit ${u.id} (${wu!.def}, owner ${wu!.owner}) sent to p${pid} but not visible`).toBe(true);
        if (wu!.inside) expect(wu!.owner).toBe(pid);
        if (w.players[wu!.owner]?.team !== team) stats.enemyUnits++;
        stats.units++;
      }
      for (const s of v.structures) {
        const ws = w.structures.get(s.id);
        expect(ws, `structure ${s.id} not in world`).toBeDefined();
        expect(canSee(w, pid, ws!), `structure ${s.id} (${ws!.def}) sent to p${pid} but not visible`).toBe(true);
        stats.structures++;
      }
      for (const g of v.you.veils) {
        expect(w.phase).toBe('grace');
        const core = w.structures.get(w.players[g.owner].coreId)!;
        expect(g).toEqual({ owner: g.owner, x: core.x, y: core.y });
        if (w.players[g.owner].team !== team) {
          expect(veilsSeen(w, team).has(core.id), `veil of p${g.owner} that team ${team} never saw`).toBe(true);
          stats.enemyVeils++;
        } else stats.ownVeils++;
      }
      const seen = tracker.seen.get(team)!;
      for (const g of v.ghosts) {
        expect(seen.has(g.id), `ghost ${g.id} of a structure team ${team} never saw`).toBe(true);
        expect(g.seenTick).toBeLessThanOrEqual(w.tick);
        stats.ghosts++;
      }
      for (const pr of v.projectiles) {
        const ownBundle = pr.weapon.startsWith('bundle_') && w.players[pr.owner].team === team;
        expect(ownBundle || subVisibleTo(w, team, pr.x, pr.y), `projectile ${pr.id} in fog`).toBe(true);
        stats.projectiles++;
      }
      for (const e of v.events) {
        if (e.t !== 'fx' || e.id === 'veil_shatter' || e.id === 'exposure') continue;
        if (e.owner !== undefined && w.players[e.owner]?.team === team) continue;
        for (const [x, y] of [[e.x, e.y], [e.x2 ?? e.x, e.y2 ?? e.y]]) expect(sawLately(w, team, x, y), `${e.id} of p${e.owner} at ${x / SUB_PER_TILE},${y / SUB_PER_TILE} in fog`).toBe(true);
        stats.enemyFx++;
        if (e.cut) stats.cutFx++;
      }
      for (const pk of v.pickups) {
        expect(pk.beacon || subVisibleTo(w, team, pk.x, pk.y), `pickup ${pk.id} in fog`).toBe(true);
        stats.pickups++;
      }
      // The client's materialized fog equals the team's fog right now.
      if (v.fog) {
        stats.fogChecks++;
        const n = w.map.width * w.map.height;
        for (let i = 0; i < n; i++) {
          const truth = tileVisible(w, team, i) ? FOG_VISIBLE : tileExplored(w, team, i) ? FOG_EXPLORED : FOG_SHROUD;
          if (v.fog[i] !== truth) expect(`fog[${i}] = ${v.fog[i]}`).toBe(`fog[${i}] = ${truth}`);
        }
      }
      expect(v.you.cash).toBe(w.players[pid].cash);
      for (const p of v.players) expect(Object.keys(p).sort()).toEqual(['alive', 'connected', 'id', 'placement', 'wanted']);
    };

    const h = new Harness(check).start(humanMatchInit(4242), [0, 1]);
    let eye: Unit | null = null;
    let lookout = 0;
    h.attach(0);
    h.attach(1);
    for (let i = 0; i < 6000; i++) {
      const t = h.core.tick;
      if (t === 2000) h.detach(1); // 30 s offline: Autopilot, then a FULL_SYNC on return
      if (t === 2600) h.attach(1);
      if (t === 3000) h.core.setWeak(h.seats[0].conn, true); // 5 Hz
      if (t === 4000) h.core.setWeak(h.seats[0].conn, false);
      // A look into an enemy base that is gone again soon: it leaves last-known structures behind.
      if (t === 2400) {
        const w = h.core.world;
        const c = w.structures.get(w.players[2].coreId)!;
        eye = spawnUnit(w, 'scout_bike', 0, c.x, c.y + 4 * SUB_PER_TILE);
      }
      if (t === 2440) eye!.hp = 0;
      // A look at an enemy Grace Veil from outside.
      if (t === 100) {
        const w = h.core.world;
        const c = w.structures.get(w.players[2].coreId)!;
        const west = c.x > (w.map.width * SUB_PER_TILE) / 2;
        const u = spawnUnit(w, 'scout_bike', 0, c.x + (west ? -22 : 22) * SUB_PER_TILE, c.y);
        lookout = u.id;
      }
      if (t === 140) h.core.world.units.get(lookout)!.hp = 0;
      // An attack out of the fog on both: Titans hit from further off than a building sees, artillery from further still.
      if (t === 4500) {
        const w = h.core.world;
        const mid = (w.map.width * SUB_PER_TILE) / 2;
        for (const pid of [0, 1]) {
          const c = w.structures.get(w.players[pid].coreId)!;
          const units = ['titan_walker', 'titan_walker', 'artillery_truck', 'artillery_truck'].map((def, k) => spawnUnit(w, def, 2, c.x + (c.x > mid ? -20 : 20) * SUB_PER_TILE, c.y + (2 * k - 3) * SUB_PER_TILE).id);
          h.core.sim.command(2, { t: 'move', units, x: c.x, y: c.y, attackMove: true });
        }
      }
      h.step();
      tracker.update(h.core.world);
      remember(h.core.world);
    }
    const w = h.core.world;
    const secs = w.tick / 20;
    for (const s of h.seats) console.log(`[no-leak] p${s.pid}: ${s.frames} frames, ${(s.bytes / 1024).toFixed(0)} KB, ${(s.bytes / secs / 1024).toFixed(2)} KB/s, ${s.fullSyncs} full syncs`);
    console.log(`[no-leak] checked ${JSON.stringify(stats)}; ${w.units.size} units alive at the end; ${h.rejected} commands rejected`);
    expect(h.rejected).toBe(0);
    expect(stats.enemyUnits).toBeGreaterThan(100); // the armies did meet
    expect(stats.ghosts).toBeGreaterThan(0);
    expect(stats.enemyFx).toBeGreaterThan(100);
    expect(stats.cutFx).toBeGreaterThan(0);
    expect(stats.ownVeils).toBeGreaterThan(100);
    expect(stats.enemyVeils).toBeGreaterThan(100); // the one seen from outside
    expect(stats.enemyVeils).toBeLessThan(stats.ownVeils); // the others stay a secret
    expect(h.seats[1].fullSyncs).toBe(2);
    expect(h.seats[0].fullSyncs).toBe(1);
    // Weak: 5 Hz for 1000 ticks, 10 Hz otherwise (plus the FULL_SYNC).
    expect(Math.abs(h.seats[0].frames - (1 + 1 + 5000 / 2 + 1000 / 4))).toBeLessThanOrEqual(3);
  });
});

describe('MatchCore seats and commands', () => {
  it('marks players online and offline, and offline when they never connect', () => {
    const h = new Harness().start(humanMatchInit(7), [0, 1]);
    const w = h.core.world;
    h.attach(0);
    for (let i = 0; i < 20; i++) h.step();
    expect(w.players[0].connected).toBe(true);
    expect(w.players[1].connected).toBe(true); // within the join grace
    for (let i = 0; i < 200; i++) h.step();
    expect(w.players[1].connected).toBe(false); // never connected: offline after 10 s
    h.detach(0);
    h.step();
    expect(w.players[0].connected).toBe(false);
    expect(w.players[0].disconnectedTick).toBeGreaterThan(0);
    const seat = h.attach(1);
    h.step();
    expect(w.players[1].connected).toBe(true);
    expect(seat.fullSyncs).toBe(1);
    // A second connection for the same seat replaces the first.
    const before = seat.conn;
    h.attach(1);
    expect(seat.conn).not.toBe(before);
    h.core.commands(before, 50, [{ t: 'chat', text: 'ghost', team: false }]); // the old connection is gone
    h.step();
    expect(w.players[1].connected).toBe(true);
    expect(h.core.takeLog().e.some(([, , c]) => c.t === 'chat')).toBe(false);
  });

  it('acks applied commands and merges commander stick inputs per tick', () => {
    const h = new Harness().start(humanMatchInit(8), [0, 1]);
    const seat = h.attach(0);
    h.attach(1);
    h.core.takeLog();
    h.core.commands(seat.conn, 1, [{ t: 'cmdr', fx: 100, fy: 0, boost: false, mineTile: 77 }, { t: 'camera', x: 1000, y: 1000 }]);
    h.core.commands(seat.conn, 3, [{ t: 'cmdr', fx: 0, fy: -100, boost: true }]);
    h.core.step();
    const log = h.core.takeLog();
    const sticks = log.e.filter(([, , c]) => c.t === 'cmdr');
    expect(sticks.length).toBe(1);
    expect(sticks[0][2]).toEqual({ t: 'cmdr', fx: 0, fy: -100, boost: true, mineTile: 77 });
    expect(log.e.some(([, , c]) => c.t === 'camera')).toBe(true);
    const cm = h.core.world.players[0].cmdr;
    expect([cm.fx, cm.fy, cm.boost]).toEqual([0, -100, true]);
    for (let i = 0; i < 2; i++) h.core.step();
    expect(seat.lastAck).toBe(3);
    expect(mergeStick({ t: 'cmdr', fx: 1, fy: 2, boost: false, fireX: 5, fireY: 6 }, { t: 'cmdr', fx: 3, fy: 4, boost: true, fireX: null, fireY: null })).toEqual({
      t: 'cmdr',
      fx: 3,
      fy: 4,
      boost: true,
      fireX: null,
      fireY: null,
    });
  });

  it('keeps recent chat and alerts for a rejoin', () => {
    const h = new Harness().start(humanMatchInit(9), [0, 1]);
    const a = h.attach(0);
    h.attach(1);
    h.core.commands(a.conn, 1, [{ t: 'chat', text: 'gl hf', team: false }]);
    h.core.commands(a.conn, 2, [{ t: 'ping_mark', x: 5000, y: 5000 }]);
    h.step();
    h.step();
    h.detach(1);
    const b = h.attach(1);
    expect(b.init!.chat.map((e) => (e.t === 'chat' ? e.text : ''))).toEqual(['gl hf']);
    expect(b.init!.alerts.length).toBe(0); // p0's ping is for p0's team only
    h.detach(0);
    const a2 = h.attach(0);
    expect(a2.init!.alerts.some((e) => e.t === 'ping')).toBe(true);
  });
});

describe('MatchCore persistence', () => {
  it('restores a snapshot, replays the command log and continues identically', async () => {
    const h = new Harness().start(humanMatchInit(31337), [0, 1]);
    h.attach(0);
    h.attach(1);
    const batches: LogBatch[] = [];
    let blob: Uint8Array | null = null;
    for (let i = 0; i < 4000; i++) {
      const t = h.core.tick;
      if (t === 1500) h.detach(1);
      if (t === 2300) h.attach(1);
      h.step();
      if (h.core.tick % 5 === 0) batches.push(h.core.takeLog()); // every 250 ms
      if (h.core.tick === 3000) {
        batches.push(h.core.takeLog());
        blob = await compressMatch(h.core.save(Date.now()));
      }
    }
    batches.push(h.core.takeLog());
    expect(batches.reduce((n, b) => n + b.e.length, 0)).toBeGreaterThan(50);
    const frames: number[] = [];
    const restored = MatchCore.restore(restoreMatch(blob!), batches, { frame: (c) => frames.push(c) });
    expect(restored.tick).toBe(h.core.tick);
    expect(restored.sim.checksum()).toBe(h.core.sim.checksum());
    expect(firstDifference(restored.world, h.core.world)).toBe(null);
    expect(frames.length).toBe(0); // replay sends nothing
    // Both seats get the join grace; one reconnects, the other is marked offline after it.
    restored.attach(7, 0);
    expect(frames.length).toBe(2); // MATCH_INIT + FULL_SYNC
    for (let i = 0; i < 220; i++) restored.step();
    expect(restored.world.players[0].connected).toBe(true);
    expect(restored.world.players[1].connected).toBe(false);
  });
});
