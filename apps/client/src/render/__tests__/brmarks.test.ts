// Battle-royale world markers (render/brmarks.ts): the beacon light column, smoke puffs and glyph chips are pure
// indexed images on the master palette (§19.1: ordered dithering instead of alpha).
import '@fallpoint/shared';
import { P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { MARKER_GLYPHS } from '../../game/br';
import { COLUMN_FADE, COLUMN_H, COLUMN_W, beaconColumnImage, chipImage, smokePuffImage } from '../brmarks';

const count = (px: Uint8Array, from = 0, to = px.length) => {
  let n = 0;
  for (let i = from; i < to; i++) if (px[i] !== TRANSPARENT) n++;
  return n;
};

describe('cache beacon column (§13.2)', () => {
  it('is solid below its fade, dithered out toward the top, in the variant’s three shades', () => {
    for (const variant of [0, 1, 2, 3]) {
      for (const frame of [0, 1]) {
        const img = beaconColumnImage(variant, frame);
        expect([img.w, img.h]).toEqual([COLUMN_W, COLUMN_H]);
        // Bottom row: core and sides always lit.
        const y = COLUMN_H - 1;
        for (const x of [1, 2, 3]) expect(img.px[y * COLUMN_W + x]).not.toBe(TRANSPARENT);
        // Top row: nothing (level 0).
        expect(count(img.px, 0, COLUMN_W)).toBe(0);
        // Denser toward the bottom through the fade.
        const band = (y0: number) => count(img.px, y0 * COLUMN_W, (y0 + 4) * COLUMN_W);
        expect(band(0)).toBeLessThanOrEqual(band(8));
        expect(band(8)).toBeLessThanOrEqual(band(16));
        expect(band(16)).toBeLessThanOrEqual(band(COLUMN_FADE));
        const shades = new Set(Array.from(img.px).filter((c) => c !== TRANSPARENT));
        expect(shades.size).toBe(3);
      }
    }
    expect(beaconColumnImage(0, 0).px[(COLUMN_H - 1) * COLUMN_W + 2]).toBe(P.white);
    // The two flicker frames differ.
    expect(Array.from(beaconColumnImage(0, 0).px)).not.toEqual(Array.from(beaconColumnImage(0, 1).px));
  });
});

describe('Battle Smoke puffs (§13.7)', () => {
  it('fill a disc; the thin variant keeps about half (Bayer), never adding pixels', () => {
    for (const r of [3, 5, 7]) {
      const full = smokePuffImage(r, false);
      const thin = smokePuffImage(r, true);
      expect([full.w, full.h]).toEqual([2 * r + 1, 2 * r + 1]);
      expect(full.px[r * full.w + r]).toBe(P.night); // dark core
      expect(full.px[0]).toBe(TRANSPARENT); // corners are outside the disc
      const nf = count(full.px);
      const nt = count(thin.px);
      expect(nt).toBeGreaterThan(nf * 0.35);
      expect(nt).toBeLessThan(nf * 0.65);
      for (let i = 0; i < thin.px.length; i++) if (thin.px[i] !== TRANSPARENT) expect(thin.px[i]).toBe(full.px[i]);
    }
  });
});

describe('glyph chips', () => {
  it('put the glyph in its colour on a 1-px ink chip', () => {
    const img = chipImage(MARKER_GLYPHS[4], P.yellow); // cross
    expect([img.w, img.h]).toEqual([7, 7]);
    for (let x = 0; x < 7; x++) {
      expect(img.px[x]).toBe(P.ink);
      expect(img.px[6 * 7 + x]).toBe(P.ink);
    }
    expect(img.px[3 * 7 + 3]).toBe(P.yellow); // centre of the cross
    expect(img.px[1 * 7 + 1]).toBe(P.ink); // its corners stay ink
  });
});
