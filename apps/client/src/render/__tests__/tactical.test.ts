// Tactical View terrain baking and blips (§18.6, §12.1).
import '@fallpoint/shared';
import { ORE_COLOR, T, TERRAIN } from '@fallpoint/shared';
import { FOG_LUT, MASTER_PALETTE, NIGHT_LUT, P } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_SHROUD, FOG_VISIBLE } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { BLIP_ART, bakeTacticalTerrain, tacticalTexelIndex, tacticalTileColor } from '../tactical';

const rgbOf = (u: number) => ((u & 255) << 16) | (u & 0xff00) | ((u >>> 16) & 255);

describe('tactical terrain', () => {
  it('uses the terrain color, the ore color on ore tiles, and never the shroud index', () => {
    expect(tacticalTileColor(T.Grass, 0, 0)).toBe(TERRAIN[T.Grass].color);
    const ore = ORE_COLOR.findIndex((c, i) => i > 0 && c > 0);
    expect(tacticalTileColor(T.Grass, ore, 2)).toBe(ORE_COLOR[ore]);
    expect(tacticalTileColor(T.Grass, ore, 0)).toBe(TERRAIN[T.Grass].color);
    for (let t = 0; t < TERRAIN.length; t++) for (let o = 0; o < ORE_COLOR.length; o++) expect(tacticalTileColor(t, o, 3)).not.toBe(0);
  });

  it('bakes fog: shroud black, explored through FOG_LUT, visible as is (NIGHT_LUT at night)', () => {
    const src = { mapW: 3, mapH: 1, terrain: new Uint8Array([T.Grass, T.Grass, T.Grass]), ore: new Uint8Array(3), oreAmount: new Uint8Array(3) };
    const fog = new Uint8Array([FOG_SHROUD, FOG_EXPLORED, FOG_VISIBLE]);
    const c = TERRAIN[T.Grass].color;
    expect(tacticalTexelIndex(src, fog, false, 0)).toBe(0);
    expect(tacticalTexelIndex(src, fog, false, 1)).toBe(FOG_LUT[c]);
    expect(tacticalTexelIndex(src, fog, false, 2)).toBe(c);
    expect(tacticalTexelIndex(src, fog, true, 2)).toBe(NIGHT_LUT[c]);
    expect(tacticalTexelIndex(src, null, false, 0)).toBe(c);
    const out = new Uint32Array(3);
    bakeTacticalTerrain(src, fog, false, out);
    expect(out.map(rgbOf)).toEqual(new Uint32Array([MASTER_PALETTE[0], MASTER_PALETTE[FOG_LUT[c]], MASTER_PALETTE[c]]));
    expect(out.every((u) => u >>> 24 === 255)).toBe(true);
  });
});

describe('blips', () => {
  it('are rectangular string art with an outline and a fill', () => {
    for (const rows of Object.values(BLIP_ART)) {
      expect(rows.every((r) => r.length === rows[0].length)).toBe(true);
      const all = rows.join('');
      expect(all.includes('o') && all.includes('x')).toBe(true);
    }
    // Distinct silhouettes per class.
    const shapes = new Set(Object.values(BLIP_ART).map((r) => r.join('|')));
    expect(shapes.size).toBe(Object.keys(BLIP_ART).length);
    expect(P.ink).toBe(0);
  });
});
