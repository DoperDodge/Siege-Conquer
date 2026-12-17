// Master palette, team ramps and palette LUTs (§19.1 rules 6–8, §18.9 colorblind team palettes, D-014).
//
// Every pixel the game displays is one of the 64 Resurrect-64 colors below. Source sprites may also use the
// 4 reserved magenta TEAM RAMP shades (indices 64–67), which are always swapped for a player ramp before
// display. Indexed images use 255 (TRANSPARENT) for "no pixel".
//
// Pure data + integer math: safe for the browser, workers, node tools and tests. Not part of the sim.

/** Resurrect 64 (Lospec), in its canonical order. Index = palette index. */
export const MASTER_PALETTE: readonly number[] = [
  0x2e222f, 0x3e3546, 0x625565, 0x966c6c, 0xab947a, 0x694f62, 0x7f708a, 0x9babb2,
  0xc7dcd0, 0xffffff, 0x6e2727, 0xb33831, 0xea4f36, 0xf57d4a, 0xae2334, 0xe83b3b,
  0xfb6b1d, 0xf79617, 0xf9c22b, 0x7a3045, 0x9e4539, 0xcd683d, 0xe6904e, 0xfbb954,
  0x4c3e24, 0x676633, 0xa2a947, 0xd5e04b, 0xfbff86, 0x165a4c, 0x239063, 0x1ebc73,
  0x91db69, 0xcddf6c, 0x313638, 0x374e4a, 0x547e64, 0x92a984, 0xb2ba90, 0x0b5e65,
  0x0b8a8f, 0x0eaf9b, 0x30e1b9, 0x8ff8e2, 0x323353, 0x484a77, 0x4d65b4, 0x4d9be6,
  0x8fd3ff, 0x45293f, 0x6b3e75, 0x905ea9, 0xa884f3, 0xeaaded, 0x753c54, 0xa24b6f,
  0xcf657f, 0xed8099, 0x831c5d, 0xc32454, 0xf04f78, 0xf68181, 0xfca790, 0xfdcbb0,
];

/** Number of master colors (indices 0..63). */
export const MASTER_COUNT = 64;
/** First reserved team-ramp index; the ramp is 64 (dark) .. 67 (light). */
export const TEAM_RAMP_BASE = 64;
/** The magenta placeholder ramp used only in source sprites (dark → light). */
export const TEAM_RAMP_SOURCE: readonly number[] = [0x5a1a4a, 0x8f2b74, 0xc43ea1, 0xf25fd0];
/** Master + team ramp = every index a source sprite may contain. */
export const PALETTE_SIZE = MASTER_COUNT + TEAM_RAMP_SOURCE.length;
/** Indexed-image value meaning "transparent". */
export const TRANSPARENT = 255;
/** Shroud (never-seen tiles) color: the darkest master color (§12.1, §21.7). */
export const SHROUD_INDEX = 0;
/** Default 1-px outline color for sprites and UI (§19.1 rule 11). */
export const OUTLINE_INDEX = 0;

/** Named master indices used by the art generator and UI (keeps magic numbers out of drawing code). */
export const P = {
  ink: 0,
  night: 1,
  slate: 2,
  dustRose: 3,
  tan: 4,
  plumGrey: 5,
  lavGrey: 6,
  steel: 7,
  mist: 8,
  white: 9,
  bloodDark: 10,
  red: 11,
  redOrange: 12,
  orangeLight: 13,
  crimson: 14,
  brightRed: 15,
  orange: 16,
  amber: 17,
  yellow: 18,
  wine: 19,
  rust: 20,
  copper: 21,
  sandDark: 22,
  sand: 23,
  oliveDark: 24,
  olive: 25,
  moss: 26,
  lime: 27,
  paleYellow: 28,
  forest: 29,
  green: 30,
  brightGreen: 31,
  leaf: 32,
  paleLime: 33,
  charcoal: 34,
  darkSage: 35,
  sageDark: 36,
  sage: 37,
  sageLight: 38,
  tealDark: 39,
  teal: 40,
  aqua: 41,
  aquaLight: 42,
  foam: 43,
  navy: 44,
  indigo: 45,
  blue: 46,
  sky: 47,
  skyLight: 48,
  plumDark: 49,
  purple: 50,
  violet: 51,
  lavender: 52,
  pinkPale: 53,
  roseDark: 54,
  rose: 55,
  pink: 56,
  pinkLight: 57,
  magentaDark: 58,
  magenta: 59,
  hotPink: 60,
  salmon: 61,
  peach: 62,
  peachLight: 63,
  /** Team ramp (swapped per player). */
  team0: 64,
  team1: 65,
  team2: 66,
  team3: 67,
} as const;

/** A 4-shade team ramp (dark → light) of master indices. */
export interface RampDef {
  id: number;
  name: string;
  /** Master palette indices, dark → light; replaces TEAM_RAMP_BASE..TEAM_RAMP_BASE+3. */
  indices: readonly [number, number, number, number];
  /**
   * Pattern marker for colorblind accessibility (§18.9): roof stripes / unit pennants use this shape id so
   * color is never the only signal. 0 none, 1 stripes, 2 chevrons, 3 dots, 4 cross, 5 diamond, ...
   */
  marker: number;
}

/**
 * 12 player ramps (§18.9). Chosen so each ramp's two mid shades (the ones most team pixels use) are unique
 * across all ramps, luminance rises monotonically dark → light, and hue families are spread around the wheel
 * (red/orange/yellow/lime/green/teal/cyan/blue/purple/pink + white and brown as luminance-distinct options).
 */
export const PLAYER_RAMPS: readonly RampDef[] = [
  { id: 0, name: 'Red', indices: [10, 14, 15, 61], marker: 0 },
  { id: 1, name: 'Blue', indices: [44, 45, 46, 47], marker: 1 },
  { id: 2, name: 'Green', indices: [29, 30, 31, 32], marker: 2 },
  { id: 3, name: 'Yellow', indices: [24, 17, 18, 28], marker: 3 },
  { id: 4, name: 'Orange', indices: [20, 21, 16, 23], marker: 4 },
  { id: 5, name: 'Cyan', indices: [39, 40, 48, 9], marker: 5 },
  { id: 6, name: 'Purple', indices: [49, 50, 51, 52], marker: 6 },
  { id: 7, name: 'Pink', indices: [58, 56, 57, 53], marker: 7 },
  { id: 8, name: 'Teal', indices: [35, 41, 42, 43], marker: 8 },
  { id: 9, name: 'White', indices: [2, 7, 8, 9], marker: 9 },
  { id: 10, name: 'Brown', indices: [24, 3, 4, 63], marker: 10 },
  { id: 11, name: 'Lime', indices: [25, 26, 27, 28], marker: 11 },
];

/** Ramp used for neutral (owner −1) structures and units: dark slate greys. */
export const NEUTRAL_RAMP: RampDef = { id: 12, name: 'Neutral', indices: [34, 1, 2, 6], marker: 0 };

/** All ramps addressable by id: 0..11 players, 12 neutral. */
export const ALL_RAMPS: readonly RampDef[] = [...PLAYER_RAMPS, NEUTRAL_RAMP];
export const NEUTRAL_RAMP_ID = NEUTRAL_RAMP.id;

// --------------------------------------------------------------------------------------------- color helpers

export function rgbR(rgb: number): number {
  return (rgb >>> 16) & 0xff;
}
export function rgbG(rgb: number): number {
  return (rgb >>> 8) & 0xff;
}
export function rgbB(rgb: number): number {
  return rgb & 0xff;
}

/** RGB (0xRRGGBB) of a palette index, including the team ramp placeholders. Throws on invalid indices. */
export function paletteRGB(index: number): number {
  if (index >= 0 && index < MASTER_COUNT) return MASTER_PALETTE[index];
  if (index >= TEAM_RAMP_BASE && index < PALETTE_SIZE) return TEAM_RAMP_SOURCE[index - TEAM_RAMP_BASE];
  throw new Error(`Not a palette index: ${index}`);
}

/** '#rrggbb' for a palette index. */
export function paletteHex(index: number): string {
  return `#${paletteRGB(index).toString(16).padStart(6, '0')}`;
}

/** Parse '#rgb', '#rrggbb' or 'rrggbb' to 0xRRGGBB. */
export function parseHex(hex: string): number {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new Error(`Bad hex color: ${hex}`);
  return parseInt(h, 16);
}

/** Relative luminance-ish brightness 0..255 (integer Rec.601 weights). */
export function luma(rgb: number): number {
  return (rgbR(rgb) * 299 + rgbG(rgb) * 587 + rgbB(rgb) * 114 + 500) / 1000;
}

/** Perceptual-ish squared distance ("redmean" weighting), integer math. */
export function colorDistance(a: number, b: number): number {
  const r1 = rgbR(a);
  const r2 = rgbR(b);
  const rmean = (r1 + r2) >> 1;
  const dr = r1 - r2;
  const dg = rgbG(a) - rgbG(b);
  const db = rgbB(a) - rgbB(b);
  return (((512 + rmean) * dr * dr) >> 8) + 4 * dg * dg + (((767 - rmean) * db * db) >> 8);
}

/**
 * Nearest master palette index for an RGB color (0xRRGGBB). Ties resolve to the lower index.
 * `candidates` restricts the search (e.g. only colors darker than X).
 */
export function nearestPaletteIndex(rgb: number, candidates?: readonly number[]): number {
  let best = -1;
  let bestD = Infinity;
  const n = candidates ? candidates.length : MASTER_COUNT;
  for (let k = 0; k < n; k++) {
    const i = candidates ? candidates[k] : k;
    const d = colorDistance(rgb, MASTER_PALETTE[i]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Quantize a '#rrggbb' string (e.g. a faction palette from data/factions) to the nearest master index. */
export function quantizeHex(hex: string): number {
  return nearestPaletteIndex(parseHex(hex));
}

/** Quantize a whole faction palette (§15 headers; not all faction hexes are on-palette). */
export function quantizePalette(hexes: readonly string[]): number[] {
  return hexes.map(quantizeHex);
}

export function isTeamIndex(index: number): boolean {
  return index >= TEAM_RAMP_BASE && index < PALETTE_SIZE;
}

/** Replace a team-ramp index with the given ramp's master index; other indices pass through. */
export function swapTeamIndex(index: number, ramp: RampDef): number {
  return isTeamIndex(index) ? ramp.indices[index - TEAM_RAMP_BASE] : index;
}

/** Ramp by id (0..11 players, 12 neutral). Out-of-range ids wrap onto the player ramps. */
export function rampById(id: number): RampDef {
  if (id === NEUTRAL_RAMP_ID) return NEUTRAL_RAMP;
  const n = PLAYER_RAMPS.length;
  return PLAYER_RAMPS[((id % n) + n) % n];
}

/**
 * Index → packed RGBA (little-endian 0xAABBGGRR, i.e. bytes R,G,B,A in memory) for fast Uint32 blits into
 * ImageData / texture buffers. 256 entries; TRANSPARENT and unused slots are 0 (fully transparent).
 * Team indices map to the magenta source colors; use `rampLUT32` for a swapped table.
 */
export const PALETTE_RGBA32: Uint32Array = buildLUT32(null);

/** Packed RGBA LUT (see PALETTE_RGBA32) with the team ramp swapped for `ramp`. */
export function rampLUT32(ramp: RampDef | null): Uint32Array {
  return buildLUT32(ramp);
}

function packABGR(rgb: number): number {
  return ((0xff << 24) | (rgbB(rgb) << 16) | (rgbG(rgb) << 8) | rgbR(rgb)) >>> 0;
}

function buildLUT32(ramp: RampDef | null): Uint32Array {
  const lut = new Uint32Array(256);
  for (let i = 0; i < PALETTE_SIZE; i++) {
    const src = ramp ? swapTeamIndex(i, ramp) : i;
    lut[i] = packABGR(paletteRGB(src));
  }
  return lut;
}

/** RGB → palette index map for decoding images (exact matches only). Includes team ramp colors. */
export function exactIndexOf(rgb: number): number {
  const i = EXACT_INDEX.get(rgb & 0xffffff);
  return i === undefined ? -1 : i;
}
const EXACT_INDEX = new Map<number, number>();
for (let i = 0; i < PALETTE_SIZE; i++) EXACT_INDEX.set(paletteRGB(i), i);

// --------------------------------------------------------------------------------------------- LUTs

/** Build a darkening LUT: each index maps to the nearest strictly-darker master color of a scaled target. */
function buildDarkenLUT(mr: number, mg: number, mb: number): Uint8Array {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = i;
  for (let i = 0; i < MASTER_COUNT; i++) {
    const c = MASTER_PALETTE[i];
    const target =
      (Math.min(255, Math.round(rgbR(c) * mr)) << 16) |
      (Math.min(255, Math.round(rgbG(c) * mg)) << 8) |
      Math.min(255, Math.round(rgbB(c) * mb));
    const darker: number[] = [];
    const l = luma(c);
    for (let j = 0; j < MASTER_COUNT; j++) if (luma(MASTER_PALETTE[j]) < l || j === SHROUD_INDEX) darker.push(j);
    lut[i] = i === SHROUD_INDEX ? SHROUD_INDEX : nearestPaletteIndex(target, darker);
  }
  // Team indices darken within the ramp (applied before the ramp swap).
  lut[TEAM_RAMP_BASE] = TEAM_RAMP_BASE;
  for (let k = 1; k < 4; k++) lut[TEAM_RAMP_BASE + k] = TEAM_RAMP_BASE + k - 1;
  lut[TRANSPARENT] = TRANSPARENT;
  return lut;
}

/** Fog-of-war darkening (§12.1 "explored but not visible", §21.7 step 6): index → darker, slightly cooler index. */
export const FOG_LUT: Uint8Array = buildDarkenLUT(0.5, 0.5, 0.62);
/** Night tint (§12.7): darker and bluer. */
export const NIGHT_LUT: Uint8Array = buildDarkenLUT(0.55, 0.62, 0.9);
/** Dithered-shadow darkening used for unit/structure shadows (§19.1 rule 8). */
export const SHADOW_LUT: Uint8Array = buildDarkenLUT(0.6, 0.6, 0.7);

/** Apply a LUT n times (e.g. deep fog = FOG twice). */
export function lutPower(lut: Uint8Array, n: number): Uint8Array {
  const out = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let v = i;
    for (let k = 0; k < n; k++) v = lut[v];
    out[i] = v;
  }
  return out;
}

/**
 * LUT as an RGB table (256 × 0xRRGGBB of the mapped color) — handy for building a GPU LUT texture where the
 * shader looks up by source color index.
 */
export function lutToRGB(lut: Uint8Array): Uint32Array {
  const out = new Uint32Array(256);
  for (let i = 0; i < PALETTE_SIZE; i++) out[i] = paletteRGB(lut[i]);
  return out;
}

/** 4×4 ordered Bayer matrix (values 0..15) for dithered transparency, shadows and fog edges (§19.1 rule 8). */
export const BAYER4: readonly number[] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** True if pixel (x, y) is "on" for a coverage level 0..16 (0 = none, 16 = all). */
export function bayerOn(x: number, y: number, level: number): boolean {
  return BAYER4[(y & 3) * 4 + (x & 3)] < level;
}
