// previewPlacement rules (§9.1 placement preview) on a synthetic, fully-known 40×40 map.
import { describe, expect, it } from 'vitest';
import '../../index';
import { Ore, T } from '../../data/terrain';
import { Rng } from '../../math/prng';
import { PLAIN, benchCommander, core, rich, run, testSim, weaponsFree } from '../../sim/__tests__/helpers';
import { validatePlacement } from '../../sim/buildarea';
import { nodeTakes, onMainGrid } from '../../sim/grid';
import { rectsTouch, spareLinks, type Wired } from '../../sim/placerules';
import { defaultSettings } from '../../sim/settings';
import { deploy } from '../../sim/deploy';
import { ramparts } from '../../sim/ramparts';
import { inTheWay, placeBuilt } from '../../sim/systems/construction';
import { addRevealer } from '../../sim/visibility';
import { addStructure, spawnUnit } from '../../sim/world';
import { SUB_PER_TILE } from '../../math/fixed';
import { PLACE_BLOCKED, PLACE_NO_GRID, PLACE_OK, barrierLines, plannedGrid, previewPlacement, rampartOf, tileHeld } from '../placement';
import { buildMatchInfo, buildView, createViewerState, FOG_VISIBLE, SF, type MatchInfo, type PrivateState, type StructureView, type ViewSnapshot } from '../view';

const W = 40;
const H = 40;

function info(): MatchInfo {
  const n = W * H;
  return {
    version: 1,
    mapId: 'test',
    mapName: 'Test',
    seed: 1,
    settings: defaultSettings(),
    players: [
      { id: 0, name: 'Me', faction: 'plunder', team: 0, color: 0, isBot: false },
      { id: 1, name: 'Foe', faction: 'bulwark', team: 1, color: 1, isBot: true },
    ],
    you: 0,
    team: 0,
    mapW: W,
    mapH: H,
    terrain: new Uint8Array(n).fill(T.Grass),
    elevation: new Uint8Array(n),
    ore: new Uint8Array(n),
    oreAmount: new Uint8Array(n),
    coreRadius: 18,
    sites: [],
    tick: 0,
  };
}

function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, flags = 0): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 1, maxHp: 1, flags: flags | (owner === 0 ? SF.OWN : SF.HOSTILE), target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: owner === 0 ? 1 : -1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest' };
}

function view(structures: StructureView[], opts: { buildable?: Uint8Array | null; severed?: Uint8Array | null; phase?: ViewSnapshot['phase'] } = {}): ViewSnapshot {
  const n = W * H;
  const you = { pid: 0, coreId: 1, coreTier: 1, buildable: opts.buildable === undefined ? new Uint8Array(n).fill(1) : opts.buildable, severed: opts.severed ?? null } as PrivateState;
  return {
    tick: 100,
    phase: opts.phase ?? 'live',
    matchSec: 5,
    touchdownTick: 0,
    graceEndTick: 0,
    night: false,
    winnerTeam: -1,
    exposure: false,
    players: [],
    units: [],
    structures,
    ghosts: [],
    projectiles: [],
    pickups: [],
    fogVersion: 1,
    fog: new Uint8Array(n).fill(FOG_VISIBLE),
    tilePatches: null,
    events: [],
    you,
  };
}

const myCore = () => struct(1, 0, 'core', 4, 4, 4, 4);

describe('barrierLines (§10.1): what a new emitter would link with', () => {
  const at = (structures: StructureView[], tx: number, ty: number, pending?: Parameters<typeof barrierLines>[4]) => {
    const l = barrierLines(info(), view(structures), tx, ty, pending);
    return Object.fromEntries((['E', 'S', 'W', 'N'] as const).map((k, i) => [k, l[i].link ? `link ${l[i].n}` : l[i].n]));
  };

  it('looks up to seven tiles each way, to the first building or the edge of the map', () => {
    expect(at([], 20, 20)).toEqual({ E: 7, S: 7, W: 7, N: 7 });
    expect(at([], 3, 38)).toEqual({ E: 7, S: 1, W: 3, N: 7 });
    expect(at([struct(5, 0, 'barracks', 23, 19, 2, 3), struct(6, 1, 'copper_wall', 20, 14, 1, 1)], 20, 20)).toEqual({ E: 2, S: 7, W: 7, N: 5 });
  });

  it('links with your nearest emitter in line, standing, building or planned, with at least one tile between', () => {
    const e = (id: number, tx: number, ty: number, over: Partial<StructureView> = {}) => ({ ...struct(id, 0, 'energy_barrier', tx, ty, 1, 1), ...over });
    expect(at([e(5, 27, 20), e(6, 20, 23, { state: 'plan' }), e(7, 19, 20), e(8, 20, 15, { state: 'building' })], 20, 20)).toEqual({ E: 'link 7', S: 'link 3', W: 0, N: 'link 5' });
    expect(at([e(5, 28, 20)], 20, 20).E).toBe(7); // one tile too far
    expect(at([e(5, 24, 20, { owner: 1 })], 20, 20).E).toBe(3); // somebody else's
    expect(at([e(5, 26, 20), struct(6, 0, 'copper_wall', 24, 20, 1, 1)], 20, 20).E).toBe(3); // a wall in between
    expect(at([e(5, 26, 20), struct(6, 0, 'landmine', 24, 20, 1, 1)], 20, 20).E).toBe('link 6'); // a mine isn't in the way
  });

  it('counts the plans you haven\'t confirmed yet (phones)', () => {
    const pending = [{ def: 'energy_barrier', tx: 25, ty: 20, rot: 0 }, { def: 'copper_wall', tx: 20, ty: 24, rot: 0 }];
    expect(at([], 20, 20, pending)).toEqual({ E: 'link 5', S: 3, W: 7, N: 7 });
  });
});

describe('plannedGrid (§8.5): the Grid a new building would be part of', () => {
  const OUTPOST = 30;
  const plan = (id: number, def: string, tx: number, ty: number, w: number, h: number, state: StructureView['state'] = 'plan') => ({ ...struct(id, 0, def, tx, ty, w, h), state, gridId: 0 });
  const away = (id: number, def: string, tx: number, ty: number, w: number, h: number) => ({ ...struct(id, 0, def, tx, ty, w, h, SF.ISOLATED), gridId: OUTPOST });
  const grid = (list: StructureView[], tx: number, ty: number, pending?: Parameters<typeof plannedGrid>[5]) => plannedGrid(info(), view([myCore(), ...list]), 'mass_driver', tx, ty, pending);

  it('is the one it touches or a node reaches, else none', () => {
    expect(grid([], 8, 4)).toBe(1);
    expect(grid([], 20, 20)).toBe(0);
    expect(grid([away(30, 'depot', 24, 24, 2, 2)], 26, 24)).toBe(OUTPOST);
    expect(grid([struct(5, 0, 'power_node', 10, 5, 1, 1)], 14, 4)).toBe(1);
    expect(grid([struct(5, 1, 'depot', 24, 24, 2, 2)], 26, 24)).toBe(0); // somebody else's
  });

  it('is your Main Grid if it joins the two', () => {
    expect(grid([away(30, 'depot', 11, 4, 2, 2)], 8, 4)).toBe(1);
  });

  it('goes on through what is planned or still being built', () => {
    const chain = [plan(5, 'power_node', 10, 5, 1, 1, 'building'), plan(6, 'power_node', 16, 5, 1, 1)];
    expect(grid(chain, 20, 4)).toBe(1);
    expect(grid(chain.slice(1), 20, 4)).toBe(0);
    const pending = [{ def: 'power_node', tx: 10, ty: 5, rot: 0 }, { def: 'power_node', tx: 16, ty: 5, rot: 0 }];
    expect(grid([], 20, 4, pending)).toBe(1);
    expect(grid([], 20, 4, pending.slice(1))).toBe(0);
  });
});

describe('previewPlacement', () => {
  it('white next to your base, yellow when not on a Grid, walls never yellow', () => {
    const i = info();
    const v = view([myCore()]);
    const a = previewPlacement(i, v, 'barracks', 8, 4, 0); // shares the core's east edge
    expect(a.ok).toBe(true);
    expect(a.grid).toBe(true);
    expect([...a.tiles.subarray(0, a.w * a.h)].every((t) => t === PLACE_OK)).toBe(true);

    const b = previewPlacement(i, v, 'barracks', 14, 4, 0);
    expect(b.ok).toBe(true);
    expect(b.grid).toBe(false);
    expect([...b.tiles.subarray(0, b.w * b.h)].every((t) => t === PLACE_NO_GRID)).toBe(true);

    const wall = previewPlacement(i, v, 'copper_wall', 14, 14, 0);
    expect(wall.tiles[0]).toBe(PLACE_OK);

    // A power node in range connects it.
    const withNode = view([myCore(), struct(2, 0, 'power_node', 12, 4, 1, 1)]);
    expect(previewPlacement(i, withNode, 'barracks', 14, 4, 0).grid).toBe(true);
  });

  it('yellow in reach of a node with all its links taken, unless it can do without one of them (§8.5)', () => {
    const i = info();
    const core = myCore();
    const node = struct(2, 0, 'power_node', 12, 4, 1, 1);
    const turbines = [0, 1, 2, 3, 4, 5, 6].map((k) => struct(10 + k, 0, 'wind_turbine', 10 + (k % 4) * 3, k < 4 ? 0 : 8, 2, 2));
    node.links = [core.id, ...turbines.map((t) => t.id)];
    for (const s of [core, ...turbines]) s.links = [node.id];
    const v = view([core, node, ...turbines]);
    expect(previewPlacement(i, v, 'barracks', 15, 4, 0)).toMatchObject({ ok: true, grid: false });
    // Another node holds two of them as well: one of the first node's links is free to go.
    const second = struct(3, 0, 'power_node', 15, 11, 1, 1);
    second.links = [turbines[4].id, turbines[5].id];
    for (const t of [turbines[4], turbines[5]]) t.links = [node.id, second.id];
    expect(previewPlacement(i, view([core, node, second, ...turbines]), 'barracks', 15, 4, 0)).toMatchObject({ ok: true, grid: true });
  });

  it('builds where your Core stood once it is in flight (§13.8)', () => {
    const i = info();
    const core = myCore();
    expect(previewPlacement(i, view([core]), 'copper_wall', 5, 5, 0).ok).toBe(false);
    core.state = 'packed';
    core.flags |= SF.FLYING;
    expect(previewPlacement(i, view([core]), 'copper_wall', 5, 5, 0).ok).toBe(true);
  });

  it('red on overlap, blocked terrain, outside the Build Area and severed ground', () => {
    const i = info();
    const v = view([myCore()]);
    const over = previewPlacement(i, v, 'barracks', 6, 6, 0); // overlaps the core's bottom-right
    expect(over.ok).toBe(false);
    expect(over.tiles[0]).toBe(PLACE_BLOCKED); // (6,6) is core
    expect(over.tiles[over.w * 2]).toBe(PLACE_OK); // (6,8) is free and touches the core
    expect(over.reason).toMatch(/structure/);

    i.terrain[4 * W + 9] = T.DeepWater;
    const water = previewPlacement(i, v, 'barracks', 8, 4, 0);
    expect(water.tiles[1]).toBe(PLACE_BLOCKED);
    expect(water.tiles[0]).toBe(PLACE_OK);

    const ba = new Uint8Array(W * H).fill(1);
    ba[10 * W + 20] = 0;
    const outside = previewPlacement(i, view([myCore()], { buildable: ba }), 'copper_wall', 20, 10, 0);
    expect(outside.tiles[0]).toBe(PLACE_BLOCKED);
    expect(outside.reason).toMatch(/Build Area/);

    const sev = new Uint8Array(W * H);
    sev[11 * W + 20] = 1;
    const severed = previewPlacement(i, view([myCore()], { severed: sev }), 'copper_wall', 20, 11, 0);
    expect(severed.reason).toMatch(/severed/i);

    // No bitset yet: fall back to the Core's circle (18 tiles at T1).
    const far = previewPlacement(i, view([myCore()], { buildable: null }), 'copper_wall', 35, 35, 0);
    expect(far.ok).toBe(false);
    const near = previewPlacement(i, view([myCore()], { buildable: null }), 'copper_wall', 12, 12, 0);
    expect(near.ok).toBe(true);
  });

  it('drills need ore, pumps need water, plans and pending ghosts block', () => {
    const i = info();
    const v = view([myCore()]);
    const dry = previewPlacement(i, v, 'mechanical_drill', 8, 9, 0);
    expect(dry.ok).toBe(false);
    expect(dry.reason).toBe('No ore here');
    i.ore[9 * W + 8] = Ore.Copper;
    i.oreAmount[9 * W + 8] = 3;
    expect(previewPlacement(i, v, 'mechanical_drill', 8, 9, 0).ok).toBe(true);

    expect(previewPlacement(i, v, 'mechanical_pump', 8, 10, 0).ok).toBe(false);
    i.terrain[10 * W + 8] = T.ShallowWater;
    expect(previewPlacement(i, v, 'mechanical_pump', 8, 10, 0).ok).toBe(true);

    const pending = [{ def: 'copper_wall', tx: 20, ty: 20, rot: 0 }];
    expect(previewPlacement(i, v, 'copper_wall', 20, 20, 0, { pending }).ok).toBe(false);
    const plan = { ...struct(3, 0, 'barracks', 20, 22, 2, 3), state: 'plan' as const };
    expect(previewPlacement(i, view([myCore(), plan]), 'copper_wall', 21, 23, 0).ok).toBe(false);
  });

  it('respects the 12-tile enemy Core exclusion (and Grace Veils) for known cores and ghosts', () => {
    const i = info();
    const enemy = struct(9, 1, 'core', 30, 30, 4, 4); // center (32, 32)
    const v = view([myCore(), enemy]);
    expect(previewPlacement(i, v, 'copper_wall', 24, 32, 0).reason).toMatch(/enemy Core/); // 7.5 tiles
    expect(previewPlacement(i, v, 'copper_wall', 18, 32, 0).ok).toBe(true); // 13.5 tiles
    // As a ghost (last seen in fog).
    const g = view([myCore()]);
    g.ghosts.push({ id: 9, def: 'core', owner: 1, tx: 30, ty: 30, w: 4, h: 4, hp: 1, maxHp: 1, state: 'active', seenTick: 1, stale: false });
    expect(previewPlacement(i, g, 'copper_wall', 24, 32, 0).ok).toBe(false);
    // During grace the enemy veil (core radius 18) also blocks.
    expect(previewPlacement(i, view([myCore(), enemy], { phase: 'grace' }), 'copper_wall', 18, 32, 0).reason).toMatch(/Grace Veil/);
  });

  it('keeps Core Towers 6 tiles apart and reuses the output object', () => {
    const i = info();
    const v = view([myCore(), struct(4, 0, 'core_tower', 20, 20, 2, 2)]);
    expect(previewPlacement(i, v, 'core_tower', 23, 20, 0).reason).toMatch(/Core Tower/);
    const out = previewPlacement(i, v, 'core_tower', 30, 20, 0);
    expect(out.ok).toBe(true);
    const again = previewPlacement(i, v, 'copper_wall', 30, 20, 0, { out });
    expect(again).toBe(out);
    expect(again.w * again.h).toBe(1);
  });
});

describe('spareLinks (§8.5)', () => {
  /** Are the two ends of the link a–b still connected without it? */
  function connected(list: readonly Wired[], a: Wired, b: Wired): boolean {
    const seen = new Set([a]);
    const todo = [a];
    for (let v = todo.pop(); v; v = todo.pop()) {
      for (const o of list) {
        if (seen.has(o)) continue;
        const linked = v.links.includes(o.id) && !(v === a && o === b);
        if (!linked && !rectsTouch(v.tx, v.ty, v.w, v.h, o.tx, o.ty, o.w, o.h)) continue;
        seen.add(o);
        todo.push(o);
      }
    }
    return seen.has(b);
  }

  it('finds exactly the links that cut nothing off when they go', () => {
    const rng = new Rng(7);
    let spareSeen = 0;
    let neededSeen = 0;
    for (let round = 0; round < 60; round++) {
      const list: { id: number; tx: number; ty: number; w: number; h: number; links: number[] }[] = [];
      while (list.length < 14) {
        const size = 1 + rng.int(3);
        const s = { id: 100 - list.length * 3, tx: rng.int(24), ty: rng.int(24), w: size, h: size, links: [] };
        if (!list.some((o) => s.tx < o.tx + o.w && o.tx < s.tx + s.w && s.ty < o.ty + o.h && o.ty < s.ty + s.h)) list.push(s);
      }
      for (let k = 0; k < 6 + rng.int(12); k++) {
        const a = rng.pick(list);
        const b = rng.pick(list);
        if (a === b || a.links.includes(b.id)) continue;
        a.links.push(b.id);
        b.links.push(a.id);
      }
      const spare = spareLinks(list);
      for (const a of list) {
        for (const id of a.links) {
          const free = connected(list, a, list.find((o) => o.id === id)!);
          expect(spare.get(a.id)?.includes(id) ?? false).toBe(free);
          if (free) spareSeen++;
          else neededSeen++;
        }
      }
    }
    expect(spareSeen).toBeGreaterThan(100);
    expect(neededSeen).toBeGreaterThan(100);
  });
});

describe('the preview and the server agree on power (§8.5)', () => {
  it('for every site around a crowded base: white is powered once built, yellow is not', () => {
    const sim = testSim();
    const w = sim.world;
    rich(w, 0);
    const c = core(sim);
    // Three nodes around the Core and more buildings than two of them have links for, none next to another.
    for (const [dx, dy] of [[8, 1], [-5, 1], [1, 9]]) placeBuilt(w, 'power_node', 0, c.tx + dx, c.ty + dy);
    for (let dy = -9; dy <= 12; dy += 3) {
      for (let dx = -3; dx <= 15; dx += 3) {
        if (validatePlacement(w, 0, 'wind_turbine', c.tx + dx, c.ty + dy, 0).ok) placeBuilt(w, 'wind_turbine', 0, c.tx + dx, c.ty + dy);
      }
    }
    run(sim, 1);
    const nodes = [...w.structures.values()].filter((s) => s.owner === 0 && s.def === 'power_node');
    expect(new Set(nodes.map((s) => nodeTakes(w, s)))).toEqual(new Set([true, false]));
    const info = buildMatchInfo(w, 0);
    const v = buildView(w, 0, createViewerState(w, 0));
    const seen = { white: 0, yellow: 0 };
    for (const def of ['spark', 'power_node', 'barracks']) {
      for (let ty = c.ty - 14; ty < c.ty + 18; ty++) {
        for (let tx = c.tx - 14; tx < c.tx + 18; tx++) {
          const server = validatePlacement(w, 0, def, tx, ty, 0);
          const shown = previewPlacement(info, v, def, tx, ty, 0);
          expect([def, tx, ty, shown.ok]).toEqual([def, tx, ty, server.ok]);
          if (!server.ok) continue;
          expect([def, tx, ty, shown.tiles[0]]).toEqual([def, tx, ty, server.tiles![0]]);
          seen[shown.grid ? 'white' : 'yellow']++;
        }
      }
    }
    expect(seen.white).toBeGreaterThan(100);
    expect(seen.yellow).toBeGreaterThan(100);
    // Built where the preview was white, everything has power.
    const rng = new Rng(3);
    const built = { white: 0, yellow: 0 };
    for (let k = 0; k < 200; k++) {
      const tx = c.tx + 2 + rng.range(-14, 14);
      const ty = c.ty + 2 + rng.range(-14, 14);
      const v = validatePlacement(w, 0, 'spark', tx, ty, 0);
      if (!v.ok) continue;
      const white = v.tiles![0] === PLACE_OK;
      expect(onMainGrid(w, placeBuilt(w, 'spark', 0, tx, ty))).toBe(white);
      built[white ? 'white' : 'yellow']++;
    }
    expect(built.white).toBeGreaterThan(10);
    expect(built.yellow).toBeGreaterThan(10);
  });
});

describe('the preview and the server agree on what abilities put up in the field (§9.1, §15.6)', () => {
  it('on every tile of a front near an enemy Core, whatever stands or lies on it', () => {
    const sim = testSim({ factions: ['bulwark', 'bulwark', PLAIN] });
    const w = sim.world;
    w.players[2].team = 0; // an ally
    weaponsFree(w);
    for (const p of w.players) benchCommander(w, p.id);
    const c = core(sim, 1);
    // The ground to the west of it, from the middle of the no-build zone to well outside.
    const [X, Y] = [c.tx - 20, c.ty - 6];
    const tile = (dx: number, dy: number) => (Y + dy) * w.map.width + X + dx;
    w.map.terrain[tile(1, 1)] = T.DeepWater;
    w.map.terrain[tile(2, 1)] = T.Cliff;
    w.map.terrain[tile(3, 1)] = T.Forest;
    w.map.version++;
    for (const [def, owner, dx, dy, state] of [
      ['copper_wall', 0, 1, 3, 'active'],
      ['refinery', 1, 3, 3, 'active'],
      ['landmine', 2, 7, 3, 'active'],
      ['derrick', -1, 9, 3, 'active'],
      ['copper_wall', 0, 1, 5, 'plan'],
      ['spark', 2, 2, 5, 'plan'],
      ['spark', 1, 1, 7, 'plan'], // whoever builds first has the place
    ] as const) addStructure(w, def, owner, X + dx, Y + dy, 0, state);
    const put = (def: string, owner: number, dx: number, dy: number, facing = 0) => {
      const u = spawnUnit(w, def, owner, (X + dx + 0.5) * SUB_PER_TILE, (Y + dy + 0.5) * SUB_PER_TILE);
      u.fx.scripted = true;
      u.facing = facing;
      return u;
    };
    // They stand where they are: yours and your ally's make room, except those that have set up; an enemy doesn't.
    put('rifleman', 0, 1, 9);
    put('rifleman', 2, 2, 9);
    put('rifleman', 1, 3, 9);
    put('shieldwall', -1, 4, 9);
    put('gyro_observer', 1, 5, 9);
    put('rifleman', 1, 6, 9).burrowed = true;
    const folding = put('rampart_walker', 1, 14, 12);
    deploy(w, folding, true);
    for (const [owner, dx, dy, facing] of [[0, 2, 12, 0], [1, 5, 12, 0], [1, 8, 12, 256], [2, 11, 12, 256]]) deploy(w, put('rampart_walker', owner, dx, dy, facing), true);
    run(sim, 40);
    deploy(w, put('rampart_walker', 0, 13, 9), true); // still at it
    deploy(w, folding, false); // no wall any more
    w.vision[0].explored[tile(-6, 1)] = 0;
    addRevealer(w, 0, (X + 10) * SUB_PER_TILE, (Y + 8) * SUB_PER_TILE, 14, 100, true); // not as far as that
    run(sim, 4);
    expect(ramparts(w).map((r) => [r.owner, r.tiles.length])).toEqual([[0, 3], [1, 3], [1, 3], [2, 3]]);

    const info = buildMatchInfo(w, 0);
    const v = buildView(w, 0, createViewerState(w, 0));
    // The walls that units have made of themselves, whoever's, as far as they stand.
    const index = (tiles: readonly (readonly [number, number])[]) => tiles.map(([x, y]) => y * w.map.width + x);
    expect(v.units.map((u) => index(rampartOf(u))).filter((t) => t.length)).toEqual(v.units.flatMap((u) => ramparts(w).filter((r) => r.unit === u.id).map((r) => r.tiles)));

    const why = new Set<string | undefined>();
    let held = 0;
    for (const def of ['bastion_copper_wall', 'tank_trap', 'landmine']) {
      for (let ty = Y; ty < Y + 15; ty++) {
        for (let tx = X - 6; tx < X + 16; tx++) {
          const server = validatePlacement(w, 0, def, tx, ty, 0, undefined, true);
          const shown = previewPlacement(info, v, def, tx, ty, 0, { field: true });
          const at = `${def} ${tx - X} ${ty - Y}`;
          expect(shown.ok, at).toBe(server.ok);
          expect(shown.reason ?? undefined, at).toBe(server.reason);
          why.add(server.reason);
          const taken = inTheWay(w, 0, tx, ty, 1, 1) === null;
          expect(tileHeld(info, v, tx, ty), at).toBe(taken);
          if (taken) held++;
        }
      }
    }
    expect(why).toEqual(new Set([undefined, 'Unexplored', 'Blocked terrain', 'Blocked by a structure', 'Overlaps a plan', 'Too close to an enemy Core']));
    // Two enemies, your wall's middle and the ally's, all of the enemy's two, the one that sets up and the one that packs up.
    expect(held).toBe(3 * (2 + 1 + 3 + 3 + 1 + 1 + 1));
  });
});
