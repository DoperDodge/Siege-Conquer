// Whose ground is whose on the maps (§13.1, D-CLIENT-71): the tint, and the hatching of what is cut off.
import { ORE_COLOR, TERRAIN } from '@fallpoint/shared';
import { FOG_LUT, MASTER_PALETTE, NIGHT_LUT, P, PLAYER_RAMPS, colorDistance } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { claimed, tinted, type Claims } from '../territory';

const GROUNDS = [...new Set([...TERRAIN.map((t) => t.color), ...ORE_COLOR])].filter((c) => c);
const gap = (a: number, b: number) => colorDistance(MASTER_PALETTE[a], MASTER_PALETTE[b]);

describe('the tint of somebody\'s ground', () => {
  it('goes at least half of the way: green ground of an orange map is green', () => {
    const [, , GREEN] = PLAYER_RAMPS;
    for (const g of [TERRAIN[1].color, FOG_LUT[TERRAIN[1].color]]) {
      const [r, gr, b] = [16, 8, 0].map((s) => (MASTER_PALETTE[tinted(g, GREEN, true)] >> s) & 255);
      expect(gr, `${g}`).toBeGreaterThan(Math.max(r, b));
    }
  });

  it('can be seen on any ground in anybody\'s colour, and goes towards the dark shades of it', () => {
    for (const ramp of PLAYER_RAMPS) {
      for (const [seen, lut] of [[true, null], [true, NIGHT_LUT], [false, FOG_LUT]] as const) {
        for (const g of GROUNDS.map((c) => (lut ? lut[c] : c))) {
          const c = tinted(g, ramp, seen);
          const goal = ramp.indices[seen ? 1 : 0];
          expect(c, `${ramp.name} on ${g}`).not.toBe(g);
          if (g !== goal) expect(gap(c, goal), `${ramp.name} on ${g}`).toBeLessThan(gap(g, goal));
        }
      }
    }
  });

  it('lets the ground through: you can still tell most kinds of it apart', () => {
    for (const ramp of PLAYER_RAMPS) expect(new Set(GROUNDS.map((g) => tinted(g, ramp, true))).size, ramp.name).toBeGreaterThan(6);
  });

  it('keeps clear of black (where nobody has been) and of the shades units, buildings and the outline are drawn in', () => {
    for (const ramp of PLAYER_RAMPS) for (let g = 1; g < 64; g++) for (const seen of [true, false]) expect([P.ink, ramp.indices[2], ramp.indices[3]], `${ramp.name} on ${g}`).not.toContain(tinted(g, ramp, seen));
  });
});

describe('a tile on the map', () => {
  const [RED, BLUE] = PLAYER_RAMPS;
  // 4 tiles: nobody's, yours, player 1's, and player 1's that you have been cut off from.
  const land: Claims = { holder: new Uint8Array([0, 1, 2, 2]), severed: new Uint8Array([0, 0, 0, 1]), me: 0, ramp: (pid) => PLAYER_RAMPS[pid] };
  const G = TERRAIN[0].color;

  it('wears the colour of whoever holds it', () => {
    expect([0, 1, 2].map((i) => claimed(G, i, 1, 0, true, land))).toEqual([G, tinted(G, RED, true), tinted(G, BLUE, true)]);
    expect(claimed(FOG_LUT[G], 1, 1, 0, false, land)).toBe(tinted(FOG_LUT[G], RED, false));
  });

  it('is hatched in your colour where you are cut off, on whatever is below', () => {
    const line = Array.from({ length: 8 }, (_, x) => claimed(G, 3, x, 0, true, land));
    expect(line.filter((c) => c === RED.indices[2])).toHaveLength(2);
    expect(line.filter((c) => c === tinted(G, BLUE, true))).toHaveLength(6);
    // Diagonal stripes: one further down is one further left.
    for (let x = 1; x < 8; x++) expect(claimed(G, 3, x - 1, 1, true, land)).toBe(line[x]);
    // Darker where you only remember the ground.
    const dim = Array.from({ length: 8 }, (_, x) => claimed(G, 3, x, 0, false, land));
    expect(dim.filter((c) => c === RED.indices[1])).toHaveLength(2);
    expect(dim).not.toContain(RED.indices[2]);
  });
});
