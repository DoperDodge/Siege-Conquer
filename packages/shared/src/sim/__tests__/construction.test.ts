import { describe, expect, it } from 'vitest';
import { coreBuildRadius } from '../buildarea';
import { hpAtProgress, placeBuilt } from '../systems/construction';
import { spawnUnit } from '../world';
import { commander, core, nearCore, placeUnit, player, rich, run, testSim } from './helpers';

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
    const sim = testSim();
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
});
