// buildView: shape + the no-leak fog test (§21.5 "Never sent", §26 M2 "The no-leak fog test passes").
import { describe, expect, it } from 'vitest';
import '../../index';
import { RELAUNCH, RELIC_EFFECTS } from '../../data/constants';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { PLAIN, benchCommander, placeUnit, rich, run, see, testSim, weaponsFree, wire } from '../../sim/__tests__/helpers';
import { beams } from '../../sim/beams';
import { defaultSettings } from '../../sim/settings';
import { Sim } from '../../sim/sim';
import type { Command } from '../../sim/commands';
import type { SimEvent, World } from '../../sim/types';
import { spawnCache, spawnLoot } from '../../sim/pickups';
import { applyStatus } from '../../sim/status';
import { placeBuilt } from '../../sim/systems/construction';
import { tileVisible } from '../../sim/visibility';
import { addStructure, setStructureState, spawnUnit } from '../../sim/world';
import { SnapshotDecoder, SnapshotEncoder } from '../snapshot';
import { BEAM_FRESH_TICKS, FOG_SHROUD, FOG_VISIBLE, SF, UF, buildMatchInfo, buildView, createViewerState, filterEvents } from '../view';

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

  it('leaves no trace in the world: after a restart nobody looks at what is replayed, and it has to end up the same', () => {
    const sim = testSim({ factions: ['voltwrights', 'bulwark'] });
    const w = sim.world;
    for (const [pid, x, y] of [[0, 66, 60], [1, 196, 190]] as const) {
      rich(w, pid);
      for (const [i, def] of ['shield_projector', 'power_node', 'energy_barrier', 'mass_driver', 'battery'].entries()) wire(w, placeBuilt(w, def, pid, x, y + 4 * i));
      spawnUnit(w, 'aegis_drone', pid, (x + 4) * SUB_PER_TILE, y * SUB_PER_TILE);
    }
    run(sim, 5);
    const had = { ...w.cache };
    for (const p of w.players) expect(buildView(w, p.id, createViewerState(w, p.id)).you.shields).toHaveLength(2);
    expect(Object.keys(w.cache).filter((k) => w.cache[k] !== had[k])).toEqual([]);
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
    expect(me.you.relaunch).toEqual({ stage: 'flight', untilTick: p0.relaunch.untilTick, ticks: RELAUNCH.flightSec * TICK_RATE, tx: 110, ty: 60 });
    // How long the prep lasts depends on what started it: Emergency Thrusters cut it short.
    const prepTicks = (emergency: boolean) => {
      p0.relaunch = { stage: 'prep', untilTick: w.tick + 40, tx: 110, ty: 60, free: true, emergency };
      return buildView(w, 0, createViewerState(w, 0)).you.relaunch!.ticks;
    };
    expect([prepTicks(false), prepTicks(true)]).toEqual([RELAUNCH.prepSec * TICK_RATE, RELIC_EFFECTS.emergencyThrusters.prepSec * TICK_RATE]);
    expect(me.you.exile).toBeNull();
  });

  it("shows a Mass Driver's bundle to its own side all the way, to others where they see it, and never where it goes (§8.5.7)", () => {
    const sim = testSim({ factions: [PLAIN, PLAIN, PLAIN] });
    const w = sim.world;
    w.players[2].team = 0;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    placeBuilt(w, 'mass_driver', 0, 64, 60); // beside the Core
    const from = placeBuilt(w, 'mass_driver', 0, 110, 60);
    placeBuilt(w, 'geothermal_tap', 0, 113, 60);
    placeBuilt(w, 'depot', 0, 110, 63).buffer.titanium = 40_000;
    const events = sim.step();
    run(sim, 40);
    const [pr] = w.projectiles;
    const seen = (pid: number) => buildView(w, pid, createViewerState(w, pid)).projectiles;
    expect(tileVisible(w, 0, Math.floor(pr.y / SUB_PER_TILE) * w.map.width + Math.floor(pr.x / SUB_PER_TILE))).toBe(false);
    expect(seen(0)).toEqual([{ id: pr.id, owner: 0, weapon: 'bundle_titanium', x: pr.x, y: pr.y, dir: 8, arcH: expect.any(Number) }]);
    expect(seen(0)[0].arcH).toBeGreaterThan(20);
    expect(seen(2)).toEqual(seen(0));
    expect(seen(1)).toEqual([]);
    const scout = spawnUnit(w, 'rifleman', 1, 0, 0);
    scout.fx.scripted = true;
    placeUnit(scout, Math.floor(pr.x / SUB_PER_TILE), 64);
    see(w);
    expect(seen(1)).toEqual(seen(0));
    // Whoever watches the outpost learns that it fires, not at what.
    const out = events.find((e) => e.t === 'fx' && e.id === 'bundle_out');
    expect(out).toEqual({ t: 'fx', id: 'bundle_out', x: from.x, y: from.y, owner: 0 });
  });

  describe('work on buildings (§10.1, §12.5)', () => {
    /** Player 0 works on something three tiles from player 1's eyes; player 2 is on player 0's side. */
    const site = (factions = [PLAIN, PLAIN, PLAIN]) => {
      const sim = testSim({ factions });
      const w = sim.world;
      w.players[2].team = 0;
      weaponsFree(w);
      rich(w);
      const eye = spawnUnit(w, 'rifleman', 1, 0, 0);
      eye.fx.scripted = true;
      eye.hp = eye.maxHp = 50_000;
      placeUnit(eye, 71, 62);
      see(w);
      /** What each of the three notices of it, on tiles x 66 to 70, until it is done. */
      const during = (cmd: Command, done: () => boolean) => {
        const told: string[][] = [[], [], []];
        sim.command(0, cmd);
        for (let i = 0; i < 400 && !(i && done()); i++) {
          const events = sim.step();
          for (const p of [0, 1, 2]) {
            for (const e of filterEvents(w, p, w.players[p].team, events)) {
              if ((e.t === 'fx' || e.t === 'sound') && Math.abs(e.x / SUB_PER_TILE - 68.5) < 2.5) told[p].push(`${e.t} ${e.id}`);
            }
          }
        }
        expect(done()).toBe(true);
        return told;
      };
      return { w, during, all: (def: string) => [...w.structures.values()].filter((s) => s.def === def && s.owner === 0) };
    };

    it('a wall goes up and comes down before everybody’s eyes, a mine only before those of its own side', () => {
      for (const [def, hidden] of [['copper_wall', false], ['landmine', true]] as const) {
        const { during, all } = site();
        const up = during({ t: 'plan_add', plans: [{ def, tx: 68, ty: 62, rot: 0 }] }, () => all(def)[0]?.state === 'active');
        const down = during({ t: 'sell', ids: [all(def)[0].id] }, () => all(def).length === 0);
        for (const [told, what] of [[up, ['sound build_start', 'fx build_done', 'sound build_done']], [down, ['sound sell', 'fx sold']]] as const) {
          const of = told.map((l) => l.filter((x) => /build|sell|sold/.test(x)));
          expect(of, def).toEqual([what, hidden ? [] : what, what]);
        }
      }
    });

    it('nor does an enemy notice where a Sapper buries one, unlike the walls and traps it puts up', () => {
      const factions: FactionId[] = ['bulwark', PLAIN, PLAIN];
      for (const [ability, def, n] of [['field_wall', 'bastion_copper_wall', 3], ['field_traps', 'tank_trap', 3], ['field_mine', 'landmine', 1]] as const) {
        const { w, during, all } = site(factions);
        const sapper = spawnUnit(w, 'sapper', 0, 0, 0);
        placeUnit(sapper, 67, 62);
        see(w);
        const told = during({ t: 'ability', units: [sapper.id], ability, x: 68.5 * SUB_PER_TILE, y: 62.5 * SUB_PER_TILE }, () => all(def).length === n);
        const what = [...Array(n).fill('fx field_work'), `fx ${ability}`];
        expect(told, ability).toEqual([what, n === 1 ? [] : what, what]);
      }
    });

    it('once the match is over it is no secret any more', () => {
      const { w } = site();
      const at = { x: 68.5 * SUB_PER_TILE, y: 62.5 * SUB_PER_TILE, owner: 0 };
      const mine: SimEvent[] = [{ t: 'fx', id: 'build_done', ...at, own: true }, { t: 'sound', id: 'build_done', ...at, own: true }];
      expect(filterEvents(w, 1, 1, mine)).toEqual([]);
      w.phase = 'ended';
      expect(filterEvents(w, 1, 1, mine)).toEqual(mine);
    });
  });

  describe('effects between two points: shots, chains, rails, interceptions (§12.5, §21.5)', () => {
    /** Player 1 has one pair of eyes, at the middle of tile (100, 100); player 2 is on player 0's side. */
    const field = () => {
      const sim = testSim({ factions: [PLAIN, PLAIN, PLAIN] });
      const w = sim.world;
      w.players[2].team = 0;
      weaponsFree(w);
      for (const p of w.players) benchCommander(w, p.id);
      const eye = spawnUnit(w, 'rifleman', 1, 0, 0);
      eye.fx.scripted = true;
      placeUnit(eye, 100, 100);
      see(w);
      return { sim, w, eye };
    };
    const sub = (tiles: number) => Math.round(tiles * SUB_PER_TILE);
    const fx = (id: string, owner: number, x: number, y: number, x2: number, y2: number): SimEvent => ({ t: 'fx', id, x: sub(x), y: sub(y), x2: sub(x2), y2: sub(y2), owner });
    const sees = (w: World, team: number, x: number, y: number) => tileVisible(w, team, Math.floor(y / SUB_PER_TILE) * w.map.width + Math.floor(x / SUB_PER_TILE));
    const shown = (w: World, pid: number, e: SimEvent) => filterEvents(w, pid, w.players[pid].team, [e])[0] as Extract<SimEvent, { t: 'fx' }> & { cut?: string };

    it('a shot out of the fog comes from the edge of sight, and doesn’t tell from how far', () => {
      const { w } = field();
      const near = shown(w, 1, fx('rifle', 0, 111.5, 100.5, 100.5, 100.5));
      expect(near).toEqual({ t: 'fx', id: 'rifle', x: expect.any(Number), y: sub(100.5), x2: sub(100.5), y2: sub(100.5), owner: 0, cut: 'from' });
      expect(sees(w, 1, near.x, near.y)).toBe(true);
      expect(sees(w, 1, near.x + sub(0.26), near.y)).toBe(false);
      for (const x of [112.3, 118.5, 125.9]) expect(shown(w, 1, fx('rifle', 0, x, 100.5, 100.5, 100.5))).toEqual(near);
      // From aside: still on the way to the shooter, and in sight.
      const skew = shown(w, 1, fx('rifle', 0, 112.5, 108.5, 100.5, 100.5));
      expect(sees(w, 1, skew.x, skew.y)).toBe(true);
      expect(skew.x).toBeGreaterThan(sub(102));
      expect(Math.abs((skew.y - sub(100.5)) / (skew.x - sub(100.5)) - 8 / 12)).toBeLessThan(0.001);
    });

    it('a shot into the fog shows which way it goes, not what it is fired at', () => {
      const { w } = field();
      const far = shown(w, 1, fx('rifle', 0, 103.5, 100.5, 116.5, 100.5));
      expect(far).toEqual({ t: 'fx', id: 'rifle', x: sub(103.5), y: sub(100.5), x2: expect.any(Number), y2: sub(100.5), owner: 0, cut: 'to' });
      expect(sees(w, 1, far.x2!, far.y2!)).toBe(true);
      expect(far).toEqual(shown(w, 1, fx('rifle', 0, 103.5, 100.5, 121, 100.5)));
      // A shell or a rail is seen for itself: of the shot only the flash.
      expect(shown(w, 1, fx('howitzer', 0, 103.5, 100.5, 116.5, 100.5))).toEqual({ ...far, id: 'howitzer' });
      expect(shown(w, 1, fx('howitzer', 0, 116.5, 100.5, 100.5, 100.5))).toBeUndefined();
      expect(shown(w, 1, fx('rail', 0, 116.5, 100.5, 100.5, 100.5))).toBeUndefined();
    });

    it('both ends in sight: all of it; neither: nothing', () => {
      const { w } = field();
      const both = fx('rifle', 0, 103.5, 100.5, 98.5, 102.5);
      expect(shown(w, 1, both)).toEqual(both);
      expect(shown(w, 1, fx('rifle', 0, 112.5, 100.5, 112.5, 96.5))).toBeUndefined();
      // ...even when it crosses what the eyes see.
      expect(shown(w, 1, fx('rifle', 0, 112.5, 100.5, 88.5, 100.5))).toBeUndefined();
    });

    it('your side’s own shots are shown to the end; where a chain jumps on to is not yours to know', () => {
      const { w } = field();
      const own = fx('rifle', 0, 112.5, 100.5, 118.5, 100.5); // far from anything that team 0 sees
      expect(sees(w, 0, sub(118.5), sub(100.5))).toBe(false);
      expect(shown(w, 0, own)).toEqual(own);
      expect(shown(w, 2, own)).toEqual(own);
      const chain = fx('chain', 1, 103.5, 100.5, 116.5, 100.5);
      expect(shown(w, 1, chain)).toMatchObject({ x: sub(103.5), cut: 'to' });
      expect(shown(w, 1, fx('chain', 1, 116.5, 100.5, 117.5, 100.5))).toBeUndefined();
    });

    it('in a fight: neither artillery nor a Titan in the fog gives its spot away', () => {
      const { sim, w } = field();
      const depot = placeBuilt(w, 'depot', 1, 140, 100);
      depot.hp = depot.maxHp = 90_000;
      const gun = spawnUnit(w, 'artillery_truck', 0, 0, 0);
      placeUnit(gun, 154, 100);
      const titan = spawnUnit(w, 'titan_walker', 0, 0, 0); // hits at once, from further off than a Depot sees
      placeUnit(titan, 141, 109);
      const scout = spawnUnit(w, 'scout_bike', 0, 0, 0);
      scout.fx.scripted = true;
      placeUnit(scout, 148, 101);
      see(w);
      for (const u of [gun, titan]) {
        expect(sees(w, 1, u.x, u.y)).toBe(false);
        sim.command(0, { t: 'attack', units: [u.id], target: depot.id });
      }
      const got: Extract<SimEvent, { t: 'fx' }>[] = [];
      let shells = 0;
      for (let i = 0; i < 20 * 14; i++) {
        const events = sim.step();
        for (const e of filterEvents(w, 1, 1, events)) {
          if (e.t !== 'fx') continue;
          got.push(e);
          for (const [x, y] of [[e.x, e.y], [e.x2 ?? e.x, e.y2 ?? e.y]]) expect(sees(w, 1, x, y), `${e.id} at ${x / SUB_PER_TILE},${y / SUB_PER_TILE}`).toBe(true);
        }
        shells += buildView(w, 1, createViewerState(w, 1)).projectiles.length;
      }
      expect(depot.hp).toBeLessThan(depot.maxHp);
      expect(shells).toBeGreaterThan(0); // they are seen when they come in
      expect(got.filter((e) => e.id === 'howitzer')).toEqual([]);
      const shots = got.filter((e) => e.id === 'titan_cannon');
      expect(shots.length).toBeGreaterThan(2);
      for (const e of shots) expect(e).toMatchObject({ cut: 'from', x2: depot.x, y2: depot.y });
    });
  });

  it('tells you, and only you, what your isolated Grids hold (§8.5.3)', () => {
    const sim = testSim();
    const w = sim.world;
    for (const p of w.players) benchCommander(w, p.id);
    const outposts = (pid: number) => buildView(w, pid, createViewerState(w, pid)).you.outposts;
    const home = placeBuilt(w, 'depot', 0, 64, 60); // beside the Core
    const depot = placeBuilt(w, 'depot', 0, 110, 63);
    const drill = placeBuilt(w, 'mechanical_drill', 0, 112, 63);
    placeBuilt(w, 'depot', 0, 130, 63); // empty
    run(sim, 1);
    expect(outposts(0)).toEqual([]);
    depot.buffer = { iron: 120_000, copper: 900 };
    drill.buffer = { iron: 1_500 };
    drill.fx.goldBuf = 30_999;
    expect(depot.gridId).toBe(drill.gridId);
    expect(home.gridId).not.toBe(depot.gridId);
    expect(outposts(0)).toEqual([{ gridId: depot.gridId, items: { iron: 121, gold: 30 } }]);
    expect(outposts(1)).toEqual([]);
    const v = buildView(w, 0, createViewerState(w, 0));
    expect(new SnapshotDecoder().decode(new SnapshotEncoder().encode(v, 0).bytes).view.you.outposts).toEqual(v.you.outposts);
  });

  it('shows an Energy Barrier beam as far as the team sees its tiles, and not a tile more (§10.1, D-CLIENT-42)', () => {
    const sim = testSim();
    const w = sim.world;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    wire(w, placeBuilt(w, 'geothermal_tap', 0, 72, 60));
    const [a, b] = [100, 107].map((ty) => wire(w, placeBuilt(w, 'energy_barrier', 0, 100, ty)));
    const [c, d] = [120, 126].map((tx) => wire(w, placeBuilt(w, 'energy_barrier', 0, tx, 60)));
    run(sim, 30);
    const since = beams(w)[0].since;
    expect(since).toBeGreaterThan(w.tick - 30);
    const seen = (pid: number) => buildView(w, pid, createViewerState(w, pid)).you.beams;
    expect(seen(0)).toEqual([
      { owner: 0, x0: a.x, y0: a.y, x1: b.x, y1: b.y, since },
      { owner: 0, x0: c.x, y0: c.y, x1: d.x, y1: d.y, since },
    ]);
    expect(seen(1)).toEqual([]);
    // A scout sees one end of the first.
    const scout = spawnUnit(w, 'rifleman', 1, 0, 0);
    scout.fx.scripted = true;
    placeUnit(scout, 94, 98);
    see(w);
    const tiles = [100, 101, 102, 103, 104, 105, 106, 107].filter((ty) => tileVisible(w, 1, ty * w.map.width + 100));
    expect(tiles.length).toBeGreaterThan(1);
    expect(tiles.length).toBeLessThan(8);
    expect(tiles[0]).toBe(100);
    expect(seen(1)).toEqual([{ owner: 0, x0: a.x, y0: a.y, x1: b.x, y1: (tiles[tiles.length - 1] + 1) * SUB_PER_TILE, since }]);
    // A step back, it sees the middle and neither emitter.
    placeUnit(scout, 93, 103);
    see(w);
    expect([100, 101, 102, 103, 104, 105, 106, 107].filter((ty) => tileVisible(w, 1, ty * w.map.width + 100))).toEqual([101, 102, 103, 104, 105]);
    const part = seen(1);
    expect(part).toEqual([{ owner: 0, x0: a.x, y0: 101 * SUB_PER_TILE, x1: b.x, y1: 106 * SUB_PER_TILE, since }]);
    // Through the codec.
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    const st = createViewerState(w, 1);
    const v1 = buildView(w, 1, st);
    expect(dec.decode(enc.encode(v1, 0).bytes).view.you.beams).toEqual(part);
    // Nobody is told how long it has been standing.
    run(sim, BEAM_FRESH_TICKS);
    expect(seen(1)).toEqual([{ ...part[0], since: 0 }]);
    a.on = false;
    run(sim, 2);
    expect(dec.decode(enc.encode(buildView(w, 1, st), 0).bytes).view.you.beams).toEqual([]);
  });

  it('own passengers name their host; Coolant / Water Boost / priority / targeting are own-only; all survive the codec (D-CLIENT-30, D-CLIENT-31)', () => {
    const sim = makeSim();
    const w = sim.world;
    for (let i = 0; i < 4; i++) sim.step();
    w.phase = 'live'; // past the grace veils, so the enemy scout can see the base
    w.graceEndTick = w.tick;
    const core0 = w.structures.get(w.players[0].coreId)!;
    const sky = spawnUnit(w, 'skylifter', 0, core0.x + 6 * SUB_PER_TILE, core0.y);
    const r = spawnUnit(w, 'rifleman', 0, sky.x, sky.y);
    r.inside = sky.id;
    sky.passengers.push(r.id);
    const turret = addStructure(w, 'spark', 0, core0.tx + 8, core0.ty + 6, 0, 'active');
    turret.coolant = true;
    turret.targeting = 'air';
    turret.priority = 2;
    const drill = addStructure(w, 'mechanical_drill', 0, core0.tx + 10, core0.ty + 6, 0, 'active');
    drill.waterBoost = true;
    const scout = spawnUnit(w, 'rifleman', 1, turret.x + 2 * SUB_PER_TILE, turret.y);
    scout.stance = 'hold_fire';
    scout.hp = scout.maxHp = 1_000_000; // the Spark fires at it
    for (let i = 0; i < 2; i++) sim.step();
    const me = buildView(w, 0, createViewerState(w, 0));
    const rv = me.units.find((u) => u.id === r.id)!;
    expect(rv.inside).toBe(sky.id);
    expect(rv.flags & UF.INSIDE).toBeTruthy();
    expect(me.units.find((u) => u.id === sky.id)!.inside).toBe(0);
    expect(me.structures.find((s) => s.id === turret.id)!).toMatchObject({ targeting: 'air', priority: 2 });
    expect(me.structures.find((s) => s.id === turret.id)!.flags & SF.COOLANT).toBeTruthy();
    expect(me.structures.find((s) => s.id === drill.id)!.flags & SF.WATER_BOOST).toBeTruthy();
    // The enemy scout sees the turret and the Skylifter, but not the toggle or the passenger.
    const them = buildView(w, 1, createViewerState(w, 1));
    const tv = them.structures.find((s) => s.id === turret.id)!;
    expect(tv).toBeDefined();
    expect(tv.flags & SF.COOLANT).toBe(0);
    expect(tv).toMatchObject({ targeting: 'nearest', priority: 1 });
    expect(them.units.some((u) => u.id === r.id)).toBe(false);
    // Through the codec.
    const got = new SnapshotDecoder().decode(new SnapshotEncoder().encode(me, 1).bytes).view;
    expect(got.units.find((u) => u.id === r.id)!.inside).toBe(sky.id);
    expect(got.structures.find((s) => s.id === drill.id)!.flags & SF.WATER_BOOST).toBeTruthy();
    expect(got.structures.find((s) => s.id === turret.id)!).toMatchObject({ targeting: 'air', priority: 2 });
    expect(got.structures.find((s) => s.id === drill.id)!).toMatchObject({ targeting: 'nearest', priority: 1 });
  });

  it('a unit on its way to a spot for an ability says which one, where, and from where it was sent, but only to its owner', () => {
    const sim = testSim({ factions: ['bulwark', PLAIN] });
    const w = sim.world;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    const sapper = spawnUnit(w, 'sapper', 0, 0, 0);
    placeUnit(sapper, 110, 120);
    const eye = spawnUnit(w, 'rifleman', 1, 0, 0);
    placeUnit(eye, 113, 122);
    eye.fx.scripted = true;
    const from = { x: sapper.x, y: sapper.y };
    const cast = (pid: number) => {
      see(w);
      const v = new SnapshotDecoder().decode(new SnapshotEncoder().encode(buildView(w, pid, createViewerState(w, pid)), 1).bytes).view;
      return v.units.find((u) => u.id === sapper.id)!.cast;
    };
    expect([cast(0), cast(1)]).toEqual([null, null]);
    sim.command(0, { t: 'ability', units: [sapper.id], ability: 'field_wall', x: 116 * SUB_PER_TILE, y: 121 * SUB_PER_TILE });
    run(sim, 10);
    expect(sapper.x).toBeGreaterThan(from.x);
    expect([cast(0), cast(1)]).toEqual([{ id: 'field_wall', x: 116 * SUB_PER_TILE, y: 121 * SUB_PER_TILE, fromX: from.x, fromY: from.y }, null]);
    // Another order, and it has something else to do.
    sim.command(0, { t: 'stop', units: [sapper.id] });
    run(sim, 2);
    expect(cast(0)).toBeNull();
  });

  it('whoever sees a unit sees whether it has set up, and whether it is just unfolding or folding (§11.6)', () => {
    const sim = testSim({ factions: ['bulwark', PLAIN] });
    const w = sim.world;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    const walker = spawnUnit(w, 'rampart_walker', 0, 0, 0);
    placeUnit(walker, 110, 120);
    const eye = spawnUnit(w, 'rifleman', 1, 0, 0);
    placeUnit(eye, 114, 120);
    eye.fx.scripted = true;
    const { DEPLOYED, DEPLOYING } = UF;
    const state = () => [0, 1].map((pid) => buildView(w, pid, createViewerState(w, pid)).units.find((u) => u.id === walker.id)!.flags & (DEPLOYED | DEPLOYING));
    const told = (secs: number) => {
      sim.command(0, { t: 'deploy', units: [walker.id] });
      run(sim, 2);
      const during = state();
      run(sim, secs * TICK_RATE);
      return [during, state()];
    };
    see(w);
    expect(state()).toEqual([0, 0]);
    expect(told(1)).toEqual([[DEPLOYING, DEPLOYING], [DEPLOYED, DEPLOYED]]);
    expect(told(2)).toEqual([[DEPLOYED | DEPLOYING, DEPLOYED | DEPLOYING], [0, 0]]);
  });

  it('everybody who sees a building sees whether it is manned, but not by whom (§11.9)', () => {
    const sim = testSim({ factions: [PLAIN, 'bulwark'] });
    const w = sim.world;
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    const keep = placeBuilt(w, 'keep', 1, 120, 120);
    const man = spawnUnit(w, 'rifleman', 1, 0, 0);
    placeUnit(man, 119, 121);
    man.stance = 'hold_fire';
    const eye = spawnUnit(w, 'scout_bike', 0, 0, 0);
    placeUnit(eye, 114, 121);
    eye.fx.scripted = true;
    const manned = (pid: number) => !!(buildView(w, pid, createViewerState(w, pid)).structures.find((s) => s.id === keep.id)!.flags & SF.MANNED);
    see(w);
    expect([manned(0), manned(1)]).toEqual([false, false]);
    sim.command(1, { t: 'enter', units: [man.id], target: keep.id });
    run(sim, 40);
    expect(keep.garrison).toEqual([man.id]);
    expect([manned(0), manned(1)]).toEqual([true, true]);
    const units = (pid: number) => buildView(w, pid, createViewerState(w, pid)).units.map((u) => u.id);
    expect(units(0)).not.toContain(man.id);
    expect(units(1)).toContain(man.id);
    sim.command(1, { t: 'unload', unit: keep.id, x: keep.x, y: keep.y });
    run(sim, 5);
    expect([manned(0), manned(1)]).toEqual([false, false]);
  });

  it('everybody who sees a building sees that an EMP has put it out (§11.7)', () => {
    const sim = testSim();
    const w = sim.world;
    const s = placeBuilt(w, 'spark', 0, 100, 100);
    spawnUnit(w, 'rifleman', 1, 103 * SUB_PER_TILE, 100 * SUB_PER_TILE);
    see(w);
    const dead = () => [0, 1].map((pid) => (buildView(w, pid).structures.find((o) => o.id === s.id)!.flags & SF.DISABLED) !== 0);
    expect(dead()).toEqual([false, false]);
    applyStatus(w, s, 'emp', 1, 20);
    expect(dead()).toEqual([true, true]);
  });

  it('how many are in a building only their side is told; whose men are in one that is nobody’s, everybody (D-NET-33)', () => {
    const sim = testSim({ factions: [PLAIN, PLAIN, PLAIN] });
    const w = sim.world;
    weaponsFree(w);
    w.players[2].team = 0; // an ally of the first
    for (const p of w.players) benchCommander(w, p.id);
    const men = (n: number, pid: number, tx: number) =>
      Array.from({ length: n }, (_, i) => {
        const u = spawnUnit(w, 'rifleman', pid, 0, 0);
        placeUnit(u, tx, 120 + i);
        u.stance = 'hold_fire';
        return u.id;
      });
    const [ruin, keep] = [addStructure(w, 'keep', -1, 120, 120, 0, 'active'), placeBuilt(w, 'keep', 2, 125, 120)];
    const eye = spawnUnit(w, 'scout_bike', 1, 0, 0);
    placeUnit(eye, 123, 125);
    eye.fx.scripted = true;
    const seen = (id: number) =>
      [0, 1, 2].map((pid) => {
        const s = buildView(w, pid, createViewerState(w, pid)).structures.find((x) => x.id === id)!;
        return [s.owner, s.holder, s.men, !!(s.flags & SF.MANNED)];
      });
    see(w);
    expect(seen(ruin.id)).toEqual([[-1, -1, 0, false], [-1, -1, 0, false], [-1, -1, 0, false]]);
    sim.command(0, { t: 'enter', units: men(2, 0, 119), target: ruin.id });
    sim.command(0, { t: 'enter', units: men(1, 0, 124), target: keep.id });
    run(sim, 40);
    sim.command(2, { t: 'enter', units: men(1, 2, 119), target: ruin.id });
    run(sim, 40);
    expect([ruin.garrison.length, keep.garrison.length]).toEqual([3, 1]);
    expect(seen(ruin.id)).toEqual([[-1, 0, 3, true], [-1, 0, 0, true], [-1, 0, 3, true]]);
    // One with an owner is on the owner's side, whoever stands on it.
    expect(seen(keep.id)).toEqual([[2, -1, 1, true], [2, -1, 0, true], [2, -1, 1, true]]);
    w.phase = 'ended';
    expect(seen(ruin.id)[1]).toEqual([-1, 0, 3, true]);
  });

  describe('drop phase (§4.1, §4.3, §14.2 Drop Intel)', () => {
    function dropSim(dropIntel: 'hidden' | 'flares' | 'full') {
      // P0 and P1 are a squad; P2 and P3 are enemies.
      return new Sim({
        seed: 4,
        mapId: 'sandbox',
        settings: defaultSettings({ mapId: 'sandbox', mode: 'skirmish', teams: '2s', dropIntel }),
        players: [0, 1, 2, 3].map((id) => ({ id, name: `P${id}`, faction: 'bulwark' as const, team: id >> 1, color: id })),
      });
    }
    function pick(sim: Sim, pid: number, x: number, y: number, lock = false) {
      sim.command(pid, { t: 'drop_pick', x, y });
      if (lock) sim.command(pid, { t: 'drop_lock' });
    }

    it('shows your pin and your teammates’, never enemies’ with Drop Intel hidden', () => {
      const sim = dropSim('hidden');
      pick(sim, 0, 60, 60, true);
      pick(sim, 1, 80, 64);
      pick(sim, 2, 190, 190, true);
      pick(sim, 3, 60, 190);
      sim.step();
      const w = sim.world;
      expect(w.phase).toBe('drop');
      const d = buildView(w, 0, createViewerState(w, 0)).you.drop!;
      expect(d.pick).toEqual({ x: 60, y: 60 });
      expect(d.locked).toBe(true);
      expect(d.endTick).toBe(w.timers.dropEnd);
      expect(d.pins).toEqual([{ player: 1, x: 80, y: 64, locked: false }]);
      expect(d.land).toBeNull();
      const enemy = buildView(w, 2, createViewerState(w, 2));
      expect(json(enemy)).not.toContain('"x":60,"y":60');
      expect(enemy.you.drop!.pins).toEqual([{ player: 3, x: 60, y: 190, locked: false }]);
    });

    it('anonymous flares hide who picked where; Full names them', () => {
      const flares = dropSim('flares');
      pick(flares, 1, 80, 64);
      pick(flares, 3, 60, 190, true);
      pick(flares, 2, 190, 190);
      flares.step();
      const pins = buildView(flares.world, 0, createViewerState(flares.world, 0)).you.drop!.pins;
      // Teammates first, then flares by position (P3's pick before P2's: not player order).
      expect(pins).toEqual([
        { player: 1, x: 80, y: 64, locked: false },
        { player: -1, x: 60, y: 190, locked: true },
        { player: -1, x: 190, y: 190, locked: false },
      ]);
      const full = dropSim('full');
      pick(full, 2, 190, 190);
      full.step();
      expect(buildView(full.world, 0, createViewerState(full.world, 0)).you.drop!.pins).toEqual([{ player: 2, x: 190, y: 190, locked: false }]);
    });

    it('lands where the resolution put you and reports a reroute, then clears at touchdown', () => {
      const sim = dropSim('hidden');
      pick(sim, 0, 60, 60, true);
      pick(sim, 2, 62, 62, true); // too close to P0's locked pick: rerouted
      const w = sim.world;
      while (w.phase === 'drop') sim.step();
      expect(w.phase).toBe('landing');
      const v0 = buildView(w, 0, createViewerState(w, 0)).you.drop!;
      expect(v0.land).toMatchObject({ tx: 58, ty: 58, rerouted: false, startTick: w.tick });
      // §4.4: the pod hits the ground 2.5 s (±0.3 s) after leaving orbit, before touchdown.
      expect(Math.abs(v0.land!.impactTick - (w.tick + 50))).toBeLessThanOrEqual(6);
      expect(v0.endTick).toBe(w.timers.landing);
      expect(v0.pins).toEqual([]);
      const v2 = buildView(w, 2, createViewerState(w, 2)).you.drop!;
      expect(v2.land!.rerouted).toBe(true);
      expect(Math.hypot(v2.land!.tx - 58, v2.land!.ty - 58)).toBeGreaterThan(40);
      // The Core is down at impact (unfolding), the commander launches at touchdown.
      while (w.tick < v0.land!.impactTick) sim.step();
      expect(w.players[0].coreId).toBeGreaterThan(0);
      expect(w.players[0].commanderId).toBe(0);
      expect(buildView(w, 0, createViewerState(w, 0)).you.drop!.land).not.toBeNull();
      while (w.phase === 'landing') sim.step();
      expect(w.players[0].commanderId).toBeGreaterThan(0);
      const after = buildView(w, 0, createViewerState(w, 0));
      expect(after.you.drop).toBeNull();
      const core = after.structures.find((s) => s.id === after.you.coreId)!;
      expect([core.tx, core.ty]).toEqual([58, 58]);
    });

    it('MatchInfo lists the generated neutral sites', () => {
      const sim = dropSim('hidden');
      const info = buildMatchInfo(sim.world, 0);
      expect(info.sites.map((s) => s.type)).toContain('derelict_core');
      const rs = info.sites.find((s) => s.type === 'relic_site')!;
      expect(rs).toMatchObject({ structure: 'relic_site', w: 3, h: 3 });
    });
  });

  it('once the match is over everyone sees the whole map and the last explosion, but no plans or private state (D-BR-27)', () => {
    const sim = makeSim();
    const w = sim.world;
    for (let i = 0; i < 4; i++) sim.step();
    const [p0, p1] = w.players;
    const core0 = w.structures.get(p0.coreId)!;
    const core1 = w.structures.get(p1.coreId)!;
    // The winner's base, out of the loser's sight: a unit, a stealthed mine, a cloaked building and a plan.
    const rifle = spawnUnit(w, 'rifleman', 0, core0.x + 5 * SUB_PER_TILE, core0.y);
    rifle.stance = 'hold_fire';
    const mine = addStructure(w, 'landmine', 0, core0.tx + 9, core0.ty, 0, 'active');
    const bar = addStructure(w, 'barracks', 0, core0.tx + 6, core0.ty + 5, 0, 'active');
    bar.fx.cloakUntil = w.tick + 10_000;
    const plan = addStructure(w, 'barracks', 0, core0.tx, core0.ty + 30, 0, 'plan'); // out of the commander's reach
    const loot = spawnLoot(w, core0.x, core0.y + 12 * SUB_PER_TILE, 1000, {}, 0)!;
    p0.cash = SECRET_CASH;
    sim.step();
    const loser = createViewerState(w, 1);
    const winner = createViewerState(w, 0);
    const before = buildView(w, 1, loser);
    buildView(w, 0, winner);
    expect([...before.units, ...before.structures].some((e) => e.owner === 0)).toBe(false);
    expect(before.pickups).toEqual([]);

    sim.command(1, { t: 'surrender' });
    const { x, y } = core1;
    for (let i = 0; i < 5 && w.phase !== 'ended'; i++) sim.step();
    expect(w.phase).toBe('ended');
    const v = buildView(w, 1, loser);
    expect(v.fog!.every((f) => f === FOG_VISIBLE)).toBe(true);
    expect(v.units.map((u) => u.id)).toEqual(expect.arrayContaining([rifle.id, p0.commanderId]));
    expect(v.structures.map((s) => s.id)).toEqual(expect.arrayContaining([core0.id, mine.id, bar.id]));
    expect(v.structures.some((s) => s.id === plan.id)).toBe(false);
    expect(v.pickups.map((k) => k.id)).toContain(loot.id);
    // The world stands still from here on: nobody walks on the spot and no shot hangs in the air.
    rifle.vx = 100;
    const shot = { id: 9999, owner: 0, weapon: 'rifle', x: core0.x, y: core0.y, sx: core0.x, sy: core0.y, tx: core0.x + 4096, ty: core0.y, arc: false, ttl: 5, totalTicks: 10 };
    w.projectiles.push(shot as unknown as (typeof w.projectiles)[number]);
    const frozen = buildView(w, 0, winner);
    expect(frozen.units.find((u) => u.id === rifle.id)!.flags & UF.MOVING).toBe(0);
    expect(frozen.projectiles).toEqual([]);
    w.phase = 'live';
    const live = buildView(w, 0, winner);
    expect(live.units.find((u) => u.id === rifle.id)!.flags & UF.MOVING).toBeTruthy();
    expect(live.projectiles.map((q) => q.id)).toEqual([9999]);
    w.phase = 'ended';
    // The live view still says nothing about the winner's purse (the summary has the graphs, §3.3).
    expect(json({ ...v, you: { ...v.you, summary: null } })).not.toContain(String(SECRET_CASH));
    // The winner is nowhere near the last Core, and still sees it blow up.
    const boom = frozen.events.find((e) => e.t === 'fx' && e.id === 'core_explosion');
    expect(boom).toMatchObject({ x, y, owner: 1 });
    // Nothing changes from then on: one full fog, then none.
    sim.step();
    expect(buildView(w, 1, loser).fog).toBeNull();
    // A Core still in the air has nothing on the ground to show.
    setStructureState(w, core0, 'packed');
    core0.fx.flying = true;
    expect(buildView(w, 1, loser).structures.some((s) => s.id === core0.id)).toBe(false);
  });

  it('carries the post-match summary once the match is over, built once', () => {
    const sim = makeSim();
    const w = sim.world;
    for (let i = 0; i < 4; i++) sim.step();
    expect(buildView(w, 0, createViewerState(w, 0)).you.summary).toBeNull();
    // Passive commands don't count toward APM; real orders do.
    for (let i = 0; i < 30; i++) sim.command(0, { t: 'camera', x: 1000 + i, y: 1000 });
    for (let i = 0; i < 10; i++) sim.command(0, { t: 'cmdr', fx: 1024, fy: 0, boost: false });
    sim.command(0, { t: 'stop', units: [w.players[0].commanderId] });
    sim.step();
    w.players[0].stats.history.push([w.tick, 1, 2, 3]);
    sim.command(1, { t: 'surrender' });
    for (let i = 0; i < 3; i++) sim.step();
    expect(w.phase).toBe('ended');
    const v = buildView(w, 0, createViewerState(w, 0));
    const s = v.you.summary!;
    expect(s.winnerTeam).toBe(0);
    expect(s.endTick).toBe(w.endedTick);
    expect(s.players.map((p) => p.placement)).toEqual([1, 2]);
    expect(s.players[0].apm).toBe(1);
    expect(s.players[0].history.at(-1)).toEqual([w.tick - 3, 1, 2, 3]);
    expect(s.players[1].survivedSec).toBe(0);
    expect(s.timelapse.frames.length).toBeGreaterThan(0);
    // Every viewer and later snapshot shares the one summary.
    expect(buildView(w, 1, createViewerState(w, 1)).you.summary).toBe(s);
  });
});
