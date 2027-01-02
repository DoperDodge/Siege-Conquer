// BULWARK (§15.6): granite grey, steel blue, banners; blocky stone with battlements.
import type { UnitDef } from '../../data/types';
import { P } from '../../data/palette';
import { fillRect, line, setPx, type IndexedImage } from '../image';
import { GLOW_HOT, T1, T2, T3, lights, pad, treads, type Builder, type FactionLooks, type FigureFrame, type Posts, type UnitModel } from '../parts';
import { mat, vbox, vcyl, voxels, vset, type Voxels } from '../stack';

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

// ================================================================================================= infantry

/** A column of pixels from row `y` down, light to dark. */
function column(img: IndexedImage, x: number, y: number, colors: readonly number[]): void {
  colors.forEach((c, i) => setPx(img, x, y + i, c));
}

/** Shieldwall Trooper: a helmet with a plume, and a tall shield with a cross in its owner's color, held the way it looks. */
function shieldbearer({ img, d, y }: FigureFrame): void {
  const s = d >= 3 && d <= 5 ? -1 : 1;
  setPx(img, 6 - s, y - 1, T2);
  setPx(img, 6, y - 1, T3);
  const [M, S, G] = [P.mist, P.steel, P.lavGrey];
  if (d === 2) {
    [[S, M, T2, M, S], [M, M, T3, M, S], [T3, T2, P.yellow, T2, T1], [M, M, T2, S, S], [S, M, T1, S, G]].forEach((row, r) => row.forEach((c, k) => setPx(img, 4 + k, y + 2 + r, c)));
  } else if (d === 1 || d === 3) {
    [[S, M, T3, M, S], [M, M, T2, M, S], [T3, T2, P.yellow, T2, T1], [M, S, T2, S, G]].forEach((c, k) => column(img, 6 + k * s, y + 3 - (k >> 1), c));
  } else if (d === 0 || d === 4) {
    column(img, 6 + 3 * s, y + 1, [M, M, T3, M, S, G]);
    setPx(img, 6 + 4 * s, y + 3, P.yellow);
    setPx(img, 6 + 2 * s, y + 3, T1);
  } else {
    // From behind: its bare back shows past the shoulders.
    const at = d === 6 ? [-2, 2] : [2 * s, 3 * s];
    at.forEach((k, i) => column(img, 6 + k, y + 1 + (d === 6 ? 0 : i), [S, G, S, G, G]));
  }
}

/** Mortar Team: two of them and a tube: one stands by, a mate kneels. On the march the tube lies on a shoulder. */
function mortarCrew({ img, d, y, step, anim }: FigureFrame): void {
  const s = d >= 3 && d <= 6 ? -1 : 1; // the side the tube stands on
  const mate = 6 - 4 * s;
  for (let k = -1; k <= 1; k++) {
    setPx(img, mate + k, y + 2, k === -1 ? P.mist : P.steel);
    setPx(img, mate + k, y + 3, d < 5 && (d === 2 || k !== -s) ? P.peach : P.lavGrey);
    setPx(img, mate + k, y + 4, [T3, T2, T1][k + 1]);
    setPx(img, mate + k, y + 5, [T2, T1, T1][k + 1]);
  }
  setPx(img, mate - 1, 9, step === 2 ? 255 : P.night);
  setPx(img, mate + 1, 9, step === 1 ? 255 : P.night);
  if (anim === 'walk') {
    for (let k = -1; k <= 4; k++) {
      setPx(img, 6 + k * s, y + 2, k === 4 ? P.ink : P.mist);
      setPx(img, 6 + k * s, y + 3, k === 4 ? P.ink : P.lavGrey);
    }
    return;
  }
  // Base plate, tube, muzzle: it leans the way it fires.
  for (let k = 2; k <= 4; k++) setPx(img, 6 + k * s, 9, P.lavGrey);
  for (let r = 0; r < 5; r++) {
    const k = d === 2 || d === 6 || r > 1 ? 3 : 2;
    setPx(img, 6 + k * s, 8 - r, r === 4 ? P.ink : P.mist);
    setPx(img, 6 + (k + 1) * s, 8 - r, r === 4 ? P.ink : P.steel);
  }
}

/** Sapper: a lamp on the helmet, a pick over the shoulder, charges on its back and one in the hand. */
function sapper({ img, d, y, anim }: FigureFrame): void {
  const s = d >= 3 && d <= 5 ? -1 : 1; // the side of its hand
  if (d >= 5) {
    for (let x = 5; x <= 7; x++) column(img, x, y + 2, [P.brightRed, P.tan, P.crimson]);
  } else {
    setPx(img, d === 2 ? 6 : 6 + s, y, P.paleYellow);
    column(img, 6 - 2 * s, y + 3, [P.brightRed, P.crimson]);
  }
  // The pick: its handle from the hip up behind the shoulder, its head across.
  const at = (k: number) => 6 - k * s;
  setPx(img, at(2), y + 2, P.copper);
  setPx(img, at(3), y + 1, P.copper);
  setPx(img, at(3), y, P.copper);
  for (const [k, r] of [[5, 1], [5, 0], [4, -1], [3, -1], [2, -1], [1, -2]]) setPx(img, at(k), y + r, r < 0 ? P.white : P.steel);
  const hand = 6 + 2 * s;
  if (anim === 'shoot') {
    setPx(img, hand, y + 1, P.peach);
    setPx(img, hand, y + 2, T1);
    return;
  }
  // The charge, its fuse lit.
  setPx(img, hand, y + 3, P.yellow);
  for (const k of [0, s]) column(img, hand + k, y + 4, k ? [P.peachLight, P.tan] : [P.tan, P.copper]);
}

// ================================================================================================== vehicles

/** Rook: the top of a castle's tower on tracks, a tooth on each corner; behind its shield a pair of barrels that look up at the sky. */
function rook(def: UnitDef): UnitModel {
  const v = voxels(9, 8, 7);
  treads(v, 0, 9, 0, 2, 2);
  treads(v, 0, 9, 6, 8, 2);
  vbox(v, 1, 2, 0, 8, 6, 2, mat(P.slate));
  vbox(v, 1, 1, 2, 8, 7, 4, mat(T2));
  vbox(v, 2, 2, 3, 7, 6, 4, mat(P.steel));
  for (const x of [1, 6]) for (const y of [1, 5]) vbox(v, x, y, 4, x + 2, y + 2, 5, mat(P.mist));
  const turret = voxels(9, 8, 7);
  vbox(turret, 1, 2, 4, 5, 6, 5, mat(T2));
  vbox(turret, 2, 2, 5, 4, 6, 6, mat(T3));
  return {
    size: def.sprite.size || 20,
    body: () => v,
    bodyAnims: { move: 2 },
    turret,
    barrels: [-1, 1].map((r) => ({ f0: 1, len: 4, r, z: 4.5, rise: 3, color: P.mist, tip: P.amber })),
  };
}

/** Rampart Walker: a hull on four legs that carries a piece of wall before it, battlements and all; its gun looks over the top. */
function rampartWalker(def: UnitDef): UnitModel {
  const bodyAt = (stride: number): Voxels => {
    const v = voxels(11, 11, 7);
    for (const [x, y] of [[1, 1], [1, 8], [5, 1], [5, 8]] as const) {
      const o = (x === 1) === (y === 1) ? stride : 0;
      vbox(v, x + o, y, 0, x + o + 2, y + 2, 1, mat(P.night));
      vbox(v, x + o, y, 1, x + o + 1, y + 2, 2, mat(P.lavGrey));
    }
    vbox(v, 1, 2, 2, 8, 9, 3, mat(T1));
    vbox(v, 1, 3, 3, 8, 8, 4, mat(T2));
    vbox(v, 7, 0, 1, 10, 11, 4, mat(P.steel));
    vbox(v, 9, 0, 2, 10, 11, 3, mat(T3)); // a band in its owner's color
    for (const [a, b] of [[0, 2], [4, 7], [9, 11]] as const) vbox(v, 8, a, 4, 10, b, 5, mat(P.mist));
    return v;
  };
  const frames = [bodyAt(0), bodyAt(1)];
  const turret = voxels(11, 11, 7);
  vbox(turret, 2, 4, 4, 6, 7, 5, mat(P.lavGrey));
  vset(turret, 3, 5, 4, mat(P.night));
  return {
    size: def.sprite.size || 20,
    body: (_a, f) => frames[f % 2],
    bodyAnims: { move: 2 },
    turret,
    barrels: [{ f0: 0, len: 4, r: 0, z: 5, color: P.slate, tip: P.ink }],
    setUp: { steps: [5, 10, 15, 15].map((wing, i) => rampart(wing, [4, 6, 8, 8][i], i === 3)) },
  };
}

/** The wall it makes of itself: the hull goes down on its legs, and its piece of wall folds out to both sides; teeth and banners last. */
function rampart(wing: number, h: number, done: boolean): Voxels {
  const v = voxels(14, 46, 12);
  for (const [a, b] of [[15 - wing, 15], [31, 31 + wing]] as const) {
    stone(v, 2, a, 12, b, 0, h);
    vbox(v, 5, a, h - 1, 9, b, h, mat(T2)); // the walk along the top
    if (!done) continue;
    battlements(v, 2, a, 12, b, h, 3);
    for (const x of [2, 11]) banner(v, x, a + 5, h - 1, 5, 7, 'y');
  }
  if (done) for (const y of [0, 45]) banner(v, 5, y, h - 1, 4, 7);
  vbox(v, 1, 15, 0, 13, 31, 4, mat(P.lavGrey));
  vbox(v, 2, 16, 4, 12, 30, 5, mat(T1));
  vbox(v, 11, 15, 1, 13, 31, Math.max(5, h - 1), mat(P.steel));
  vbox(v, 12, 15, 2, 13, 31, 3, mat(T3));
  return v;
}

/** Siege Crawler: a short carriage on tracks, a spade behind to hold it: the rest is barrel. */
function siegeCrawler(def: UnitDef): UnitModel {
  const v = voxels(14, 9, 4);
  treads(v, 2, 10, 0, 2, 2);
  treads(v, 2, 10, 7, 9, 2);
  vbox(v, 2, 2, 0, 10, 7, 2, mat(T1));
  vbox(v, 3, 1, 2, 9, 8, 3, mat(T2));
  vbox(v, 1, 2, 0, 2, 7, 2, mat(P.yellow));
  const turret = voxels(14, 9, 6);
  vbox(turret, 4, 2, 3, 7, 7, 4, mat(P.slate));
  vbox(turret, 2, 3, 3, 8, 6, 5, mat(P.lavGrey)); // breech
  return {
    size: def.sprite.size || 20,
    body: () => v,
    bodyAnims: { move: 2 },
    turret,
    barrels: [
      { f0: 0, len: 8, r: 0, z: 3.5, color: P.mist, tip: P.ink },
      { f0: 0, len: 8, r: -1, z: 3.5, color: P.steel, tip: P.steel },
      { f0: 0, len: 8, r: 1, z: 3.5, color: P.steel, tip: P.steel },
    ],
  };
}

/** Bastion Colossus: a castle on tracks: a tower at each corner, a banner down every wall, the great guns turning in the middle. */
function bastionColossus(def: UnitDef): UnitModel {
  const v = voxels(18, 18, 11);
  for (const y of [1, 13]) treads(v, 1, 17, y, y + 4, 3);
  vbox(v, 1, 5, 1, 17, 13, 3, mat(P.slate));
  stone(v, 3, 3, 15, 15, 3, 7, P.mist, P.steel);
  vbox(v, 4, 4, 5, 14, 14, 7, 0);
  vbox(v, 4, 4, 4, 14, 14, 5, mat(P.lavGrey)); // the yard
  battlements(v, 3, 3, 15, 15, 7, 1, P.mist, 1);
  for (const x of [2, 12]) {
    for (const y of [2, 12]) {
      stone(v, x, y, x + 4, y + 4, 3, 8, P.mist, P.steel);
      vbox(v, x, y, 7, x + 4, y + 4, 9, mat(T2));
      vbox(v, x + 1, y + 1, 9, x + 3, y + 3, 10, mat(T3));
    }
  }
  for (const y of [3, 14]) banner(v, 7, y, 6, 4, 4);
  for (const x of [3, 14]) banner(v, x, 7, 6, 4, 4, 'y');
  const turret = voxels(18, 18, 11);
  vcyl(turret, 9, 9, 4, 5, 7, mat(P.steel));
  vcyl(turret, 9, 9, 3.4, 7, 8, mat(BLUE));
  vcyl(turret, 9, 9, 2, 8, 9, mat(P.blue));
  return {
    size: def.sprite.size || 32,
    body: () => v,
    bodyAnims: { move: 2 },
    turret,
    barrels: [-1, 1].map((r) => ({ f0: 3, len: 7, r, z: 7.5, color: P.lavGrey, tip: P.ink })),
    setUp: { steps: [6, 8, 10, 12, 12].map((out, i) => fortress(out, [3, 4, 5, 6, 6][i], i === 4)), gunZ: 11 },
  };
}

/** The fortress it makes of itself: the towers move out to the corners and walls go up between them; in the end a gun stands on each. */
function fortress(out: number, h: number, done: boolean): Voxels {
  const v = voxels(34, 34, 14);
  const [a, b] = [17 - out, 17 + out]; // the middles of the towers
  vbox(v, a, a, 0, b, b, 1, mat(P.plumGrey));
  stone(v, 10, 10, 24, 24, 0, 5);
  vbox(v, 11, 11, 4, 23, 23, 5, mat(T1)); // the great gun stands on this
  for (const w of [a, b]) {
    stone(v, a, w - 2, b, w + 2, 0, h);
    stone(v, w - 2, a, w + 2, b, 0, h);
  }
  if (done) {
    for (const w of [a - 2, b + 1]) {
      banner(v, 14, w, h - 1, 6, 6);
      banner(v, w, 14, h - 1, 6, 6, 'y');
    }
  }
  for (const [x, sx] of [[a, -1], [b, 1]] as const) {
    for (const [y, sy] of [[a, -1], [b, 1]] as const) {
      stone(v, x - 4, y - 4, x + 4, y + 4, 0, h + 3);
      vbox(v, x - 4, y - 4, h + 2, x + 4, y + 4, h + 3, mat(T2));
      if (!done) continue;
      for (let k = 0; k < 5; k++) vbox(v, x - 1 + k * sx, y - 1 + k * sy, h + 3, x + 1 + k * sx, y + 1 + k * sy, h + 5, mat(k < 4 ? P.slate : P.ink));
      vbox(v, x - 2, y - 2, h + 3, x + 2, y + 2, h + 6, mat(P.mist));
    }
  }
  return v;
}

/** Gyro Observer: one great rotor over a gondola that is mostly eye. */
function gyroObserver(def: UnitDef): UnitModel {
  const v = voxels(14, 9, 6);
  vbox(v, 6, 3, 0, 12, 6, 3, mat(T2));
  vbox(v, 7, 2, 1, 11, 7, 2, mat(T2));
  vbox(v, 11, 3, 0, 13, 6, 2, mat(P.skyLight)); // the eye
  vset(v, 13, 4, 0, mat(P.white));
  vbox(v, 1, 4, 1, 6, 5, 2, mat(P.lavGrey)); // boom
  vbox(v, 0, 2, 1, 2, 7, 2, mat(T1)); // tail
  vbox(v, 0, 4, 1, 1, 5, 4, mat(T3));
  vbox(v, 8, 4, 3, 9, 5, 5, mat(P.steel)); // mast
  return { size: def.sprite.size || 20, body: () => v, bodyAnims: { move: 2 }, rotors: [{ f: 1.5, r: 0, z: 5, radius: 7 }], air: true, altitude: 8 };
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

/** On the platform of a Large Wall. */
const ON_WALL: Posts = { at: [[10, 15, 3], [22, 15, 1]], hidden: 0 };

export const BULWARK_LOOKS: FactionLooks = {
  figures: {
    shieldwall: { helmet: P.steel, pack: BLUE, gun: P.slate, tip: P.ink, wear: shieldbearer },
    mortar_team: { helmet: P.steel, pack: P.slate, pants: P.slate, weapon: 'none', wear: mortarCrew },
    sapper: { helmet: T2, pack: P.crimson, weapon: 'none', wear: sapper },
  },
  models: { rook, rampart_walker: rampartWalker, siege_crawler: siegeCrawler, bastion_colossus: bastionColossus, gyro_observer: gyroObserver },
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
  posts: {
    bastion_large_copper_wall: ON_WALL,
    bastion_large_steel_wall: ON_WALL,
    // At the top, then on the corners below.
    keep_tower: { at: [[11, 6, 3], [21, 6, 1], [4, 19, 3], [28, 19, 1]], hidden: 4 },
    // The upper balcony, the lower one, the towers in front, the towers behind.
    keep: { at: [[17, 12, 3], [31, 12, 1], [24, 33, 2], [7, 27, 3], [42, 27, 1], [24, 12, 2], [18, 33, 2], [30, 33, 2], [7, 3, 5], [42, 3, 7]], hidden: 4 },
  },
};
