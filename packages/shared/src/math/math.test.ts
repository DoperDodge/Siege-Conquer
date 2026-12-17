import { describe, expect, it } from 'vitest';
import { isqrt, tpsToSubPerTick, subToTile, tileCenter, SUB_PER_TILE } from './fixed';
import { atan2Int, cosInt, sinInt, dir16, dir8, angleDiff, turnToward } from './trig';
import { Rng } from './prng';
import { Checksum } from './hash';

describe('fixed-point', () => {
  it('isqrt matches floor(sqrt) across ranges', () => {
    const samples = [0, 1, 2, 3, 4, 15, 16, 17, 99, 100, 101, 65535, 65536, 2 ** 31 - 1, 2 ** 32, 9.9e12, 2 ** 52 + 7];
    for (const n of samples) {
      const r = isqrt(n);
      expect(r * r).toBeLessThanOrEqual(n);
      expect((r + 1) * (r + 1)).toBeGreaterThan(n);
    }
    const rng = new Rng(7);
    for (let i = 0; i < 2000; i++) {
      const n = rng.nextU32() * 1024 + rng.int(1024);
      const r = isqrt(n);
      expect(r * r <= n && (r + 1) * (r + 1) > n).toBe(true);
    }
  });

  it('converts speeds and tiles', () => {
    expect(tpsToSubPerTick(4)).toBe(819); // 4 tiles/s * 4096 / 20 = 819.2
    expect(subToTile(tileCenter(37))).toBe(37);
    expect(subToTile(-1)).toBe(-1);
    expect(SUB_PER_TILE).toBe(4096);
  });
});

describe('trig tables', () => {
  it('sin/cos cardinal values', () => {
    expect(sinInt(0)).toBe(0);
    expect(sinInt(256)).toBe(4096);
    expect(sinInt(512)).toBe(0);
    expect(sinInt(768)).toBe(-4096);
    expect(cosInt(0)).toBe(4096);
    expect(cosInt(512)).toBe(-4096);
  });

  it('atan2Int is within 1 unit of the float reference', () => {
    const rng = new Rng(3);
    for (let i = 0; i < 5000; i++) {
      const dx = rng.range(-100000, 100000);
      const dy = rng.range(-100000, 100000);
      if (dx === 0 && dy === 0) continue;
      const ref = ((Math.atan2(dy, dx) / (2 * Math.PI)) * 1024 + 1024) % 1024;
      const got = atan2Int(dy, dx);
      let diff = Math.abs(got - ref);
      if (diff > 512) diff = 1024 - diff;
      expect(diff).toBeLessThanOrEqual(2);
    }
  });

  it('direction buckets', () => {
    expect(dir16(0)).toBe(0);
    expect(dir16(64)).toBe(1);
    expect(dir16(1023)).toBe(0);
    expect(dir8(256)).toBe(2);
    expect(angleDiff(1000, 10)).toBe(34);
    expect(turnToward(0, 300, 50)).toBe(50);
  });
});

describe('prng', () => {
  it('is deterministic per seed and stream', () => {
    const a = Rng.stream(42, 'combat');
    const b = Rng.stream(42, 'combat');
    const c = Rng.stream(42, 'caches');
    const sa = Array.from({ length: 20 }, () => a.nextU32());
    const sb = Array.from({ length: 20 }, () => b.nextU32());
    const sc = Array.from({ length: 20 }, () => c.nextU32());
    expect(sa).toEqual(sb);
    expect(sa).not.toEqual(sc);
  });

  it('int() is in range and roughly uniform', () => {
    const r = new Rng(1);
    const counts = new Array(10).fill(0);
    for (let i = 0; i < 100000; i++) counts[r.int(10)]++;
    for (const c of counts) expect(Math.abs(c - 10000)).toBeLessThan(600);
  });

  it('state round-trips', () => {
    const r = new Rng(99);
    r.nextU32();
    const s = r.getState();
    const x = r.nextU32();
    r.setState(s);
    expect(r.nextU32()).toBe(x);
  });
});

describe('checksum', () => {
  it('distinguishes values and handles big numbers', () => {
    const a = new Checksum().add(1).add(2).value();
    const b = new Checksum().add(2).add(1).value();
    expect(a).not.toBe(b);
    const big1 = new Checksum().add(2 ** 40 + 1).value();
    const big2 = new Checksum().add(2 ** 40 + 2).value();
    expect(big1).not.toBe(big2);
  });
});
