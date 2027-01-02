// RAISE RAMPART (§15.6): Bulwark's signature (Q): a row of Copper Walls, at once, wherever its commander is.
import { describe, expect, it } from 'vitest';
import type { FactionId } from '../../data/types';
import { TICK_RATE } from '../../math/fixed';
import { cosInt, sinInt } from '../../math/trig';
import { withinReach } from '../abilities';
import { placeBuilt } from '../systems/construction';
import type { SimEvent } from '../types';
import { PLAIN, rich, run } from './helpers';
import { FX, FY, TILE, dummy, moved, sortie, unit } from './plunder_helpers';

const BULWARK: FactionId = 'bulwark';

describe('what the ship throws at a spot', () => {
  it('comes down there or as far as it goes in that direction, never a hair further', () => {
    const from = { x: 70_000, y: 90_001 };
    for (let a = 0; a < 1024; a += 3) {
      const [dx, dy] = [cosInt(a), sinInt(a)];
      expect(withinReach(from, { range: 8 }, from.x + 7 * dx, from.y + 7 * dy)).toEqual({ x: from.x + 7 * dx, y: from.y + 7 * dy });
      const at = withinReach(from, { range: 8 }, from.x + 37 * dx, from.y + 37 * dy);
      const [x, y] = [at.x - from.x, at.y - from.y];
      expect(Math.hypot(x, y), `${a}`).toBeLessThanOrEqual(8 * TILE);
      expect(Math.hypot(x, y), `${a}`).toBeGreaterThan(8 * TILE - 3);
      expect(Math.hypot(x - 8 * dx, y - 8 * dy), `${a}`).toBeLessThan(16);
    }
  });

  it('comes down anywhere if nothing says how far it goes', () => {
    expect(withinReach({ x: 5, y: 5 }, {}, 900_000, 7)).toEqual({ x: 900_000, y: 7 });
  });
});

describe('Raise Rampart', () => {
  /** Bulwark's ship in the middle of the field, with copper on board. */
  const mason = () => {
    const { sim, w, ship } = sortie(true, { factions: [BULWARK, PLAIN] });
    rich(w);
    /** Q with the cursor so far from the ship. */
    const q = (dx: number, dy = 0): SimEvent[] => {
      sim.command(0, { t: 'cmdr_ability', slot: 'Q', x: Math.round((FX + dx) * TILE), y: Math.round((FY + dy) * TILE) });
      return sim.step();
    };
    const row = () => [...w.structures.values()].filter((s) => s.def === 'bastion_copper_wall').map((s) => [s.tx - FX, s.ty - FY]);
    return { sim, w, ship, q, row };
  };

  it('puts up 5 Copper Walls in a row across the way to the cursor, finished, at their price', () => {
    const { w, q, row } = mason();
    const had = w.players[0].materials.copper!;
    q(6.5);
    expect(row()).toEqual([[6, 0], [6, -1], [6, 1], [6, -2], [6, 2]]);
    for (const s of w.structures.values()) if (s.def === 'bastion_copper_wall') expect([s.state, s.hp]).toEqual(['active', s.maxHp]);
    expect(had - w.players[0].materials.copper!).toBe(22_500); // 6 each, a quarter off with Fortify
  });

  it('reaches 8 tiles; with the cursor further off it goes up as far as that, still across the way there', () => {
    const { q, row } = mason();
    q(30);
    expect(row()).toEqual([[8, 0], [8, -1], [8, 1], [8, -2], [8, 2]]);
    const slant = mason();
    slant.q(-21, 28); // 35 tiles off, so that a reach of 8 comes to (-4.8, 6.4)
    expect(slant.row()[0]).toEqual([-5, 6]);
  });

  it('goes up around enemies, while your own troops make room', () => {
    const { w, q, row } = mason();
    dummy(w, 'battle_tank', 6.5, -0.5);
    const own = unit(w, 'shieldwall', 0, 6.5, 1.5);
    q(6.5);
    expect(row()).toEqual([[6, 0], [6, 1], [6, -2], [6, 2]]);
    expect(moved(own, 6.5, 1.5)).toBe(true);
  });

  it('is on Q and nowhere else', () => {
    const { sim, ship, row } = mason();
    const at = { x: ship.x + 6 * TILE, y: ship.y };
    sim.command(0, { t: 'cmdr_ability', slot: 'E', ...at });
    sim.command(0, { t: 'cmdr_ability', slot: 'T', ...at });
    sim.step();
    expect(row()).toEqual([]);
  });

  it('is ready again after 20 s, and at once if there was nothing it could put up', () => {
    const { sim, w, q, row } = mason();
    placeBuilt(w, 'refinery', 1, FX + 5, FY - 3);
    placeBuilt(w, 'refinery', 1, FX + 5, FY);
    expect(q(6.5).filter((e) => e.t === 'alert')).toEqual([{ t: 'alert', to: 0, kind: 'placement:Blocked by a structure', x: 0, y: 0 }]);
    expect(row()).toEqual([]);
    q(-6.5);
    expect(row()).toHaveLength(5);
    run(sim, 20 * TICK_RATE - 2);
    q(0, 6.5);
    expect(row()).toHaveLength(5);
    q(0, 6.5);
    expect(row()).toHaveLength(10);
  });
});
