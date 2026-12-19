// Effects logic (§21.7 step 5, §19.4): explosion choice, scorch fading by dithering, particles, weapon lookup.
import '@fallpoint/shared';
import { allUnitDefs } from '@fallpoint/shared';
import { MASTER_COUNT, P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import {
  CORE_BLAST_SHAKE,
  CRATER_R,
  IMPACT_SHAKE,
  Particles,
  SCORCH_MS,
  SCORCH_RADII,
  SHOCK_MS,
  SHOCK_R0,
  SHOCK_THICK,
  SHOCK_WHITE_MS,
  explosionForSplash,
  scorchImage,
  scorchLevel,
  shockColor,
  shockRadius,
  tracerColors,
  waveRadius,
  weaponById,
} from '../effects';
import { shakeOffset } from '../index';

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

describe('pod impact (§4.4)', () => {
  it('grows a 2-px shockwave ring past the crater, white then orange, then removes it', () => {
    expect(SHOCK_THICK).toBe(2);
    expect(shockRadius(-1)).toBe(-1);
    expect(shockRadius(0)).toBe(SHOCK_R0);
    let last = SHOCK_R0;
    for (let t = 0; t < SHOCK_MS; t += 7) {
      const r = shockRadius(t);
      expect(Number.isInteger(r)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    expect(last).toBeGreaterThan(CRATER_R);
    expect(shockRadius(SHOCK_MS)).toBe(-1);
    expect(shockColor(0)).toBe(P.white);
    expect(shockColor(SHOCK_WHITE_MS - 1)).toBe(P.white);
    expect(shockColor(SHOCK_WHITE_MS)).toBe(P.orange);
  });

  it('stamps a 5×5-tile crater and shakes 3 px → 0 over 0.6 s', () => {
    expect(CRATER_R * 2).toBe(5 * 16);
    expect(IMPACT_SHAKE).toEqual({ amp: 3, ms: 600 });
    expect(CORE_BLAST_SHAKE.amp).toBeLessThan(IMPACT_SHAKE.amp);
  });

  it('screen shake: whole pixels within the fading amplitude, re-rolled every 33 ms, then still', () => {
    const sh = { t0: 1000, amp: 3, ms: 600 };
    const o = { x: 0, y: 0 };
    let moved = 0;
    for (let t = 1000; t < 1600; t += 5) {
      shakeOffset(sh, t, o);
      const a = 3 * (1 - (t - 1000) / 600);
      expect(Number.isInteger(o.x) && Number.isInteger(o.y)).toBe(true);
      expect(Math.abs(o.x)).toBeLessThanOrEqual(Math.ceil(a));
      expect(Math.abs(o.y)).toBeLessThanOrEqual(Math.ceil(a));
      if (o.x !== 0 || o.y !== 0) moved++;
    }
    expect(moved).toBeGreaterThan(20);
    // Within one 33-ms step the offset holds (no per-frame jitter).
    const a = { ...shakeOffset(sh, 1100, o) };
    expect(shakeOffset(sh, 1100 + 30, { x: 0, y: 0 })).toEqual(a);
    expect(shakeOffset(sh, 1600, o)).toEqual({ x: 0, y: 0 });
    expect(shakeOffset(sh, 999, o)).toEqual({ x: 0, y: 0 });
    expect(shakeOffset(null, 1100, o)).toEqual({ x: 0, y: 0 });
  });
});

describe('battle-royale waves', () => {
  it('grow in whole px from r0 to r1 over their life, then end', () => {
    expect(waveRadius(4, 48, 400, -1)).toBe(-1);
    expect(waveRadius(4, 48, 400, 0)).toBe(4);
    expect(waveRadius(4, 48, 400, 200)).toBe(26);
    expect(waveRadius(4, 48, 400, 399)).toBe(48);
    expect(waveRadius(4, 48, 400, 400)).toBe(-1);
    let last = 0;
    for (let t = 0; t < 400; t += 7) {
      const r = waveRadius(2, 160, 400, t);
      expect(Number.isInteger(r)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
  });
});
