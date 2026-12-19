// Pixel-exact shapes (§19.1): Bresenham runs, ordered circle outlines, dotted rings.
import { TRANSPARENT } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { circleOutline, lineRuns, ringImage, stringImage } from '../shapes';

function pixels(x0: number, y0: number, x1: number, y1: number, dash = 0, phase = 0): Set<string> {
  const s = new Set<string>();
  lineRuns(
    x0,
    y0,
    x1,
    y1,
    (x, y, len) => {
      for (let i = 0; i < len; i++) {
        const k = `${x + i},${y}`;
        expect(s.has(k)).toBe(false); // runs never overlap
        s.add(k);
      }
    },
    dash,
    phase,
  );
  return s;
}

describe('lineRuns', () => {
  it('covers both endpoints with one pixel per major-axis step (8-connected)', () => {
    for (const [x0, y0, x1, y1] of [
      [0, 0, 10, 3],
      [10, 3, 0, 0],
      [5, 5, 5, -7],
      [-3, 2, 9, 9],
      [0, 0, 0, 0],
      [7, 1, -6, 1],
    ]) {
      const p = pixels(x0, y0, x1, y1);
      expect(p.has(`${x0},${y0}`)).toBe(true);
      expect(p.has(`${x1},${y1}`)).toBe(true);
      expect(p.size).toBe(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) + 1);
    }
  });

  it('merges horizontal spans into single runs', () => {
    let runs = 0;
    lineRuns(0, 0, 20, 0, () => runs++);
    expect(runs).toBe(1);
  });

  it('dashes by step index and phase', () => {
    const full = pixels(0, 0, 15, 0);
    const d = pixels(0, 0, 15, 0, 2);
    expect(d.size).toBe(8);
    expect([...d].every((k) => full.has(k))).toBe(true);
    expect(pixels(0, 0, 15, 0, 2, 1)).not.toEqual(d);
  });
});

describe('circleOutline', () => {
  it('is a closed 8-connected loop of unique points at distance ≈ r', () => {
    for (const r of [1, 2, 5, 16, 97]) {
      const o = circleOutline(r);
      const n = o.length / 2;
      const keys = new Set<string>();
      for (let i = 0; i < n; i++) {
        keys.add(`${o[2 * i]},${o[2 * i + 1]}`);
        expect(Math.abs(Math.hypot(o[2 * i], o[2 * i + 1]) - r)).toBeLessThan(1);
        const j = (i + 1) % n;
        expect(Math.max(Math.abs(o[2 * j] - o[2 * i]), Math.abs(o[2 * j + 1] - o[2 * i + 1]))).toBeLessThanOrEqual(1);
      }
      expect(keys.size).toBe(n);
    }
  });

  it('dotted rings keep every other outline pixel, also on diagonals', () => {
    const r = 20;
    const solid = ringImage(r, 9, false);
    const dotted = ringImage(r, 9, true);
    const count = (px: Uint8Array) => px.filter((v) => v !== TRANSPARENT).length;
    expect(count(dotted.px)).toBe(Math.ceil(circleOutline(r).length / 4));
    // The 45° diagonal stretch keeps pixels too (a checkerboard would drop all of them or none).
    let diag = 0;
    const d = Math.round(r / Math.SQRT2);
    for (let k = -3; k <= 3; k++) if (dotted.px[(r + d + k) * dotted.w + r + d - k] !== TRANSPARENT || dotted.px[(r + d + k) * dotted.w + r + d - k + 1] !== TRANSPARENT) diag++;
    expect(diag).toBeGreaterThan(0);
    expect(count(solid.px)).toBe(circleOutline(r).length / 2);
  });
});

describe('stringImage', () => {
  it('maps characters through the color table and leaves dots transparent', () => {
    const img = stringImage(['.o.', 'oxo'], { o: 0, x: 9 });
    expect([img.w, img.h]).toEqual([3, 2]);
    expect(Array.from(img.px)).toEqual([TRANSPARENT, 0, TRANSPARENT, 0, 9, 0]);
  });
});
