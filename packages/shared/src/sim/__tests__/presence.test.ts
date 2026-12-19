// Disconnected players (§22.4): presence, Autopilot, Caretaker, Abandon; chat, pings, camera, groups.
import { describe, expect, it } from 'vitest';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { filterEvents } from '../../net/view';
import type { SimEvent } from '../types';
import { addStructure, spawnUnit } from '../world';
import { collect, commander, core, nearCore, placeUnit, player, rich, testSim, wire } from './helpers';

const T = TICK_RATE;
const MIN = 60 * T;

describe('presence', () => {
  it('marks the player disconnected, tells everyone, and ignores repeats and bots', () => {
    const sim = testSim();
    sim.command(0, { t: 'presence', connected: false });
    const evs = collect(sim, 1, (e) => e.t === 'presence');
    expect(evs).toEqual([{ t: 'presence', player: 0, state: 'offline' }]);
    const p = player(sim, 0);
    expect(p.connected).toBe(false);
    expect(p.disconnectedTick).toBe(sim.world.tick);
    sim.command(0, { t: 'presence', connected: false });
    expect(collect(sim, 1, (e) => e.t === 'presence')).toEqual([]);
    expect(p.stats.commands).toBe(0); // presence isn't a player action
    sim.command(0, { t: 'presence', connected: true });
    expect(collect(sim, 1, (e) => e.t === 'presence')).toEqual([{ t: 'presence', player: 0, state: 'online' }]);
    expect(p.connected).toBe(true);
    expect(p.disconnectedTick).toBe(-1);
  });

  it('Autopilot flies the commander home, stops by the Core and hands over to Assist', () => {
    const sim = testSim();
    const w = sim.world;
    const u = commander(sim, 0);
    const c = core(sim, 0);
    placeUnit(u, c.tx + 40, c.ty + 30); // far away
    const p = player(sim, 0);
    p.cmdr.fx = 1024; // the player was flying away when the socket dropped
    p.cmdr.mineTile = 5;
    sim.command(0, { t: 'presence', connected: false });
    for (let i = 0; i < 40 * T; i++) sim.step();
    const dx = u.x - c.x;
    const dy = u.y - (c.y + 3 * SUB_PER_TILE);
    expect(Math.sqrt(dx * dx + dy * dy)).toBeLessThan(3 * SUB_PER_TILE);
    expect(p.cmdr.fx).toBe(0);
    expect(p.cmdr.fy).toBe(0);
    expect(p.cmdr.assist).toBe(true);
    expect(p.cmdr.mineTile).toBe(-1);
    // Assist builds a plan next to the Core while the player is away.
    rich(w, 0);
    const at = nearCore(sim, 6, 0);
    sim.command(0, { t: 'plan_add', plans: [{ def: 'wind_turbine', tx: at.tx, ty: at.ty, rot: 0 }] });
    let built = false;
    for (let i = 0; i < 60 * T && !built; i++) {
      sim.step();
      for (const s of w.structures.values()) if (s.owner === 0 && s.def === 'wind_turbine' && s.state === 'active') built = true;
    }
    expect(built).toBe(true);
  });

  it('starts the Caretaker after the delay: repairs, and keeps Guardians topped up', () => {
    const sim = testSim({ settings: { caretakerMin: 1 } });
    const w = sim.world;
    rich(w, 0);
    const at = nearCore(sim, -8, 0);
    const bay = wire(w, addStructure(w, 'guardian_bay', 0, at.tx, at.ty, 0, 'active'));
    const drone = spawnUnit(w, 'spark_drone', 0, bay.x, bay.y + 3 * SUB_PER_TILE);
    const c = core(sim, 0);
    c.hp = Math.floor(c.maxHp / 2);
    sim.command(0, { t: 'presence', connected: false });
    for (let i = 0; i < MIN - 2 * T; i++) sim.step();
    expect(player(sim, 0).caretaker).toBe(false);
    expect(c.repairing).toBe(false);
    const evs = collect(sim, 4 * T, (e) => e.t === 'presence');
    expect(evs).toEqual([{ t: 'presence', player: 0, state: 'caretaker' }]);
    expect(player(sim, 0).caretaker).toBe(true);
    expect(c.repairing || c.hp === c.maxHp).toBe(true);
    expect(player(sim, 0).queues.guardians.maintain).toEqual({ spark_drone: 1 });
    // A lost Guardian is replaced.
    drone.hp = 0;
    for (let i = 0; i < 30 * T; i++) sim.step();
    const drones = [...w.units.values()].filter((u) => u.owner === 0 && u.def === 'spark_drone' && u.hp > 0);
    expect(drones.length).toBe(1);
    // Reconnecting ends the Caretaker.
    sim.command(0, { t: 'presence', connected: true });
    sim.step();
    expect(player(sim, 0).caretaker).toBe(false);
  });

  it('abandons an FFA player after the delay: production stops, plans are cancelled, final', () => {
    const sim = testSim({ settings: { caretakerMin: 1, abandonMin: 5 } });
    const w = sim.world;
    const p = player(sim, 0);
    const at = nearCore(sim, 6, 0);
    sim.command(0, { t: 'plan_add', plans: [{ def: 'wind_turbine', tx: at.tx, ty: at.ty, rot: 0 }] });
    sim.step();
    p.cash = 0; // broke: the plan stalls instead of finishing before the abandon
    for (const k of Object.keys(p.materials)) p.materials[k as keyof typeof p.materials] = 0;
    expect([...w.structures.values()].some((s) => s.owner === 0 && (s.state === 'plan' || s.state === 'building'))).toBe(true);
    p.queues.guardians.maintain = { spark_drone: 2 };
    sim.command(0, { t: 'presence', connected: false });
    const evs = collect(sim, 5 * MIN + T, (e) => e.t === 'presence' && e.player === 0);
    expect(evs.map((e) => (e as Extract<SimEvent, { t: 'presence' }>).state)).toEqual(['offline', 'caretaker', 'abandoned']);
    expect(p.abandoned).toBe(true);
    expect(p.alive).toBe(true);
    expect(Object.values(p.queues).every((q) => q.paused && !q.maintain)).toBe(true);
    expect([...w.structures.values()].some((s) => s.owner === 0 && (s.state === 'plan' || s.state === 'building'))).toBe(false);
    expect(p.cmdr.assist).toBe(false);
    sim.command(0, { t: 'presence', connected: true });
    sim.step();
    expect(p.connected).toBe(false);
  });

  it('never abandons in team modes or with abandon off', () => {
    for (const settings of [{ teams: '2s' as const, abandonMin: 5 as const }, { abandonMin: 0 as const }]) {
      const sim = testSim({ settings: { caretakerMin: 1, ...settings } });
      sim.command(0, { t: 'presence', connected: false });
      for (let i = 0; i < 6 * MIN; i++) sim.step();
      expect(player(sim, 0).abandoned).toBe(false);
      expect(player(sim, 0).caretaker).toBe(true);
    }
  });
});

describe('social commands', () => {
  it('chat reaches the right viewers; the eliminated can\'t talk to the living in FFA', () => {
    const sim = testSim({ factions: ['bulwark', 'voltwrights', 'plunder'] });
    const w = sim.world;
    sim.command(1, { t: 'chat', text: 'hello all', team: false });
    sim.command(1, { t: 'chat', text: 'team only', team: true });
    const evs = sim.step();
    const chats = evs.filter((e) => e.t === 'chat');
    expect(chats).toHaveLength(2);
    expect(filterEvents(w, 0, 0, chats).map((e) => (e as { text: string }).text)).toEqual(['hello all']);
    expect(filterEvents(w, 1, 1, chats).map((e) => (e as { text: string }).text)).toEqual(['hello all', 'team only']);
    // Player 1 is eliminated: their chat no longer reaches living players, but reaches the eliminated.
    w.players[1].alive = false;
    w.players[2].alive = false;
    sim.command(1, { t: 'chat', text: 'ghost', team: false });
    const dead = sim.step().filter((e) => e.t === 'chat');
    expect(dead).toHaveLength(1);
    expect(filterEvents(w, 0, 0, dead)).toEqual([]);
    expect(filterEvents(w, 2, 2, dead)).toHaveLength(1);
  });

  it('pings go to the sender\'s team only', () => {
    const sim = testSim({ factions: ['bulwark', 'voltwrights', 'plunder'], settings: { teams: 'custom' } });
    const w = sim.world;
    w.players[2].team = 0;
    sim.command(0, { t: 'ping_mark', x: 4096, y: 8192 });
    const pings = sim.step().filter((e) => e.t === 'ping');
    expect(pings).toEqual([{ t: 'ping', from: 0, x: 4096, y: 8192 }]);
    expect(filterEvents(w, 2, 0, pings)).toHaveLength(1);
    expect(filterEvents(w, 1, 1, pings)).toEqual([]);
  });

  it('stores the camera (clamped) and control groups (own living units only)', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim, 0);
    sim.command(0, { t: 'camera', x: -50, y: 10 ** 9 });
    sim.step();
    expect(p.cameraX).toBe(0);
    expect(p.cameraY).toBeLessThan(w.map.height * SUB_PER_TILE);
    const c = core(sim, 0);
    const a = spawnUnit(w, 'rifleman', 0, c.x, c.y + 4 * SUB_PER_TILE);
    const b = spawnUnit(w, 'rifleman', 0, c.x + SUB_PER_TILE, c.y + 4 * SUB_PER_TILE);
    const enemy = spawnUnit(w, 'rifleman', 1, c.x, c.y + 8 * SUB_PER_TILE);
    sim.command(0, { t: 'control_group', index: 3, units: [b.id, a.id, enemy.id, 999999] });
    sim.step();
    expect(p.controlGroups[3]).toEqual([a.id, b.id]);
    a.hp = 0;
    for (let i = 0; i < 2 * T; i++) sim.step();
    expect(p.controlGroups[3]).toEqual([b.id]);
  });
});
