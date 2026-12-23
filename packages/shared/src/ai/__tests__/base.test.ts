// Bot base layout (ai/base.ts): where a building goes, and how the Grid gets there.
import { describe, expect, it } from 'vitest';
import { AI } from '../../data/ai';
import { structureDef } from '../../data/registry';
import { T as Terrain } from '../../data/terrain';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { PLACE_NO_GRID, PLACE_OK, validatePlacement } from '../../sim/buildarea';
import { nodeTakes, onMainGrid } from '../../sim/grid';
import { nodeReaches, rectsTouch } from '../../sim/placerules';
import { placeBuilt } from '../../sim/systems/construction';
import type { Structure, World } from '../../sim/types';
import { commander, core, player, rich, run, testSim } from '../../sim/__tests__/helpers';
import { findSpot, nodeSpotToward } from '../base';
import { botSim, peek } from './helpers';

const T = TICK_RATE;

interface Rect {
  tx: number;
  ty: number;
  w: number;
  h: number;
}

/** Fills the ground around the Core with turbines until its nodes have no link left to give, `keep` stays free. */
function crowd(w: World, keep?: Rect, pid = 0): Structure[] {
  const c = [...w.structures.values()].find((s) => s.owner === pid && s.def === 'core')!;
  const nodes = [[8, 1], [-5, 1], [1, 8], [1, -5]].map(([dx, dy]) => placeBuilt(w, 'power_node', pid, c.tx + dx, c.ty + dy));
  for (let r = 6; r < 15 && nodes.some((n) => nodeTakes(w, n)); r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || !nodes.some((n) => nodeTakes(w, n))) continue;
        const at = { tx: c.tx + 1 + dx, ty: c.ty + 1 + dy };
        const v = validatePlacement(w, pid, 'wind_turbine', at.tx, at.ty, 0);
        if (!v.ok || v.tiles![0] !== PLACE_OK || crowded(w, at.tx, at.ty)) continue;
        if (keep && rectsTouch(keep.tx - 1, keep.ty - 1, keep.w + 2, keep.h + 2, at.tx, at.ty, 2, 2)) continue;
        placeBuilt(w, 'wind_turbine', pid, at.tx, at.ty);
      }
    }
  }
  expect(nodes.some((n) => nodeTakes(w, n))).toBe(false);
  return nodes;
}

/** Would a turbine here stand against another building? */
function crowded(w: World, tx: number, ty: number): boolean {
  for (let y = ty - 1; y <= ty + 2; y++) for (let x = tx - 1; x <= tx + 2; x++) if (w.occ[y * w.map.width + x]) return true;
  return false;
}

describe('building sites', () => {
  it('names the site it would take if it had power when every node in reach is out of links', () => {
    const sim = testSim();
    const w = sim.world;
    rich(w, 0);
    crowd(w);
    const c = core(sim);
    const r = findSpot(w, 0, 'barracks', { ax: c.tx + 2, ay: c.ty + 2, maxR: 20 });
    expect(r.spot).toBeNull();
    const want = (r as { want: { tx: number; ty: number; rot: number } }).want;
    expect(validatePlacement(w, 0, 'barracks', want.tx, want.ty, 0)).toMatchObject({ ok: true, tiles: [PLACE_NO_GRID, PLACE_NO_GRID, PLACE_NO_GRID, PLACE_NO_GRID, PLACE_NO_GRID, PLACE_NO_GRID] });
    // The next node goes where it brings power to that site, however near the full ones are.
    const [bw, bh] = structureDef('barracks').size;
    const n = nodeSpotToward(w, 0, 'power_node', { tx: want.tx, ty: want.ty, w: bw, h: bh }, 30)!;
    expect(nodeReaches(n.tx, n.ty, 1, 1, structureDef('power_node').node!.range, want.tx, want.ty, bw, bh)).toBe(true);
    const node = placeBuilt(w, 'power_node', 0, n.tx, n.ty);
    expect(onMainGrid(w, node)).toBe(true);
    const after = findSpot(w, 0, 'barracks', { ax: c.tx + 2, ay: c.ty + 2, maxR: 20 });
    expect(after.spot).not.toBeNull();
    expect(onMainGrid(w, placeBuilt(w, 'barracks', 0, after.spot!.tx, after.spot!.ty))).toBe(true);
  });

  it('a bot puts a node next to the last free ground of a crowded base, and the building with it', () => {
    const { sim, bot, detach } = botSim('hard', 0, { setup: (w) => rich(w, 0) });
    detach(); // it only does what the test tells it to
    run(sim, 1);
    const w = sim.world;
    const c = core(sim);
    // The only room left: a patch for a Barracks and a node, close to a node that has nothing left to give.
    const room = { tx: c.tx + 10, ty: c.ty + 2, w: 4, h: 3 };
    crowd(w, room);
    for (let y = c.ty - 30; y < c.ty + 34; y++) {
      for (let x = c.tx - 30; x < c.tx + 34; x++) {
        const i = y * w.map.width + x;
        const inRoom = x >= room.tx && x < room.tx + room.w && y >= room.ty && y < room.ty + room.h;
        if (!w.occ[i] && !inRoom) w.map.terrain[i] = Terrain.Cliff;
      }
    }
    const q = { ax: c.tx + 2, ay: c.ty + 2, maxR: 20 };
    const before = new Set(w.structures.keys());
    const fresh = () => [...w.structures.values()].filter((s) => s.owner === 0 && !before.has(s.id));
    const b = peek(bot);
    expect(b.placeAt(w, player(sim), 'barracks', q)).toBe(true);
    run(sim, 1);
    expect(fresh().map((s) => s.def)).toEqual(['power_node', 'barracks']);
    for (let k = 0; k < 90 && fresh().some((s) => s.state !== 'active'); k++) run(sim, T);
    expect(fresh().map((s) => onMainGrid(w, s))).toEqual([true, true]);
    expect(b.failures.size).toBe(0);
  });

  it('a bot builds a chain of nodes to a far site', () => {
    const { sim, bot, detach } = botSim('hard', 0, { setup: (w) => rich(w, 0) });
    detach();
    run(sim, 1);
    const w = sim.world;
    const c = core(sim);
    const b = peek(bot);
    const u = commander(sim); // the only builder here
    u.x = (c.tx + 20) * SUB_PER_TILE;
    u.y = (c.ty + 2) * SUB_PER_TILE;
    const mine = (def: string) => [...w.structures.values()].filter((s) => s.owner === 0 && s.def === def);
    for (let k = 0; k < 4 && !mine('barracks').length; k++) {
      b.sentPlans = [];
      expect(b.placeAt(w, player(sim), 'barracks', { ax: c.tx + 26, ay: c.ty + 2, maxR: 12, detour: 2 })).toBe(true);
      run(sim, 1);
      for (let s = 0; s < 60 && [...mine('power_node'), ...mine('barracks')].some((f) => f.state !== 'active'); s++) run(sim, T);
    }
    expect(mine('power_node').length).toBeLessThanOrEqual(3);
    const [site] = mine('barracks');
    expect(site.tx).toBeGreaterThan(c.tx + 20);
    expect(onMainGrid(w, site)).toBe(true);
  });

  it('sees past cliffs and unexplored ground, however much of it there is', () => {
    const sim = testSim();
    const w = sim.world;
    rich(w, 0);
    const c = core(sim);
    const node = placeBuilt(w, 'power_node', 0, c.tx + 9, c.ty + 1);
    // Everything in reach of the node is cliff or dark but one patch at the far end of it.
    const W = w.map.width;
    const free = { tx: node.tx + 3, ty: node.ty - 6 };
    let hidden = 0;
    for (let y = c.ty - 20; y < c.ty + 24; y++) {
      for (let x = c.tx - 20; x < c.tx + 24; x++) {
        const i = y * W + x;
        if (w.occ[i] || (x >= free.tx - 1 && x < free.tx + 3 && y >= free.ty - 1 && y < free.ty + 4)) continue;
        if ((x + y) % 2) w.map.terrain[i] = Terrain.Cliff;
        else w.vision[0].explored[i] = 0;
        hidden++;
      }
    }
    expect(hidden).toBeGreaterThan(AI.placeChecks * 10);
    const r = findSpot(w, 0, 'barracks', { ax: c.tx + 2, ay: c.ty + 2, maxR: 20 });
    expect(r.spot).not.toBeNull();
    expect(Math.abs(r.spot!.tx - free.tx) + Math.abs(r.spot!.ty - free.ty)).toBeLessThanOrEqual(2);
  });
});
