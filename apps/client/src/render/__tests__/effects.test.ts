// Effects logic (§21.7 step 5, §19.4): explosion choice, scorch fading by dithering, particles, weapon lookup.
import '@fallpoint/shared';
import { allUnitDefs } from '@fallpoint/shared';
import { MASTER_COUNT, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { Particles, SCORCH_MS, SCORCH_RADII, explosionForSplash, scorchImage, scorchLevel, tracerColors, weaponById } from '../effects';

describe('explosions and tracers', () => {
  it('picks the large sheet from 1.25 tiles of splash up', () => {
    expect(explosionForSplash(0)).toBe('fx/explosion_small');
    expect(explosionForSplash(4096)).toBe('fx/explosion_small');
    expect(explosionForSplash(1.25 * 4096)).toBe('fx/explosion_large');
  });

  it('colors tracers with master palette colors', () => {
    for (const t of ['bullet', 'energy', 'electric', 'fire', 'cryo', 'acid', 'flak', 'explosive', 'kinetic'] as const) {
      for (const c of tracerColors(t)) expect(c).toBeLessThan(MASTER_COUNT);
    }
  });

  it('finds unit weapons by id', () => {
    const w = allUnitDefs().find((d) => d.weapons.length)!.weapons[0];
    expect(weaponById(w.id)).toBe(w);
    expect(weaponById('death')).toBeUndefined();
  });
});

describe('scorch decals', () => {
  it('fade out by dither levels over 30 s', () => {
    expect(scorchLevel(0)).toBe(0);
    expect(scorchLevel(SCORCH_MS / 2 - 1)).toBe(0);
    expect(scorchLevel(SCORCH_MS / 2)).toBe(1);
    expect(scorchLevel(SCORCH_MS - 1)).toBe(3);
    expect(scorchLevel(SCORCH_MS)).toBe(-1);
    expect(scorchLevel(-5)).toBe(-1);
  });

  it('are on-palette discs that thin out with the dither level', () => {
    for (const r of SCORCH_RADII) {
      const full = scorchImage(r, 16);
      const thin = scorchImage(r, 4);
      const n = (px: Uint8Array) => px.filter((v) => v !== TRANSPARENT).length;
      expect(n(full.px)).toBeGreaterThan(0);
      expect(n(thin.px)).toBeLessThan(n(full.px));
      expect(n(scorchImage(r, 0).px)).toBe(0);
      expect(full.px.every((v) => v === TRANSPARENT || v < MASTER_COUNT)).toBe(true);
    }
  });
});

describe('Particles', () => {
  it('moves ballistically, expires and respects its cap', () => {
    const p = new Particles(4);
    p.spawn(0, 0, 10, 0, 1000, 9, 1, 0);
    p.spawn(0, 0, 0, 0, 100, 9, 2, 100);
    for (let i = 0; i < 10; i++) p.spawn(0, 0, 0, 0, 1000, 9, 1, 0);
    expect(p.n).toBe(4);
    p.step(500);
    expect(p.n).toBe(3);
    expect(p.x[0]).toBeCloseTo(5, 5);
    p.step(600);
    expect(p.n).toBe(0);
  });
});
