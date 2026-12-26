// BULWARK (§15.6): granite grey, steel blue, banners; blocky stone with battlements.
import { P } from '../../data/palette';
import { fillRect, line, setPx } from '../image';
import { GLOW_HOT, T1, T2, T3, lights, pad, type Builder, type FactionLooks } from '../parts';
import { mat, vbox, vset, type Voxels } from '../stack';

const BLUE = P.indigo;

/** A block of masonry: courses of stones three high, every other course shifted, on all sides so that it can be turned. */
function stone(v: Voxels, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, color: number = P.steel, joint: number = P.lavGrey): void {
  for (let z = z0; z < z1; z++) {
    const course = Math.floor((z - z0) / 3);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const along = y === y0 || y === y1 - 1 ? x - x0 : y - y0;
        const gap = z < z1 - 1 && ((z - z0) % 3 === 2 || (along + (course % 2) * 3) % 6 === 5);
        vset(v, x, y, z, mat(gap ? joint : color));
      }
    }
  }
}

/** Where the teeth of battlements stand between a and b: six wide with gaps of two, half ones at the ends, so that the walls of a row make one. */
function teeth(a: number, b: number): [number, number][] {
  const n = Math.max(1, Math.round((b - a) / 8));
  const at = (i: number) => a + Math.round((i * (b - a)) / n);
  return Array.from({ length: n + 1 }, (_, i) => [Math.max(a, at(i) - 3), Math.min(b, at(i) + 3)]);
}

/** Battlements on the rim of a block, `h` high and `deep` thick. */
function battlements(v: Voxels, x0: number, y0: number, x1: number, y1: number, z: number, h: number, color: number = P.mist, deep = 3): void {
  for (const [a, b] of teeth(x0, x1)) for (const y of [y0, y1 - deep]) vbox(v, a, y, z, b, y + deep, z + h, mat(color));
  for (const [a, b] of teeth(y0, y1)) for (const x of [x0, x1 - deep]) vbox(v, x, a, z, x + deep, b, z + h, mat(color));
}

/** A cloth in the owner's colors down a face, along x or along y: `w` wide, `h` long from height `z`, its tail cut in two. */
function banner(v: Voxels, x: number, y: number, z: number, w: number, h: number, along: 'x' | 'y' = 'x'): void {
  for (let k = 0; k < h; k++) {
    for (let i = 0; i < w; i++) {
      if (k >= h - 2 && Math.abs(i - (w - 1) / 2) < k - (h - 3)) continue;
      const m = mat(k === 0 ? P.yellow : i % 3 === 2 ? T2 : T3);
      if (along === 'x') vset(v, x + i, y, z - k, m);
      else vset(v, x, y + i, z - k, m);
    }
  }
}

/** Arrow slits in a south face, a light behind them. */
function slits(v: Voxels, xs: readonly number[], y: number, z: number): void {
  for (const x of xs) {
    vbox(v, x, y, z, x + 1, y + 1, z + 3, mat(P.ink));
    vset(v, x, y, z + 1, GLOW_HOT);
  }
}

// ================================================================================================= walls

/** What its battlements are made of tells one wall from the other. */
const METAL = { copper: P.copper, steel: P.mist, titanium: P.sageLight, rubber: P.charcoal };

/** Bastion Walls: too tall to look over. The large ones have a platform to stand on, marked at its corners. */
const bastion =
  (metal: number): Builder =>
  (b) => {
    b.letter = null;
    const [x1, y0, y1, h] = [b.W, 3, b.H, 8];
    stone(b.v, 0, y0, x1, y1, 0, h);
    battlements(b.v, 0, y0, x1, y1, h, 3, metal);
    if (metal === P.charcoal) for (const [a, e] of teeth(0, x1)) vbox(b.v, a, y1 - 1, h + 1, e, y1, h + 2, mat(P.yellow));
    if (b.W > 16) {
      const [l, t, r, u] = [3, y0 + 3, x1 - 4, y1 - 4];
      for (let y = t; y <= u; y++) {
        for (let x = l; x <= r; x++) {
          const slab = (y - t) % 7 === 6 || (x - l + (Math.floor((y - t) / 7) % 2) * 4) % 9 === 8;
          const [dx, dy] = [Math.min(x - l, r - x) - 1, Math.min(y - t, u - y) - 1];
          const mark = (dx === 0 && dy >= 0 && dy < 6) || (dy === 0 && dx >= 0 && dx < 6);
          vset(b.v, x, y, h - 1, 0);
          vset(b.v, x, y, h - 2, mat(mark ? T2 : slab ? P.lavGrey : P.steel));
        }
      }
    }
    // Behind a tooth each, so that they don't show through the gaps of a wall in front.
    for (let x = 5; x < x1; x += 16) banner(b.v, x, y1 - 1, h - 1, 6, 8);
  };

// ================================================================================================= buildings

/** Keep Tower: tall and narrow on a stepped base, long banners down its front. */
const keepTower: Builder = (b) => {
  b.letter = null;
  stone(b.v, 2, 14, 30, 31, 0, 3, P.lavGrey, P.plumGrey);
  stone(b.v, 4, 16, 28, 30, 3, 6);
  stone(b.v, 7, 18, 25, 29, 6, 22);
  vbox(b.v, 6, 17, 20, 26, 30, 23, mat(BLUE));
  for (let x = 7; x < 25; x += 3) vbox(b.v, x, 29, 18, x + 1, 30, 20, mat(P.steel)); // what the crown rests on
  battlements(b.v, 6, 17, 26, 30, 23, 2);
  slits(b.v, [15, 16], 28, 15);
  vbox(b.v, 13, 29, 3, 19, 30, 10, mat(BLUE));
  vbox(b.v, 14, 29, 3, 18, 30, 9, mat(P.ink));
  for (const x of [8, 19]) banner(b.v, x, 28, 19, 5, 13);
  lights(b, [[6, 17, 25], [25, 17, 25]]);
};

/** Gatehouse: a tower at either end, and a portcullis below the walk between them. Banners on every side, as it can be turned. */
const gatehouse: Builder = (b) => {
  b.letter = null;
  const [w, y0, y1, h] = [14, 5, 16, 11];
  stone(b.v, w, 7, b.W - w, 15, 7, 9);
  battlements(b.v, w, 7, b.W - w, 15, 9, 1, P.mist, 2);
  vbox(b.v, w, 8, 0, b.W - w, 14, 7, mat(P.ink));
  for (let x = w; x < b.W - w; x++) for (let z = 0; z < 7; z++) if ((x - w) % 3 === 1 || z % 3 === 2) for (const y of [8, 13]) vset(b.v, x, y, z, mat(P.steel));
  for (const x of [0, b.W - w]) {
    stone(b.v, x, y0, x + w, y1, 0, h);
    battlements(b.v, x, y0, x + w, y1, h, 2);
    for (const y of [y0, y1 - 1]) banner(b.v, x + 4, y, h - 1, 6, 10);
    for (const side of [x, x + w - 1]) banner(b.v, side, y0 + 3, h - 1, 5, 10, 'y');
  }
};

/** Keep: a castle of its own: walls between four towers, and the great hall in the middle under a flag. */
const keep: Builder = (b) => {
  b.letter = null;
  pad(b, 1, P.plumGrey);
  stone(b.v, 4, 12, 44, 45, 1, 10);
  vbox(b.v, 7, 15, 3, 41, 42, 10, 0);
  battlements(b.v, 4, 12, 44, 45, 10, 2);
  stone(b.v, 14, 18, 34, 34, 3, 20);
  vbox(b.v, 13, 17, 18, 35, 35, 20, mat(BLUE));
  battlements(b.v, 13, 17, 35, 35, 20, 2);
  slits(b.v, [23, 24], 33, 13);
  for (const x of [15, 28]) banner(b.v, x, 33, 17, 5, 9);
  for (const x of [1, 36]) {
    for (const y of [9, 35]) {
      stone(b.v, x, y, x + 11, y + 11, 1, 14);
      battlements(b.v, x, y, x + 11, y + 11, 14, 2);
    }
    banner(b.v, x + 2, 45, 13, 7, 11);
  }
  vbox(b.v, 19, 44, 1, 29, 45, 9, mat(BLUE));
  vbox(b.v, 20, 44, 1, 28, 45, 8, mat(P.ink));
  for (let x = 21; x < 28; x += 2) vbox(b.v, x, 44, 1, x + 1, 45, 8, mat(P.steel));
  b.decoTop = 6;
  b.decos.push((img, f, ts) => {
    const [x, y] = ts(24, 26, 20);
    line(img, x, y, x, y - 13, P.lavGrey);
    setPx(img, x, y - 14, P.yellow);
    // The flag's folds run along it.
    for (let i = 0; i < 11; i++) fillRect(img, x + 1 + i, y - 13 + (Math.floor((i + f * 3) / 3) % 2), 1, 7, [T3, T2, T1][Math.floor((i + f * 3) / 2) % 3]);
  });
};

export const BULWARK_LOOKS: FactionLooks = {
  buildings: {
    bastion_copper_wall: bastion(METAL.copper),
    bastion_large_copper_wall: bastion(METAL.copper),
    bastion_steel_wall: bastion(METAL.steel),
    bastion_large_steel_wall: bastion(METAL.steel),
    bastion_titanium_wall: bastion(METAL.titanium),
    bastion_rubber_bumper: bastion(METAL.rubber),
    keep_tower: keepTower,
    gatehouse,
    keep,
  },
};
