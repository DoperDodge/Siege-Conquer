// The post-match graph's picture (§3.3, D-CLIENT-36): everything inside its frame, the picked player's line on top, a
// cross where someone fell, and a crosshair that stops where there is something to read.
import { MASTER_PALETTE, P, PLAYER_RAMPS } from '@fallpoint/shared/data/palette';
import type { IndexedImage } from '@fallpoint/shared/art/index';
import { describe, expect, it } from 'vitest';
import { metricSeries, resultRows, type Metric } from '../../../game/postmatch';
import { makeResults, type MadePlayer } from '../../../game/__tests__/results';
import { drawGraph, graphBox, lineColor, stopAt, xOf, yOf, type GraphInput } from '../graph';

function inputOf(players: MadePlayer[], o: { sec?: number; metric?: Metric; grace?: number } = {}): GraphInput {
  const { info, sum } = makeResults({ sec: o.sec ?? 600, players });
  const rows = resultRows(sum, info);
  const metric = o.metric ?? 'army';
  return { metric, series: metricSeries(rows, metric, sum), colors: rows.map((r) => lineColor(r.color)), sec: o.sec ?? 600, grace: o.grace ?? 0 };
}

const at = (img: IndexedImage, x: number, y: number) => img.px[y * img.w + x];
const count = (img: IndexedImage, c: number, x0 = 0, x1 = img.w) => {
  let n = 0;
  for (let y = 0; y < img.h; y++) for (let x = x0; x < x1; x++) if (at(img, x, y) === c) n++;
  return n;
};
const army = (f: (sec: number) => number) => (sec: number): [number, number, number] => [0, 0, f(sec)];

/** WCAG contrast of two palette colours. */
function contrast(a: number, b: number): number {
  const lum = (i: number) => {
    const ch = [16, 8, 0].map((s) => ((MASTER_PALETTE[i] >> s) & 255) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

describe('line colours', () => {
  it('gives every player colour a line of its own that stands out from the ground', () => {
    const c = PLAYER_RAMPS.map((_, i) => lineColor(i));
    expect(new Set(c).size).toBe(12);
    for (const v of c) expect(contrast(v, P.ink)).toBeGreaterThan(3);
  });

  it('is a colour of the player’s own ramp or the next lighter one, never someone else’s', () => {
    PLAYER_RAMPS.forEach((r, i) => {
      const own = lineColor(i);
      for (const [j, o] of PLAYER_RAMPS.entries()) if (j !== i && !r.indices.includes(own)) expect(o.indices.slice(1, 3)).not.toContain(own);
    });
  });
});

describe('graph', () => {
  const two: MadePlayer[] = [
    { placement: 1, at: army((t) => 10 * t) },
    { placement: 2, fell: 300, at: army((t) => 3000 - 5 * t) },
  ];

  it('keeps the plot, its labels and its clock inside the picture at every size', () => {
    for (const [w, h] of [[144, 60], [179, 129], [235, 187], [420, 240]]) {
      for (const metric of ['cash', 'materials', 'army', 'map'] as const) {
        const g = inputOf([{ placement: 1, at: () => [98_765, 1_234_567, 9_999] }, { placement: 2 }], { metric, sec: 2400 });
        const b = graphBox(w, h, g);
        expect(b.x0).toBeGreaterThan(4);
        expect(b.x1).toBeLessThan(w);
        expect(b.x1 - b.x0).toBeGreaterThan(w * 0.6);
        expect(b.y1).toBeLessThan(h - 8);
        // Nothing is cut off: the outermost columns and rows only ever hold the ground (the picture has a margin).
        const img = drawGraph(g, b, 0, -1);
        for (let y = 0; y < h; y++) expect(at(img, 0, y)).toBe(P.ink);
        for (let x = 0; x < w; x++) expect(at(img, x, 0)).toBe(P.ink);
      }
    }
  });

  it('puts the start at the axis and the end at the right edge', () => {
    const g = inputOf(two);
    const b = graphBox(200, 100, g);
    expect(xOf(b, 0)).toBe(b.x0);
    expect(xOf(b, 600)).toBe(b.x1);
    expect(xOf(b, 9999)).toBe(b.x1);
    expect(yOf(b, 0)).toBe(b.y1);
    expect(yOf(b, 6000)).toBe(b.y0);
  });

  it('draws the picked player thick and over the others', () => {
    const g = inputOf([
      { placement: 1, at: army(() => 1000) },
      { placement: 2, at: army(() => 1000) },
    ]);
    const b = graphBox(200, 100, g);
    const [mine, theirs] = g.colors;
    const a = drawGraph(g, b, 0, -1);
    const y = yOf(b, 1000);
    const x = xOf(b, 200);
    // Same values: only the picked line shows, two pixels thick with an ink edge on both sides.
    expect([y - 2, y - 1, y, y + 1].map((r) => at(a, x, r))).toEqual([P.ink, mine, mine, P.ink]);
    const c = drawGraph(g, b, 1, -1);
    expect(at(c, x, y)).toBe(theirs);
  });

  it('marks where a player fell with a cross, and ends the others with a dot', () => {
    const g = inputOf(two);
    const b = graphBox(200, 100, g);
    const img = drawGraph(g, b, 0, -1);
    const x = xOf(b, 300);
    const y = yOf(b, 1500);
    const c = g.colors[1];
    for (const [dx, dy] of [[0, 0], [-2, -2], [2, -2], [-2, 2], [2, 2]]) expect(at(img, x + dx, y + dy)).toBe(c);
    expect(at(img, x + 1, y)).not.toBe(c);
    // Their line stops there.
    expect(count(img, c, x + 3)).toBe(0);
  });

  it('writes the picked line’s peak on the graph until a moment is pointed at', () => {
    const g = inputOf([{ placement: 1, at: army((t) => (t === 300 ? 4000 : 1000)) }, { placement: 2, at: army(() => 500) }]);
    const b = graphBox(200, 100, g);
    const x = xOf(b, 300);
    const white = (img: IndexedImage) => count(img, P.white, x - 20, x + 20);
    expect(white(drawGraph(g, b, 0, -1))).toBeGreaterThan(20);
    // Pointing somewhere else moves the numbers there.
    const far = drawGraph(g, b, 0, 5);
    expect(white(far)).toBe(0);
    expect(count(far, P.white, 0, xOf(b, 50) + 20)).toBeGreaterThan(20);
  });

  it('shows the crosshair with a dot on every line still running, and none on a fallen one', () => {
    const g = inputOf(two);
    const b = graphBox(200, 100, g);
    const dots = (sec: number) => {
      const img = drawGraph(g, b, 0, b.stops.indexOf(sec));
      const x = xOf(b, sec);
      return [yOf(b, 10 * sec), yOf(b, 3000 - 5 * sec)].map((y, i) => at(img, x, y) === g.colors[i]);
    };
    expect(dots(100)).toEqual([true, true]);
    expect(dots(400)[0]).toBe(true);
    const img = drawGraph(g, b, 0, b.stops.indexOf(400));
    expect(count(img, g.colors[1], xOf(b, 300) + 3)).toBe(0);
  });

  it('marks the end of the Grace Period only when the match got past it', () => {
    const dashes = (grace: number) => {
      const g = inputOf(two, { grace });
      const b = graphBox(220, 100, g);
      return count(drawGraph(g, b, 0, -1), P.lavGrey);
    };
    expect(dashes(240)).toBeGreaterThan(20);
    expect(dashes(600)).toBe(0);
    expect(dashes(0)).toBe(0);
  });

  it('stops the crosshair at the nearest sample', () => {
    const g = inputOf(two);
    const b = graphBox(200, 100, g);
    expect(b.stops).toHaveLength(61);
    expect(stopAt(b, 0)).toBe(0);
    expect(stopAt(b, 1000)).toBe(60);
    for (const k of [7, 30, 59]) expect(stopAt(b, xOf(b, b.stops[k]))).toBe(k);
  });

  it('draws a match that ended before the first sample without a line', () => {
    const g: GraphInput = { metric: 'cash', series: [{ id: 0, t: [], v: [], fell: false }, { id: 1, t: [0], v: [500], fell: true }], colors: [lineColor(0), lineColor(1)], sec: 0, grace: 0 };
    const b = graphBox(180, 90, g);
    expect(() => drawGraph(g, b, 0, -1)).not.toThrow();
    expect(() => drawGraph(g, b, 1, 0)).not.toThrow();
    expect(stopAt({ ...b, stops: [] }, 50)).toBe(-1);
  });
});
