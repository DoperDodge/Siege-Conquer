// PLUNDER (§15.1): brass gold, crimson and tar black; sails, hooks and patchwork armour.
import type { UnitDef } from '../../data/types';
import { P } from '../../data/palette';
import { dither, fillRect, line, setPx } from '../image';
import { GLOW_HOT, LIGHT, T0, T1, T2, T3, lights, pad, wheel, type Builder, type FactionLooks, type FigureFrame, type UnitModel } from '../parts';
import { mat, vbox, vcyl, vdome, vget, voxels, vpoly, vset, type Voxels } from '../stack';

const BRASS = P.yellow;
const TAR = P.night;

/** Mended with whatever was lying around: plates of other metals on everything of color `on` inside the box, the same left and right. */
function patchwork(v: Voxels, on: number, x0: number, x1: number, z0: number, z1: number, metals: readonly number[]): void {
  for (let z = z0; z < z1; z++) {
    for (let y = 0; y < v.sy; y++) {
      for (let x = x0; x < x1; x++) {
        const side = Math.min(y, v.sy - 1 - y);
        const plate = ((x >> 1) * 7 + (side >> 1) * 5 + z * 3) % (metals.length * 2);
        if (vget(v, x, y, z) === mat(on) && plate < metals.length) vset(v, x, y, z, mat(metals[plate]));
      }
    }
  }
}

// ================================================================================================= infantry

/** Which side the wind blows a figure's loose ends to: −1 left, 1 right, 0 when it walks towards you or away. */
const behind = (d: number): number => (d === 2 || d === 6 ? 0 : d >= 3 && d <= 5 ? 1 : -1);

/** Deckhand: a crimson bandana tied at the back, a striped shirt, bare arms. */
function sailor({ img, d, y }: FigureFrame): void {
  setPx(img, 5, y + 3, P.white);
  setPx(img, 6, y + 3, P.white);
  setPx(img, 7, y + 3, P.mist);
  for (const x of [4, 8]) {
    setPx(img, x, y + 3, x === 4 ? T2 : T1);
    setPx(img, x, y + 4, P.peach);
  }
  const s = behind(d);
  if (d === 6) {
    setPx(img, 6, y + 1, P.brightRed);
    setPx(img, 6, y + 2, P.crimson);
  } else if (s !== 0) {
    setPx(img, 6 + 2 * s, y + 1, P.brightRed);
    setPx(img, 6 + 3 * s, y + 2, P.crimson);
  }
}

/** Cutthroat: a three-cornered hat, a long coat with a brass buckle and tails that swing. */
function rogue({ img, d, y, step }: FigureFrame): void {
  const s = behind(d);
  const away = d >= 5;
  // The coat widens towards its hem, more on the side the wind blows it to.
  if (s <= 0) setPx(img, 4, y + 4, T1);
  if (s >= 0) setPx(img, 8, y + 4, T0);
  const from = s < 0 ? 3 : 4;
  const to = s > 0 ? 9 : 8;
  for (let x = from; x <= to; x++) setPx(img, x, y + 5, x < 6 ? T1 : T0);
  if (step === 1) setPx(img, from, y + 5, 255);
  if (step === 2) setPx(img, to, y + 5, 255);
  if (!away) {
    const front = 6 - s;
    setPx(img, front, y + 2, P.crimson);
    setPx(img, front, y + 3, TAR);
    setPx(img, front, y + 4, BRASS);
    setPx(img, front, y + 5, TAR);
  }
  // The hat: a wide brim, a low crown.
  for (let x = 4; x <= 8; x++) setPx(img, x, y, TAR);
  for (let x = 5; x <= 7; x++) setPx(img, x, y - 1, P.slate);
  setPx(img, 5, y - 1, P.lavGrey);
  if (!away) setPx(img, 6 - s, y, BRASS);
}

// ================================================================================================== vehicles

/** Scrapjack: a buggy made of wrecks, big wheels behind, a plough with brass teeth ahead, a harpoon on the roof. */
function scrapjack(def: UnitDef): UnitModel {
  const v = voxels(12, 7, 5);
  for (const y of [0, 6]) {
    vbox(v, 1, y, 0, 4, y + 1, 1, mat(TAR));
    wheel(v, 1, y, 3);
    vbox(v, 1, y, 2, 4, y + 1, 3, mat(P.lavGrey));
    wheel(v, 7, y, 2);
  }
  vbox(v, 1, 1, 1, 9, 6, 2, mat(T1));
  vbox(v, 1, 1, 2, 5, 6, 3, mat(T2)); // what it carries off
  vbox(v, 5, 1, 2, 8, 6, 3, mat(T2)); // cab
  vbox(v, 7, 2, 2, 8, 5, 3, mat(TAR)); // windscreen
  patchwork(v, T2, 1, 7, 2, 3, [P.rust, P.lavGrey, P.sandDark]);
  vbox(v, 9, 0, 0, 10, 7, 2, mat(P.steel)); // plough
  for (const y of [0, 2, 4, 6]) vset(v, 10, y, 0, mat(BRASS));
  const turret = voxels(12, 7, 5);
  vbox(turret, 4, 2, 3, 7, 5, 4, mat(P.slate));
  return {
    size: def.sprite.size || 16,
    body: () => v,
    bodyAnims: { move: 2 },
    turret,
    barrels: [
      { f0: 0, len: 4, r: 0, z: 3.5, color: P.copper, tip: P.white },
      { f0: 3, len: 0, r: -1, z: 3.5, color: P.mist, tip: P.mist },
      { f0: 3, len: 0, r: 1, z: 3.5, color: P.mist, tip: P.mist },
    ],
  };
}

/** Broadside: a sailing ship that hovers: a dark skirt, planks, three guns a side, a sail in its owner's color. */
function broadside(def: UnitDef): UnitModel {
  const v = voxels(16, 9, 10);
  const hull = [[1, 1.4], [10, 1], [15.5, 4.5], [10, 8], [1, 7.6]] as const;
  vpoly(v, hull, 0, 1, mat(TAR));
  vpoly(v, hull, 1, 3, mat(T1));
  vpoly(v, [[2, 2], [10, 2], [13.5, 4.5], [10, 7], [2, 7]], 2, 3, mat(P.tan));
  for (let x = 3; x < 13; x += 2) for (let y = 0; y < 9; y++) if (vget(v, x, y, 2) === mat(P.tan)) vset(v, x, y, 2, mat(P.copper));
  for (const x of [3, 6, 9]) {
    for (const y of [0, 8]) {
      vset(v, x, y, 2, mat(TAR));
      vset(v, x, y === 0 ? 1 : 7, 2, mat(P.steel));
      vset(v, x, y === 0 ? 1 : 7, 3, mat(P.steel));
    }
  }
  vbox(v, 1, 2, 3, 3, 7, 4, mat(T2)); // sterncastle
  vset(v, 1, 4, 4, mat(BRASS)); // lantern
  vset(v, 14, 4, 2, mat(BRASS)); // figurehead
  // The striped sail stands along the ship: highest at the mast, down to bow and stern.
  for (let x = 2; x <= 13; x++) {
    const top = x <= 7 ? 4 + (x - 2) : 9 - Math.ceil(((x - 7) * 5) / 6);
    for (let z = 4; z <= top; z++) vset(v, x, 4, z, mat(x === 7 ? P.copper : (x >> 1) % 2 === 0 ? T3 : P.white));
  }
  return { size: def.sprite.size || 20, body: () => v, bodyAnims: { move: 2 } };
}

/** Magpie: a mechanical bird, black and white, its wings in the owner's color. It beats them as it flies. */
function magpie(def: UnitDef): UnitModel {
  const flap = (up: number): Voxels => {
    const v = voxels(16, 15, 5);
    const wing = (y: number, x0: number, x1: number, z: number) => {
      for (const s of [y, 14 - y]) {
        vbox(v, x0, s, z, x1, s + 1, z + 1, mat(y <= 1 ? P.white : T2));
        vset(v, x1 - 1, s, z, mat(y <= 1 ? P.mist : T3));
        vset(v, x0, s, z, mat(TAR));
      }
    };
    // From the body to the tips: the outer half goes up and down.
    const z = (y: number) => Math.max(0, 1 + (y >= 4 ? 0 : y >= 2 ? Math.sign(up) : up));
    [[0, 6, 9], [1, 5, 10], [2, 5, 11], [3, 5, 11], [4, 6, 12], [5, 7, 12]].forEach(([y, x0, x1]) => wing(y, x0, x1, z(y)));
    for (const y of [4, 5, 9, 10]) vbox(v, 7, y, 1, 10, y + 1, 2, mat(P.white)); // shoulders
    vbox(v, 5, 6, 0, 13, 9, 2, mat(TAR));
    vbox(v, 7, 6, 2, 12, 9, 3, mat(P.slate));
    vbox(v, 0, 6, 1, 3, 9, 2, mat(T1)); // tail
    vbox(v, 3, 7, 1, 5, 8, 2, mat(TAR));
    vbox(v, 12, 6, 1, 14, 9, 3, mat(TAR)); // head
    vset(v, 13, 6, 2, mat(P.white));
    vset(v, 13, 8, 2, mat(P.white));
    vbox(v, 14, 7, 1, 16, 8, 2, mat(BRASS)); // beak
    return v;
  };
  const frames = [flap(0), flap(2), flap(0), flap(-1)];
  return { size: def.sprite.size || 20, body: (_a, f) => frames[f % 4], bodyAnims: { move: 4 }, air: true, altitude: 6 };
}

/** Kraken: a hovering dreadnought with a brass ram, two guns in a turret, and four arms with hooks that never keep still. */
function kraken(def: UnitDef): UnitModel {
  const bodyAt = (f: number): Voxels => {
    const v = voxels(24, 20, 8);
    const sway = [0, 1, 0, -1][f];
    // Arms: out from the hull, bending forward, a brass hook at the end.
    for (const [x, k] of [[5, 1], [12, -1]] as const) {
      const path = [[x, 4], [x, 3], [x + sway * k * 0.5, 2], [x + 1 + sway * k, 1], [x + 2 + sway * k, 0]];
      path.forEach(([px, py], i) => {
        for (const y of [py, 19 - py]) {
          const at = Math.round(px);
          vbox(v, at, y, 2, at + 3 - (i >> 1), y + 1, i < 3 ? 4 : 3, mat(i % 2 === 0 ? P.crimson : P.brightRed));
          if (i === 4) vset(v, at + 1, y, 2, mat(BRASS));
        }
      });
    }
    const hull = [[1, 5.5], [3, 4.4], [15, 4], [22.5, 10], [15, 16], [3, 15.6], [1, 14.5]] as const;
    vpoly(v, hull, 0, 1, mat(TAR));
    vpoly(v, hull, 1, 4, mat(T1));
    vpoly(v, [[2.5, 6], [15, 5], [21, 10], [15, 15], [2.5, 14]], 3, 4, mat(T2));
    vpoly(v, [[5, 7], [15, 6.5], [19, 10], [15, 13.5], [5, 13]], 3, 4, mat(P.tan));
    for (let x = 5; x < 19; x += 3) for (let y = 0; y < 20; y++) if (vget(v, x, y, 3) === mat(P.tan)) vset(v, x, y, 3, mat(P.copper));
    patchwork(v, T1, 2, 16, 1, 4, [P.slate, P.rust]);
    vbox(v, 2, 7, 4, 5, 13, 6, mat(T2)); // sterncastle
    vbox(v, 2, 7, 6, 4, 13, 7, mat(P.slate));
    vset(v, 4, 8, 5, mat(BRASS));
    vset(v, 4, 11, 5, mat(BRASS));
    vbox(v, 20, 9, 1, 24, 11, 3, mat(BRASS)); // ram
    vset(v, 18, 7, 4, mat(P.brightRed)); // eyes
    vset(v, 18, 12, 4, mat(P.brightRed));
    vset(v, 2, 5, 4, LIGHT);
    vset(v, 2, 14, 4, LIGHT);
    return v;
  };
  const frames = [0, 1, 2, 3].map(bodyAt);
  const turret = voxels(24, 20, 9);
  vcyl(turret, 12, 10, 3.4, 4, 6, mat(T1));
  vcyl(turret, 12, 10, 2.6, 6, 7, mat(T3));
  vbox(turret, 14, 7, 4, 16, 13, 6, mat(P.slate));
  return {
    size: def.sprite.size || 32,
    body: (_a, f) => frames[f % 4],
    bodyAnims: { move: 4 },
    turret,
    barrels: [
      { f0: 3, len: 7, r: -1.5, z: 6, color: P.steel, tip: BRASS },
      { f0: 3, len: 7, r: 1.5, z: 6, color: P.steel, tip: BRASS },
    ],
  };
}

// ================================================================================================= buildings

/** Claim Flag: a flag as big as the ground it claims, on a mound with the crew's chests. */
const claimFlag: Builder = (b) => {
  b.letter = null;
  const [cx, cy] = [b.W / 2, b.H - 10];
  vcyl(b.v, cx, cy, 14, 0, 1, mat(P.plumGrey));
  vcyl(b.v, cx, cy - 1, 11, 1, 2, mat(P.tan));
  // Boulders all around, bigger where the pole stands.
  for (const [x, y, r, h, c] of [[8, -4, 4.4, 4, P.lavGrey], [14, -7, 3.6, 3, P.plumGrey], [20, -5, 4, 3, P.lavGrey], [26, -3, 3, 2, P.steel], [14, 1, 3, 2, P.steel], [5, 3, 2.4, 2, P.plumGrey], [21, 3, 2.4, 2, P.plumGrey]] as const) {
    vdome(b.v, x, cy + y, r, 1, h, mat(c));
  }
  for (const [x, y] of [[4, cy], [b.W - 11, cy + 1]] as const) {
    vbox(b.v, x, y, 1, x + 7, y + 5, 5, mat(P.rust));
    vbox(b.v, x, y, 5, x + 7, y + 5, 6, mat(P.copper));
    vbox(b.v, x + 3, y + 4, 2, x + 4, y + 5, 6, mat(BRASS));
  }
  lights(b, [[5, cy + 1, 6], [b.W - 6, cy + 2, 6]]);
  b.decoTop = 30;
  b.decos.push((img, f, ts) => {
    const [x, y] = ts(9, cy, 4);
    line(img, x, y, x, y - 25, P.copper);
    line(img, x + 1, y, x + 1, y - 25, P.rust);
    fillRect(img, x, y - 27, 2, 2, BRASS);
    // The cloth: folds run along it, lighter where it turns to the light.
    for (let i = 0; i < 18; i++) {
      const fold = Math.floor((i + (f === 0 ? 0 : 3)) / 3) % 3;
      const sag = [0, 1, 0][fold] + (i > 11 ? 1 : 0);
      for (let k = 0; k < 12; k++) setPx(img, x + 2 + i, y - 25 + sag + k, k === 11 ? T0 : [T3, T2, T1][fold]);
    }
    const [mx, my] = [x + 8, y - 22 + (f === 0 ? 1 : 0)];
    fillRect(img, mx, my - 1, 5, 7, TAR);
    fillRect(img, mx - 1, my, 7, 5, TAR);
    fillRect(img, mx + 1, my, 3, 5, BRASS);
    fillRect(img, mx, my + 1, 5, 3, BRASS);
    fillRect(img, mx + 2, my + 1, 1, 3, P.copper);
  });
};

/** Black Market: a striped awning over a counter full of goods nobody asks about, a lantern, crates behind. */
const blackMarket: Builder = (b) => {
  b.letter = null;
  pad(b, 1, P.plumGrey);
  vbox(b.v, 3, 4, 1, b.W - 3, 16, 9, mat(P.slate)); // back room
  for (const x of [3, b.W - 5]) vbox(b.v, x, 24, 1, x + 2, 26, 8, mat(T1)); // posts
  // The awning, its scalloped edge hanging down over the customers.
  for (let x = 1; x < b.W - 1; x++) {
    const [stripe, k] = [Math.floor((x - 1) / 3), (x - 1) % 3];
    const c = mat(stripe % 2 === 0 ? P.brightRed : P.white);
    vbox(b.v, x, 9, 10, x + 1, 25, 11, c);
    vbox(b.v, x, 24, k === 1 ? 7 : 8, x + 1, 25, 10, c);
  }
  vbox(b.v, 1, 7, 9, b.W - 1, 10, 12, mat(T2)); // ridge
  vbox(b.v, 6, 26, 1, b.W - 6, 29, 4, mat(P.copper)); // counter
  vset(b.v, 5, 28, 5, GLOW_HOT);
  lights(b, [[2, 8, 12], [b.W - 3, 8, 12]]);
  b.decos.push((img, _f, ts) => {
    // Goods on the counter: a bomb, a relic, coins, bottles.
    [P.ink, P.violet, BRASS, P.lime, BRASS, P.aqua].forEach((c, i) => {
      const [x, y] = ts(8 + i * 3, 27, 4);
      setPx(img, x, y, c);
      setPx(img, x, y - 1, c);
      if (dither(x, y, 8)) setPx(img, x + 1, y, c);
    });
  });
};

export const PLUNDER_LOOKS: FactionLooks = {
  figures: {
    deckhand: { helmet: P.crimson, pack: P.crimson, gun: P.copper, tip: BRASS, flared: true, wear: sailor },
    cutthroat: { helmet: TAR, skin: P.tan, pants: TAR, pack: T1, gun: P.copper, tip: P.mist, wear: rogue },
  },
  models: { scrapjack, broadside, magpie, kraken },
  buildings: { claim_flag: claimFlag, black_market: blackMarket },
};
