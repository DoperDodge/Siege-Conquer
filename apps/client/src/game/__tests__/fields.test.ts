// Where the machines of the Voltwrights have power, which lines hurt, and how far nodes and towers reach (§15.5, §9.1): what the
// client works out from the view is what the simulation does.
import '@fallpoint/shared';
import { FACTION_IDS, MILLI, SUB_PER_PX, SUB_PER_TILE, TICK_RATE, allStructureDefs, structureDef, unitDef, type FactionId } from '@fallpoint/shared';
import { buildMatchInfo, buildView } from '@fallpoint/shared/net/index';
import { coreRadiusSub, towerRadiusSub } from '@fallpoint/shared/sim/buildarea';
import { powerFields as simFields } from '@fallpoint/shared/sim/fields';
import { nodeRangeOf } from '@fallpoint/shared/sim/grid';
import { applyStatus } from '@fallpoint/shared/sim/status';
import { unitDamagePct } from '@fallpoint/shared/sim/systems/combat';
import { link, placeBuilt } from '@fallpoint/shared/sim/systems/construction';
import type { Structure, Unit, World } from '@fallpoint/shared/sim/types';
import { addRevealer } from '@fallpoint/shared/sim/visibility';
import { PLAIN, core, madeUp, player, run, see, testSim, weaponsFree, wire } from '@fallpoint/shared/sim/__tests__/helpers';
import { FX, FY, dummy, openField, unit } from '@fallpoint/shared/sim/__tests__/plunder_helpers';
import { describe, expect, it } from 'vitest';
import { setup } from '../../input/__tests__/helpers';
import { aimState } from '../aim';
import { buildRadius, fedBoost, feeders, liveWire, nodeTiles, powerFields, showsFields, surplusBoost, surplusPay } from '../fields';
import { setSelection, type PlacementState } from '../state';

const VOLT: FactionId = 'voltwrights';
const T = TICK_RATE;
const look = (w: World, pid = 0) => ({ info: buildMatchInfo(w, pid), view: buildView(w, pid), me: pid });

describe('power fields', () => {
  it('are those your side\'s machines run on: live nodes, the Core and parked Coil Rovers', () => {
    const { sim, w } = openField([VOLT, VOLT, VOLT]);
    w.players[2].team = 0;
    for (const [i, def] of ['power_node', 'large_node', 'conductor_tower'].entries()) for (const pid of [0, 1, 2]) wire(w, placeBuilt(w, def, pid, FX + 5 * i, FY + 5 * pid));
    const [dead, out] = [placeBuilt(w, 'power_node', 0, FX, FY - 40), wire(w, placeBuilt(w, 'power_node', 0, FX - 5, FY + 4))];
    for (const pid of [0, 1, 2]) unit(w, 'coil_rover', pid, -10, 5 * pid).stance = 'hold_fire';
    run(sim, 2 * T);
    applyStatus(w, out, 'emp', 1, 5 * T);
    unit(w, 'coil_rover', 0, -10, -5).lastMovedTick = w.tick; // on its way
    see(w);
    sim.step();
    const shown = powerFields(look(w));
    const px = (list: readonly { x: number; y: number; r: number }[], k: number) => list.map((f) => [f.x / k, f.y / k, Math.round((f.r / k) * 100) / 100].join()).sort();
    expect(px(shown, 1)).toEqual(px(simFields(w, 0), SUB_PER_PX));
    expect(shown.length).toBe(2 * 5); // three nodes, a Rover and a Core for each of the two
    for (const s of [dead, out]) expect(shown.some((f) => f.x === s.x / SUB_PER_PX && f.y === s.y / SUB_PER_PX)).toBe(false);
  });

  it('nobody else has any', () => {
    const { sim, w } = openField([PLAIN, VOLT]);
    wire(w, placeBuilt(w, 'power_node', 0, FX, FY));
    unit(w, 'coil_rover', 0, 4);
    run(sim, 2 * T);
    // (Somebody else's Coil Rover is a pylon all the same.)
    expect(powerFields(look(w)).map((f) => f.r)).toEqual([8 * 16]);
  });
});

describe('live wires', () => {
  /** Is it live, by what you see? And does an enemy who stands on the middle of it get hurt? */
  function both(w: World, sim: { step(): unknown }, a: Structure, b: Structure, pid: number): [boolean, boolean] {
    see(w);
    const { view } = look(w, pid);
    const [va, vb] = [a, b].map((s) => view.structures.find((o) => o.id === s.id)!);
    const foe = dummy(w, 'rifleman', 0, 0, a.owner ? 0 : 1);
    [foe.x, foe.y] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    const had = foe.hp;
    sim.step();
    w.units.delete(foe.id);
    return [liveWire(va, vb), foe.hp < had];
  }

  it('are those between two nodes with power on them, whoever looks', () => {
    const { sim, w } = openField([VOLT, PLAIN]);
    weaponsFree(w);
    addRevealer(w, 1, FX * SUB_PER_TILE, FY * SUB_PER_TILE, 40, 1_000_000, true);
    const put = (def: string, dx: number, dy: number, pid = 0) => placeBuilt(w, def, pid, FX + dx, FY + dy);
    const pair = (x: Structure, y: Structure): [Structure, Structure] => (link(w, x, y), [x, y]);
    const [a, b, depot, tower] = [put('power_node', 0, 0), put('power_node', 6, 0), put('depot', 0, 6), put('conductor_tower', 6, 6)];
    wire(w, a);
    const lines = { nodes: pair(a, b), depot: pair(a, depot), tower: pair(b, tower), unpowered: pair(put('power_node', -8, -28), put('power_node', -8, -22)) };
    run(sim, 2);
    const say = () => Object.entries(lines).map(([k, [x, y]]) => [k, ...both(w, sim, x, y, 0), ...both(w, sim, x, y, 1)]);
    expect(say()).toEqual([['nodes', true, true, true, true], ['depot', false, false, false, false], ['tower', true, true, true, true], ['unpowered', false, false, false, false]]);
    // One end without power is enough.
    applyStatus(w, b, 'emp', 1, 10 * T);
    expect(say().map(([, ...v]) => v)).toEqual(Array(4).fill(Array(4).fill(false)));
  });

  it('not the one from the Core, and not another faction\'s', () => {
    const { sim, w } = openField([VOLT, PLAIN]);
    weaponsFree(w);
    const [mine, theirs] = [0, 1].map((pid) => [placeBuilt(w, 'power_node', pid, FX, FY + 8 * pid), placeBuilt(w, 'power_node', pid, FX + 6, FY + 8 * pid)] as const);
    for (const [a, b] of [mine, theirs]) {
      wire(w, a);
      link(w, a, b);
    }
    for (const pid of [0, 1]) addRevealer(w, pid, FX * SUB_PER_TILE, FY * SUB_PER_TILE, 30, 1_000_000, true);
    run(sim, 2);
    expect([both(w, sim, ...mine, 1), both(w, sim, ...theirs, 0)]).toEqual([[true, true], [false, false]]);
    const { view } = look(w);
    const [c, n] = [core(sim), mine[0]].map((s) => view.structures.find((o) => o.id === s.id)!);
    expect(liveWire(c, n)).toBe(false);
  });
});

describe('how far things reach', () => {
  it('nodes: as far as the simulation links them, for every faction', () => {
    const nodes = allStructureDefs().filter((d) => d.node);
    expect(nodes.length).toBeGreaterThan(2);
    for (const faction of FACTION_IDS) {
      const w = testSim({ factions: [faction, PLAIN] }).world;
      for (const d of nodes) expect(nodeTiles(faction, d), `${faction} ${d.id}`).toBeCloseTo(nodeRangeOf(w, 0, d), 3);
    }
    expect([nodeTiles(VOLT, structureDef('power_node')), nodeTiles(PLAIN, structureDef('power_node')), nodeTiles(VOLT, structureDef('depot'))]).toEqual([11.2, 7, 0]);
  });

  it('the Core\'s Build Area and that of a tower: a Conductor Tower\'s 20% farther while the Main Grid has all the power it needs', () => {
    const wide = madeUp('wide', { traits: [{ id: 'wide', params: {}, mods: [{ of: ['role:core'], pct: { buildRadiusPct: 130 } }, { of: ['role:core_tower'], pct: { buildRadiusPct: 150 } }] }] });
    for (const [faction, def, pct, tier] of [[VOLT, 'conductor_tower', 120, 1], [VOLT, 'conductor_tower', 120, 3], ['plunder', 'claim_flag', 100, 1], [PLAIN, 'core_tower', 100, 2], [wide, 'core_tower', 100, 1]] as const) {
      const sim = testSim({ factions: [faction, PLAIN] });
      player(sim).coreTier = tier;
      const w = sim.world;
      const tower = wire(w, placeBuilt(w, def, 0, 60, 90));
      const says = () => {
        sim.step();
        const see = look(w);
        return [buildRadius(see), buildRadius(see, structureDef(def))];
      };
      const does = () => [coreRadiusSub(w, 0), towerRadiusSub(w, tower)].map((r) => r / SUB_PER_TILE);
      const fed = says();
      for (const [i, r] of does().entries()) expect(fed[i], def).toBeCloseTo(r, 2);
      for (let i = 0; i < 6; i++) wire(w, placeBuilt(w, 'silicon_smelter', 0, 70 + 4 * i, 90)); // more than the Core gives
      const short = says();
      for (const [i, r] of does().entries()) expect(short[i], def).toBeCloseTo(r, 2);
      expect(fed[1] / short[1], def).toBeCloseTo(pct / 100, 2);
    }
  });
});

describe('what a surplus of power is worth (§15.5)', () => {
  /** Grids with more and more left over, one after the other: too little, 10, 8, 68 and 188 PU/s. */
  function* grids(sim: ReturnType<typeof testSim>) {
    const w = sim.world;
    yield 10;
    wire(w, placeBuilt(w, 'barracks', 0, 70, 50));
    yield 8;
    const taps = [60, 64, 68].map((ty) => wire(w, placeBuilt(w, 'geothermal_tap', 0, 70, ty)));
    yield 188;
    for (const s of taps.slice(1)) s.on = false;
    yield 68;
    for (const s of taps) s.on = false;
    for (let i = 0; i < 4; i++) wire(w, placeBuilt(w, 'silicon_smelter', 0, 80 + 4 * i, 60));
    yield -8;
  }

  it('is paid as the simulation pays it, $15 a second at most, and nothing as long as batteries fill up', () => {
    const sim = testSim({ factions: [VOLT, PLAIN] });
    const w = sim.world;
    const both = () => {
      run(sim, 2);
      const says = surplusPay(look(w))!;
      const was = player(sim).cash;
      run(sim, T);
      expect(says.now).toBeCloseTo((player(sim).cash - was) / MILLI - 3, 1); // (the Core's $3 a second)
      return Math.round(says.now * 10) / 10;
    };
    const got: number[] = [];
    for (const spare of grids(sim)) {
      got.push(both());
      const { gen, demand } = look(w).view.you.power;
      expect((gen - demand) / MILLI).toBe(spare);
    }
    expect(got).toEqual([1, 0.8, 15, 6.8, 0]);
    expect(surplusPay(look(w))).toMatchObject({ max: 15, pu: 10 });
    for (const s of w.structures.values()) s.on = true;
    const b = wire(w, placeBuilt(w, 'large_battery', 0, 90, 70));
    expect(both()).toBe(0);
    b.batteryStored = structureDef('large_battery').batteryPU! * MILLI;
    expect(both()).toBe(15);
    expect(surplusPay(look(testSim({ factions: ['bulwark', PLAIN] }).world))).toBeNull();
  });

  it('gives a Thunder Walker\'s gun as much as in the simulation, and nobody else\'s anything', () => {
    const sim = testSim({ factions: [VOLT, PLAIN] });
    const w = sim.world;
    const walker = unit(w, 'thunder_walker', 0);
    const got: number[] = [];
    for (const _ of grids(sim)) {
      run(sim, 2);
      got.push(surplusBoost(look(w), 'thunder_walker'));
      expect(100 + got.at(-1)!).toBe(unitDamagePct(w, walker));
    }
    expect(got).toEqual([1, 0, 18, 6, 0]);
    expect([surplusBoost(look(w), 'tesla_tank'), surplusBoost(look(w), 'core')]).toEqual([-1, -1]);
  });
});

describe('an Arclight and its comrades (D-FAC-43)', () => {
  it('is as much stronger as in the simulation, whoever stands by it, and nobody else is', () => {
    const { sim, w } = openField([VOLT, VOLT, VOLT]);
    w.players[2].team = 0;
    const still = (u: Unit) => ([u.stance, u.fx.scripted] = ['hold_fire', true], u);
    const [lamp, lifter] = [still(unit(w, 'arclight', 0)), still(unit(w, 'skylifter', 0, 20))];
    const feeds = new Set<string>();
    for (const def of ['coil_rover', 'arc_trooper', 'linesman', 'tesla_tank', 'stormcrow', 'thunder_walker', 'arclight', 'rifleman', 'skylifter', 'spark_drone']) {
      for (const pid of [0, 1, 2]) {
        for (const how of ['', 'emp', 'stun', 'frozen', 'drained', 'slow', 'aboard', 'far'] as const) {
          const u = still(unit(w, def, pid, how === 'far' ? 3.2 : 2.9));
          if (how === 'aboard') u.inside = lifter.id;
          else if (how && how !== 'far') applyStatus(w, u, how, 1, T);
          sim.step();
          see(w);
          const at = look(w);
          const [v, other] = [lamp, u].map((x) => at.view.units.find((q) => q.id === x.id));
          expect(100 + fedBoost(at, v!), `${def} of ${pid} ${how}`).toBe(unitDamagePct(w, lamp));
          if (fedBoost(at, v!)) feeds.add(`${def} ${pid} ${how}`.trim());
          if (other && def !== 'arclight') expect(fedBoost(at, other), def).toBe(-1);
          w.units.delete(u.id);
        }
      }
    }
    for (const yes of ['coil_rover 0', 'arc_trooper 0', 'arc_trooper 0 emp', 'tesla_tank 0 slow', 'stormcrow 0', 'spark_drone 0']) expect(feeds).toContain(yes);
    for (const no of ['coil_rover 1', 'coil_rover 2', 'coil_rover 0 emp', 'coil_rover 0 drained', 'arc_trooper 0 stun', 'arc_trooper 0 aboard', 'coil_rover 0 far', 'arclight 0', 'linesman 0', 'thunder_walker 0']) expect(feeds).not.toContain(no);
  });

  it('five of them are all it has use for', () => {
    const { sim, w } = openField([VOLT, PLAIN]);
    const lamp = unit(w, 'arclight', 0);
    const says: number[] = [];
    for (let n = 1; n <= 7; n++) {
      unit(w, n % 2 ? 'coil_rover' : 'arc_trooper', 0, Math.cos(n) * 2, Math.sin(n) * 2);
      for (const u of w.units.values()) u.fx.scripted = true;
      sim.step();
      const at = look(w);
      const v = at.view.units.find((u) => u.id === lamp.id)!;
      says.push(fedBoost(at, v));
      expect(100 + says.at(-1)!).toBe(unitDamagePct(w, lamp));
      expect(feeders(at, v)).toHaveLength(Math.min(n, 5));
    }
    expect(says).toEqual([20, 40, 60, 80, 100, 100, 100]);
  });
});

describe('when they are shown', () => {
  const place = (defId: string): PlacementState => ({ defId, rot: 0, lineStart: null, confirm: false, diagonal: false, ghosts: [], preview: null, linePreview: [] });

  it('with the Grid overlay, while a node is placed, and for whoever runs on a battery', () => {
    const f = setup({ controller: true });
    const on = (o: { grid?: boolean; place?: string; charge?: number } = {}) => {
      const v = { ...f.client.view!, tick: f.client.view!.tick + 1 };
      v.units = v.units.map((u) => ({ ...u, charge: u.id === 2 ? (o.charge ?? -1) : -1 }));
      f.transport.views.emit(v);
      f.client.beginFrame((f.clock.t += 50));
      f.st.overlays.grid = !!o.grid;
      f.st.placement = o.place ? place(o.place) : null;
      return showsFields(f.client, f.st);
    };
    setSelection(f.st, [2, 3]);
    expect([on(), on({ grid: true }), on({ charge: 0 }), on({ charge: 80 })]).toEqual([false, true, true, true]);
    expect(['power_node', 'large_node', 'conductor_tower', 'depot', 'core_tower'].map((d) => on({ place: d }))).toEqual([true, true, true, false, false]);
    setSelection(f.st, [3]);
    expect(on({ charge: 80 })).toBe(false);
    // And while a Linesman is told where to put one up.
    for (const [def, slot] of [['linesman', 'Z'], ['sapper', 'Z']] as const) {
      f.st.aim = aimState({ kind: 'ability', slot: 0, relic: '', ability: unitDef(def).abilities.find((a) => a.hotkeySlot === slot)!, units: [2] });
      expect(on(), def).toBe(def === 'linesman');
    }
  });
});
