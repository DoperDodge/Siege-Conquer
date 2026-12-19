// Pixel-exact shapes (§19.1): Bresenham runs, ordered circle outlines, dotted rings.
import { TRANSPARENT } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { annulusRuns, annulusRunsClipped, circleOutline, lineRuns, ringImage, stringImage } from '../shapes';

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

describe('annulus runs (§4.4 impact shockwave)', () => {
  function ring(cx: number, cy: number, r: number, thick: number): Set<string> {
    const s = new Set<string>();
    annulusRuns(cx, cy, r, thick, (x, y, len) => {
      expect(len).toBeGreaterThan(0);
      for (let i = 0; i < len; i++) {
        const k = `${x + i},${y}`;
        expect(s.has(k)).toBe(false); // runs never overlap
        s.add(k);
      }
    });
    return s;
  }

  function connected(s: Set<string>, diagonal: boolean): boolean {
    const todo = [s.values().next().value as string];
    const seen = new Set(todo);
    const steps = diagonal ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (todo.length) {
      const [x, y] = todo.pop()!.split(',').map(Number);
      for (const [dx, dy] of steps) {
        const k = `${x + dx},${y + dy}`;
        if (s.has(k) && !seen.has(k)) {
          seen.add(k);
          todo.push(k);
        }
      }
    }
    return seen.size === s.size;
  }

  it('covers exactly the pixels whose centres lie between radii r − thick + ½ and r + ½', () => {
    for (const r of [1, 2, 3, 5, 8, 13, 30, 62]) {
      for (const thick of [1, 2, 3, 6]) {
        const ri = Math.max(0, r - thick);
        const want = new Set<string>();
        for (let y = -r - 1; y <= r + 1; y++) {
          for (let x = -r - 1; x <= r + 1; x++) {
            const d2 = x * x + y * y;
            if (d2 <= (r + 0.5) ** 2 && (ri === 0 || d2 > (ri + 0.5) ** 2)) want.add(`${x},${y}`);
          }
        }
        expect(ring(0, 0, r, thick)).toEqual(want);
      }
    }
  });

  it('is gap-free: a 1-px ring is 8-connected, a 2-px one 4-connected (no holes at the diagonals)', () => {
    for (const r of [3, 6, 9, 17, 40, 62]) {
      expect(connected(ring(0, 0, r, 1), true)).toBe(true);
      expect(connected(ring(0, 0, r, 2), false)).toBe(true);
    }
  });

  it('snaps the centre and radius to whole pixels', () => {
    const a = ring(10.4, -3.6, 8.2, 2);
    const b = [...ring(0, 0, 8, 2)].map((k) => {
      const [x, y] = k.split(',').map(Number);
      return `${x + 10},${y - 4}`;
    });
    expect(a).toEqual(new Set(b));
  });
});

describe('clipped annulus runs (Locator pings, BR waves)', () => {
  it('draws exactly the annulus pixels inside the clip rect, never a pixel outside it', () => {
    const cases: [number, number, number, number, [number, number, number, number]][] = [
      [0, 0, 30, 1, [-10, -40, 50, 5]],
      [5, -3, 62, 2, [0, 0, 40, 40]],
      [0, 0, 200, 1, [150, -20, 260, 20]],
      [0, 0, 200, 1, [-50, -50, 50, 50]], // the view inside the hole: nothing
      [0, 0, 13, 3, [-100, -100, 100, 100]], // the whole ring
      [0, 0, 8, 1, [20, 20, 30, 30]], // off to the side
    ];
    for (const [cx, cy, r, thick, [x0, y0, x1, y1]] of cases) {
      const want = new Set<string>();
      annulusRuns(cx, cy, r, thick, (x, y, len) => {
        for (let i = 0; i < len; i++) if (x + i >= x0 && x + i <= x1 && y >= y0 && y <= y1) want.add(`${x + i},${y}`);
      });
      const got = new Set<string>();
      let rows = 0;
      let lastY = NaN;
      annulusRunsClipped(cx, cy, r, thick, x0, y0, x1, y1, (x, y, len) => {
        expect(len).toBeGreaterThan(0);
        expect(y >= y0 && y <= y1 && x >= x0 && x + len - 1 <= x1).toBe(true);
        if (y !== lastY) rows++;
        lastY = y;
        for (let i = 0; i < len; i++) {
          const k = `${x + i},${y}`;
          expect(got.has(k)).toBe(false);
          got.add(k);
        }
      });
      expect(got).toEqual(want);
      expect(rows).toBeLessThanOrEqual(y1 - y0 + 1);
    }
  });
});
