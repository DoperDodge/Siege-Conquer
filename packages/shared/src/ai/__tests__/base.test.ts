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
import { removeStructure } from '../../sim/world';
import { benchCommander, commander, core, PLAIN, player, rich, run, testSim } from '../../sim/__tests__/helpers';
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

describe('generators', () => {
  /** A bot that puts up what the test asks for, and nothing else: finished at once, with the nodes it brings along. */
  const builder = (opts: Parameters<typeof botSim>[2] = {}) => {
    const { sim, bot, detach } = botSim('normal', 0, { ...opts, setup: (v) => rich(v, 0) });
    detach();
    benchCommander(sim.world, 0);
    run(sim, 1);
    const w = sim.world;
    const b = peek(bot);
    const put = (def: string): Structure | null => {
      const old = new Set(w.structures.keys());
      for (let k = 0; k < 4; k++) {
        b.sentPlans = [];
        b.tokens = b.tokenCap;
        if (!b.place(w, player(sim), def, 'core')) return null;
        run(sim, 1);
        for (const s of [...w.structures.values()]) {
          if (s.owner !== 0 || s.state !== 'plan') continue;
          removeStructure(w, s);
          placeBuilt(w, s.def, 0, s.tx, s.ty, s.rot);
        }
        run(sim, 1); // what it is needed for can go up from the next tick on
        const s = [...w.structures.values()].find((v) => v.def === def && !old.has(v.id));
        if (s) return s;
      }
      return null;
    };
    return { w, put };
  };

  it('of a kind stand together in blocks, with a lane around each block', () => {
    const { w, put } = builder();
    for (let i = 0; i < 24; i++) expect(put(i % 8 === 7 ? 'combustion_generator' : 'wind_turbine'), `${i}`).not.toBeNull();
    for (const def of ['barracks', 'barracks', 'copper_wall', 'copper_wall']) put(def); // other things don't join up
    const all = [...w.structures.values()].filter((s) => s.owner === 0);
    const m = AI.marginTiles;
    const near = (a: Structure, b: Structure) => a.tx < b.tx + b.w + m && b.tx < a.tx + a.w + m && a.ty < b.ty + b.h + m && b.ty < a.ty + a.h + m;
    /** Everything that stands closer to each other than a lane. */
    const blocks: Structure[][] = [];
    const seen = new Set<Structure>();
    for (const s of all) {
      if (seen.has(s)) continue;
      const block = [s];
      seen.add(s);
      for (const a of block) {
        for (const b of all) {
          if (seen.has(b) || !near(a, b)) continue;
          seen.add(b);
          block.push(b);
        }
      }
      blocks.push(block);
    }
    const [long, deep] = AI.generatorBlock;
    for (const block of blocks.filter((b) => b.length > 1)) {
      const [{ def, tx, ty, w: bw, h: bh }] = block;
      const list = block.map((s) => `${s.def} ${s.tx},${s.ty}`).join(' ');
      expect(block.every((s) => s.def === def && !!structureDef(def).powerGen), list).toBe(true);
      expect(block.every((s) => (s.tx - tx) % bw === 0 && (s.ty - ty) % bh === 0), list).toBe(true);
      const size = [(Math.max(...block.map((s) => s.tx)) - Math.min(...block.map((s) => s.tx))) / bw + 1, (Math.max(...block.map((s) => s.ty)) - Math.min(...block.map((s) => s.ty))) / bh + 1];
      expect(Math.max(...size), list).toBeLessThanOrEqual(long);
      expect(Math.min(...size), list).toBeLessThanOrEqual(deep);
    }
    const of = (def: string) => blocks.filter((b) => b[0].def === def).map((b) => b.length);
    expect(Math.max(...of('wind_turbine'))).toBe(long * deep);
    expect(of('wind_turbine').length).toBeLessThanOrEqual(3); // all 21 of them
    expect(of('combustion_generator').length).toBeLessThanOrEqual(2);
  });

  it('join a block only where they were asked for', () => {
    const { w, put } = builder();
    const first = put('wind_turbine')!;
    const at = (ax: number) => {
      const r = findSpot(w, 0, 'solar_panel', { ax, ay: first.ty, maxR: 5 });
      return Math.abs((r.spot ?? r.want)!.tx - ax); // (with or without power there)
    };
    const panel = placeBuilt(w, 'solar_panel', 0, first.tx + 4, first.ty);
    expect(at(panel.tx)).toBe(1); // right beside it
    expect(at(panel.tx - 20)).toBeLessThanOrEqual(5);
  });

  it('a lot of them still leave room for the rest of a base on a small map', () => {
    for (const seed of [1, 2, 3, 4]) {
      const { put } = builder({ mapId: 'scrapyard_bowl', flat: false, seed, factions: ['voltwrights', PLAIN] }); // ore and cliffs are in the way, too
      for (const def of ['refinery', 'barracks', 'war_factory', 'comms_array', 'exchange', 'guardian_bay', 'refinery']) expect(put(def), def).not.toBeNull();
      for (let i = 0; i < 28; i++) expect(put('wind_turbine'), `seed ${seed}: turbine ${i}`).not.toBeNull();
      for (const def of ['tech_lab', 'war_factory', 'repair_depot', 'barracks']) expect(put(def), `seed ${seed}: ${def}`).not.toBeNull();
    }
  });
});
