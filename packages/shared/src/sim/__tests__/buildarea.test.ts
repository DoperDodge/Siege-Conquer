import { describe, expect, it } from 'vitest';
import { Ore, T } from '../../data/terrain';
import { coreBuildRadius, inBuildArea, isSevered, validatePlacement } from '../buildarea';
import { placeBuilt } from '../systems/construction';
import { removeStructure } from '../world';
import { commander, core, nearCore, placeUnit, run, testSim } from './helpers';

/** Tile x at distance k+0.5 tiles from the core center, heading toward the map center. */
function along(sim: ReturnType<typeof testSim>, k: number, pid = 0): { x: number; y: number; dir: number } {
  const c = core(sim, pid);
  const cx = c.tx + 2;
  const dir = cx < sim.world.map.width / 2 ? 1 : -1;
  return { x: dir > 0 ? cx + k : cx - 1 - k, y: c.ty + 2, dir };
}

describe('Build Area (§9.1)', () => {
  it('is the Core circle: L map radius 30 at T1', () => {
    const sim = testSim();
    const w = sim.world;
    expect(coreBuildRadius(w, 0)).toBe(30);
    const a = along(sim, 29);
    expect(inBuildArea(w, 0, a.x, a.y)).toBe(true);
    const b = along(sim, 30);
    expect(inBuildArea(w, 0, b.x, b.y)).toBe(false);
    // Not the other player's area.
    expect(inBuildArea(w, 1, a.x, a.y)).toBe(false);
  });

  it('chains through linked Core Towers and severs when a link dies', () => {
    const sim = testSim();
    const w = sim.world;
    const c = core(sim);
    const cx = c.tx + 2;
    const cy = c.ty + 2;
    const dir = cx < w.map.width / 2 ? 1 : -1;
    // Tower A centered 25 tiles out (inside the Core's 30), tower B 22 tiles beyond (inside A's 24).
    const a = placeBuilt(w, 'core_tower', 0, cx + dir * 25 - 1, cy - 1);
    const b = placeBuilt(w, 'core_tower', 0, cx + dir * 47 - 1, cy - 1);
    run(sim, 1);
    expect(a.linked).toBe(true);
    expect(b.linked).toBe(true);
    const farX = dir > 0 ? cx + 67 : cx - 68; // 67.5 tiles out: only B's circle (20.5 from B) covers it
    expect(inBuildArea(w, 0, farX, cy)).toBe(true);

    removeStructure(w, a);
    const vox = run(sim, 1);
    expect(b.linked).toBe(false);
    expect(vox).toContain('Territory severed.');
    expect(inBuildArea(w, 0, farX, cy)).toBe(false);
    expect(isSevered(w, 0, cy * w.map.width + farX)).toBe(true);
    const r = validatePlacement(w, 0, 'copper_wall', farX, cy, 0);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('Territory severed');
    // Ground still covered by the Core is never Severed.
    const near = along(sim, 5);
    expect(isSevered(w, 0, near.y * w.map.width + near.x)).toBe(false);

    // Rebuilding the bridge re-links the chain.
    placeBuilt(w, 'core_tower', 0, cx + dir * 25 - 1, cy - 1);
    run(sim, 1);
    expect(b.linked).toBe(true);
    expect(inBuildArea(w, 0, farX, cy)).toBe(true);
  });

  it('grows with Core tier (×1.1 at T2)', () => {
    const sim = testSim();
    const w = sim.world;
    w.players[0].coreTier = 2;
    w.players[0].buildAreaDirty = true;
    expect(coreBuildRadius(w, 0)).toBe(33);
    const a = along(sim, 32);
    expect(inBuildArea(w, 0, a.x, a.y)).toBe(true);
  });
});

describe('validatePlacement (§9.1 rules)', () => {
  it('rejects overlap, blocked terrain, missing tech and limits', () => {
    const sim = testSim();
    const w = sim.world;
    const c = core(sim);
    expect(validatePlacement(w, 0, 'barracks', c.tx + 2, c.ty + 2, 0).reason).toBe('Blocked by a structure');
    const { tx, ty } = nearCore(sim, 6, 0);
    expect(validatePlacement(w, 0, 'barracks', tx, ty, 0).ok).toBe(true);
    w.map.terrain[ty * w.map.width + tx + 1] = T.DeepWater;
    const wet = validatePlacement(w, 0, 'barracks', tx, ty, 0);
    expect(wet.ok).toBe(false);
    expect(wet.reason).toBe('Blocked terrain');
    expect(wet.tiles![0]).toBe(0);
    expect(wet.tiles![1]).toBe(1);
    expect(validatePlacement(w, 0, 'war_factory', tx, ty + 6, 0).reason).toBe('Requires Refinery');
    expect(validatePlacement(w, 0, 'core', tx, ty + 6, 0).ok).toBe(false);
  });

  it('pumps need water, drills need ore (or sand), tappers need a rubber tree', () => {
    const sim = testSim();
    const w = sim.world;
    const W = w.map.width;
    const { tx, ty } = nearCore(sim, 8, 8);
    expect(validatePlacement(w, 0, 'mechanical_pump', tx, ty, 0).reason).toBe('Must be placed on water');
    w.map.terrain[ty * W + tx] = T.ShallowWater;
    expect(validatePlacement(w, 0, 'mechanical_pump', tx, ty, 0).ok).toBe(true);

    expect(validatePlacement(w, 0, 'mechanical_drill', tx + 3, ty, 0).reason).toBe('No ore here');
    w.map.ore[ty * W + tx + 4] = Ore.Copper;
    expect(validatePlacement(w, 0, 'mechanical_drill', tx + 3, ty, 0).ok).toBe(true);
    // Titanium needs a better drill.
    w.map.ore[ty * W + tx + 4] = Ore.Titanium;
    expect(validatePlacement(w, 0, 'mechanical_drill', tx + 3, ty, 0).reason).toBe('No ore here');
    // Sand drills work anywhere sandy.
    w.map.terrain[(ty + 3) * W + tx + 3] = T.Sand;
    expect(validatePlacement(w, 0, 'mechanical_drill', tx + 3, ty + 3, 0).ok).toBe(true);
    // Depleted gold is no ore.
    w.map.ore[ty * W + tx + 4] = Ore.Gold;
    w.map.oreAmount[ty * W + tx + 4] = 0;
    expect(validatePlacement(w, 0, 'mechanical_drill', tx + 3, ty, 0).reason).toBe('No ore here');

    expect(validatePlacement(w, 0, 'latex_tapper', tx + 8, ty, 0).reason).toBe('Must touch a rubber tree');
    w.map.terrain[(ty - 1) * W + tx + 8] = T.RubberTree;
    expect(validatePlacement(w, 0, 'latex_tapper', tx + 8, ty, 0).ok).toBe(true);
  });

  it('field works ignore the Build Area but not shroud; enemy cores and Grace Veils exclude', () => {
    const sim = testSim();
    const w = sim.world;
    const W = w.map.width;
    const e = core(sim, 1);
    const ex = e.tx + 2;
    const ey = e.ty + 2;
    const dirE = ex < W / 2 ? 1 : -1;
    // 20 tiles from the enemy core: inside its Grace Veil (30) during grace.
    const mx = ex + dirE * 20;
    const graced = validatePlacement(w, 0, 'landmine', mx, ey, 0);
    expect(graced.reason).toBe('Inside an enemy Grace Veil');
    w.phase = 'live';
    expect(validatePlacement(w, 0, 'landmine', mx, ey, 0).ok).toBe(true);
    expect(validatePlacement(w, 0, 'landmine', ex + dirE * 10, ey, 0).reason).toBe('Too close to an enemy Core');
    // Regular structures need the Build Area.
    expect(validatePlacement(w, 0, 'copper_wall', mx, ey, 0).reason).toBe('Outside your Build Area');
    // Never on unexplored ground.
    w.vision[0].explored[ey * W + mx] = 0;
    expect(validatePlacement(w, 0, 'landmine', mx, ey, 0).reason).toBe('Unexplored');
  });

  it('Core Tower spacing, plan overlap (own team only), maxCount', () => {
    const sim = testSim();
    const w = sim.world;
    const { tx, ty } = nearCore(sim, 16, 0); // > 12 tiles from the Core (enemy mines check below)
    placeBuilt(w, 'core_tower', 0, tx, ty);
    expect(validatePlacement(w, 0, 'core_tower', tx + 4, ty, 0).reason).toBe('Too close to another Core Tower');
    expect(validatePlacement(w, 0, 'core_tower', tx + 7, ty, 0).ok).toBe(true);

    // Keep the commander out of beam range so the plan stays a plan.
    placeUnit(commander(sim), core(sim).tx - 20, core(sim).ty);
    sim.command(0, { t: 'plan_add', plans: [{ def: 'barracks', tx: tx, ty: ty + 4, rot: 0 }] });
    run(sim, 1);
    expect(validatePlacement(w, 0, 'copper_wall', tx + 1, ty + 5, 0).reason).toBe('Overlaps a plan');
    // An enemy's field work may go on your (invisible to them) plan.
    w.phase = 'live';
    expect(validatePlacement(w, 1, 'landmine', tx + 1, ty + 5, 0).ok).toBe(true);

    const mines = [];
    for (let i = 0; i < 31; i++) mines.push({ def: 'landmine', tx: tx + (i % 10), ty: ty + 10 + Math.floor(i / 10), rot: 0 });
    sim.command(0, { t: 'plan_add', plans: mines });
    run(sim, 1);
    expect([...w.structures.values()].filter((s) => s.owner === 0 && s.def === 'landmine').length).toBe(30);
  });

  it('marks valid placements off the Grid yellow', () => {
    const sim = testSim();
    const w = sim.world;
    const touching = nearCore(sim, 4, 0);
    expect(validatePlacement(w, 0, 'barracks', touching.tx, touching.ty, 0).tiles!.every((t) => t === 0)).toBe(true);
    const far = nearCore(sim, 12, 0);
    const r = validatePlacement(w, 0, 'barracks', far.tx, far.ty, 0);
    expect(r.ok).toBe(true);
    expect(r.tiles!.every((t) => t === 2)).toBe(true);
    // Walls never need a Grid.
    expect(validatePlacement(w, 0, 'copper_wall', far.tx, far.ty, 0).tiles![0]).toBe(0);
    // A Power Node in range connects it.
    placeBuilt(w, 'power_node', 0, far.tx - 3, far.ty);
    expect(validatePlacement(w, 0, 'barracks', far.tx, far.ty, 0).tiles!.every((t) => t === 0)).toBe(true);
  });
});
