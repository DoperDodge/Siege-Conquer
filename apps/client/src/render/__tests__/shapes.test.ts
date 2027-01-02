// Pixel-exact shapes (§19.1): Bresenham runs, ordered circle outlines, dotted rings.
import { TRANSPARENT } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { annulusRuns, annulusRunsClipped, circleOutline, dottedFrameImage, framePerimeter, frameRuns, lineRuns, reachOutline, ringImage, stringImage, UnionCache, unionOutline } from '../shapes';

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

describe('frameRuns (progress frames)', () => {
  /** Pixels of the first k px of a box outline, in drawing order. */
  const frame = (w: number, h: number, k: number): string[] => {
    const out: string[] = [];
    frameRuns(10, 20, w, h, k, (x, y, rw, rh) => {
      expect(rw > 0 && rh > 0 && (rw === 1 || rh === 1)).toBe(true);
      for (let v = 0; v < rh; v++) for (let u = 0; u < rw; u++) out.push(`${x + u},${y + v}`);
    });
    return out;
  };

  it('covers the outline exactly once when full, and nothing when empty', () => {
    for (const [w, h] of [
      [64, 64],
      [33, 48],
      [7, 4],
      [2, 2],
    ]) {
      const all = frame(w, h, framePerimeter(w, h));
      expect(all).toHaveLength(framePerimeter(w, h));
      const want = new Set<string>();
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x === 0 || y === 0 || x === w - 1 || y === h - 1) want.add(`${10 + x},${20 + y}`);
      expect(new Set(all)).toEqual(want);
      expect(frame(w, h, 9999)).toHaveLength(want.size);
      expect(frame(w, h, 0)).toEqual([]);
      expect(frame(w, h, -5)).toEqual([]);
    }
  });

  it('fills clockwise from the middle of the top edge, one px per step', () => {
    const [w, h] = [12, 8];
    let last = new Set<string>();
    const order: string[] = [];
    for (let k = 1; k <= framePerimeter(w, h); k++) {
      const now = new Set(frame(w, h, k));
      expect(now.size).toBe(k);
      const added = [...now].filter((p) => !last.has(p));
      expect(added).toHaveLength(1); // it only ever grows
      order.push(added[0]);
      last = now;
    }
    expect(order[0]).toBe('16,20'); // middle of the top
    expect(order[5]).toBe('21,20'); // top right corner
    expect(order[12]).toBe('21,27'); // bottom right
    expect(order[23]).toBe('10,27'); // bottom left
    expect(order[order.length - 1]).toBe('15,20'); // back at the middle
  });
});

describe('dottedFrameImage', () => {
  it('keeps every other pixel of the outline and nothing inside', () => {
    const img = dottedFrameImage(96, 96, 9);
    expect([img.w, img.h]).toEqual([96, 96]);
    let n = 0;
    for (let y = 0; y < 96; y++) {
      for (let x = 0; x < 96; x++) {
        const lit = img.px[y * 96 + x] !== TRANSPARENT;
        const edge = x === 0 || y === 0 || x === 95 || y === 95;
        if (lit) expect(edge && ((x + y) & 1) === 0).toBe(true);
        if (lit) n++;
      }
    }
    expect(n).toBe(framePerimeter(96, 96) / 2);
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

describe('reachOutline', () => {
  it('is a closed loop of unique points r px around a box', () => {
    for (const [w, h, r] of [
      [16, 16, 80],
      [32, 32, 96],
      [48, 48, 256],
      [48, 32, 5],
      [1, 1, 7],
    ]) {
      const o = reachOutline(w, h, r);
      const n = o.length / 2;
      const keys = new Set<string>();
      for (let i = 0; i < n; i++) {
        const [x, y] = [o[2 * i], o[2 * i + 1]];
        keys.add(`${x},${y}`);
        const off = (v: number, size: number) => Math.max(0, -v, v - (size - 1));
        expect(Math.abs(Math.hypot(off(x, w), off(y, h)) - r)).toBeLessThan(1);
        const j = (i + 1) % n;
        expect(Math.max(Math.abs(o[2 * j] - x), Math.abs(o[2 * j + 1] - y))).toBe(1);
      }
      expect(keys.size).toBe(n);
      expect(n).toBe(circleOutline(r).length / 2 + 2 * (w - 1) + 2 * (h - 1));
    }
    expect([...reachOutline(1, 1, 7)]).toEqual([...circleOutline(7)]);
  });
});

describe('unionOutline', () => {
  type Disc = { x: number; y: number; r: number };
  const points = (...discs: Disc[]) => {
    const o = unionOutline(discs);
    const s = new Set<string>();
    for (let i = 0; i < o.length; i += 2) s.add(`${o[i]},${o[i + 1]}`);
    expect(s.size).toBe(o.length / 2); // nothing twice
    return s;
  };
  const circle = (d: Disc) => {
    const o = circleOutline(d.r);
    const s = new Set<string>();
    for (let i = 0; i < o.length; i += 2) s.add(`${d.x + o[i]},${d.y + o[i + 1]}`);
    return s;
  };

  it('is worked out once for the same discs, and anew for others', () => {
    const [a, b] = [{ x: 5, y: -3, r: 9 }, { x: 60, y: 8, r: 14 }];
    const cache = new UnionCache();
    const first = cache.get([a]);
    expect(cache.get([{ ...a }])).toBe(first);
    for (const discs of [[a, b], [b], [{ ...b, r: 13 }], []]) expect(cache.get(discs)).toEqual(unionOutline(discs));
  });

  it('of one disc is its circle, of two far apart both of them', () => {
    const [a, b] = [{ x: 5, y: -3, r: 9 }, { x: 60, y: 8, r: 14 }];
    expect(points(a)).toEqual(circle(a));
    expect(points(a, b)).toEqual(new Set([...circle(a), ...circle(b)]));
    expect(points()).toEqual(new Set());
  });

  it('runs around the two together where they overlap, without a gap and with nothing inside', () => {
    const [a, b] = [{ x: 0, y: 0, r: 30 }, { x: 34, y: 11, r: 21 }];
    const p = points(a, b);
    for (const k of p) {
      const [x, y] = k.split(',').map(Number);
      for (const d of [a, b]) expect(Math.hypot(x - d.x, y - d.y), k).toBeGreaterThan(d.r - 1);
    }
    // Filling from outside doesn't get in.
    const seen = new Set<string>();
    const todo: [number, number][] = [[-40, -40]];
    while (todo.length) {
      const [x, y] = todo.pop()!;
      const k = `${x},${y}`;
      if (x < -40 || y < -40 || x > 70 || y > 45 || seen.has(k) || p.has(k)) continue;
      seen.add(k);
      todo.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    for (const d of [a, b]) expect(seen.has(`${d.x},${d.y}`)).toBe(false);
    expect(seen.has('17,5')).toBe(false); // the ground they share
  });

  it('is the big one\'s when a small one lies in it, and one circle for two in the same place', () => {
    const a = { x: 0, y: 0, r: 30 };
    expect(points(a, { x: 4, y: 3, r: 11 })).toEqual(circle(a));
    expect(points({ x: 4, y: 3, r: 11 }, a)).toEqual(circle(a));
    expect(points(a, { ...a })).toEqual(circle(a));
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
