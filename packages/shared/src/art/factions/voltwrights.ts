// VOLTWRIGHTS (§15.5): electric cyan, copper, navy; coils, insulators, glowing cables.
import type { UnitDef } from '../../data/types';
import { P } from '../../data/palette';
import { line, setPx, type IndexedImage } from '../image';
import { GLOW_COLD, T0, T1, T2, T3, block, lights, pad, treads, wheel, type Build, type Builder, type FactionLooks, type FigureFrame, type UnitModel } from '../parts';
import { mat, vbox, vcyl, vdome, voxels, vset, type Voxels } from '../stack';

const NAVY = P.indigo;

/** An upright winding: turns of copper, light and dark. */
function winding(v: Voxels, x: number, y: number, r: number, z0: number, z1: number): void {
  for (let z = z0; z < z1; z++) vcyl(v, x, y, r, z, z + 1, mat((z - z0) % 2 ? P.rust : P.copper));
}

/** An insulator: a stack of pale plates on a dark rod, a light on its tip. */
function insulator(v: Voxels, x: number, y: number, z0: number, z1: number): void {
  for (let z = z0; z < z1; z++) {
    if ((z - z0) % 2) vbox(v, x, y, z, x + 2, y + 2, z + 1, mat(P.lavGrey));
    else vbox(v, x - 1, y - 1, z, x + 3, y + 3, z + 1, mat(P.mist));
  }
  vbox(v, x, y, z1, x + 2, y + 2, z1 + 1, GLOW_COLD);
}

// ================================================================================================= infantry

/** A column of pixels from row `y` down. */
function column(img: IndexedImage, x: number, y: number, colors: readonly number[]): void {
  colors.forEach((c, i) => setPx(img, x, y + i, c));
}

/** Arc Trooper: a copper helmet with a glowing visor, and a pack whose two horns stand up beside the head, a spark between them. */
function arcTrooper({ img, d, y, step, anim }: FigureFrame): void {
  const [l, r] = d === 0 || d === 7 ? [3, 4] : d === 4 || d === 5 ? [8, 9] : [3, 9]; // from the side they stand one behind the other
  for (const x of [l, r]) column(img, x, y - 1, [P.foam, P.copper, T2, T1]);
  if (d === 5 || d === 6 || d === 7) {
    for (let x = 5; x <= 7; x++) column(img, x, y + 2, [P.copper, P.rust]);
  }
  if (l + 1 < r && (anim === 'shoot' || step === 1)) for (const [x, c] of [[4, P.white], [6, P.white], [8, P.white]] as const) setPx(img, x, y - 1 - (x === 6 ? 1 : 0), c);
}

/** Linesman: a white hard hat, a reel of cable on the back, and the long pole of the trade, its hook glowing. */
function linesman({ img, d, y }: FigureFrame): void {
  const s = d >= 3 && d <= 5 ? -1 : 1; // the side of the pole
  const pole = 6 + 3 * s;
  column(img, pole, y - 2, [P.foam, T3, T3, P.sand, T3, P.sand, P.sandDark, P.sandDark]);
  setPx(img, pole - s, y - 2, P.aquaLight);
  setPx(img, pole - s, y + 3, P.peach);
  // The reel: a disc from behind, its edge from the side.
  if (d >= 5) {
    for (const [dx, dy, c] of [[-1, 2, P.copper], [0, 2, P.sandDark], [1, 2, P.copper], [-1, 3, P.rust], [0, 3, P.copper], [1, 3, P.rust]] as const) setPx(img, 6 + dx, y + dy, c);
  } else {
    column(img, 6 - 2 * s, y + 2, [P.copper, P.sandDark, T1]);
    setPx(img, 6 - 3 * s, y + 3, P.copper);
  }
}

// ================================================================================================== vehicles

/** Coil Rover: a flat chassis that carries nothing but a coil, the light on top of it. */
function coilRover(def: UnitDef): UnitModel {
  const v = voxels(10, 8, 9);
  for (const x of [0, 7]) for (const y of [0, 7]) wheel(v, x, y);
  vbox(v, 0, 1, 1, 9, 7, 2, mat(T2));
  vbox(v, 8, 2, 1, 10, 6, 2, mat(T1));
  vset(v, 9, 2, 1, mat(P.foam));
  vset(v, 9, 5, 1, mat(P.foam));
  vbox(v, 0, 2, 2, 2, 6, 3, mat(NAVY));
  vcyl(v, 5, 4, 2.6, 2, 3, mat(NAVY));
  winding(v, 5, 4, 1.8, 3, 6);
  vcyl(v, 5, 4, 1.8, 6, 7, GLOW_COLD);
  vbox(v, 4, 3, 7, 6, 5, 8, mat(P.white));
  return { size: def.sprite.size || 16, body: () => v, bodyAnims: { move: 2 } };
}

/** Arclight: a flatbed with a lamp as tall as a soldier that looks up at the sky, its glass white-hot, copper at its back. */
function arclight(def: UnitDef): UnitModel {
  const v = voxels(11, 8, 4);
  for (const x of [0, 8]) for (const y of [0, 7]) wheel(v, x, y);
  vbox(v, 0, 1, 1, 11, 7, 2, mat(T2));
  vbox(v, 9, 2, 1, 11, 6, 2, mat(T1));
  vbox(v, 2, 2, 2, 8, 6, 3, mat(NAVY));
  const turret = voxels(11, 8, 10);
  for (let y = 0; y < 8; y++) {
    for (let z = 2; z < 9; z++) {
      const d = Math.hypot(y + 0.5 - 4, z + 0.5 - 5.5);
      if (d > 3.7) continue;
      const back = 3 - Math.round((z - 5) * 0.4); // it leans back
      const glass = d > 2.9 ? T3 : d > 1.5 ? P.foam : P.white;
      vbox(turret, back, y, z, back + 2, y + 1, z + 1, mat(d > 2 ? P.copper : P.rust));
      vbox(turret, back + 2, y, z, back + 4, y + 1, z + 1, mat(glass));
    }
  }
  return { size: def.sprite.size || 20, body: () => v, bodyAnims: { move: 2 }, turret, glass: { f: 1, z: 5.5 } };
}

/** Tesla Tank: a round turret wound in copper with a light in the middle, a barrel of rings with a ball at its end. */
function teslaTank(def: UnitDef): UnitModel {
  const v = voxels(14, 10, 4);
  treads(v, 0, 14, 0, 2, 2);
  treads(v, 0, 14, 8, 10, 2);
  vbox(v, 1, 2, 0, 13, 8, 2, mat(NAVY));
  vbox(v, 1, 1, 2, 12, 9, 3, mat(T2));
  vbox(v, 0, 3, 1, 1, 7, 3, mat(P.slate));
  const turret = voxels(14, 10, 7);
  vcyl(turret, 6, 5, 3.4, 3, 4, mat(T1));
  winding(turret, 6, 5, 2.6, 4, 5);
  vcyl(turret, 6, 5, 1.6, 5, 6, mat(P.foam));
  return {
    size: def.sprite.size || 20,
    body: () => v,
    bodyAnims: { move: 2 },
    turret,
    barrels: [
      { f0: 1, len: 5, r: 0, z: 3.5, color: P.copper, tip: P.white },
      { f0: 1, len: 4, r: -1, z: 3.5, color: P.rust, tip: P.aquaLight },
      { f0: 1, len: 4, r: 1, z: 3.5, color: P.rust, tip: P.aquaLight },
    ],
    setUp: { steps: [[2, 6], [4, 9], [5, 13], [5, 13]].map(([out, h], i) => grounded(out!, h!, i === 3)), fireZ: 17 },
  };
}

/** The coil it makes of itself: four earth rods go out to the corners, the winding rises out of the hull; ring and ball last. */
function grounded(out: number, h: number, done: boolean): Voxels {
  const v = voxels(28, 28, 24);
  const c = 14;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (let k = 0; k < out; k++) vbox(v, c - 1 + sx * (5 + k), c - 1 + sy * (4 + k), 0, c + 1 + sx * (5 + k), c + 1 + sy * (4 + k), 1, mat(P.copper));
      const [x, y] = [c - 1 + sx * (4 + out), c - 1 + sy * (3 + out)];
      vbox(v, x, y, 0, x + 2, y + 2, 4, mat(P.steel));
      vbox(v, x, y, 4, x + 2, y + 2, 5, mat(done ? P.foam : P.lavGrey));
    }
  }
  vbox(v, c - 7, c - 5, 0, c + 7, c + 5, 3, mat(P.slate));
  vbox(v, c - 6, c - 5, 2, c + 6, c + 5, 4, mat(T2));
  vcyl(v, c, c, 4.5, 4, 5, mat(T1));
  winding(v, c, c, 3.4, 5, h);
  if (!done) {
    vcyl(v, c, c, 2, h, h + 1, mat(P.foam));
    return v;
  }
  vcyl(v, c, c, 5.6, h, h + 2, mat(P.steel));
  vcyl(v, c, c, 5.6, h + 1, h + 2, mat(T3));
  vcyl(v, c, c, 3.6, h + 1, h + 2, mat(NAVY));
  vdome(v, c, c, 3, h + 2, 4, mat(P.foam));
  vbox(v, c - 1, c - 1, h + 5, c + 1, c + 1, h + 6, mat(P.white));
  return v;
}

/** Stormcrow: a zeppelin: a smooth hull in its owner's color, light along its ridge, two hoops and the nose of copper, dark fins, and the storm in a cage beneath it. */
function stormcrow(def: UnitDef): UnitModel {
  const v = voxels(14, 11, 6);
  for (let x = 0; x < 14; x++) {
    const dx = (x + 0.5 - 7) / 7.1;
    const r = Math.sqrt(Math.max(0, 1 - dx * dx));
    for (let y = 0; y < 11; y++) {
      for (let z = 1; z < 5; z++) {
        if (((y + 0.5 - 5.5) / (3.6 * r + 0.01)) ** 2 + ((z + 0.5 - 3) / (2.2 * r + 0.01)) ** 2 > 1) continue;
        vset(v, x, y, z, mat(x >= 12 || x === 4 || x === 9 ? P.copper : z >= 4 ? T3 : z >= 2 ? T2 : NAVY));
      }
    }
  }
  for (const [a, b] of [[1, 5], [6, 10]] as const) vbox(v, 0, a, 2, 2, b, 3, mat(NAVY));
  vbox(v, 0, 5, 2, 3, 6, 5, mat(NAVY));
  for (const [y, z] of [[1, 2], [9, 2], [5, 4]] as const) vset(v, 0, y, z, GLOW_COLD);
  vbox(v, 5, 4, 0, 9, 7, 1, GLOW_COLD);
  return { size: def.sprite.size || 20, body: () => v, bodyAnims: { move: 2 }, air: true, altitude: 9 };
}

/** Thunder Walker: two long legs, a hull like a transformer with its insulators, and on top of it all a rail as long as the walker, coils at its back. */
function thunderWalker(def: UnitDef): UnitModel {
  const bodyAt = (k: number): Voxels => {
    const v = voxels(20, 20, 10);
    const s = [2, 0, -2, 0][k]!;
    for (const [y, o] of [[1, s], [15, -s]] as const) {
      vbox(v, 6 + o, y, 0, 14 + o, y + 4, 1, mat(P.night));
      vbox(v, 7 + o, y + 1, 1, 12 + o, y + 3, 2, mat(P.slate));
      vbox(v, 8 + o, y + 1, 2, 10 + o, y + 3, 4, mat(P.copper));
      vbox(v, 7 + o, y, 3, 11 + o, y + 4, 5, mat(T1));
    }
    vbox(v, 6, 4, 3, 14, 16, 5, mat(NAVY));
    vbox(v, 5, 5, 5, 15, 15, 6, mat(T2));
    for (const y of [5, 13]) insulator(v, 5, y, 6, 9);
    return v;
  };
  const frames = [0, 1, 2, 3].map(bodyAt);
  const turret = voxels(20, 20, 10);
  vbox(turret, 7, 7, 6, 14, 13, 8, mat(T2));
  vbox(turret, 8, 8, 8, 13, 12, 9, mat(T3));
  for (let x = 2; x < 8; x++) vbox(turret, x, 8, 6, x + 1, 12, 9, mat(x % 2 ? P.copper : P.rust));
  vbox(turret, 1, 9, 6, 2, 11, 8, mat(P.foam));
  return {
    size: def.sprite.size || 32,
    body: (_a, f) => frames[f % 4]!,
    bodyAnims: { move: 4 },
    turret,
    barrels: [
      { f0: 3, len: 9, r: 0, z: 6.5, color: P.aquaLight, tip: P.white },
      { f0: 3, len: 10, r: -1, z: 6.5, color: P.mist, tip: P.foam },
      { f0: 3, len: 10, r: 1, z: 6.5, color: P.mist, tip: P.foam },
    ],
  };
}

// ================================================================================================= buildings

/** A cable that sags between two points of the building, a light running along it. */
function cable(b: Build, from: [number, number, number], to: [number, number, number], sag: number): void {
  b.decos.push((img, f, ts) => {
    const [ax, ay] = ts(...from);
    const [bx, by] = ts(...to);
    const n = Math.max(1, Math.abs(bx - ax));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const y = ay + (by - ay) * t + 4 * sag * t * (1 - t);
      setPx(img, Math.round(ax + (bx - ax) * t), Math.round(y), (i + f * 3) % 6 === 0 ? P.foam : P.ink);
    }
  });
}

/** Conductor Tower: a mast wound in copper on a block of concrete, two arms with insulators, cables down from them, a ring of light. */
const conductorTower: Builder = (b) => {
  b.letter = null;
  pad(b, 1, P.slate);
  const c = b.W / 2;
  const y = b.H - 9;
  vbox(b.v, c - 10, y - 7, 1, c + 10, y + 7, 3, mat(P.lavGrey));
  vbox(b.v, c - 9, y - 6, 3, c + 9, y + 6, 5, mat(T2));
  vbox(b.v, c - 5, y - 4, 5, c + 5, y + 4, 7, mat(NAVY));
  vbox(b.v, c - 2, y - 2, 7, c + 2, y + 2, 25, mat(P.steel));
  for (const z of [9, 13, 17, 21]) vcyl(b.v, c, y, 3, z, z + 2, mat(P.copper));
  for (const [z, w] of [[14, 13], [22, 10]] as const) {
    vbox(b.v, c - w, y - 1, z, c + w, y + 1, z + 1, mat(T3));
    for (const x of [c - w, c + w - 2]) {
      vbox(b.v, x, y - 1, z - 3, x + 2, y + 1, z, mat(P.white));
      vbox(b.v, x, y - 1, z - 2, x + 2, y + 1, z - 1, mat(P.lavGrey));
      vbox(b.v, x, y - 1, z - 4, x + 2, y + 1, z - 3, GLOW_COLD);
    }
  }
  vcyl(b.v, c, y, 3.5, 25, 27, GLOW_COLD);
  vbox(b.v, c - 1, y - 1, 27, c + 1, y + 1, 29, mat(P.white));
  for (const s of [-1, 1]) cable(b, [c + s * 12, y, 10], [c + s * 9, y + 5, 4], 1);
  lights(b, [[2, b.H - 3, 1], [b.W - 3, b.H - 3, 1]]);
};

/** Tesla Coil: a cone of copper on a wide base, under a great ring; the light on top crackles. */
const teslaCoil: Builder = (b) => {
  b.letter = null;
  b.fireZ = 16;
  pad(b, 1, P.slate);
  const c = b.W / 2;
  const y = b.H - 11;
  vcyl(b.v, c, y, 10, 1, 3, mat(P.lavGrey));
  vcyl(b.v, c, y, 9, 3, 4, mat(T2));
  vcyl(b.v, c, y, 7, 4, 5, mat(NAVY));
  for (let z = 4; z < 16; z++) vcyl(b.v, c, y, z < 8 ? 6.5 - (z - 4) * 0.6 : 3.4, z, z + 1, mat(z % 2 ? P.rust : P.copper));
  vcyl(b.v, c, y, 8, 16, 19, mat(P.steel));
  vcyl(b.v, c, y, 8.4, 17, 18, mat(T3));
  vcyl(b.v, c, y, 5, 18, 19, mat(NAVY));
  vdome(b.v, c, y, 3.4, 19, 4, GLOW_COLD);
  for (const [x, yy] of [[2, 3], [b.W - 4, 3], [2, b.H - 5], [b.W - 4, b.H - 5]] as const) insulator(b.v, x, yy, 1, 5);
  b.decoTop = 4;
  b.decos.push((img, f, ts) => {
    const [x, top] = ts(c, y, 23);
    const s = f % 2 ? 1 : -1;
    line(img, x, top, x + 3 * s, top - 3, P.white);
    line(img, x + 3 * s, top - 3, x + 6 * s, top - 2, P.foam);
    line(img, x + 6 * s, top - 2, x + 9 * s, top + 1, P.aquaLight);
  });
};

/** Capacitor Bank: two rows of tall cells joined by bars of copper, each with the light of what is in it. */
const capacitorBank: Builder = (b) => {
  b.letter = null;
  pad(b, 1, P.charcoal);
  vbox(b.v, 2, 3, 1, b.W - 2, b.H - 2, 3, mat(P.slate));
  for (const y of [14, 29]) {
    for (const x of [10, 24, 38]) {
      vcyl(b.v, x, y, 6, 3, 13, mat(NAVY));
      vcyl(b.v, x, y, 6.2, 5, 6, GLOW_COLD);
      vcyl(b.v, x, y, 6.2, 8, 9, GLOW_COLD);
      vcyl(b.v, x, y, 6.2, 11, 12, mat(T2));
      vcyl(b.v, x, y, 5, 13, 14, mat(T3));
      vcyl(b.v, x, y, 2, 14, 16, mat(P.white));
    }
    vbox(b.v, 10, y - 1, 16, 38, y + 1, 17, mat(P.copper));
  }
  for (const x of [10, 38]) vbox(b.v, x - 1, 14, 16, x + 1, 29, 17, mat(P.copper));
  block(b, 14, 37, 34, 46, 6, { roof: P.steel, wall: P.steel, z0: 3 });
  b.decos.push((img, f, ts) => {
    // The gauge on its front.
    const [x, y] = ts(17, 45, 6);
    for (let i = 0; i < 14; i++) for (let k = 0; k < 2; k++) setPx(img, x + i, y + k, i < 9 + f ? (k ? P.aqua : P.foam) : P.night);
  });
  lights(b, [[3, b.H - 4, 3], [b.W - 4, b.H - 4, 3]]);
};

export const VOLTWRIGHT_LOOKS: FactionLooks = {
  figures: {
    arc_trooper: { helmet: P.copper, skin: P.foam, pants: T0, pack: P.copper, gun: P.rust, tip: P.foam, flared: true, wear: arcTrooper },
    linesman: { helmet: P.white, brim: true, pants: T0, weapon: 'none', wear: linesman },
  },
  models: { coil_rover: coilRover, arclight, tesla_tank: teslaTank, stormcrow, thunder_walker: thunderWalker },
  buildings: { conductor_tower: conductorTower, tesla_coil: teslaCoil, capacitor_bank: capacitorBank },
};
