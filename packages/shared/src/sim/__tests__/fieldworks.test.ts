// Field works (§9.1): what abilities put up in the field, finished and paid for at once, wherever something may stand.
import { describe, expect, it } from 'vitest';
import { T } from '../../data/terrain';
import { TICK_RATE } from '../../math/fixed';
import { cosInt, sinInt } from '../../math/trig';
import { inBuildArea } from '../buildarea';
import { layWorks } from '../fieldworks';
import { rowAcross } from '../placerules';
import { addRebuildGhost, placeBuilt } from '../systems/construction';
import type { World } from '../types';
import { addStructure } from '../world';
import { core, player, rich, run } from './helpers';
import { FX, FY, TILE, at, dummy, openField, said, unit, until } from './plunder_helpers';

describe('a row across the way', () => {
  /** The tiles of a row in the middle of the field for somebody who looks at it along (dx, dy). */
  const row = (dx: number, dy: number, n: number) => {
    const [x, y] = [(FX + 0.5) * TILE, (FY + 0.5) * TILE];
    return rowAcross(x - dx * TILE, y - dy * TILE, x, y, n).map(([tx, ty]) => [tx - FX, ty - FY]);
  };

  it.each<[string, number, number, number[][]]>([
    ['east', 5, 0, [[0, 0], [0, -1], [0, 1]]],
    ['south', 0, 5, [[0, 0], [-1, 0], [1, 0]]],
    ['west', -5, 0, [[0, 0], [0, -1], [0, 1]]],
    ['north-east', 5, -5, [[0, 0], [-1, -1], [1, 1]]],
    ['south-east', 5, 5, [[0, 0], [-1, 1], [1, -1]]],
    ['a little north of east', 5, -2, [[0, 0], [0, -1], [0, 1]]],
    ['a little more', 5, -3, [[0, 0], [-1, -1], [1, 1]]],
    ['right where it is', 0, 0, [[0, 0], [-1, 0], [1, 0]]],
  ])('looking %s', (_way, dx, dy, tiles) => {
    expect(row(dx, dy, 3)).toEqual(tiles);
  });

  it('has no gaps whichever way it runs, begins in the middle and keeps to the line', () => {
    for (const n of [1, 3, 5, 6]) {
      for (let a = 0; a < 1024; a += 8) {
        const tiles = row(cosInt(a) / 1024, sinInt(a) / 1024, n);
        expect(tiles[0]).toEqual([0, 0]);
        // From one end to the other each is right next to the one before.
        const along = ([tx, ty]: number[]) => ty * cosInt(a) - tx * sinInt(a);
        const line = [...tiles].sort((p, q) => along(p) - along(q));
        const steps = line.slice(1).map(([tx, ty], i) => Math.max(Math.abs(tx - line[i][0]), Math.abs(ty - line[i][1])));
        expect(steps, `${n} ${a}`).toEqual(Array(n - 1).fill(1));
        for (const [tx, ty] of tiles) expect(Math.abs(tx * cosInt(a) + ty * sinInt(a)) / 4096, `${n} ${a}`).toBeLessThan(0.51);
      }
    }
  });
});

describe('laying field works', () => {
  const setup = () => {
    const { sim, w } = openField();
    rich(w);
    return { sim, w, p: player(sim) };
  };
  /** So many tiles from the middle of the field to the south. */
  const tiles = (n: number) => Array.from({ length: n }, (_, i): [number, number] => [FX, FY + i]);
  const laid = (w: World) => [...w.structures.values()].filter((s) => s.owner === 0 && s.def === 'copper_wall' && s.state === 'active').map((s) => s.ty - FY);
  /** What the players are told in this tick. */
  const told = (w: World) => w.events.flatMap((e) => (e.t === 'alert' && e.to === 0 ? [e.kind] : []));

  it('puts them up finished, far from the Build Area, at the price they cost', () => {
    const { w, p } = setup();
    const { copper } = p.materials;
    expect(inBuildArea(w, 0, FX, FY)).toBe(false);
    expect(layWorks(w, 0, 'copper_wall', tiles(3))).toBe(true);
    const walls = [...w.structures.values()].filter((s) => s.def === 'copper_wall');
    expect(walls.map((s) => [s.owner, s.tx, s.ty, s.state, s.hp])).toEqual(tiles(3).map(([x, y]) => [0, x, y, 'active', 350]));
    expect(copper - p.materials.copper).toBe(18_000);
    // Sold, they bring what any other wall does.
    expect(walls[0].spentMat).toEqual({ copper: 6000 });
    expect(w.events.flatMap((e) => (e.t === 'fx' ? [e] : []))).toEqual(walls.map((s) => ({ t: 'fx', id: 'field_work', x: s.x, y: s.y, owner: 0, r: 1 })));
  });

  it('leaves out what is taken, and asks nothing for it', () => {
    const { w, p } = setup();
    placeBuilt(w, 'copper_wall', 1, FX, FY);
    addStructure(w, 'spark', 0, FX, FY + 1, 0, 'plan');
    dummy(w, 'rifleman', 0.5, 2.5);
    dummy(w, 'bastion_colossus', 0.5, 3.5, 0).deployed = true;
    w.map.terrain[(FY + 4) * w.map.width + FX] = T.Cliff;
    // Whoever flies is in nobody's way, nor is whoever is on board.
    dummy(w, 'gunship', 0.5, 5.5);
    const [lifter, man] = [dummy(w, 'skylifter', 0.5, 6.5), dummy(w, 'rifleman', 0.5, 6.5)];
    lifter.passengers.push(man.id);
    man.inside = lifter.id;
    const { copper } = p.materials;
    expect(layWorks(w, 0, 'copper_wall', tiles(7))).toBe(true);
    expect(laid(w)).toEqual([5, 6]);
    expect(copper - p.materials.copper).toBe(12_000);
    expect(told(w)).toEqual([]);
  });

  it('makes room among its own: they are right beside it then, on the side they were closer to', () => {
    const { w } = setup();
    const row = tiles(5).map(([x, y]): [number, number] => [x, y - 2]);
    const [left, right] = [unit(w, 'rifleman', 0, 0.3, 0.5), unit(w, 'battle_tank', 0, 0.8, 1.4)];
    const beside = unit(w, 'rifleman', 0, 0.4, 0.9); // the next piece goes up closer to it than the edge of the row is
    layWorks(w, 0, 'copper_wall', [2, 1, 3, 0, 4].map((i) => row[i]));
    expect(laid(w).sort((a, b) => a - b)).toEqual([-2, -1, 0, 1, 2]);
    expect([left, right, beside].map(at)).toEqual([[-0.5, 0.5], [1.5, 1.5], [-0.5, 0.5]]);
  });

  it.each(['move', 'attack-move', 'patrol'])('whoever makes room carries on with what it was told to do: %s', (order) => {
    const { sim, w } = setup();
    const u = unit(w, 'rifleman', 0, -2);
    const there = { units: [u.id], x: (FX + 9) * TILE, y: FY * TILE };
    sim.command(0, order === 'patrol' ? { t: 'patrol', ...there } : { t: 'move', ...there, attackMove: order === 'attack-move' });
    while (at(u)[0] < 0.3) sim.step();
    layWorks(w, 0, 'copper_wall', [-1, -2, 0, -3, 1].map((y) => [FX, FY + y]));
    expect(at(u)[0]).toBe(-0.5);
    // 9.5 tiles at 1.4 tiles/s, and around the end of the wall.
    expect(until(sim, () => at(u)[0] > 8.5, 10 * TICK_RATE)).toBeGreaterThan(0);
  });

  it('lays as many as can be paid for, from the middle of the row outwards', () => {
    const { sim, w, p } = setup();
    p.materials.copper = 13_000;
    expect(layWorks(w, 0, 'copper_wall', tiles(3))).toBe(true);
    expect([laid(w), p.materials.copper]).toEqual([[0, 1], 1000]);
    expect(said(w.events, 'Insufficient materials.')).toBe(true);
    // Not a single one more.
    run(sim, 3 * TICK_RATE);
    expect(layWorks(w, 0, 'copper_wall', tiles(3))).toBe(false);
    expect([laid(w), p.materials.copper]).toEqual([[0, 1], 1000]);
    expect(said(w.events, 'Insufficient materials.')).toBe(true);
  });

  it('makes room even if the money runs out after that', () => {
    const { w, p } = setup();
    p.materials.copper = 7000;
    const u = unit(w, 'rifleman', 0, 0.3, 0.5);
    layWorks(w, 0, 'copper_wall', tiles(3));
    expect([laid(w), at(u)]).toEqual([[0], [-0.5, 0.5]]);
  });

  it('only says that the money is lacking, whatever else is in the way', () => {
    const { w, p } = setup();
    placeBuilt(w, 'copper_wall', 1, FX, FY);
    p.materials.copper = 0;
    expect(layWorks(w, 0, 'copper_wall', tiles(3))).toBe(false);
    expect([said(w.events, 'Insufficient materials.'), told(w)]).toEqual([true, []]);
  });

  it('says why when there is no room at all: what is wrong with the first of them, where you pointed', () => {
    const { sim, w } = setup();
    placeBuilt(w, 'copper_wall', 1, FX, FY);
    expect(layWorks(w, 0, 'copper_wall', tiles(1))).toBe(false);
    expect(told(w)).toEqual(['placement:Blocked by a structure']);
    sim.step();
    dummy(w, 'rifleman', 0.5, 1.5);
    expect(layWorks(w, 0, 'copper_wall', [[FX, FY + 1], [FX, FY]])).toBe(false);
    expect(told(w)).toEqual(['placement:Units in the way']);
  });

  it('keeps to the rules that hold everywhere: not at an enemy Core, not where nobody has been', () => {
    const { sim, w } = setup();
    const c = core(sim, 1);
    expect(layWorks(w, 0, 'copper_wall', [[c.tx - 8, c.ty]])).toBe(false);
    expect(told(w)).toEqual(['placement:Too close to an enemy Core']);
    sim.step();
    w.vision[0].explored.fill(0);
    expect(layWorks(w, 0, 'copper_wall', tiles(1))).toBe(false);
    expect(told(w)).toEqual(['placement:Unexplored']);
  });

  it('lays no more of them than a player may have', () => {
    const { w } = setup();
    for (let i = 0; i < 29; i++) placeBuilt(w, 'landmine', 0, FX + 10 + i, FY);
    expect(layWorks(w, 0, 'landmine', tiles(3))).toBe(true);
    expect([...w.structures.values()].filter((s) => s.def === 'landmine').length).toBe(30);
  });

  it('leaves mines that go off once they had the time to be buried', () => {
    const { sim, w } = setup();
    layWorks(w, 0, 'landmine', tiles(1));
    const foe = dummy(w, 'battle_tank', 1.1, 0.5);
    run(sim, TICK_RATE - 1);
    expect(foe.hp).toBe(foe.maxHp);
    run(sim, 2);
    expect(foe.hp).toBeLessThan(foe.maxHp);
  });

  it('leaves no Rebuild Ghosts where they could never be rebuilt', () => {
    const { sim, w, p } = setup();
    const near = core(sim);
    const spots: [string, number, number][] = [['copper_wall', FX, FY], ['copper_wall', near.tx - 5, near.ty], ['landmine', FX, FY + 5]];
    for (const [def, tx, ty] of spots) layWorks(w, 0, def, [[tx, ty]]);
    for (const s of [...w.structures.values()]) if (s.owner === 0 && s.def !== 'core') addRebuildGhost(w, s);
    expect(p.rebuildGhosts.map((g) => [g.def, g.tx, g.ty])).toEqual(spots.slice(1));
  });
});
