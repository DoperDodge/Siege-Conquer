// Fog pass reference math (§12.1, §21.7 step 6, §19.1 rule 8): exact palette LUT, dithered tile edges, shroud black.
import '@fallpoint/shared';
import { BAYER4, FOG_LUT, MASTER_COUNT, MASTER_PALETTE, NIGHT_LUT } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_SHROUD, FOG_VISIBLE } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { FOG_PX_CLEAR, FOG_PX_FOG, FOG_PX_SHROUD, buildLutRGBA, fogDecision, lutKey, packFogStates } from '../fog';

describe('palette LUT texture', () => {
  it('keys every master color uniquely by its top 4 bits per channel', () => {
    const keys = new Set(MASTER_PALETTE.map(lutKey));
    expect(keys.size).toBe(MASTER_COUNT);
  });

  it('maps each master color exactly to its FOG_LUT / NIGHT_LUT color', () => {
    const rgba = buildLutRGBA([FOG_LUT, NIGHT_LUT]);
    expect(rgba.length).toBe(64 * 128 * 4);
    for (let i = 0; i < MASTER_COUNT; i++) {
      const k = lutKey(MASTER_PALETTE[i]);
      for (const [row, lut] of [FOG_LUT, NIGHT_LUT].entries()) {
        const o = ((k >> 6) * 64 + row * 4096 + (k & 63)) * 4;
        const got = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
        expect(got).toBe(MASTER_PALETTE[lut[i]]);
        expect(rgba[o + 3]).toBe(255);
      }
    }
  });

  it('only ever outputs master palette colors', () => {
    const rgba = buildLutRGBA([FOG_LUT]);
    const pal = new Set(MASTER_PALETTE);
    for (let o = 0; o < rgba.length; o += 4) expect(pal.has((rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2])).toBe(true);
  });
});

describe('fogDecision', () => {
  const W = 8;
  const H = 8;
  const fog = new Uint8Array(W * H).fill(FOG_VISIBLE);
  // Columns 0..2 visible, 3..4 explored (fog), 5..7 shroud.
  for (let y = 0; y < H; y++)
    for (let x = 3; x < W; x++) fog[y * W + x] = x < 5 ? FOG_EXPLORED : FOG_SHROUD;

  it('leaves the inside of visible tiles untouched and blacks out shroud', () => {
    // Away from the map border (outside the map counts as shroud, so the border is dithered too).
    for (let wy = 8; wy < H * 16 - 8; wy++) {
      for (let wx = 8; wx < 40; wx++) expect(fogDecision(fog, W, H, wx, wy)).toBe(FOG_PX_CLEAR);
      for (let wx = 5 * 16 + 4; wx < W * 16; wx++) expect(fogDecision(fog, W, H, wx, wy)).toBe(FOG_PX_SHROUD);
    }
  });

  it('darkens explored tiles and dithers each transition within 4 px of the tile edge', () => {
    for (let wy = 8; wy < 64; wy++) {
      for (let wx = 3 * 16 + 4; wx < 5 * 16 - 4; wx++) expect(fogDecision(fog, W, H, wx, wy)).toBe(FOG_PX_FOG);
    }
    // Across the visible → fog edge (x = 48) both outcomes appear, in a Bayer pattern.
    const seen = new Set<number>();
    for (let wy = 20; wy < 24; wy++) for (let wx = 44; wx < 52; wx++) seen.add(fogDecision(fog, W, H, wx, wy));
    expect(seen).toEqual(new Set([FOG_PX_CLEAR, FOG_PX_FOG]));
  });

  it('treats everything outside the map as shroud', () => {
    const all = new Uint8Array(4).fill(FOG_VISIBLE);
    expect(fogDecision(all, 2, 2, -5, 5)).toBe(FOG_PX_SHROUD);
    expect(fogDecision(all, 2, 2, 40, 5)).toBe(FOG_PX_SHROUD);
    expect(fogDecision(all, 2, 2, 16, 16)).toBe(FOG_PX_CLEAR);
  });

  it('follows the 4×4 Bayer threshold of world coordinates (pattern glued to the ground)', () => {
    // A pixel exactly at the 50% point of an edge is dithered by the Bayer matrix alone.
    let on = 0;
    for (let i = 0; i < 16; i++) if (BAYER4[i] < 8) on++;
    expect(on).toBe(8);
    const a = fogDecision(fog, W, H, 47, 20);
    expect(fogDecision(fog, W, H, 47, 20 + 64)).toBe(a);
  });
});

describe('packFogStates', () => {
  it('packs visible into R and explored into G', () => {
    const out = new Uint32Array(3);
    packFogStates([FOG_SHROUD, FOG_EXPLORED, FOG_VISIBLE], out);
    const b = new Uint8Array(out.buffer);
    expect([b[0], b[1]]).toEqual([0, 0]);
    expect([b[4], b[5]]).toEqual([0, 255]);
    expect([b[8], b[9]]).toEqual([255, 255]);
    expect([b[3], b[7], b[11]]).toEqual([255, 255, 255]);
  });
});
