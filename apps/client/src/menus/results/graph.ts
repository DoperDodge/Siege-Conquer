// The post-match graphs (§3.3) as pixel art: one metric at a time on one axis, every player's line in their colour.
// Twelve colours can't be told apart by colour alone (D-CLIENT-36), so the picked player's line is thick with an ink
// edge and has its peak written on it, a cross marks where a player fell, and the numbers at the crosshair are listed
// beside the graph. Text is never in a player's colour. Pure.
import { createImage, fillRect, line, measureLine, renderText, setPx, type IndexedImage } from '@fallpoint/shared/art/index';
import { P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { axisLabels, metricValue, sampleTimes, timeTicks, valueAt, valueAxis, type Axis, type Metric, type Series } from '../../game/postmatch';
import { fmtClock } from '../../hud/model';

/** Line colour per player ramp: the shade that stands out from the ink ground by at least 3:1. */
const LINE_COLORS: readonly number[] = [P.brightRed, P.sky, P.brightGreen, P.yellow, P.orange, P.skyLight, P.lavender, P.pinkLight, P.aquaLight, P.white, P.tan, P.lime];
export const lineColor = (ramp: number): number => LINE_COLORS[ramp % LINE_COLORS.length];

export interface GraphInput {
  metric: Metric;
  series: readonly Series[];
  /** Line colour of each series (palette index). */
  colors: readonly number[];
  /** Length of the match (s). */
  sec: number;
  /** End of the Grace Period (s): marked when the match got past it. */
  grace: number;
}

/** Where everything goes, so the pointer and the drawing agree. */
export interface GraphBox {
  w: number;
  h: number;
  /** The plot: left and right edge, top, baseline. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  axis: Axis;
  labels: string[];
  times: number[];
  /** Where the crosshair can stop (s). */
  stops: number[];
  sec: number;
}

const ROOM_RIGHT = 5;
const ROOM_TOP = 6;
/** The baseline's distance from the bottom: a tick, a gap and the clock labels. */
const ROOM_BOTTOM = 12;
const GRACE_LABEL = 'WEAPONS FREE';

export function graphBox(w: number, h: number, g: GraphInput): GraphBox {
  let max = 0;
  for (const s of g.series) for (const v of s.v) if (v > max) max = v;
  const y0 = ROOM_TOP;
  const y1 = h - ROOM_BOTTOM;
  const axis = valueAxis(max, Math.max(2, Math.min(5, Math.floor((y1 - y0) / 20))), g.metric);
  const labels = axisLabels(axis, g.metric);
  const x0 = Math.max(...labels.map((l) => measureLine(l))) + 4;
  const x1 = w - ROOM_RIGHT;
  return { w, h, x0, x1, y0, y1, axis, labels, times: timeTicks(g.sec, Math.max(1, Math.floor((x1 - x0) / 38))), stops: sampleTimes(g.series), sec: Math.max(1, g.sec) };
}

export const xOf = (b: GraphBox, sec: number): number => b.x0 + Math.round((Math.min(sec, b.sec) / b.sec) * (b.x1 - b.x0));
export const yOf = (b: GraphBox, v: number): number => b.y1 - Math.round((v / b.axis.ticks[b.axis.ticks.length - 1]) * (b.y1 - b.y0));

/** The crosshair's stop closest to a column of the graph; −1 when there is nothing to read. */
export function stopAt(b: GraphBox, x: number): number {
  let best = -1;
  let d = Infinity;
  b.stops.forEach((t, k) => {
    const e = Math.abs(xOf(b, t) - x);
    if (e < d) {
      d = e;
      best = k;
    }
  });
  return best;
}

/** Stamp a mark's pixels with a one-pixel ink ring, so it stays clear of the lines under it. */
function mark(img: IndexedImage, cx: number, cy: number, r: number, c: number, on: (x: number, y: number) => boolean): void {
  for (const ring of [true, false]) {
    for (let y = -r; y <= r; y++) {
      for (let x = -r; x <= r; x++) {
        if (!on(x, y)) continue;
        if (ring) fillRect(img, cx + x - 1, cy + y - 1, 3, 3, P.ink);
        else setPx(img, cx + x, cy + y, c);
      }
    }
  }
}

const dot = (img: IndexedImage, x: number, y: number, c: number, big: boolean) => mark(img, x, y, big ? 2 : 1, c, (a, b) => !big || Math.abs(a) + Math.abs(b) < 4);
const cross = (img: IndexedImage, x: number, y: number, c: number) => mark(img, x, y, 2, c, (a, b) => Math.abs(a) === Math.abs(b));

/** A line two pixels thick with an ink edge. */
function thickLine(img: IndexedImage, xs: readonly number[], ys: readonly number[], c: number): void {
  const m = createImage(img.w, img.h);
  for (let k = 1; k < xs.length; k++) line(m, xs[k - 1], ys[k - 1], xs[k], ys[k], c);
  if (xs.length === 1) setPx(m, xs[0], ys[0], c);
  for (const ring of [true, false]) {
    for (let i = 0; i < m.px.length; i++) {
      if (m.px[i] === TRANSPARENT) continue;
      const x = i % m.w;
      const y = Math.floor(i / m.w);
      if (ring) fillRect(img, x - 1, y - 2, 4, 4, P.ink);
      else fillRect(img, x, y - 1, 2, 2, c);
    }
  }
}

/** Text in a filled chip, kept inside the picture. */
function chip(img: IndexedImage, text: string, cx: number, y: number): { x: number; w: number } {
  const w = measureLine(text) + 4;
  const x = Math.max(0, Math.min(img.w - w, cx - (w >> 1)));
  fillRect(img, x, y - 1, w, 9, P.slate);
  renderText(img, text, x + 2, y, P.white);
  return { x, w };
}

/**
 * Draw the graph. `focus` is the picked player (their line on top), `stop` the crosshair's place in `box.stops` (−1 =
 * no crosshair: the picked line's peak is marked instead).
 */
export function drawGraph(g: GraphInput, b: GraphBox, focus: number, stop: number): IndexedImage {
  const img = createImage(b.w, b.h, P.ink);
  b.axis.ticks.forEach((v, i) => {
    const y = yOf(b, v);
    fillRect(img, b.x0, y, b.x1 - b.x0 + 1, 1, i === 0 ? P.slate : P.night);
    renderText(img, b.labels[i], b.x0 - 3, y - 3, P.steel, { align: 'right' });
  });
  const at = stop >= 0 ? b.stops[stop] : null;
  const clock = at === null ? '' : fmtClock(at);
  const cx = at === null ? 0 : xOf(b, at);
  // The clock at the crosshair takes the place of the labels it would run into.
  const cw = measureLine(clock) / 2 + 6;
  for (const t of b.times) {
    const x = xOf(b, t);
    const text = fmtClock(t);
    const tw = measureLine(text);
    const left = Math.max(0, Math.min(b.w - tw, x - (tw >> 1)));
    fillRect(img, x, b.y1 + 1, 1, 2, P.slate);
    if (at === null || left + tw < cx - cw || left > cx + cw) renderText(img, text, left, b.y1 + 5, P.steel);
  }
  // The Grace Period's end: a dashed line with its name.
  if (g.grace > 0 && g.grace < g.sec) {
    const x = xOf(b, g.grace);
    for (let y = b.y0; y < b.y1; y++) if ((y - b.y0) % 5 < 3) setPx(img, x, y, P.lavGrey);
    if (at === null) {
      const lw = measureLine(GRACE_LABEL);
      const right = x + 4 + lw <= b.w;
      renderText(img, GRACE_LABEL, right ? x + 4 : x - 3 - lw, b.y0 + 4, P.steel, { outline: P.ink });
    }
  }
  if (at !== null) fillRect(img, cx, b.y0, 1, b.y1 - b.y0, P.steel);
  // Lines: everyone thin, then the picked player thick on top; how each one ends.
  const order = g.series.map((_, i) => i).sort((i, j) => Number(g.series[i].id === focus) - Number(g.series[j].id === focus) || j - i);
  for (const i of order) {
    const s = g.series[i];
    if (!s.t.length) continue;
    const xs = s.t.map((t) => xOf(b, t));
    const ys = s.v.map((v) => yOf(b, v));
    if (s.id === focus) thickLine(img, xs, ys, g.colors[i]);
    else for (let k = 1; k < xs.length; k++) line(img, xs[k - 1], ys[k - 1], xs[k], ys[k], g.colors[i]);
    const ex = xs[xs.length - 1];
    const ey = ys[ys.length - 1];
    if (s.fell) cross(img, ex, ey, g.colors[i]);
    else dot(img, ex, ey, g.colors[i], s.id === focus);
  }
  const f = g.series.findIndex((s) => s.id === focus);
  if (at !== null) {
    for (const i of order) {
      const v = valueAt(g.series[i], at);
      if (v !== null) dot(img, cx, yOf(b, v), g.colors[i], i === f);
    }
    chip(img, clock, cx, b.y1 + 5);
    const v = f >= 0 ? valueAt(g.series[f], at) : null;
    if (v !== null) chip(img, metricValue(g.metric, v), cx, 1);
  } else if (f >= 0) peak(img, g, b, f);
  return img;
}

/** The picked line's highest point, with its value beside it. */
function peak(img: IndexedImage, g: GraphInput, b: GraphBox, f: number): void {
  const s = g.series[f];
  let k = -1;
  s.v.forEach((v, i) => {
    if (v > 0 && (k < 0 || v > s.v[k])) k = i;
  });
  if (k < 0) return;
  const x = xOf(b, s.t[k]);
  const y = yOf(b, s.v[k]);
  const text = metricValue(g.metric, s.v[k]);
  const w = measureLine(text);
  dot(img, x, y, P.white, false);
  renderText(img, text, Math.max(b.x0 + 2, Math.min(b.w - w - 1, x - (w >> 1))), Math.max(1, y - 11), P.white, { outline: P.ink });
}
