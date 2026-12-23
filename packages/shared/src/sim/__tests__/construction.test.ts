import { describe, expect, it } from 'vitest';
import { coreBuildRadius, PLACE_NO_GRID, PLACE_OK, validatePlacement } from '../buildarea';
import { onMainGrid } from '../grid';
import { hpAtProgress, placeBuilt } from '../systems/construction';
import { spawnUnit } from '../world';
import { PLAIN, commander, core, nearCore, placeUnit, player, rich, run, testSim } from './helpers';

function planAt(sim: ReturnType<typeof testSim>, def: string, dx: number, dy: number, pid = 0) {
  const { tx, ty } = nearCore(sim, dx, dy, pid);
  sim.command(pid, { t: 'plan_add', plans: [{ def, tx, ty, rot: 0 }] });
  run(sim, 1, pid);
  const s = [...sim.world.structures.values()].find((x) => x.owner === pid && x.def === def && x.tx === tx && x.ty === ty);
  if (!s) throw new Error(`plan ${def} not placed`);
  return s;
}

describe('construction (§7.4)', () => {
  it('the commander builds plans in range, paying progressively; HP follows progress', () => {
    const sim = testSim();
    const p = player(sim);
    const copper0 = p.materials.copper;
    const s = planAt(sim, 'barracks', 5, 0); // $500 + 40 Cu, 15 s → 300 ticks at 1.0×
    expect(s.state).toBe('building');
    expect(commander(sim).buildTarget).toBe(s.id);
    run(sim, 149);
    expect(s.progress).toBeGreaterThan(490_000);
    expect(s.progress).toBeLessThan(510_000);
    expect(s.spentCash).toBe(Math.floor((500_000 * s.progress) / 1_000_000));
    expect(s.spentMat.copper).toBe(Math.floor((40_000 * s.progress) / 1_000_000));
    expect(p.materials.copper).toBe(copper0 - s.spentMat.copper!);
    expect(s.hp).toBe(hpAtProgress(s.maxHp, s.progress));
    const vox = run(sim, 160);
    expect(s.state).toBe('active');
    expect(s.hp).toBe(s.maxHp);
    expect(s.spentCash).toBe(500_000);
    expect(vox).toContain('Construction complete.');
    expect(commander(sim).buildTarget).toBe(0);
  });

  it('plans out of beam range wait; a broke player stalls with VOX, then resumes', () => {
    const sim = testSim();
    const p = player(sim);
    placeUnit(commander(sim), core(sim).tx - 20, core(sim).ty);
    const s = planAt(sim, 'barracks', 5, 0);
    run(sim, 20);
    expect(s.state).toBe('plan');
    expect(s.progress).toBe(0);
    placeUnit(commander(sim), s.tx, s.ty + 5);
    run(sim, 50);
    const mid = s.progress;
    expect(mid).toBeGreaterThan(0);
    p.materials.copper = 0;
    const vox = run(sim, 60);
    expect(vox).toContain('Insufficient materials.');
    expect(vox.filter((l) => l === 'Insufficient materials.').length).toBe(1); // rate-limited (20 s)
    expect(s.progress - mid).toBeLessThan(3_334 * 2);
    p.materials.copper = 100_000;
    run(sim, 20);
    expect(s.progress).toBeGreaterThan(mid + 3_333 * 15);
  });

  it('cancelling refunds 100%; selling refunds 50% cash + 75% materials after 2 s', () => {
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const copper0 = p.materials.copper;
    const s = planAt(sim, 'barracks', 5, 0);
    run(sim, 100);
    expect(s.spentMat.copper).toBeGreaterThan(0);
    const cash = p.cash;
    const spent = s.spentCash;
    sim.command(0, { t: 'plan_remove', ids: [s.id] });
    run(sim, 1);
    expect(w.structures.has(s.id)).toBe(false);
    expect(p.materials.copper).toBe(copper0);
    expect(p.cash).toBeGreaterThanOrEqual(cash + spent);

    const b = placeBuilt(w, 'barracks', 0, s.tx, s.ty);
    const copper1 = p.materials.copper;
    const cash1 = p.cash;
    sim.command(0, { t: 'sell', ids: [b.id] });
    run(sim, 1);
    expect(b.state).toBe('selling');
    run(sim, 39);
    expect(w.structures.has(b.id)).toBe(true);
    run(sim, 2);
    expect(w.structures.has(b.id)).toBe(false);
    expect(p.materials.copper).toBe(copper1 + 30_000);
    expect(p.cash).toBeGreaterThanOrEqual(cash1 + 250_000);
    // The Core can't be sold.
    sim.command(0, { t: 'sell', ids: [p.coreId] });
    run(sim, 50);
    expect(core(sim).state).toBe('active');
  });

  it('build speed stacks (commander + 0.5× drones) up to 3.0×', () => {
    const sim = testSim();
    const w = sim.world;
    rich(w);
    const s = planAt(sim, 'barracks', 5, 0); // 1 tick at 1.0× already
    for (let i = 0; i < 6; i++) spawnUnit(w, 'constructor_drone', 0, s.x, s.y);
    // 100% + 6 × 50% = 400% → capped at 300%: 300 base ticks / 3 = 100 ticks.
    run(sim, 97);
    expect(s.state).toBe('building');
    run(sim, 3);
    expect(s.state).toBe('active');
  });

  it('drones fly to plans on their own and build them', () => {
    const sim = testSim();
    const w = sim.world;
    rich(w);
    placeUnit(commander(sim), core(sim).tx - 20, core(sim).ty);
    const c = core(sim);
    const d = spawnUnit(w, 'constructor_drone', 0, c.x, c.y);
    const s = planAt(sim, 'copper_wall', 14, 6);
    run(sim, 200);
    expect(s.state).toBe('active');
    expect(d.order).toBe(null);
  });

  it('a finished Refinery comes with a free Harvester', () => {
    const sim = testSim();
    const w = sim.world;
    rich(w);
    const s = planAt(sim, 'refinery', 5, 0);
    run(sim, 520);
    expect(s.state).toBe('active');
    expect(player(sim).harvesters).toBe(1);
    const h = [...w.units.values()].find((u) => u.def === 'harvester' && u.owner === 0)!;
    expect(h.order).toEqual({ k: 'harvest', tile: -1 });
    expect(h.y).toBeGreaterThan(s.y);
  });

  it('upgrades the Core to T2: HP, commander tier, Build Area radius', () => {
    const sim = testSim({ factions: ['bulwark', PLAIN] });
    const w = sim.world;
    const p = player(sim);
    rich(w);
    sim.command(0, { t: 'upgrade', upgrade: 'core' });
    run(sim, 21);
    expect(p.coreUpgrade).toBe(null); // needs a Tech Lab
    placeBuilt(w, 'tech_lab', 0, core(sim).tx + 8, core(sim).ty);
    run(sim, 20);
    const cash = p.cash;
    sim.command(0, { t: 'upgrade', upgrade: 'core' });
    run(sim, 600);
    expect(p.coreUpgrade?.toTier).toBe(2);
    expect(cash - p.cash).toBeGreaterThan(1_400_000);
    const vox = run(sim, 601);
    expect(vox).toContain('Upgrade complete.');
    expect(p.coreTier).toBe(2);
    expect(core(sim).maxHp).toBe(12_000);
    expect(commander(sim).def).toBe('commander_t2');
    expect(commander(sim).maxHp).toBe(875); // 700 × Bulwark's +25%
    expect(coreBuildRadius(w, 0)).toBe(33);
    run(sim, 20);
    expect(p.supplyCap).toBe(120);
  });

  it('Rebuild All turns ghosts back into plans; ghosts expire after 3 minutes', async () => {
    const { addRebuildGhost } = await import('../systems/construction');
    const { removeStructure } = await import('../world');
    const sim = testSim();
    const w = sim.world;
    const p = player(sim);
    const b = placeBuilt(w, 'barracks', 0, core(sim).tx + 6, core(sim).ty);
    addRebuildGhost(w, b);
    removeStructure(w, b);
    expect(p.rebuildGhosts.length).toBe(1);
    placeUnit(commander(sim), core(sim).tx - 20, core(sim).ty);
    sim.command(0, { t: 'rebuild_all' });
    run(sim, 1);
    expect(p.rebuildGhosts.length).toBe(0);
    expect([...w.structures.values()].some((s) => s.def === 'barracks' && s.state === 'plan')).toBe(true);
    const wall = placeBuilt(w, 'copper_wall', 0, core(sim).tx + 12, core(sim).ty);
    addRebuildGhost(w, wall);
    removeStructure(w, wall);
    run(sim, 180 * 20 + 20);
    expect(p.rebuildGhosts.length).toBe(0);
  });

  it('nodes auto-link to structures in range when finished', () => {
    const sim = testSim();
    const w = sim.world;
    const c = core(sim);
    const drill = placeBuilt(w, 'water_extractor', 0, c.tx + 12, c.ty);
    const node = placeBuilt(w, 'power_node', 0, c.tx + 7, c.ty);
    expect(node.links).toContain(drill.id);
    expect(node.links).toContain(c.id);
    sim.command(0, { t: 'link', a: node.id, b: drill.id, unlink: true });
    run(sim, 1);
    expect(node.links).not.toContain(drill.id);
    sim.command(0, { t: 'link', a: drill.id, b: node.id });
    run(sim, 1);
    expect(node.links).toContain(drill.id);
    expect(drill.links).toContain(node.id);
  });

  describe('a node with all its links taken (§8.5)', () => {
    /** A node beside the Core that has the Core and seven turbines on its eight links. */
    function full() {
      const sim = testSim();
      const w = sim.world;
      const c = core(sim);
      const node = placeBuilt(w, 'power_node', 0, c.tx + 8, c.ty + 1);
      const at = [[6, -4], [9, -4], [12, -4], [12, -1], [12, 2], [9, 4], [6, 4]];
      const turbines = at.map(([dx, dy]) => placeBuilt(w, 'wind_turbine', 0, c.tx + dx, c.ty + dy));
      expect(node.links).toEqual([c.id, ...turbines.map((t) => t.id)]);
      return { w, c, node, turbines };
    }
    const power = (w: ReturnType<typeof full>['w'], tx: number, ty: number) => validatePlacement(w, 0, 'spark', tx, ty, 0).tiles![0];

    it('takes a new building in reach for a link it can do without', () => {
      const { w, c, node, turbines } = full();
      // A second node links everything around once more: now the first one has links to spare.
      const second = placeBuilt(w, 'power_node', 0, c.tx + 15, c.ty + 1);
      expect(second.links).not.toContain(node.id);
      expect(second.links.length).toBeGreaterThan(3);
      const x = c.tx + 4; // in reach of the first node only
      const y = c.ty + 6;
      expect(power(w, x, y)).toBe(PLACE_OK);
      const spark = placeBuilt(w, 'spark', 0, x, y);
      expect(spark.links).toEqual([node.id]);
      expect(node.links).toHaveLength(8);
      expect(node.links).toContain(c.id);
      for (const s of [spark, second, c, ...turbines]) expect(onMainGrid(w, s)).toBe(true);
    });

    it('cuts nobody off: with eight links that are all needed it takes nothing, and the preview says so', () => {
      const { w, c, node, turbines } = full();
      const x = c.tx + 4;
      const y = c.ty + 6;
      expect(power(w, x, y)).toBe(PLACE_NO_GRID);
      const spark = placeBuilt(w, 'spark', 0, x, y);
      expect(spark.links).toEqual([]);
      expect(node.links).toEqual([c.id, ...turbines.map((t) => t.id)]);
      expect(onMainGrid(w, spark)).toBe(false);
      // Next to another building it needs no link.
      expect(power(w, c.tx - 1, c.ty)).toBe(PLACE_OK);
    });

    it('gives the next node of a chain one of its links', () => {
      const sim = testSim();
      const w = sim.world;
      const c = core(sim);
      const [x, y] = [c.tx + 17, c.ty + 1];
      const first = placeBuilt(w, 'power_node', 0, x - 7, y);
      const end = placeBuilt(w, 'power_node', 0, x, y);
      const at = [[-2, 2], [1, 2], [4, 2], [7, 2], [-2, 5], [1, 5], [4, 5]];
      const turbines = at.map(([dx, dy]) => placeBuilt(w, 'wind_turbine', 0, x + dx, y + dy));
      expect(end.links).toEqual([first.id, ...turbines.map((t) => t.id)]);
      placeBuilt(w, 'power_node', 0, x + 3, y + 8); // links the turbines once more
      const next = placeBuilt(w, 'power_node', 0, x, y - 7); // reaches nothing but the end of the chain
      expect(next.links).toEqual([end.id]);
      expect(end.links).toHaveLength(8);
      for (const s of [c, first, end, next, ...turbines]) expect(onMainGrid(w, s)).toBe(true);
    });

    it('a new node links what has no power before what has', () => {
      const sim = testSim();
      const w = sim.world;
      const c = core(sim);
      // Eight buildings side by side against the Core have power without a link, a ninth farther out has none.
      for (let k = 0; k < 8; k++) expect(onMainGrid(w, placeBuilt(w, 'spark', 0, c.tx + (k & 3), c.ty + 4 + (k >> 2)))).toBe(true);
      const dark = placeBuilt(w, 'spark', 0, c.tx + 1, c.ty + 13);
      expect(onMainGrid(w, dark)).toBe(false);
      const node = placeBuilt(w, 'power_node', 0, c.tx + 1, c.ty + 7);
      expect(node.links).toHaveLength(8);
      expect(node.links).toContain(dark.id);
      expect(onMainGrid(w, dark)).toBe(true);
    });

    it('a new node joins the Main Grid before it spends its links on others without power', () => {
      const sim = testSim();
      const w = sim.world;
      const c = core(sim);
      const dark = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => placeBuilt(w, 'spark', 0, c.tx + 10 + (k % 3) * 2, c.ty + (k < 3 ? -2 : k < 6 ? 3 : 5)));
      expect(dark.some((s) => onMainGrid(w, s))).toBe(false);
      const node = placeBuilt(w, 'power_node', 0, c.tx + 10, c.ty + 1); // the Core is the farthest thing in reach
      expect(node.links[0]).toBe(c.id);
      expect(dark.filter((s) => onMainGrid(w, s))).toHaveLength(7);
    });
  });

  it('a building against your own wall still gets its link', () => {
    const sim = testSim();
    const w = sim.world;
    const c = core(sim);
    const node = placeBuilt(w, 'power_node', 0, c.tx + 8, c.ty + 1);
    placeBuilt(w, 'copper_wall', 0, c.tx + 11, c.ty + 1);
    const spark = placeBuilt(w, 'spark', 0, c.tx + 12, c.ty + 1);
    expect(spark.links).toEqual([node.id]);
    expect(onMainGrid(w, spark)).toBe(true);
  });

  it('a small node joins a Large Node that reaches it from farther than it reaches itself', () => {
    const sim = testSim();
    const w = sim.world;
    const c = core(sim);
    const large = placeBuilt(w, 'large_node', 0, c.tx + 8, c.ty + 1);
    const [x, y] = [c.tx + 20, c.ty + 1];
    expect(validatePlacement(w, 0, 'power_node', x, y, 0).tiles![0]).toBe(PLACE_OK);
    const small = placeBuilt(w, 'power_node', 0, x, y);
    expect(small.links).toEqual([large.id]);
    expect(onMainGrid(w, small)).toBe(true);
  });
});
