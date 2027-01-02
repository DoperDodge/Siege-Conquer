// The post-match maps (§3.3, §13.1) as pixel art. Both lie on the map's own ground, dark and nearly grey so that the
// only strong colours are the players' (or the heat), at one pixel per cell of the timelapse; what goes over it is
// drawn in menu pixels (menus/results/MapPanel.tsx puts the two together):
//
//   conquest  who holds what at a moment: the ground tinted in the owner's shades, so cliffs, roads and ore still
//             show, inside a light border. Land flashes as it changes hands. A pin with each player's place stands on
//             their base, a cross where one fell.
//   drops     where everyone landed and how long it lasted: a dithered glow from dark red (fell first) to pale yellow
//             (stood to the end), a pin with the player's place, and a line from the picked player's drop to the
//             closest rival's with the distance.
//
// Pure.
import { TERRAIN } from '@fallpoint/shared';
import { BAYER4, MASTER_COUNT, MASTER_PALETTE, P, SHADOW_LUT, TRANSPARENT, luma, nearestPaletteIndex, type RampDef } from '@fallpoint/shared/data/palette';
import { createImage, fillRect, line, measureLine, outline, renderText, setPx, blit, type IndexedImage } from '@fallpoint/shared/art/index';
import { heatStep, momentAt, orderOf, type BaseSpot, type Conquest, type DropSpot } from '../../game/postmatch';
import type { OrbitSource } from '../../render/orbit';
import { tacticalTileColor } from '../../render/tactical';

/** The map's ground, one entry per cell. */
export interface Ground {
  w: number;
  h: number;
  /** The colour of land nobody holds. */
  dim: Uint8Array;
  /** How bright it is: 0 dark, 1 middling, 2 bright. Picks the owner's shade. */
  level: Uint8Array;
}

/** Brightness limits (luma) between the three levels of the ground. */
const LEVELS = [85, 145] as const;

/** Darker and greyer: half as bright, two thirds of the colour gone. */
let paper: Uint8Array | null = null;
function paperLut(): Uint8Array {
  if (paper) return paper;
  const lut = new Uint8Array(256);
  for (let i = 0; i < MASTER_COUNT; i++) {
    const c = MASTER_PALETTE[i];
    const grey = luma(c);
    const mix = (v: number) => Math.round((v + (grey - v) * 0.65) / 2);
    lut[i] = nearestPaletteIndex((mix((c >> 16) & 255) << 16) | (mix((c >> 8) & 255) << 8) | mix(c & 255));
  }
  return (paper = lut);
}

export function groundOf(src: OrbitSource, cell: number, w: number, h: number): Ground {
  const dim = new Uint8Array(w * h);
  const level = new Uint8Array(w * h);
  const half = cell >> 1;
  const lut = paperLut();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = Math.min(src.mapH - 1, y * cell + half) * src.mapW + Math.min(src.mapW - 1, x * cell + half);
      let c = tacticalTileColor(src.terrain[i], src.ore[i], src.oreAmount[i]);
      // The foot of a cliff lies in its shadow, like everywhere else in the game.
      const up = i - src.mapW;
      if (up >= 0 && src.elevation[up] > src.elevation[i]) c = SHADOW_LUT[c];
      const l = luma(MASTER_PALETTE[c]);
      level[y * w + x] = l < LEVELS[0] ? 0 : l < LEVELS[1] ? 1 : 2;
      const t = TERRAIN[src.terrain[i]];
      dim[y * w + x] = t?.deepWater ? P.navy : t?.water ? P.indigo : lut[c];
    }
  }
  return { w, h, dim, level };
}

// ------------------------------------------------------------------------------------------ conquest
/** Parts of a step (of 255) that a cell stays lit after changing hands. */
const FLASH = 40;

/**
 * The whole map at `sec`, one pixel per cell, into `out` (same size). `ramps` by player id. Without `flash` nothing
 * lights up (Settings.reduceFlashing).
 */
export function paintConquest(out: IndexedImage, g: Ground, c: Conquest, sec: number, ramps: readonly RampDef[], flash: boolean): void {
  const { w, h } = g;
  if (!c.frames.length) {
    out.px.set(g.dim);
    return;
  }
  const { k, f } = momentAt(c, sec);
  const from = c.frames[k];
  const to = c.frames[k + 1];
  const order = to ? orderOf(c, k) : null;
  const now = f * 255;
  const owner = (i: number) => (order && order[i] > 0 && order[i] <= now ? to[i] : from[i]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = owner(i);
      const lit = flash && order !== null && order[i] > 0 && order[i] <= now && now - order[i] < FLASH;
      const ramp = o > 0 ? ramps[o - 1] : undefined;
      if (!ramp) {
        // Lost ground burns out: ember, then dark again.
        out.px[i] = !lit ? g.dim[i] : now - order[i] < FLASH / 2 ? P.orange : P.crimson;
        continue;
      }
      if (lit) {
        out.px[i] = now - order[i] < FLASH / 2 ? P.white : ramp.indices[3];
        continue;
      }
      const edge = (x > 0 && owner(i - 1) !== o) || (x < w - 1 && owner(i + 1) !== o) || (y > 0 && owner(i - w) !== o) || (y < h - 1 && owner(i + w) !== o);
      out.px[i] = ramp.indices[edge ? 3 : g.level[i]];
    }
  }
}

/**
 * The bases over the timelapse, in menu pixels: a pin with each player's place where they stand, a cross where they
 * fell. `scale` = menu pixels per cell. Transparent elsewhere.
 */
export function drawBases(w: number, h: number, scale: number, bases: readonly BaseSpot[], places: readonly number[], ramps: readonly RampDef[], focus: number): IndexedImage {
  const img = createImage(w, h);
  const at = (b: BaseSpot) => ({ x: Math.round((b.x + 0.5) * scale), y: Math.round((b.y + 0.5) * scale) });
  for (const b of bases) {
    if (b.up) continue;
    const o = at(b);
    const c = ramps[b.id].indices[2];
    for (const ring of [true, false]) {
      for (let d = -2; d <= 2; d++) {
        for (const y of [o.y + d, o.y - d]) {
          if (ring) fillRect(img, o.x + d - 1, y - 1, 3, 3, P.ink);
          else setPx(img, o.x + d, y, c);
        }
      }
    }
  }
  for (const b of [...bases].sort((p, q) => byTop(p.id, q.id, places, focus))) if (b.up) placePin(img, at(b), pinImage(places[b.id], ramps[b.id], b.id === focus));
  return img;
}

/** Drawing order of the pins: first place over the others, the picked player over everyone. */
function byTop(p: number, q: number, places: readonly number[], focus: number): number {
  return Number(p === focus) - Number(q === focus) || (places[q] || 99) - (places[p] || 99);
}

/** Put a pin's tip on a spot (its outline touches it), all of it inside the picture. */
function placePin(img: IndexedImage, o: { x: number; y: number }, p: IndexedImage): void {
  blit(img, p, Math.max(0, Math.min(img.w - p.w, o.x - (p.w >> 1))), Math.max(0, Math.min(img.h - p.h, o.y - p.h + 2)));
}

// ------------------------------------------------------------------------------------------ under the map
/** Height of the timelapse's slider; its line runs through the middle. */
export const TIMEBAR_H = 11;
/** Half the slider's thumb: the line starts and ends this far from the picture's edges. */
const THUMB = 2;

/** Column of a moment on the slider, and back. */
export const barX = (w: number, from: number, to: number, sec: number): number => THUMB + Math.round(((Math.max(from, Math.min(to, sec)) - from) / Math.max(1e-9, to - from)) * (w - 1 - 2 * THUMB));
export const barSec = (w: number, from: number, to: number, x: number): number => from + (Math.max(0, Math.min(1, (x - THUMB) / Math.max(1, w - 1 - 2 * THUMB))) * (to - from));

/** The timelapse's slider: how far it is, and a mark in the player's colour wherever someone fell. */
export function timeBar(w: number, from: number, to: number, now: number, falls: readonly { sec: number; color: number }[]): IndexedImage {
  const img = createImage(w, TIMEBAR_H);
  const mid = TIMEBAR_H >> 1;
  const x = barX(w, from, to, now);
  fillRect(img, 0, mid - 1, w, 3, P.ink);
  fillRect(img, 1, mid, w - 2, 1, P.slate);
  fillRect(img, 1, mid, Math.max(0, x - 1), 1, P.yellow);
  for (const f of falls) {
    const fx = barX(w, from, to, f.sec);
    fillRect(img, fx - 1, 0, 3, mid, P.ink);
    fillRect(img, fx, 0, 1, mid - 1, f.color);
  }
  fillRect(img, x - THUMB, mid - 4, 2 * THUMB + 1, 9, P.ink);
  fillRect(img, x - THUMB + 1, mid - 3, 2 * THUMB - 1, 7, P.white);
  return img;
}

export const SHAREBAR_H = 6;

/** Who holds how much of the map, side by side in the players' colours; the rest is nobody's. `pct` and `colors` match. */
export function shareBar(w: number, pct: readonly number[], colors: readonly number[]): IndexedImage {
  const img = createImage(w, SHAREBAR_H, P.ink);
  fillRect(img, 1, 1, w - 2, SHAREBAR_H - 2, P.night);
  let sum = 0;
  pct.forEach((p, i) => {
    const a = 1 + Math.round((sum / 100) * (w - 2));
    sum += p;
    const b = 1 + Math.round((sum / 100) * (w - 2));
    // A dark pixel keeps neighbours apart; a sliver stays visible.
    if (p > 0) fillRect(img, a, 1, Math.max(1, b - a - 1), SHAREBAR_H - 2, colors[i]);
    if (p > 0 && b - a > 1) fillRect(img, b - 1, 1, 1, SHAREBAR_H - 2, P.ink);
  });
  return img;
}

// ------------------------------------------------------------------------------------------ drops
/** The heat scale, coldest (fell first) to hottest (stood to the end): each step lighter than the last. */
export const HEAT: readonly number[] = [P.bloodDark, P.red, P.redOrange, P.amber, P.yellow, P.paleYellow];

/** Share of the glow's middle that is covered (of 16); it thins out towards the rim. */
const GLOW = 13;

export interface DropsInput {
  /** Size of the picture, and menu pixels per tile. */
  w: number;
  h: number;
  scale: number;
  spots: readonly DropSpot[];
  /** Radius of the glow in tiles. */
  radius: number;
  matchSec: number;
  /** The picked player. */
  focus: number;
  /** By player id. */
  ramps: readonly RampDef[];
}

/** Everything over the ground: glows, the line to the closest rival, pins. Transparent elsewhere. */
export function drawDrops(d: DropsInput): IndexedImage {
  const img = createImage(d.w, d.h);
  const at = (s: DropSpot) => ({ x: Math.round(s.x * d.scale), y: Math.round(s.y * d.scale) });
  const r = Math.max(4, d.radius * d.scale);
  for (let y = 0; y < d.h; y++) {
    for (let x = 0; x < d.w; x++) {
      let best = 0;
      let c = TRANSPARENT;
      for (const s of d.spots) {
        const q = Math.hypot(x - s.x * d.scale, y - s.y * d.scale) / r;
        const cover = q >= 1 ? 0 : (1 - q * q) * GLOW;
        if (cover > best) {
          best = cover;
          c = HEAT[heatStep(s.survivedSec, d.matchSec, HEAT.length)];
        }
      }
      if (best > BAYER4[(y & 3) * 4 + (x & 3)]) setPx(img, x, y, c);
    }
  }
  const mine = d.spots.find((s) => s.id === d.focus);
  const rival = mine?.rival && d.spots.find((s) => s.id === mine.rival!.id);
  if (mine && rival) {
    const a = at(mine);
    const b = at(rival);
    dashed(img, a.x, a.y, b.x, b.y);
  }
  const places: number[] = [];
  for (const s of d.spots) places[s.id] = s.placement;
  for (const s of [...d.spots].sort((p, q) => byTop(p.id, q.id, places, d.focus))) placePin(img, at(s), pinImage(s.placement, d.ramps[s.id], s.id === d.focus));
  if (mine?.rival && rival) {
    const a = at(mine);
    const b = at(rival);
    const text = `${mine.rival.dist} TILES`;
    const w = measureLine(text) + 4;
    const x = Math.max(0, Math.min(d.w - w, Math.round((a.x + b.x) / 2) - (w >> 1)));
    const y = Math.max(0, Math.min(d.h - 9, Math.round((a.y + b.y) / 2) - 4));
    fillRect(img, x, y, w, 9, P.ink);
    renderText(img, text, x + 2, y + 1, P.white);
  }
  return img;
}

/** White dashes with an ink edge. */
function dashed(img: IndexedImage, x0: number, y0: number, x1: number, y1: number): void {
  const m = createImage(img.w, img.h);
  line(m, x0, y0, x1, y1, P.white);
  const steep = Math.abs(y1 - y0) > Math.abs(x1 - x0);
  for (const ring of [true, false]) {
    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        if (m.px[y * m.w + x] === TRANSPARENT) continue;
        if ((steep ? y : x) % 6 >= 4) continue;
        if (ring) fillRect(img, x - 1, y - 1, 3, 3, P.ink);
        else setPx(img, x, y, P.white);
      }
    }
  }
}

/** A pin in the player's colour with their place on it; its tip (bottom middle) marks the spot. The picked one is ringed in white. */
export function pinImage(placement: number, ramp: RampDef, picked: boolean): IndexedImage {
  const text = placement > 0 ? `#${placement}` : '?';
  const tw = measureLine(text);
  const w = tw + 4 + ((tw + 1) & 1);
  const h = 10;
  const pad = 2;
  const img = createImage(w + 2 * pad, h + 3 + 2 * pad);
  const fill = ramp.indices[2];
  fillRect(img, pad + 1, pad, w - 2, h, fill);
  fillRect(img, pad, pad + 1, w, h - 2, fill);
  fillRect(img, pad + 1, pad + h - 1, w - 2, 1, ramp.indices[1]);
  const mid = pad + (w >> 1);
  for (let j = 0; j < 3; j++) fillRect(img, mid - (2 - j), pad + h + j, 2 * (2 - j) + 1, 1, ramp.indices[1]);
  renderText(img, text, pad + ((w - tw) >> 1), pad + 1, luma(MASTER_PALETTE[fill]) > 125 ? P.ink : P.white);
  const inked = outline(img, P.ink);
  return picked ? outline(inked, P.white) : inked;
}
