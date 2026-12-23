// Commander prediction (§21.7) against the real sim: replaying the unacknowledged stick inputs from a snapshot must
// land exactly where the server's commander will be, boost included; re-basing on newer snapshots keeps the display
// continuous (corrections slide instead of jumping).
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { MOVEMENT, SUB_PER_PX, SUB_PER_TILE, TICK_MS, type MatchInit, type Unit } from '@fallpoint/shared';
import { defaultSettings } from '@fallpoint/shared/sim/settings';
import { Sim } from '@fallpoint/shared/sim/sim';
import { coreRadius } from '@fallpoint/shared/sim/systems/matchflow';
import { CommanderPredictor, CORRECTION_MS, commanderSpeed, flightStep, type CommanderState } from '../predict';

function init(): MatchInit {
  return {
    seed: 11,
    mapId: 'sandbox',
    settings: defaultSettings({ skipDrop: true, mapId: 'sandbox', maxPlayers: 2, graceSec: 600 }),
    players: [
      { id: 0, name: 'Ann', faction: 'bulwark', team: 0, color: 0 },
      { id: 1, name: 'Bo', faction: 'voltwrights', team: 1, color: 1 },
    ],
  };
}

/** A sim a few ticks in, with player 0's commander out. */
function simWithCommander(): { sim: Sim; cmdr: () => Unit } {
  const sim = new Sim(init());
  for (let i = 0; i < 400 && !sim.world.players[0].commanderId; i++) sim.step();
  const id = sim.world.players[0].commanderId;
  if (!id) throw new Error('no commander');
  return { sim, cmdr: () => sim.world.units.get(id)! };
}

/** The stick for input i: east, then north-east with Boost, then west, then nothing. */
function stick(i: number): { fx: number; fy: number; boost: boolean } {
  if (i < 8) return { fx: 1024, fy: 0, boost: false };
  if (i < 20) return { fx: 700, fy: -700, boost: i === 10 };
  if (i < 32) return { fx: -1024, fy: 0, boost: false };
  return { fx: 0, fy: 0, boost: false };
}

function baseOf(sim: Sim, u: Unit, ack: number, recvAt: number): CommanderState {
  return {
    x: u.x,
    y: u.y,
    tick: sim.world.tick,
    ack,
    recvAt,
    boosting: u.boostUntil > sim.world.tick,
    boostCooldown: Math.max(0, u.boostReadyTick - sim.world.tick),
    speed: commanderSpeed(u.def, 'bulwark'),
    speedPct: 100,
  };
}

describe('commander prediction', () => {
  it('replays unacknowledged inputs to exactly where the server puts the ship, Boost included', () => {
    const { sim, cmdr } = simWithCommander();
    const u0 = cmdr();
    const p = new CommanderPredictor();
    p.setMap(sim.world.map.width, sim.world.map.height);
    p.rtt = 0;
    p.snapshot(baseOf(sim, u0, 0, 0), 0);
    // Input i leaves halfway through tick i (wall time 25 + 50i): the server applies it at the next tick.
    const truth: { x: number; y: number }[] = [{ x: u0.x, y: u0.y }];
    for (let i = 0; i < 40; i++) {
      const s = stick(i);
      p.input(i + 1, s.fx, s.fy, s.boost, 25 + i * TICK_MS);
      sim.command(0, { t: 'cmdr', ...s });
      sim.step();
      truth.push({ x: cmdr().x, y: cmdr().y });
    }
    expect(cmdr().boostUntil).toBeGreaterThan(0); // the boost happened in the sim too
    const out = { x: 0, y: 0 };
    for (let j = 1; j <= 40; j++) {
      expect(p.predict(j * TICK_MS, out)).toBe(true);
      expect({ j, x: out.x, y: out.y }).toEqual({ j, ...truth[j] });
    }
  });

  it('re-bases on each snapshot (acked inputs drop out) and keeps the display continuous', () => {
    const { sim, cmdr } = simWithCommander();
    const p = new CommanderPredictor();
    p.setMap(sim.world.map.width, sim.world.map.height);
    p.rtt = 0;
    p.snapshot(baseOf(sim, cmdr(), 0, 0), 0);
    const pos = { x: 0, y: 0 };
    let last: { x: number; y: number } | null = null;
    for (let i = 0; i < 30; i++) {
      const s = stick(i);
      p.input(i + 1, s.fx, s.fy, s.boost, 25 + i * TICK_MS);
      sim.command(0, { t: 'cmdr', ...s });
      sim.step();
      // A snapshot of the tick that just ran, acking this input, arrives at the next tick boundary.
      const now = (i + 1) * TICK_MS;
      p.snapshot(baseOf(sim, cmdr(), i + 1, now), now);
      pos.x = Math.round(cmdr().x / SUB_PER_PX);
      pos.y = Math.round(cmdr().y / SUB_PER_PX);
      if (i < 29) {
        expect(p.apply(now, pos)).toBe(true);
        // The prediction from the acked snapshot is the server position itself (give or take the sub-pixel slide
        // that started prediction).
        expect(Math.abs(pos.x - Math.round(cmdr().x / SUB_PER_PX))).toBeLessThanOrEqual(1);
        expect(Math.abs(pos.y - Math.round(cmdr().y / SUB_PER_PX))).toBeLessThanOrEqual(1);
        if (last) expect(Math.abs(pos.x - last.x) + Math.abs(pos.y - last.y)).toBeLessThan(40);
        last = { ...pos };
      }
    }
  });

  it('slides a misprediction back over 100 ms instead of jumping', () => {
    const { sim, cmdr } = simWithCommander();
    const u = cmdr();
    const p = new CommanderPredictor();
    p.setMap(sim.world.map.width, sim.world.map.height);
    p.rtt = 0;
    p.snapshot(baseOf(sim, u, 0, 0), 0);
    p.input(1, 1024, 0, false, 10);
    const pos = { x: Math.round(u.x / SUB_PER_PX), y: Math.round(u.y / SUB_PER_PX) };
    p.apply(200, pos);
    const before = { ...pos };
    // The server says the ship was knocked 3 tiles north meanwhile (a pull): the new base disagrees.
    const moved: CommanderState = { ...baseOf(sim, u, 1, 200), y: u.y - 3 * 4096 };
    p.snapshot(moved, 200);
    const at = { ...before };
    p.apply(200.5, at);
    expect(Math.abs(at.y - before.y)).toBeLessThanOrEqual(2); // no jump at the snapshot
    const later = { ...before };
    p.apply(200 + CORRECTION_MS + 1, later);
    const target = { x: 0, y: 0 };
    p.predict(200 + CORRECTION_MS + 1, target);
    expect(later.y).toBe(Math.round(target.y / SUB_PER_PX)); // fully corrected after 100 ms
  });

  it('slides along an enemy\'s Grace Veil just as the server lets it (§5.1)', () => {
    const { sim, cmdr } = simWithCommander();
    const w = sim.world;
    const c = w.structures.get(w.players[1].coreId)!;
    const r = coreRadius(w) * SUB_PER_TILE;
    // From in front of the veil, straight at it and at an angle, toward the middle of the map or away from it.
    const inward = Math.atan2(w.map.height / 2 - c.y / SUB_PER_TILE, w.map.width / 2 - c.x / SUB_PER_TILE);
    for (const turn of [0, 0.4, -0.7, 1.2]) {
      const u = cmdr();
      u.x = Math.round(c.x + Math.cos(inward) * (r + 1.5 * SUB_PER_TILE));
      u.y = Math.round(c.y + Math.sin(inward) * (r + 1.5 * SUB_PER_TILE));
      const p = new CommanderPredictor();
      p.setMap(w.map.width, w.map.height);
      p.rtt = 0;
      const go = { fx: -Math.round(Math.cos(inward + turn) * 1024), fy: -Math.round(Math.sin(inward + turn) * 1024), boost: false };
      sim.command(0, { t: 'cmdr', fx: 0, fy: 0, boost: false });
      for (let i = 0; i <= MOVEMENT.veilSlideTicks; i++) sim.step(); // the last flight is forgotten
      const t0 = 1000;
      p.snapshot({ ...baseOf(sim, u, 0, t0), veils: [{ x: c.x, y: c.y }], veilR: r }, t0);
      p.input(1, go.fx, go.fy, false, t0);
      sim.command(0, { t: 'cmdr', ...go });
      const out = { x: 0, y: 0 };
      let slid = false;
      for (let i = 1; i <= 30; i++) {
        sim.step();
        slid ||= Math.hypot(u.x - c.x, u.y - c.y) < r + SUB_PER_TILE / 2;
        expect(p.predict(t0 + i * TICK_MS, out)).toBe(true);
        expect({ x: Math.round(out.x), y: Math.round(out.y) }, `turned ${turn}, tick ${i}`).toEqual({ x: u.x, y: u.y });
      }
      expect(slid || turn === 1.2).toBe(true);
    }
  });

  it('flightStep stops at the map edge and does nothing without a stick', () => {
    const out = { x: 0, y: 0 };
    flightStep(100, 100, 0, 0, 300, 100, 10_000, 10_000, out);
    expect(out).toEqual({ x: 100, y: 100 });
    flightStep(100, 100, -1024, -1024, 300, 100, 10_000, 10_000, out);
    expect(out).toEqual({ x: 0, y: 0 });
    flightStep(5000, 5000, 1024, 0, 300, 0, 10_000, 10_000, out); // stunned
    expect(out).toEqual({ x: 5000, y: 5000 });
  });
});
