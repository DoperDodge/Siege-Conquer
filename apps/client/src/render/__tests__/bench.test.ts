// Benchmark scene parameters (§26 M0): deterministic, mixed classes and ramps, orbits inside the view.
import { describe, expect, it } from 'vitest';
import { BENCH_MIX, benchParams } from '../bench';

describe('benchParams', () => {
  it('is deterministic for a seed', () => {
    const a = benchParams(1000);
    const b = benchParams(1000);
    expect(Array.from(a.rx)).toEqual(Array.from(b.rx));
    expect(Array.from(a.pick)).toEqual(Array.from(b.pick));
    expect(Array.from(benchParams(1000, 7).rx)).not.toEqual(Array.from(a.rx));
  });

  it('keeps orbits within 45% of the view and uses all 12 team ramps', () => {
    const p = benchParams(1000);
    for (let i = 0; i < p.n; i++) {
      expect(p.rx[i]).toBeGreaterThanOrEqual(0.05);
      expect(p.rx[i]).toBeLessThanOrEqual(0.45);
      expect(Math.abs(p.w[i])).toBeGreaterThan(0.1);
    }
    expect(new Set(p.ramp).size).toBe(12);
  });

  it('mixes infantry, vehicles, aircraft and commanders', () => {
    const count = (c: string) => BENCH_MIX.filter((x) => x === c).length;
    expect(count('infantry')).toBe(9);
    expect(count('vehicle')).toBe(7);
    expect(count('aircraft')).toBe(3);
    expect(count('commander')).toBe(1);
  });
});
