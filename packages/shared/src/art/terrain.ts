// Placeholder terrain (§19.2: 16×16 tiles; §19.4 palette cycling is a renderer concern): 4 seeded variations
// per terrain type, simple 16-tile Wang edge overlays for water / cliff / sand / snow (+ ice and lava), and ore
// overlays per Ore type (data/terrain.ts ORE_COLOR). All colors are master-palette indices.
//
// Edge overlay contract: for a tile that is NOT terrain X, compute mask = N·1 | E·2 | S·4 | W·8 over its four
// neighbours that ARE X, and draw frame `mask` of `edge/<X>` on top of the tile. Frame 0 is empty.

import { T, TERRAIN, Ore, ORE_COLOR } from '../data/terrain';
import { P } from '../data/palette';
import { createImage, dither, line, setPx, getPx, CLEAR, type IndexedImage } from './image';
import { hash2, hashString } from './rng';
import { buildSheet } from './sheet';
import { hiColor, sideColor } from './stack';
import { oreKey, terrainEdgeKey, terrainKey, type SpriteSheet } from './types';

export const TILE = 16;
export const TERRAIN_VARIANTS = 4;
/** Terrains that get Wang edge overlays. */
export const EDGE_TERRAINS: readonly T[] = [T.ShallowWater, T.DeepWater, T.Cliff, T.Sand, T.Snow, T.ThickIce, T.Lava];

export const WANG_N = 1;
export const WANG_E = 2;
export const WANG_S = 4;
export const WANG_W = 8;

/** Wang mask from "neighbour is X" flags (see contract above). */
export function wangMask(n: boolean, e: boolean, s: boolean, w: boolean): number {
  return (n ? WANG_N : 0) | (e ? WANG_E : 0) | (s ? WANG_S : 0) | (w ? WANG_W : 0);
}

type Painter = (img: IndexedImage, v: number, seed: number) => void;

function fill(img: IndexedImage, c: number): void {
  img.px.fill(c);
}

/** Noise speckle: each pixel takes `c` with probability p/256 (stateless hash → deterministic). */
function speckle(img: IndexedImage, seed: number, c: number, p: number): void {
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) if (hash2(x, y, seed) < p) setPx(img, x, y, c);
}

/** Scatter n small features at hashed positions. */
function scatter(n: number, seed: number, fn: (x: number, y: number, k: number) => void): void {
  for (let k = 0; k < n; k++) fn(hash2(k, 7, seed) % TILE, hash2(k, 13, seed) % TILE, k);
}

function blob(img: IndexedImage, cx: number, cy: number, r: number, base: number, wrap = true): void {
  // Round canopy/rock lit from the top-left; wraps around tile edges so tiles stay seamless.
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 > r * r + r * 0.5) continue;
      let x = cx + dx;
      let y = cy + dy;
      if (wrap) {
        x = (x + TILE) % TILE;
        y = (y + TILE) % TILE;
      }
      const lit = dx + dy;
      const c = d2 > (r - 1) * (r - 1) + r * 0.5 ? (lit < 0 ? base : sideColor(base)) : lit < -r * 0.6 ? hiColor(base) : lit > r * 0.6 ? sideColor(base) : base;
      setPx(img, x, y, c);
    }
  }
}

const PAINTERS: Partial<Record<T, Painter>> = {
  [T.Grass]: (img, _v, s) => {
    fill(img, P.green);
    speckle(img, s, P.forest, 30);
    speckle(img, s + 1, P.brightGreen, 22);
    scatter(4, s, (x, y) => {
      setPx(img, x, y, P.leaf);
      setPx(img, x + 1, y - 1, P.brightGreen);
      setPx(img, x - 1, y - 1, P.brightGreen);
    });
  },
  [T.Dirt]: (img, _v, s) => {
    fill(img, P.copper);
    speckle(img, s, P.rust, 40);
    speckle(img, s + 1, P.sandDark, 18);
    scatter(3, s, (x, y) => {
      setPx(img, x, y, P.tan);
      setPx(img, x + 1, y, P.dustRose);
    });
  },
  [T.Road]: (img, _v, s) => {
    fill(img, P.slate);
    speckle(img, s, P.night, 26);
    speckle(img, s + 1, P.plumGrey, 30);
    if (hash2(1, 1, s) < 100) {
      let x = hash2(2, 2, s) % TILE;
      for (let y = 0; y < TILE; y++) {
        if (hash2(x, y, s) < 120) setPx(img, x, y, P.night);
        x += (hash2(y, 3, s) % 3) - 1;
      }
    }
  },
  [T.Sand]: (img, v, s) => {
    fill(img, P.sand);
    speckle(img, s, P.paleYellow, 14);
    for (let row = (v * 3) % 5; row < TILE; row += 5) {
      for (let x = 0; x < TILE; x++) if (hash2(x, row, s) < 200) setPx(img, x, row + ((x >> 2) % 2), P.sandDark);
    }
  },
  [T.DarkSand]: (img, v, s) => {
    fill(img, P.sandDark);
    speckle(img, s, P.sand, 18);
    for (let row = (v * 2) % 6; row < TILE; row += 6) for (let x = 0; x < TILE; x++) if (hash2(x, row, s) < 180) setPx(img, x, row + ((x >> 2) % 2), P.copper);
  },
  [T.Snow]: (img, _v, s) => {
    fill(img, P.mist);
    speckle(img, s, P.white, 40);
    scatter(3, s, (x, y) => {
      setPx(img, x, y, P.steel);
      setPx(img, x + 1, y, P.steel);
    });
  },
  [T.Mud]: (img, _v, s) => {
    fill(img, P.oliveDark);
    speckle(img, s, P.olive, 26);
    scatter(2, s, (x, y) => {
      for (let k = -2; k <= 2; k++) setPx(img, (x + k + TILE) % TILE, y, P.ink);
      setPx(img, x - 1, y - 1, P.olive);
    });
  },
  [T.ShallowWater]: (img, _v, s) => {
    fill(img, P.sky);
    speckle(img, s, P.blue, 30);
    scatter(4, s, (x, y) => {
      setPx(img, x, y, P.skyLight);
      setPx(img, (x + 1) % TILE, y, P.skyLight);
      setPx(img, (x + 2) % TILE, y, P.skyLight);
    });
  },
  [T.DeepWater]: (img, _v, s) => {
    fill(img, P.blue);
    speckle(img, s, P.indigo, 50);
    scatter(3, s, (x, y) => {
      setPx(img, x, y, P.sky);
      setPx(img, (x + 1) % TILE, y, P.sky);
    });
  },
  [T.ThinIce]: (img, _v, s) => {
    fill(img, P.skyLight);
    speckle(img, s, P.sky, 34);
    let x = hash2(0, 0, s) % TILE;
    for (let y = 0; y < TILE; y++) {
      setPx(img, x, y, P.white);
      x = (x + (hash2(y, 1, s) % 3) - 1 + TILE) % TILE;
    }
  },
  [T.ThickIce]: (img, _v, s) => {
    fill(img, P.foam);
    speckle(img, s, P.skyLight, 46);
    speckle(img, s + 1, P.white, 20);
    scatter(2, s, (x, y) => line(img, x, y, x + 3, y + 1, P.sky));
  },
  [T.Forest]: (img, _v, s) => {
    fill(img, P.forest);
    blob(img, 4 + (hash2(1, 0, s) % 3), 4 + (hash2(2, 0, s) % 3), 4, P.green);
    blob(img, 11 + (hash2(3, 0, s) % 3), 7 + (hash2(4, 0, s) % 3), 4, P.green);
    blob(img, 5 + (hash2(5, 0, s) % 4), 12 + (hash2(6, 0, s) % 2), 3, P.brightGreen);
  },
  [T.TallGrass]: (img, _v, s) => {
    fill(img, P.brightGreen);
    for (let x = 0; x < TILE; x++) {
      const y = hash2(x, 0, s) % TILE;
      const h = 2 + (hash2(x, 1, s) % 3);
      for (let k = 0; k < h; k++) setPx(img, x, (y - k + TILE) % TILE, k === h - 1 ? P.paleLime : P.leaf);
      setPx(img, x, (y + 1) % TILE, P.green);
    }
  },
  [T.Rubble]: (img, _v, s) => {
    fill(img, P.sageDark);
    speckle(img, s, P.darkSage, 40);
    scatter(4, s, (x, y, k) => blob(img, x, y, 1 + (k % 2), k % 2 ? P.lavGrey : P.steel));
  },
  [T.Cliff]: (img, v, s) => {
    fill(img, P.night);
    for (let y = (v % 3) + 1; y < TILE; y += 4) for (let x = 0; x < TILE; x++) setPx(img, x, y, hash2(x, y, s) < 60 ? P.ink : P.slate);
    speckle(img, s, P.ink, 30);
    scatter(3, s, (x, y) => setPx(img, x, y, P.plumGrey));
  },
  [T.Ramp]: (img, _v, s) => {
    fill(img, P.tan);
    for (let y = 1; y < TILE; y += 4) for (let x = 0; x < TILE; x++) setPx(img, x, y, P.dustRose);
    speckle(img, s, P.sandDark, 14);
  },
  [T.Lava]: (img, _v, s) => {
    fill(img, P.rust);
    speckle(img, s, P.bloodDark, 60);
    let x = hash2(0, 0, s) % TILE;
    for (let y = 0; y < TILE; y++) {
      setPx(img, x, y, P.yellow);
      setPx(img, (x + 1) % TILE, y, P.orange);
      x = (x + (hash2(y, 2, s) % 3) - 1 + TILE) % TILE;
    }
    scatter(5, s, (px, py) => setPx(img, px, py, P.orange));
  },
  [T.Vent]: (img, _v, s) => {
    fill(img, P.charcoal);
    speckle(img, s, P.ink, 40);
    blob(img, 8, 8, 4, P.red, false);
    blob(img, 8, 8, 2, P.ink, false);
    setPx(img, 7, 7, P.orange);
  },
  [T.Rail]: (img, v, s) => {
    fill(img, P.sageDark);
    speckle(img, s, P.lavGrey, 50);
    const vertical = v >= 2;
    for (let k = 1; k < TILE; k += 3) {
      for (let t = 2; t < 14; t++) setPx(img, vertical ? t : k, vertical ? k : t, P.rust);
    }
    for (const r of [4, 11]) for (let t = 0; t < TILE; t++) setPx(img, vertical ? r : t, vertical ? t : r, P.steel);
  },
  [T.RailCrossing]: (img, _v, s) => {
    fill(img, P.slate);
    speckle(img, s, P.plumGrey, 30);
    for (const r of [4, 11]) for (let t = 0; t < TILE; t++) setPx(img, t, r, P.steel);
    for (let t = 0; t < TILE; t += 4) for (let k = 0; k < 2; k++) setPx(img, t + k, 7, P.yellow);
  },
  [T.RubberTree]: (img, _v, s) => {
    fill(img, P.forest);
    blob(img, 5 + (hash2(1, 0, s) % 3), 6, 4, P.leaf);
    blob(img, 12, 11 + (hash2(2, 0, s) % 2), 3, P.brightGreen);
    setPx(img, 5, 11, P.rust);
    setPx(img, 5, 12, P.white); // latex drip
  },
  [T.Ash]: (img, _v, s) => {
    fill(img, P.darkSage);
    speckle(img, s, P.charcoal, 50);
    speckle(img, s + 1, P.sageDark, 24);
    speckle(img, s + 2, P.redOrange, 3);
  },
  [T.Basalt]: (img, _v, s) => {
    fill(img, P.charcoal);
    speckle(img, s, P.night, 34);
    for (let y = 0; y < TILE; y += 5) for (let x = 0; x < TILE; x++) if ((x + y) % 8 < 6) setPx(img, x, y + ((x >> 3) & 1), P.ink);
  },
  [T.SaltFlat]: (img, _v, s) => {
    fill(img, P.sageLight);
    speckle(img, s, P.mist, 50);
    for (let y = 2; y < TILE; y += 6) for (let x = 0; x < TILE; x++) if (hash2(x, y, s) < 120) setPx(img, x, y + ((x >> 2) & 1), P.sage);
  },
  [T.Metal]: (img, v, s) => {
    fill(img, P.lavGrey);
    for (let t = 0; t < TILE; t++) {
      setPx(img, t, 0, P.slate);
      setPx(img, 0, t, P.slate);
      setPx(img, t, 15, P.steel);
    }
    for (const [x, y] of [[2, 2], [13, 2], [2, 13], [13, 13]] as const) setPx(img, x, y, P.mist);
    if (v % 2 === 1) for (let t = 3; t < 13; t++) setPx(img, t, 8, P.plumGrey);
    speckle(img, s, P.plumGrey, 10);
  },
  [T.Ruins]: (img, _v, s) => {
    fill(img, P.slate);
    speckle(img, s, P.night, 30);
    const x0 = 2 + (hash2(0, 1, s) % 4);
    for (let x = x0; x < 14; x++) {
      setPx(img, x, 4, P.mist);
      setPx(img, x, 5, P.plumGrey);
    }
    for (let y = 4; y < 13; y++) {
      setPx(img, x0, y, P.steel);
      setPx(img, x0 + 1, y, P.plumGrey);
    }
    scatter(3, s, (x, y) => setPx(img, x, y, P.steel));
  },
  [T.Scorch]: (img, _v, s) => {
    fill(img, P.night);
    speckle(img, s, P.ink, 90);
    speckle(img, s + 1, P.slate, 20);
  },
};

function terrainTile(t: T, v: number): IndexedImage {
  const img = createImage(TILE, TILE);
  const seed = (hashString(`tile:${t}`) + v * 7919) >>> 0;
  const painter = PAINTERS[t];
  if (painter) painter(img, v, seed);
  else {
    fill(img, TERRAIN[t]?.color ?? P.ink);
    speckle(img, seed, sideColor(TERRAIN[t]?.color ?? P.ink), 40);
  }
  return img;
}

/** Base color and rim colors per edge terrain. */
const EDGE_STYLE: Partial<Record<T, { base: number; rim: number; dark?: number }>> = {
  [T.ShallowWater]: { base: P.sky, rim: P.foam },
  [T.DeepWater]: { base: P.blue, rim: P.sky },
  [T.Cliff]: { base: P.night, rim: P.ink, dark: P.slate },
  [T.Sand]: { base: P.sand, rim: P.sandDark },
  [T.Snow]: { base: P.mist, rim: P.white, dark: P.steel },
  [T.ThickIce]: { base: P.foam, rim: P.white },
  [T.Lava]: { base: P.orange, rim: P.yellow, dark: P.rust },
};

function edgeFrame(t: T, mask: number): IndexedImage {
  const img = createImage(TILE, TILE);
  const st = EDGE_STYLE[t];
  if (!st || mask === 0) return img;
  const seed = hashString(`edge:${t}`);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      let d = 99;
      if (mask & WANG_N) d = Math.min(d, y);
      if (mask & WANG_E) d = Math.min(d, TILE - 1 - x);
      if (mask & WANG_S) d = Math.min(d, TILE - 1 - y);
      if (mask & WANG_W) d = Math.min(d, x);
      // Jagged border depth 2–4 px from a coarse hash along the edge (same along a shared edge).
      const depth = 2 + (hash2(x >> 1, y >> 1, seed) % 3);
      if (d < depth - 1) setPx(img, x, y, st.base);
      else if (d === depth - 1) setPx(img, x, y, st.rim);
      else if (d === depth && st.dark !== undefined && dither(x, y, 8)) setPx(img, x, y, st.dark);
    }
  }
  return img;
}

function oreFrame(ore: Ore, v: number): IndexedImage {
  const img = createImage(TILE, TILE);
  const seed = (hashString(`ore:${ore}`) + v * 104729) >>> 0;
  const base = ORE_COLOR[ore] ?? P.steel;
  const n = 4 + (hash2(v, 0, seed) % 3);
  for (let k = 0; k < n; k++) {
    const cx = 2 + (hash2(k, 1, seed) % 12);
    const cy = 2 + (hash2(k, 2, seed) % 12);
    if (ore === Ore.Aetherite) {
      // Crystal shards: vertical, bright, with a white tip.
      const h = 3 + (k % 3);
      for (let j = 0; j < h; j++) {
        setPx(img, cx, cy - j, j === h - 1 ? P.white : base);
        setPx(img, cx + 1, cy - j + 1, P.lavender);
      }
      continue;
    }
    if (ore === Ore.Scrap) {
      setPx(img, cx, cy, P.lavGrey);
      setPx(img, cx + 1, cy, P.steel);
      setPx(img, cx, cy + 1, P.rust);
      setPx(img, cx + 1, cy + 1, P.plumGrey);
      continue;
    }
    const c = ore === Ore.Coal ? P.ink : base;
    const hi = ore === Ore.Coal ? P.slate : hiColor(base);
    const lo = ore === Ore.Coal ? P.ink : sideColor(base);
    setPx(img, cx, cy, hi);
    setPx(img, cx + 1, cy, c);
    setPx(img, cx, cy + 1, c);
    setPx(img, cx + 1, cy + 1, lo);
    if (k % 2 === 0) setPx(img, cx + 2, cy + 1, lo);
  }
  // Dark 1-px rim under each chunk for contrast against any terrain.
  const out = createImage(TILE, TILE);
  out.px.set(img.px);
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) if (getPx(img, x, y) === CLEAR && getPx(img, x, y - 1) !== CLEAR) setPx(out, x, y, P.ink);
  return out;
}

export function terrainSheets(): SpriteSheet[] {
  const sheets: SpriteSheet[] = [];
  for (let t = 0; t < T.Count; t++) {
    sheets.push(
      buildSheet(
        { key: terrainKey(t), kind: 'terrain', w: TILE, h: TILE, dirs: 1, mirror: false, anims: { var: TERRAIN_VARIANTS }, anchor: { x: 0, y: 0 }, fps: 8, meta: { terrain: t } },
        (_a, _d, f) => terrainTile(t as T, f),
      ),
    );
  }
  for (const t of EDGE_TERRAINS) {
    sheets.push(
      buildSheet({ key: terrainEdgeKey(t), kind: 'edge', w: TILE, h: TILE, dirs: 1, mirror: false, anims: { mask: 16 }, anchor: { x: 0, y: 0 }, fps: 8, meta: { terrain: t } }, (_a, _d, f) =>
        edgeFrame(t, f),
      ),
    );
  }
  for (let o = 1; o < ORE_COLOR.length; o++) {
    sheets.push(
      buildSheet({ key: oreKey(o), kind: 'ore', w: TILE, h: TILE, dirs: 1, mirror: false, anims: { var: 3 }, anchor: { x: 0, y: 0 }, fps: 8, meta: { ore: o } }, (_a, _d, f) => oreFrame(o as Ore, f)),
    );
  }
  return sheets;
}
