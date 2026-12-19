// buildView: shape + the no-leak fog test (§21.5 "Never sent", §26 M2 "The no-leak fog test passes").
import { describe, expect, it } from 'vitest';
import '../../index';
import { SUB_PER_TILE } from '../../math/fixed';
import { defaultSettings } from '../../sim/settings';
import { Sim } from '../../sim/sim';
import { spawnCache } from '../../sim/pickups';
import { addStructure, setStructureState, spawnUnit } from '../../sim/world';
import { FOG_SHROUD, FOG_VISIBLE, SF, UF, buildMatchInfo, buildView, createViewerState, filterEvents } from '../view';

function makeSim(seed = 11) {
  return new Sim({
    seed,
    mapId: 'sandbox',
    settings: defaultSettings({ skipDrop: true, mapId: 'sandbox', mode: 'skirmish' }),
    players: [
      { id: 0, name: 'Viewer', faction: 'plunder', team: 0, color: 0 },
      { id: 1, name: 'Hidden', faction: 'bulwark', team: 1, color: 1 },
    ],
  });
}

/** JSON without typed arrays (fog/buildable are checked separately). */
function json(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (ArrayBuffer.isView(x) ? `<${x.constructor.name}>` : x));
}

const SECRET_CASH = 987_654_321;
const SECRET_COPPER = 123_456_789;

describe('buildView', () => {
  it('has the documented shape and sends fog/buildable deltas only when changed', () => {
    const sim = makeSim();
    for (let i = 0; i < 4; i++) sim.step();
    const w = sim.world;
    const info = buildMatchInfo(w, 0);
    expect(info.you).toBe(0);
    expect(info.mapW * info.mapH).toBe(info.terrain.length);
    expect(info.players.map((p) => p.id)).toEqual([0, 1]);
    expect('password' in info.settings).toBe(false);

    const st = createViewerState(w, 0);
    const v1 = buildView(w, 0, st);
    expect(v1.tick).toBe(w.tick);
    expect(v1.fog).not.toBeNull();
    expect(v1.fog!.length).toBe(info.mapW * info.mapH);
    expect(v1.you.pid).toBe(0);
    expect(v1.you.buildableVersion).toBeGreaterThan(0);
    expect(v1.you.buildables.length).toBeGreaterThan(0);
    expect(v1.you.queues.map((q) => q.cat)).toEqual(['infantry', 'vehicles', 'aircraft', 'guardians', 'drones']);
    // Own core + commander are present and flagged OWN.
    const core = v1.structures.find((s) => s.id === v1.you.coreId)!;
    expect(core).toBeTruthy();
    const cmdr = v1.units.find((u) => u.id === v1.you.commanderId)!;
    expect(cmdr.flags & UF.OWN).toBeTruthy();
    expect(cmdr.flags & UF.COMMANDER).toBeTruthy();
    expect(cmdr.flags & UF.SELECTABLE).toBeTruthy();
    // Own core tile is visible, the far corner of the enemy's quadrant is shroud.
    const ci = (core.ty + 1) * info.mapW + core.tx + 1;
    expect(v1.fog![ci]).toBe(FOG_VISIBLE);

    // Same tick again: nothing changed → no fog / bitset payloads, versions stable.
    const v2 = buildView(w, 0, st);
    expect(v2.fog).toBeNull();
    expect(v2.fogVersion).toBe(v1.fogVersion);
    expect(v2.you.buildable).toBeNull();
    expect(v2.you.buildableVersion).toBe(v1.you.buildableVersion);
  });

  it('never leaks the other player’s hidden entities or private state', () => {
    const sim = makeSim();
    const w = sim.world;
    const p0 = w.players[0];
    const p1 = w.players[1];
    const core0 = w.structures.get(p0.coreId)!;
    const core1 = w.structures.get(p1.coreId)!;
    // The cores are far apart on the sandbox (≥ 72 tiles on an L map).
    expect(Math.hypot(core0.tx - core1.tx, core0.ty - core1.ty)).toBeGreaterThan(60);

    // Give player 1 distinctive private state + entities near its own base.
    p1.cash = SECRET_CASH;
    p1.materials.copper = SECRET_COPPER;
    p1.upgrades.add('secret_upgrade_x');
    p1.relics.push('secret_relic_x');
    p1.queues.infantry.items.push({ def: 'rifleman', progress: 5000, total: 160000, paidCash: 0, paidMat: {} });
    p1.pings.push({ target: 0, x: 1, y: 2, r: 3, tick: 4, kind: 'locator' });
    const hiddenUnit = spawnUnit(w, 'rifleman', 1, core1.x + 3 * SUB_PER_TILE, core1.y);
    hiddenUnit.order = { k: 'move', x: 7777, y: 8888 };
    const hiddenPlan = addStructure(w, 'barracks', 1, core1.tx + 6, core1.ty + 6, 0, 'plan');
    w.events.push({ t: 'vox', to: 1, line: 'secret vox' }, { t: 'alert', to: 1, kind: 'secret_alert', x: 0, y: 0 }, { t: 'chat', from: 1, text: 'secret team chat', team: true });
    for (let i = 0; i < 4; i++) sim.step();

    const st = createViewerState(w, 0);
    const v = buildView(w, 0, st);
    const info = buildMatchInfo(w, 0);
    const s = json(v) + json(info);

    expect(v.units.some((u) => u.owner === 1)).toBe(false);
    expect(v.structures.some((x) => x.owner === 1)).toBe(false);
    expect(v.ghosts.some((g) => g.owner === 1)).toBe(false);
    expect(v.units.some((u) => u.id === hiddenUnit.id)).toBe(false);
    expect(v.structures.some((x) => x.id === hiddenPlan.id)).toBe(false);
    expect(s).not.toContain(String(SECRET_CASH));
    expect(s).not.toContain(String(SECRET_COPPER));
    expect(s).not.toContain('secret_upgrade_x');
    expect(s).not.toContain('secret_relic_x');
    expect(s).not.toContain('secret');
    // Private state is the viewer's own.
    expect(v.you.pid).toBe(0);
    expect(v.you.cash).toBe(p0.cash);
    expect(v.you.queues.every((q) => q.items.length === 0)).toBe(true);
    expect(v.you.pings.length).toBe(0);
    // The enemy base area is shroud for player 0.
    expect(v.fog![core1.ty * w.map.width + core1.tx]).toBe(FOG_SHROUD);

    // Events addressed to player 1 / its team chat are dropped.
    expect(filterEvents(w, 0, 0, [{ t: 'vox', to: 1, line: 'x' }, { t: 'alert', to: 1, kind: 'k', x: 0, y: 0 }, { t: 'chat', from: 1, text: 'x', team: true }])).toEqual([]);

    // Once the enemy unit stands next to player 0's core it is sent, without its private fields.
    hiddenUnit.x = core0.x + 3 * SUB_PER_TILE;
    hiddenUnit.y = core0.y;
    for (let i = 0; i < 2; i++) sim.step();
    hiddenUnit.x = core0.x + 3 * SUB_PER_TILE; // in case behavior moved it
    hiddenUnit.y = core0.y;
    for (let i = 0; i < 2; i++) sim.step();
    const v3 = buildView(w, 0, st);
    const seen = v3.units.find((u) => u.id === hiddenUnit.id);
    expect(seen).toBeTruthy();
    expect(seen!.flags & UF.HOSTILE).toBeTruthy();
    expect(seen!.flags & UF.SELECTABLE).toBe(0);
    expect(seen!.order).toBeNull();
    expect(seen!.orderX).toBe(0);
    expect(seen!.cargo).toBeNull();
    expect(json(v3)).not.toContain(String(SECRET_CASH));
  });

  it('a cache beacon shows the spot through fog, but not its contents or who is claiming it', () => {
    const sim = makeSim();
    const w = sim.world;
    for (let i = 0; i < 4; i++) sim.step();
    const core1 = w.structures.get(w.players[1].coreId)!;
    // Next to player 1's core: player 1 sees it, player 0 only has the beacon.
    const pk = spawnCache(w, core1.x + 4 * SUB_PER_TILE, core1.y, 'relic', w.tick);
    pk.claim = { by: 1, progress: 40, total: 80 };
    for (let i = 0; i < 2; i++) sim.step();
    pk.claim = { by: 1, progress: 40, total: 80 };
    const v0 = buildView(w, 0, createViewerState(w, 0));
    const v1 = buildView(w, 1, createViewerState(w, 1));
    const p0 = v0.pickups.find((x) => x.id === pk.id)!;
    const p1 = v1.pickups.find((x) => x.id === pk.id)!;
    expect(p0.beacon && p1.beacon).toBe(true);
    expect(p0.x).toBe(pk.x);
    expect(p0.claim).toBe(0);
    expect(p1.claim).toBe(500);
    // The roll is server-side only.
    expect(p0.relic || p1.relic).toBe(false);
    expect(json(v0)).not.toContain('"roll"');
  });

  it('Relaunch thrusters show to anyone who sees the Core; in flight or cloaked, only the owner sees it', () => {
    const sim = makeSim();
    const w = sim.world;
    for (let i = 0; i < 4; i++) sim.step();
    w.phase = 'live';
    w.graceEndTick = w.tick;
    const p0 = w.players[0];
    const core0 = w.structures.get(p0.coreId)!;
    const bar = addStructure(w, 'barracks', 0, core0.tx + 6, core0.ty, 0, 'active');
    const scout = spawnUnit(w, 'rifleman', 1, core0.x + 3 * SUB_PER_TILE, core0.y + 4 * SUB_PER_TILE);
    scout.stance = 'hold_fire';
    p0.relaunch = { stage: 'prep', untilTick: w.tick + 400, tx: 110, ty: 60, free: false };
    for (let i = 0; i < 2; i++) sim.step();
    const seen = buildView(w, 1, createViewerState(w, 1));
    expect(seen.structures.find((s) => s.id === core0.id)!.flags & SF.THRUSTERS).toBeTruthy();
    expect(seen.structures.some((s) => s.id === bar.id)).toBe(true);
    // Lift-off and a Cloak Field over the barracks.
    setStructureState(w, core0, 'packed');
    core0.fx.flying = true;
    p0.relaunch = { stage: 'flight', untilTick: w.tick + 200, tx: 110, ty: 60, free: false };
    bar.fx.cloakUntil = w.tick + 1000;
    for (let i = 0; i < 2; i++) sim.step();
    const them = buildView(w, 1, createViewerState(w, 1));
    expect(them.structures.some((s) => s.id === core0.id || s.id === bar.id)).toBe(false);
    expect(json(them)).not.toContain('"relaunch":{');
    const me = buildView(w, 0, createViewerState(w, 0));
    expect(me.structures.find((s) => s.id === core0.id)!.flags & SF.FLYING).toBeTruthy();
    expect(me.structures.find((s) => s.id === bar.id)!.flags & SF.CLOAKED).toBeTruthy();
    expect(me.you.relaunch).toEqual({ stage: 'flight', untilTick: p0.relaunch.untilTick, tx: 110, ty: 60 });
    expect(me.you.exile).toBeNull();
  });
});
