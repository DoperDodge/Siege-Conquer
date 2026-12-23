// Openings that work wherever a bot lands (§5, §24): it flies around Grace Veils to look for gold, builds where the gold
// is, and doesn't mind visitors while nobody can shoot.
import { describe, expect, it } from 'vitest';
import '../../index';
import { AI } from '../../data/ai';
import { structureRole } from '../../data/registry';
import { Ore, T as Terrain } from '../../data/terrain';
import { SUB_PER_TILE as S, TICK_RATE as T } from '../../math/fixed';
import { onMainGrid } from '../../sim/grid';
import { commander, core, moveCore, run } from '../../sim/__tests__/helpers';
import { placeBuilt } from '../../sim/systems/construction';
import { coreRadius } from '../../sim/systems/matchflow';
import type { Structure, World } from '../../sim/types';
import { teamSeesUnit } from '../../sim/vision/query';
import { army, botSim, peek } from './helpers';

/** Paint gold on the map. */
function gold(w: World, tx: number, ty: number, tw = 4, th = 4): void {
  for (let y = ty; y < ty + th; y++) {
    for (let x = tx; x < tx + tw; x++) {
      const i = y * w.map.width + x;
      w.map.ore[i] = Ore.Gold;
      w.map.oreAmount[i] = 5_000_000;
    }
  }
  w.map.version++;
}

describe('looking for gold', () => {
  it('goes around the Grace Veils it meets (§5.1): nobody gets in there', () => {
    const { sim, bot } = botSim('normal', 0, {
      mapId: 'scrapyard_bowl',
      factions: ['bulwark', 'voltwrights', 'starfall'],
      setup: (w) => {
        // Enemy bases right and below, as near as two bases may be.
        moveCore(w, 0, 28, 28);
        moveCore(w, 1, 69, 28);
        moveCore(w, 2, 28, 69);
        gold(w, 58, 58);
        w.vision[0].explored.fill(0);
      },
    });
    const w = sim.world;
    const u = commander(sim, 0);
    let still = 0;
    let most = 0;
    let t = 0;
    for (; t < AI.cmdrScoutSec * T && !peek(bot).homeGoldKnown(); t++) {
      const { x, y } = u;
      sim.step();
      still = Math.hypot(u.x - x, u.y - y) > S / 50 ? 0 : still + 1;
      most = Math.max(most, still);
      for (const e of [1, 2]) expect(Math.hypot(u.x - core(sim, e).x, u.y - core(sim, e).y)).toBeGreaterThan((coreRadius(w) - 1) * S);
    }
    expect(peek(bot).homeGoldKnown()).toBeGreaterThan(0);
    expect(most / T).toBeLessThan(2);
    expect(t / T).toBeLessThan(90);
  });
});

/** Player 0's buildings of a role, the oldest first. */
const mine = (w: World, role: string): Structure[] => [...w.structures.values()].filter((s) => s.owner === 0 && structureRole(s.def) === role);

/** From the middle of a building to the nearest gold (tiles). */
function toGold(w: World, s: Structure): number {
  let best = Infinity;
  for (let i = 0; i < w.map.ore.length; i++) {
    if (w.map.ore[i] !== Ore.Gold) continue;
    best = Math.min(best, Math.hypot((i % w.map.width) + 0.5 - s.x / S, Math.floor(i / w.map.width) + 0.5 - s.y / S));
  }
  return best;
}

describe('Refineries', () => {
  it('stand beside the gold: a node brings the Grid there first', () => {
    const { sim } = botSim('normal', 0, { setup: (w) => gold(w, 81, 60) }); // 18 tiles from the Core
    const w = sim.world;
    run(sim, 90 * T);
    const all = mine(w, 'refinery');
    expect(all.length).toBeGreaterThan(0);
    for (const s of all) expect(toGold(w, s)).toBeLessThan(6);
    expect(all[0].state).toBe('active');
    expect(onMainGrid(w, all[0])).toBe(true);
  });

  it('wait for a Core Tower when the gold is out of the Build Area\'s reach (§24)', () => {
    const { sim, sent } = botSim('normal', 0, { setup: (w) => gold(w, 104, 60, 5, 5) }); // 42 tiles from the Core, 12 from the Build Area
    const w = sim.world;
    run(sim, 150 * T);
    const [tower] = mine(w, 'core_tower');
    expect(tower?.state).toBe('active');
    const all = mine(w, 'refinery');
    expect(all[0]?.state).toBe('active');
    for (const s of all) expect(toGold(w, s)).toBeLessThan(6);
    expect(onMainGrid(w, all[0])).toBe(true);
    const order = sent.flatMap((c) => (c.t === 'plan_add' ? c.plans : [])).map((pl) => structureRole(pl.def));
    expect(order.indexOf('core_tower')).toBeLessThan(order.indexOf('refinery'));
  });

  it('stand where there is power when no node can be brought to the gold', () => {
    const { sim } = botSim('normal', 0, {
      setup: (w) => {
        gold(w, 84, 60);
        // The gold lies on an island of its own: cliffs all around it, wider than a node reaches.
        for (let y = 40; y < 84; y++) for (let x = 71; x < 80; x++) w.map.terrain[y * w.map.width + x] = Terrain.Cliff;
        w.map.version++;
      },
    });
    const w = sim.world;
    run(sim, 90 * T);
    const all = mine(w, 'refinery');
    expect(all.length).toBeGreaterThan(0);
    expect(all[0].state).toBe('active');
    expect(onMainGrid(w, all[0])).toBe(true);
  });
});

describe('visitors', () => {
  it('worry nobody while no one can shoot (§5.1); an army at the edge of the veil does right before weapons free', () => {
    const { sim, bot } = botSim('normal', 0, { setup: (w) => gold(w, 76, 60), settings: { graceSec: 120 } });
    const w = sim.world;
    const b = peek(bot);
    const c = core(sim);
    run(sim, 20 * T);
    placeBuilt(w, 'sensor_tower', 0, c.tx + 28, c.ty + 1);
    const [tank] = army(sim, 1, 'battle_tank', 4, c.tx + 34, c.ty);
    run(sim, T);
    expect(teamSeesUnit(w, 0, tank, 'bulwark')).toBe(true);
    let alarms = 0;
    for (; w.tick < w.graceEndTick - 31 * T; sim.step()) if (b.threat || b.mode === 'defend') alarms++;
    expect(alarms).toBe(0);
    run(sim, 20 * T);
    expect(w.phase).toBe('grace');
    expect(b.threat).not.toBeNull();
    expect(b.mode).toBe('defend');
  });
});
