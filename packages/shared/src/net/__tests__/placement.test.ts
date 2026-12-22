// previewPlacement rules (§9.1 placement preview) on a synthetic, fully-known 40×40 map.
import { describe, expect, it } from 'vitest';
import '../../index';
import { Ore, T } from '../../data/terrain';
import { defaultSettings } from '../../sim/settings';
import { PLACE_BLOCKED, PLACE_NO_GRID, PLACE_OK, previewPlacement } from '../placement';
import { FOG_VISIBLE, SF, type MatchInfo, type PrivateState, type StructureView, type ViewSnapshot } from '../view';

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
  return { id, owner, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 1, maxHp: 1, flags: flags | (owner === 0 ? SF.OWN : SF.HOSTILE), target: 0, shield: 0, capture: 0, site: null, links: [], gridId: owner === 0 ? 1 : -1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest' };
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
