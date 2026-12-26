// The aim reticle's pure pieces (render/aim.ts): colours by validity / refusal flash, each power's accent, and the
// dithered blast disc (indexed pixels on the master palette, §19.1: ordered dithering instead of alpha).
import '@fallpoint/shared';
import { P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { aimAccent, ditherDiscImage, reticleColors } from '../aim';

const lit = (px: Uint8Array) => px.reduce((n, c) => n + (c !== TRANSPARENT ? 1 : 0), 0);

describe('aim reticle', () => {
  it('is white with the power’s accent when valid, red when not, white on red while a refusal flashes', () => {
    expect(reticleColors(true, false, P.orange)).toEqual([P.white, P.orange]);
    expect(reticleColors(false, false, P.orange)).toEqual([P.brightRed, P.red]);
    expect(reticleColors(true, true, P.orange)).toEqual([P.white, P.brightRed]);
    expect(reticleColors(false, true, P.orange)).toEqual([P.white, P.brightRed]);
  });

  it('gives each power its own accent', () => {
    const accents = [
      aimAccent({ kind: 'sweep', relic: '' }),
      aimAccent({ kind: 'relaunch', relic: '' }),
      aimAccent({ kind: 'relic', relic: 'orbital_strike' }),
      aimAccent({ kind: 'relic', relic: 'cloak_field' }),
      aimAccent({ kind: 'relic', relic: 'gold_seeder' }),
    ];
    expect(new Set(accents).size).toBe(accents.length);
    // Emergency Thrusters land a Core like a Relaunch.
    expect(aimAccent({ kind: 'relic', relic: 'emergency_thrusters' })).toBe(aimAccent({ kind: 'relaunch', relic: '' }));
  });

  it('dithers a disc of radius r: one colour, nothing outside the circle, denser with the level', () => {
    for (const r of [3, 8, 16]) {
      const full = ditherDiscImage(r, P.orange, 16);
      const half = ditherDiscImage(r, P.orange, 8);
      const none = ditherDiscImage(r, P.orange, 0);
      expect([full.w, full.h]).toEqual([2 * r + 1, 2 * r + 1]);
      expect(full.px[r * full.w + r]).toBe(P.orange);
      expect(full.px[0]).toBe(TRANSPARENT); // a corner lies outside the disc
      expect(new Set(Array.from(full.px).filter((c) => c !== TRANSPARENT))).toEqual(new Set([P.orange]));
      expect(lit(none.px)).toBe(0);
      const nf = lit(full.px);
      expect(nf).toBeGreaterThan(Math.PI * r * r * 0.9);
      expect(lit(half.px)).toBeGreaterThan(nf * 0.4);
      expect(lit(half.px)).toBeLessThan(nf * 0.6);
      for (let i = 0; i < half.px.length; i++) if (half.px[i] !== TRANSPARENT) expect(full.px[i]).toBe(P.orange);
    }
  });
});
