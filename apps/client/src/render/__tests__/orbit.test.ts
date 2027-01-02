// Orbital View bake (§4.1): the blue checker on landable ground, red hatch and darkening elsewhere, fuzzy ore,
// cliff shadows and the integer pattern pixel.
import '@fallpoint/shared';
import { CORE_SIZE } from '@fallpoint/shared';
import { MASTER_COUNT, MASTER_PALETTE, P, SHADOW_LUT, luma } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { bakeOrbitIndices, okLut, type OrbitSource } from '../orbit';
import { tacticalTileColor } from '../tactical';

const BLUES: readonly number[] = [P.navy, P.indigo, P.blue, P.sky, P.skyLight];

function source(W: number, H: number) {
  const n = W * H;
  return { mapW: W, mapH: H, terrain: new Uint8Array(n), elevation: new Uint8Array(n), ore: new Uint8Array(n), oreAmount: new Uint8Array(n) };
}

function bake(src: OrbitSource, mask: Uint8Array | null, k: number, u: number): Uint8Array {
  const out = new Uint8Array(src.mapW * k * src.mapH * k);
  bakeOrbitIndices(src, mask, k, u, out);
  return out;
}

describe('valid-landing colors (§4.1 "subtle blue checker")', () => {
  it('maps every master color to the blue nearest in brightness, never to itself', () => {
    const lut = okLut();
    for (let i = 0; i < MASTER_COUNT; i++) {
      expect(BLUES).toContain(lut[i]);
      expect(lut[i]).not.toBe(i);
      if (BLUES.includes(i)) continue;
      const l = luma(MASTER_PALETTE[i]);
      for (const b of BLUES) expect(Math.abs(luma(MASTER_PALETTE[lut[i]]) - l)).toBeLessThanOrEqual(Math.abs(luma(MASTER_PALETTE[b]) - l) + 1e-9);
    }
    expect(okLut()).toBe(lut); // built once
  });
});

describe('Orbital View bake (§4.1)', () => {
  const W = 12;
  const H = 12;
  const base = tacticalTileColor(0, 0, 0);

  it('checkers a valid centre tile sparsely in blue and hatches / darkens the rest', () => {
    const src = source(W, H);
    const mask = new Uint8Array(W * H);
    const half = CORE_SIZE / 2;
    mask[(5 - half) * W + (5 - half)] = 1; // the Core centred on tile (5, 5) may land
    const k = 4;
    const out = bake(src, mask, k, 1);
    const TW = W * k;
    let blue = 0;
    for (let gy = 0; gy < H * k; gy++) {
      for (let gx = 0; gx < TW; gx++) {
        const c = out[gy * TW + gx];
        const tx = Math.floor(gx / k);
        const ty = Math.floor(gy / k);
        if (tx === 5 && ty === 5) {
          const dot = (gy & 1) === 0 && ((gx + (gy >> 1)) & 1) === 0;
          expect(c).toBe(dot ? okLut()[base] : base);
          if (dot) blue++;
        } else {
          expect(c).toBe((gx + gy) % 4 === 0 ? P.red : SHADOW_LUT[base]);
        }
      }
    }
    expect(blue).toBe((k * k) / 4); // one pixel in four
  });

  it('with no mask (unknown map) everything reads as no-landing', () => {
    const out = bake(source(W, H), null, 3, 1);
    for (let i = 0; i < out.length; i++) expect([P.red, SHADOW_LUT[base]]).toContain(out[i]);
  });

  it('draws the patterns in pattern pixels of u screen px', () => {
    const mask = new Uint8Array(W * H).fill(1);
    const k = 8;
    const out = bake(source(W, H), mask, k, 2);
    const TW = W * k;
    for (let gy = 0; gy < H * k; gy += 2) {
      for (let gx = 0; gx < TW; gx += 2) {
        const c = out[gy * TW + gx];
        expect(out[gy * TW + gx + 1]).toBe(c);
        expect(out[(gy + 1) * TW + gx]).toBe(c);
        expect(out[(gy + 1) * TW + gx + 1]).toBe(c);
      }
    }
  });

  it('shows ore as a fuzzy patch near the ore and nowhere else', () => {
    const src = source(W, H);
    for (let y = 7; y <= 9; y++) {
      for (let x = 7; x <= 9; x++) {
        src.ore[y * W + x] = 1;
        src.oreAmount[y * W + x] = 200;
      }
    }
    const k = 6;
    const out = bake(src, new Uint8Array(W * H).fill(1), k, 1);
    const TW = W * k;
    const oreC = tacticalTileColor(0, 1, 1);
    expect(oreC).not.toBe(base);
    const lut = okLut();
    const isOre = (c: number) => c === oreC || c === lut[oreC];
    let inside = 0;
    for (let gy = 0; gy < H * k; gy++) {
      for (let gx = 0; gx < TW; gx++) {
        const tx = Math.floor(gx / k);
        const ty = Math.floor(gy / k);
        if (!isOre(out[gy * TW + gx])) continue;
        expect(Math.abs(tx - 8)).toBeLessThanOrEqual(3);
        expect(Math.abs(ty - 8)).toBeLessThanOrEqual(3);
        if (tx === 8 && ty === 8) inside++;
      }
    }
    expect(inside).toBeGreaterThan(0);
  });

  it('shades the bottom rows of a tile above a drop in elevation', () => {
    const src = source(W, H);
    src.elevation[6 * W + 6] = 1;
    const k = 8;
    const out = bake(src, new Uint8Array(W * H).fill(1), k, 1);
    const TW = W * k;
    const lut = okLut();
    for (let y = 0; y < k; y++) {
      for (let x = 0; x < k; x++) {
        const gx = 6 * k + x;
        const gy = 6 * k + y;
        const want = y >= k - k / 4 ? SHADOW_LUT[base] : base;
        const dot = (gy & 1) === 0 && ((gx + (gy >> 1)) & 1) === 0;
        expect(out[gy * TW + gx]).toBe(dot ? lut[want] : want);
      }
    }
  });
});
