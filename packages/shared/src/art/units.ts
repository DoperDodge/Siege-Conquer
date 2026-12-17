// Placeholder unit sprites (§19.6, sizes/frames per §19.2, readability per §19.3).
//
//  - Infantry: tiny upright 3-px-wide figures, 8 directions × idle 2 / walk 4 / shoot 2 / die 4, 12×12 canvas.
//  - Beasts (Brood / organic): segmented bug bodies with wiggling legs, same frame set as infantry.
//  - Vehicles: boxy voxel-stacked hulls (stack.ts), 16 directions (draw 9, mirror 7) × move 2, plus a separate
//    turret layer (idle 1 / shoot 1). Light 16×16, main/artillery 20×20, T3 32×32.
//  - Aircraft: winged chevrons / rotorcraft / drones, 16 directions × move 2, plus a dithered ground shadow.
//  - Commanders: 16/20/24 px by tier, 16 directions × hover 2 / thrust 2 (thruster frames), plus shadow.
//
// Bodies use the 4-color team ramp (64–67) for ≥ 15% of their pixels so a palette swap shows the owner.

import type { UnitDef } from '../data/types';
import { P } from '../data/palette';
import { createImage, line, outline, setPx, getPx, CLEAR, blit, silhouette, type IndexedImage } from './image';
import { hiColor, sideColor, mat, MARKER_BASE, renderFootprint, renderStack, projectPoint, vbox, vcyl, voxels, vpoly, vset, type Voxels } from './stack';
import { buildSheet, centerCrop, outlineSheet } from './sheet';
import { ArtRng } from './rng';
import { unitShadowKey, unitSpriteKey, unitTurretKey, type SpriteSheet } from './types';

const T0 = P.team0;
const T1 = P.team1;
const T2 = P.team2;
const T3 = P.team3;

export type UnitClass =
  | 'infantry'
  | 'beast'
  | 'light'
  | 'main'
  | 'harvester'
  | 'artillery'
  | 'walker'
  | 't3'
  | 'jet'
  | 'heli'
  | 'transport'
  | 'drone'
  | 'commander';

/** Pick the placeholder body plan for a unit def (archetypes §11.2, common units §11.3). */
export function unitClass(def: UnitDef): UnitClass {
  const flags = def.flags ?? [];
  const id = def.id;
  if (def.archetype === 'commander' || flags.includes('commander')) return 'commander';
  const organic = def.faction === 'brood' || id.includes('brood') || flags.includes('organic') || flags.includes('beast');
  if (organic && def.move !== 'air') return 'beast';
  if (def.armor === 'infantry') return 'infantry';
  if (def.archetype === 't3' || def.sprite.size >= 32) return 't3';
  if (def.move === 'air') {
    if (id.includes('drone') || flags.includes('guardian') || flags.includes('builder')) return 'drone';
    if (def.transport) return 'transport';
    if (def.archetype === 'heavy_air') return 'heli';
    return 'jet';
  }
  if (flags.includes('harvester')) return 'harvester';
  if (def.archetype === 'artillery') return 'artillery';
  if (/mech|sentinel|walker|strider/.test(id)) return 'walker';
  if (def.archetype === 'light_veh' || def.armor === 'light') return 'light';
  return 'main';
}

// ================================================================================================ infantry

const DIR8: readonly (readonly [number, number])[] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

/** Weapon pixels per 8-direction (absolute coords at bob 0), listed from the hand outwards. */
const GUN8: readonly (readonly [number, number])[][] = [
  [[8, 7], [9, 7]],
  [[8, 7], [9, 8]],
  [[4, 7], [4, 8]],
  [[4, 7], [3, 8]],
  [[4, 7], [3, 7]],
  [[4, 5], [3, 4]],
  [[8, 5], [8, 4], [8, 3]],
  [[8, 5], [9, 4]],
];

type InfWeapon = 'rifle' | 'rocket' | 'tool' | 'flamer' | 'zapper' | 'sniper' | 'none';

interface InfStyle {
  helmet: number;
  /** Silhouette extras: merc wide-brim hat, engineer side tool pack. */
  brim: boolean;
  sidePack: boolean;
  skin: number;
  pants: number;
  pack: number;
  weapon: InfWeapon;
  gun: number;
}

function infantryStyle(def: UnitDef): InfStyle {
  const w = def.weapons[0];
  let weapon: InfWeapon = 'rifle';
  if (def.flags?.includes('canCapture')) weapon = 'tool';
  else if (!w) weapon = 'none';
  else if (def.archetype === 'at_inf' || (w.damageType === 'explosive' && w.projectile)) weapon = 'rocket';
  else if (w.damageType === 'fire') weapon = 'flamer';
  else if (w.damageType === 'electric' || w.damageType === 'energy') weapon = 'zapper';
  else if (w.range >= 8) weapon = 'sniper';
  const merc = def.flags?.includes('merc');
  const engineer = weapon === 'tool';
  return {
    helmet: engineer ? P.yellow : merc ? P.olive : P.sageDark,
    brim: !!merc,
    sidePack: engineer,
    skin: P.peach,
    pants: T0,
    pack: engineer ? P.orange : P.oliveDark,
    weapon,
    gun: weapon === 'rocket' ? P.olive : weapon === 'flamer' ? P.copper : P.lavGrey,
  };
}

function drawWeapon(img: IndexedImage, d: number, st: InfStyle, bob: number, shoot: number, recoil: boolean): void {
  if (st.weapon === 'none') return;
  const px = GUN8[d].slice();
  const [fx, fy] = DIR8[d];
  if (st.weapon === 'rocket' || st.weapon === 'sniper') {
    const [lx, ly] = px[px.length - 1];
    px.push([lx + fx, ly + fy]);
  }
  if (recoil) px.pop();
  for (let i = 0; i < px.length; i++) {
    const [x, y] = px[i];
    let c = st.gun;
    if (i === px.length - 1) {
      if (st.weapon === 'zapper') c = P.aquaLight;
      else if (st.weapon === 'rocket') c = P.oliveDark;
      else if (st.weapon === 'tool') c = P.mist;
    }
    if (st.weapon === 'tool') c = i === 0 ? P.steel : P.mist;
    setPx(img, x, y + bob, c);
  }
  if (shoot > 0) {
    const [tx, ty] = px[px.length - 1];
    const flash = st.weapon === 'flamer' ? [P.yellow, P.orange] : st.weapon === 'zapper' ? [P.white, P.aquaLight] : st.weapon === 'tool' ? [P.yellow, P.amber] : [P.white, P.yellow];
    setPx(img, tx + fx, ty + fy + bob, shoot === 1 ? flash[0] : flash[1]);
    if (shoot === 1) setPx(img, tx + 2 * fx, ty + 2 * fy + bob, flash[1]);
    if (st.weapon === 'rocket' && shoot === 1) {
      const [hx, hy] = px[0];
      setPx(img, hx - 2 * fx, hy - 2 * fy + bob, P.orange);
    }
  }
}

/** Legs: phase 0 stand, 1 left stride, 2 right stride. */
function drawLegs(img: IndexedImage, d: number, phase: number, st: InfStyle): void {
  const profile = DIR8[d][1] === 0;
  if (profile) {
    if (phase === 0) {
      setPx(img, 6, 8, st.pants);
      setPx(img, 6, 9, P.night);
      setPx(img, 5, 8, st.pants);
      setPx(img, 5, 9, P.night);
    } else {
      setPx(img, 6, 8, st.pants);
      setPx(img, phase === 1 ? 4 : 5, 9, P.night);
      setPx(img, phase === 1 ? 7 : 8, 9, P.night);
      setPx(img, phase === 1 ? 5 : 7, 8, st.pants);
    }
    return;
  }
  const left = phase !== 2;
  const right = phase !== 1;
  setPx(img, 5, 8, st.pants);
  setPx(img, 7, 8, st.pants);
  if (left) setPx(img, 5, 9, P.night);
  if (right) setPx(img, 7, 9, P.night);
}

function drawTorsoHead(img: IndexedImage, d: number, st: InfStyle, bob: number, hit: boolean): void {
  const [, fy] = DIR8[d];
  const back = fy < 0;
  const y0 = 3 + bob;
  // Helmet row.
  // Neutral helmet so the head reads apart from the team-colored torso; lit from the top-left.
  for (let x = 5; x <= 7; x++) setPx(img, x, y0, st.helmet);
  setPx(img, 5, y0, hiColor(st.helmet));
  if (st.brim) {
    setPx(img, 4, y0 + 1, sideColor(st.helmet));
    setPx(img, 8, y0 + 1, sideColor(st.helmet));
  }
  // Face row.
  const face: Record<number, number[]> = { 0: [7], 1: [6, 7], 2: [5, 6, 7], 3: [5, 6], 4: [5], 5: [5], 6: [], 7: [7] };
  for (let x = 5; x <= 7; x++) setPx(img, x, y0 + 1, face[d].includes(x) ? st.skin : sideColor(st.helmet));
  // Torso: lit from the top-left, belt row darker.
  const rows = [
    [T3, T2, T1],
    [T2, T2, T1],
    [T1, T0, T1],
  ];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) setPx(img, 5 + c, y0 + 2 + r, rows[r][c]);
  if (back) {
    setPx(img, 6, y0 + 2, st.pack);
    setPx(img, 6, y0 + 3, st.pack === P.orange ? P.copper : P.olive);
  }
  if (st.weapon === 'flamer') setPx(img, back ? 6 : 7, y0 + 3, P.copper);
  if (st.sidePack) {
    // Tool satchel on the hip: widens the figure (engineer silhouette).
    setPx(img, 4, y0 + 3, st.pack);
    setPx(img, 4, y0 + 4, P.copper);
  }
  if (hit) setPx(img, 6, y0 + 3, P.brightRed);
}

function drawLying(img: IndexedImage, s: number, st: InfStyle, dead: boolean): void {
  // Horizontal body, head towards s (+1 right / −1 left).
  const cx = 6;
  const at = (k: number) => cx + s * k;
  for (let row = 7; row <= 8; row++) {
    setPx(img, at(-3), row, st.pants);
    setPx(img, at(-2), row, st.pants);
    setPx(img, at(-1), row, row === 7 ? T2 : T1);
    setPx(img, at(0), row, row === 7 ? T2 : T0);
    setPx(img, at(1), row, row === 7 ? T3 : T1);
    setPx(img, at(2), row, row === 7 ? st.skin : st.helmet);
    setPx(img, at(3), row, st.helmet);
  }
  if (dead) {
    setPx(img, at(0), 9, P.bloodDark);
    setPx(img, at(1), 9, P.bloodDark);
    setPx(img, at(-1), 9, P.red);
  }
}

function renderInfantry(st: InfStyle, anim: string, d: number, f: number): IndexedImage {
  const img = createImage(12, 12);
  const [fx, fy] = DIR8[d];
  const behind = fy < 0; // weapon behind the body when facing away
  if (anim === 'die') {
    const s = fx !== 0 ? -fx : d === 2 ? 1 : -1;
    if (f === 0) {
      drawLegs(img, d, 0, st);
      drawTorsoHead(img, d, st, 0, true);
    } else if (f === 1) {
      // Mid-fall: legs planted, torso and head tipping backwards.
      setPx(img, 6, 9, P.night);
      setPx(img, 6 + s, 9, P.night);
      setPx(img, 6, 8, st.pants);
      for (let k = 0; k < 3; k++) {
        setPx(img, 6 + s * (k + 1), 7 - (k >> 1), k === 0 ? T1 : T2);
        setPx(img, 6 + s * (k + 1), 8 - (k >> 1), k === 2 ? T3 : T1);
      }
      setPx(img, 6 + s * 4, 6, st.helmet);
      setPx(img, 6 + s * 4, 7, st.skin);
    } else {
      drawLying(img, s, st, f === 3);
      if (st.weapon !== 'none') {
        setPx(img, 6 - s, 10, st.gun);
        setPx(img, 6 - 2 * s, 10, st.gun);
      }
    }
    return outline(img);
  }
  let bob = 0;
  let phase = 0;
  let shoot = 0;
  let recoil = false;
  if (anim === 'walk') {
    phase = [1, 0, 2, 0][f];
    bob = f % 2 === 1 ? -1 : 0;
  } else if (anim === 'shoot') {
    shoot = f + 1;
    recoil = f === 1;
  }
  if (behind) drawWeapon(img, d, st, bob, shoot, recoil);
  drawLegs(img, d, phase, st);
  drawTorsoHead(img, d, st, bob, false);
  if (anim === 'idle' && f === 1) setPx(img, 6, 3, hiColor(hiColor(st.helmet))); // helmet glint
  if (!behind) drawWeapon(img, d, st, bob, shoot, recoil);
  return outline(img);
}

function infantrySheet(def: UnitDef): SpriteSheet {
  const st = infantryStyle(def);
  return buildSheet(
    {
      key: unitSpriteKey(def.id),
      kind: 'infantry',
      w: 12,
      h: 12,
      dirs: 8,
      mirror: false,
      anims: { idle: 2, walk: 4, shoot: 2, die: 4 },
      anchor: { x: 6, y: 10 },
      fps: 10,
    },
    (anim, dir, f) => renderInfantry(st, anim, dir, f),
  );
}

// ================================================================================================== beasts

function renderBeast(anim: string, d: number, f: number, rng: number): IndexedImage {
  const img = createImage(12, 12);
  const [dx, dy] = DIR8[d];
  const n = dx !== 0 && dy !== 0 ? Math.SQRT2 : 1;
  const ux = dx / n;
  const uy = dy / n;
  const rx = -uy;
  const ry = ux;
  let lunge = 0;
  let scale = 1;
  let dead = 0;
  if (anim === 'shoot') lunge = f === 0 ? 1 : 0;
  if (anim === 'die') {
    dead = f + 1;
    scale = f >= 2 ? 0.85 : 1;
  }
  const cx = 6 + ux * lunge;
  const cy = 7 + uy * lunge;
  const plot = (u: number, v: number, c: number) => setPx(img, Math.round(cx + ux * u + rx * v - 0.5), Math.round(cy + uy * u + ry * v - 0.5), c);
  // Legs first (under the body): three pairs, wiggling when walking.
  if (dead < 2) {
    for (let k = 0; k < 3; k++) {
      const u = -1.3 + k * 1.4;
      const wig = anim === 'walk' ? ((k + f) % 2 === 0 ? 0.8 : -0.8) : 0;
      for (const side of [-1, 1]) {
        const w2 = side < 0 ? wig : -wig;
        plot(u + w2 * 0.5, side * 2.4, P.plumDark);
        plot(u + w2, side * 3.2, P.plumDark);
      }
    }
  }
  // Body: segmented ellipse lit from the top-left; team ramp on the carapace.
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 12; x++) {
      const px = x + 0.5 - cx;
      const py = y + 0.5 - cy;
      const u = (px * ux + py * uy) / scale;
      const v = (px * rx + py * ry) / scale;
      const bu = u / 2.7;
      const bv = v / 2.0;
      const hu = (u - 2.6) / 1.5;
      const hv = v / 1.35;
      const body = bu * bu + bv * bv <= 1;
      const head = hu * hu + hv * hv <= 1;
      if (!body && !head) continue;
      let c: number;
      if (head && !body) c = px + py < 0 ? P.purple : P.plumDark;
      else {
        const lit = px + py;
        c = lit < -1.5 ? T3 : lit < 1.2 ? T2 : T1;
        // Segment grooves across the abdomen.
        if (Math.abs(u + 0.9) < 0.35 || Math.abs(u - 0.6) < 0.3) c = c === T3 ? T2 : T1;
        if (Math.abs(v) < 0.5 && u < -1.6) c = P.purple; // spinneret stripe
      }
      if (dead >= 4) c = c === T3 || c === T2 ? T1 : c === T1 ? T0 : P.plumDark;
      setPx(img, x, y, c);
    }
  }
  // Mandibles and eye.
  if (dead < 3) {
    const open = anim === 'shoot' ? 1.1 : anim === 'idle' && f === 1 ? 0.9 : 0.6;
    plot(3.9, -open, P.mist);
    plot(3.9, open, P.mist);
    plot(2.9, (rng & 1) === 0 ? -0.5 : 0.5, P.brightRed);
  }
  if (dead >= 3) {
    // Acid splat around the husk.
    for (const [u, v] of [[-3, 2], [3, -2], [0, 3], [-2, -3], [3.5, 1.5]] as const) plot(u, v, dead === 3 ? P.leaf : P.green);
  }
  return outline(img);
}

function beastSheet(def: UnitDef): SpriteSheet {
  const seed = new ArtRng(def.id).next();
  return buildSheet(
    {
      key: unitSpriteKey(def.id),
      kind: 'beast',
      w: 12,
      h: 12,
      dirs: 8,
      mirror: false,
      anims: { idle: 2, walk: 4, shoot: 2, die: 4 },
      anchor: { x: 6, y: 9 },
      fps: 10,
    },
    (anim, dir, f) => renderBeast(anim, dir, f, seed),
  );
}

// ============================================================================================ voxel models

/** Tread / wheel stripe markers (alternate per frame so tracks appear to roll). */
const TREAD_A = MARKER_BASE;
const TREAD_B = MARKER_BASE + 1;
/** Thruster flame markers: near / mid / far (far only while thrusting). */
const FLAME_1 = MARKER_BASE + 10;
const FLAME_2 = MARKER_BASE + 11;
const FLAME_3 = MARKER_BASE + 12;
/** Blinking team light. */
const LIGHT = MARKER_BASE + 13;

function frameRemap(anim: string, f: number): (m: number) => number {
  const thrust = anim === 'thrust';
  return (m) => {
    switch (m) {
      case TREAD_A:
        return mat(f % 2 === 0 ? P.slate : P.night);
      case TREAD_B:
        return mat(f % 2 === 0 ? P.night : P.slate);
      case FLAME_1:
        return mat(thrust ? (f === 0 ? P.white : P.paleYellow) : f === 0 ? P.yellow : P.amber);
      case FLAME_2:
        return thrust ? mat(f === 0 ? P.yellow : P.amber) : f === 0 ? mat(P.orange) : 0;
      case FLAME_3:
        return thrust ? mat(f === 0 ? P.orange : P.redOrange) : 0;
      case LIGHT:
        return mat(f % 2 === 0 ? T3 : T1);
      default:
        return 0;
    }
  };
}

interface Barrel {
  /** Start / length along the forward axis (model px from the pivot). */
  f0: number;
  len: number;
  /** Lateral offset (right +). */
  r: number;
  z: number;
  color: number;
  tip: number;
}

interface Rotor {
  f: number;
  r: number;
  z: number;
  radius: number;
}

interface UnitModel {
  size: number;
  /** Body voxels (may vary by frame for walkers). */
  body: (anim: string, frame: number) => Voxels;
  bodyAnims: Record<string, number>;
  turret?: Voxels;
  barrels?: Barrel[];
  rotors?: Rotor[];
  air?: boolean;
  /** Screen lift of airborne bodies above their shadow (px), stored in meta.altitude. */
  altitude?: number;
}

function treads(v: Voxels, x0: number, x1: number, y0: number, y1: number, h: number): void {
  for (let x = x0; x < x1; x++) {
    const m = x % 2 === 0 ? TREAD_A : TREAD_B;
    for (let y = y0; y < y1; y++) {
      for (let z = 0; z < h - 1; z++) vset(v, x, y, z, mat(P.night));
      vset(v, x, y, h - 1, m);
    }
  }
}

function wheel(v: Voxels, x: number, y: number, len = 2): void {
  for (let k = 0; k < len; k++) {
    vset(v, x + k, y, 0, mat(P.night));
    vset(v, x + k, y, 1, (x + k) % 2 === 0 ? TREAD_A : TREAD_B);
  }
}

function seeded(def: UnitDef): ArtRng {
  return new ArtRng(`unit:${def.id}`);
}

function lightVehicle(def: UnitDef): UnitModel {
  const rng = seeded(def);
  const bike = /bike|cycle/.test(def.id);
  const merc = def.flags?.includes('merc');
  if (bike) {
    const v = voxels(11, 5, 5);
    wheel(v, 0, 2);
    wheel(v, 9, 2);
    vbox(v, 2, 2, 1, 9, 3, 2, mat(T1));
    vbox(v, 3, 1, 2, 8, 4, 3, mat(T2));
    vbox(v, 6, 1, 2, 8, 4, 3, mat(T3));
    vbox(v, 3, 1, 3, 5, 4, 4, mat(T1)); // rider
    vset(v, 4, 2, 4, mat(T2)); // helmet
    vbox(v, 7, 0, 3, 8, 5, 4, mat(P.steel)); // handlebar
    vset(v, 9, 2, 2, mat(P.yellow)); // headlight
    return { size: def.sprite.size || 16, body: () => v, bodyAnims: { move: 2 } };
  }
  const v = voxels(11, 7, 5);
  wheel(v, 1, 0);
  wheel(v, 6, 0);
  wheel(v, 1, 6);
  wheel(v, 6, 6);
  vbox(v, 1, 1, 1, 9, 6, 2, mat(merc ? P.olive : T2));
  vbox(v, 2, 1, 1, 8, 6, 2, mat(T2));
  vbox(v, 8, 2, 1, 10, 5, 2, mat(T1)); // nose
  vbox(v, 3, 2, 2, 5, 5, 3, mat(P.night)); // seats
  vbox(v, 3, 1, 2, 4, 6, 4, mat(P.steel)); // roll bar
  if (rng.chance(1, 2)) vbox(v, 1, 2, 2, 3, 5, 3, mat(merc ? P.oliveDark : T1)); // cargo
  vset(v, 9, 1, 2, mat(P.yellow));
  vset(v, 9, 5, 2, mat(P.yellow));
  if (merc) {
    vbox(v, 10, 1, 1, 11, 6, 2, mat(P.steel)); // bull bar
    vbox(v, 0, 2, 2, 1, 5, 4, mat(P.night)); // spare wheel
    vbox(v, 4, 5, 3, 5, 6, 5, mat(P.lavGrey)); // whip antenna
  }
  const turret = voxels(11, 7, 5);
  vbox(turret, 4, 3, 3, 6, 4, 4, mat(P.lavGrey));
  return {
    size: def.sprite.size || 16,
    body: () => v,
    bodyAnims: { move: 2 },
    turret: def.weapons.length ? turret : undefined,
    barrels: [{ f0: 0, len: 3, r: 0, z: 3.5, color: P.steel, tip: P.night }],
  };
}

function mainVehicle(def: UnitDef): UnitModel {
  const v = voxels(13, 9, 4);
  treads(v, 0, 13, 0, 2, 2);
  treads(v, 0, 13, 7, 9, 2);
  vbox(v, 1, 2, 0, 12, 7, 2, mat(T1));
  vbox(v, 1, 2, 2, 11, 7, 3, mat(T2));
  vbox(v, 1, 3, 2, 3, 6, 3, mat(P.slate)); // engine deck
  vbox(v, 1, 0, 2, 12, 1, 3, mat(T1)); // track guards
  vbox(v, 1, 8, 2, 12, 9, 3, mat(T1));
  const turret = voxels(13, 9, 5);
  vbox(turret, 4, 2, 3, 9, 7, 4, mat(T1));
  vbox(turret, 4, 3, 4, 9, 6, 5, mat(T2));
  vset(turret, 5, 4, 4, mat(P.night)); // hatch
  const heavyGun = (def.weapons[0]?.damage ?? 0) >= 30;
  const energy = def.weapons[0]?.damageType === 'energy' || def.weapons[0]?.damageType === 'electric';
  return {
    size: def.sprite.size || 20,
    body: () => v,
    bodyAnims: { move: 2 },
    turret: def.weapons.length ? turret : undefined,
    barrels: [{ f0: 1, len: heavyGun ? 6 : 5, r: 0, z: 4, color: P.steel, tip: energy ? P.aquaLight : P.night }],
  };
}

function harvester(def: UnitDef): UnitModel {
  const v = voxels(13, 9, 4);
  treads(v, 0, 13, 0, 2, 2);
  treads(v, 0, 13, 7, 9, 2);
  vbox(v, 0, 2, 0, 8, 7, 2, mat(T1));
  vbox(v, 0, 2, 2, 8, 7, 3, mat(T2)); // hopper rim
  vbox(v, 1, 3, 2, 7, 6, 3, mat(P.amber)); // gold load
  for (let x = 2; x < 7; x += 2) vset(v, x, 4, 2, mat(P.yellow));
  vbox(v, 8, 2, 0, 12, 7, 2, mat(P.steel)); // cab
  vbox(v, 9, 3, 2, 11, 6, 3, mat(P.skyLight)); // canopy
  vbox(v, 12, 1, 0, 13, 8, 2, mat(P.yellow)); // scoop
  vset(v, 8, 1, 1, LIGHT);
  vset(v, 8, 7, 1, LIGHT);
  return { size: def.sprite.size || 20, body: () => v, bodyAnims: { move: 2 } };
}

function artillery(def: UnitDef): UnitModel {
  const v = voxels(14, 8, 4);
  for (const x of [1, 6, 10]) {
    wheel(v, x, 0);
    wheel(v, x, 7);
  }
  vbox(v, 1, 1, 1, 13, 7, 2, mat(P.slate)); // chassis
  vbox(v, 10, 1, 1, 14, 7, 3, mat(T1)); // cab
  vbox(v, 10, 1, 3, 13, 7, 4, mat(T2));
  vbox(v, 11, 2, 3, 13, 6, 4, mat(P.skyLight));
  vbox(v, 1, 1, 2, 10, 7, 3, mat(T2)); // flatbed
  vbox(v, 1, 3, 2, 3, 5, 3, mat(T1));
  const turret = voxels(14, 8, 6);
  vcyl(turret, 5, 4, 2.2, 3, 4, mat(T1));
  vbox(turret, 4, 2, 4, 7, 6, 5, mat(T2)); // gun shield
  return {
    size: def.sprite.size || 20,
    body: () => v,
    bodyAnims: { move: 2 },
    turret,
    barrels: [
      { f0: -1, len: 8, r: -0.5, z: 4.5, color: P.lavGrey, tip: P.night },
      { f0: -1, len: 8, r: 0.5, z: 4.5, color: P.steel, tip: P.night },
    ],
  };
}

function walker(def: UnitDef): UnitModel {
  const neutral = def.flags?.includes('neutral');
  const accent = neutral ? P.violet : def.weapons[0]?.damageType === 'energy' ? P.aqua : P.sky;
  const bodyAt = (stride: number) => {
    const v = voxels(10, 10, 6);
    for (const [y, s] of [[1, stride], [7, -stride]] as const) {
      vbox(v, 3 + s, y, 0, 7 + s, y + 2, 1, mat(P.night)); // foot
      vbox(v, 4 + s, y, 1, 6 + s, y + 2, 3, mat(P.lavGrey)); // shin
    }
    vbox(v, 2, 1, 3, 8, 9, 5, mat(T1)); // pelvis
    vbox(v, 2, 2, 5, 8, 8, 6, mat(T2));
    return v;
  };
  const frames = [bodyAt(1), bodyAt(-1)];
  const lance = !neutral && (def.weapons[0]?.range ?? 0) >= 8;
  const turret = voxels(10, 10, 11);
  vbox(turret, 3, 2, 6, 8, 8, 8, mat(T1)); // torso
  if (neutral) vbox(turret, 4, 4, 9, 6, 6, 11, mat(accent)); // crest
  if (lance) vbox(turret, 4, 0, 6, 8, 1, 10, mat(T2)); // shield plate
  vbox(turret, 3, 3, 8, 7, 7, 9, mat(T2));
  vset(turret, 7, 4, 7, mat(accent)); // visor
  vset(turret, 7, 5, 7, mat(accent));
  vbox(turret, 4, 0, 6, 7, 2, 8, mat(P.slate)); // arms
  vbox(turret, 4, 8, 6, 7, 10, 8, mat(P.slate));
  const melee = def.weapons[0]?.melee;
  return {
    size: def.sprite.size || 20,
    body: (_a, f) => frames[f % 2],
    bodyAnims: { move: 2 },
    turret,
    barrels: lance
      ? [{ f0: 1, len: 7, r: 4, z: 6, color: P.steel, tip: accent }]
      : melee
      ? [
          { f0: 1, len: 2, r: -4, z: 6, color: P.steel, tip: accent },
          { f0: 1, len: 2, r: 4, z: 6, color: P.steel, tip: accent },
        ]
      : [
          { f0: 1, len: 4, r: -4, z: 6, color: P.steel, tip: accent },
          { f0: 1, len: 4, r: 4, z: 6, color: P.steel, tip: accent },
        ],
  };
}

function titan(def: UnitDef): UnitModel {
  const bodyAt = (k: number) => {
    const v = voxels(18, 16, 9);
    const s = [2, 0, -2, 0][k];
    for (const [y, o] of [[1, s], [11, -s]] as const) {
      vbox(v, 5 + o, y, 0, 12 + o, y + 4, 1, mat(P.night)); // foot
      vbox(v, 6 + o, y + 1, 1, 10 + o, y + 3, 5, mat(P.lavGrey)); // leg
      vbox(v, 7 + o, y + 1, 4, 9 + o, y + 3, 6, mat(P.steel)); // knee
    }
    vbox(v, 4, 3, 5, 14, 13, 7, mat(T1)); // hull
    vbox(v, 4, 4, 7, 14, 12, 8, mat(T2));
    vbox(v, 6, 6, 7, 12, 10, 8, mat(T3));
    vset(v, 4, 3, 7, LIGHT);
    vset(v, 4, 12, 7, LIGHT);
    return v;
  };
  const frames = [0, 1, 2, 3].map(bodyAt);
  const turret = voxels(18, 16, 13);
  vbox(turret, 5, 4, 8, 13, 12, 11, mat(T1));
  vbox(turret, 5, 5, 11, 13, 11, 12, mat(T2));
  vbox(turret, 11, 6, 9, 14, 10, 11, mat(P.slate)); // mantlet
  vset(turret, 13, 7, 10, mat(P.brightRed));
  vset(turret, 13, 8, 10, mat(P.brightRed));
  vbox(turret, 5, 2, 8, 11, 4, 11, mat(P.lavGrey)); // missile pods
  vbox(turret, 5, 12, 8, 11, 14, 11, mat(P.lavGrey));
  return {
    size: def.sprite.size || 32,
    body: (_a, f) => frames[f % 4],
    bodyAnims: { move: 4 },
    turret,
    barrels: [
      { f0: 3, len: 7, r: -1, z: 10, color: P.steel, tip: P.night },
      { f0: 3, len: 7, r: 1, z: 10, color: P.steel, tip: P.night },
    ],
  };
}

function jet(def: UnitDef): UnitModel {
  const v = voxels(15, 13, 3);
  vpoly(v, [[10, 4.5], [3, 0], [1.5, 0], [4.5, 4.5], [4.5, 8.5], [1.5, 13], [3, 13], [10, 8.5]], 1, 2, mat(T2));
  vpoly(v, [[9, 5], [4, 1.5], [3.2, 1.5], [5.5, 5]], 1, 2, mat(T3));
  vbox(v, 2, 5, 0, 14, 8, 2, mat(P.steel)); // fuselage
  vbox(v, 13, 6, 1, 15, 7, 2, mat(P.slate)); // nose
  vbox(v, 9, 6, 2, 11, 7, 3, mat(P.skyLight)); // canopy
  vbox(v, 2, 3, 1, 4, 5, 2, mat(T1)); // tailplanes
  vbox(v, 2, 8, 1, 4, 10, 2, mat(T1));
  vset(v, 1, 5, 1, FLAME_1);
  vset(v, 1, 7, 1, FLAME_1);
  vset(v, 0, 5, 1, FLAME_2);
  vset(v, 0, 7, 1, FLAME_2);
  return { size: def.sprite.size || 20, body: () => v, bodyAnims: { move: 2 }, air: true, altitude: 6 };
}

function heli(def: UnitDef): UnitModel {
  const v = voxels(14, 12, 4);
  vbox(v, 4, 4, 0, 12, 8, 2, mat(T1));
  vbox(v, 4, 4, 2, 11, 8, 3, mat(T2));
  vbox(v, 11, 5, 1, 13, 7, 3, mat(P.skyLight)); // cockpit
  vbox(v, 0, 5, 1, 4, 7, 2, mat(P.lavGrey)); // tail boom
  vbox(v, 0, 4, 1, 1, 8, 3, mat(T1)); // tail fin
  vbox(v, 6, 1, 1, 9, 11, 2, mat(P.slate)); // stub wings
  vbox(v, 5, 1, 1, 9, 2, 2, mat(P.lavGrey)); // rocket pods
  vbox(v, 5, 10, 1, 9, 11, 2, mat(P.lavGrey));
  return { size: def.sprite.size || 20, body: () => v, bodyAnims: { move: 2 }, rotors: [{ f: 1, r: 0, z: 3.5, radius: 7 }], air: true, altitude: 7 };
}

function transport(def: UnitDef): UnitModel {
  const v = voxels(15, 8, 4);
  vbox(v, 1, 2, 0, 14, 6, 2, mat(T1));
  vbox(v, 1, 2, 2, 14, 6, 3, mat(T2));
  vbox(v, 2, 3, 2, 13, 5, 3, mat(T3));
  vbox(v, 13, 3, 2, 15, 5, 3, mat(P.skyLight));
  vbox(v, 0, 2, 0, 1, 6, 2, mat(P.slate)); // rear ramp
  vbox(v, 1, 1, 0, 4, 2, 2, mat(P.slate)); // sponsons
  vbox(v, 1, 6, 0, 4, 7, 2, mat(P.slate));
  return {
    size: def.sprite.size || 20,
    body: () => v,
    bodyAnims: { move: 2 },
    rotors: [
      { f: -4, r: 0, z: 3.5, radius: 4 },
      { f: 4, r: 0, z: 3.5, radius: 4 },
    ],
    air: true,
    altitude: 6,
  };
}

function drone(def: UnitDef): UnitModel {
  const flags = def.flags ?? [];
  const accent = flags.includes('builder') ? P.yellow : flags.includes('repairer') ? P.brightGreen : flags.includes('aegis') ? P.sky : P.aquaLight;
  const v = voxels(12, 11, 6);
  for (let k = 1; k < 10; k++) {
    vset(v, k, k, 1, mat(P.lavGrey));
    vset(v, k, 10 - k, 1, mat(P.lavGrey));
  }
  vbox(v, 3, 3, 0, 8, 8, 2, mat(T1));
  vbox(v, 3, 3, 2, 8, 8, 3, mat(T2));
  vbox(v, 4, 4, 2, 7, 7, 3, mat(T3));
  if (flags.includes('repairer')) {
    vbox(v, 5, 4, 2, 6, 7, 3, mat(accent));
    vbox(v, 4, 5, 2, 7, 6, 3, mat(accent));
  } else vset(v, 5, 5, 2, mat(accent));
  for (const [x, y] of [[1, 1], [1, 9], [9, 1], [9, 9]] as const) vset(v, x, y, 2, mat(P.slate));
  // Role silhouettes: builder crane boom, repairer side arms, aegis emitter dome, spark antenna.
  if (flags.includes('builder')) vbox(v, 7, 5, 2, 11, 6, 3, mat(P.yellow));
  else if (flags.includes('repairer')) {
    vbox(v, 5, 0, 1, 6, 3, 2, mat(P.lavGrey));
    vbox(v, 5, 8, 1, 6, 11, 2, mat(P.lavGrey));
  } else if (flags.includes('aegis')) {
    vbox(v, 4, 4, 3, 7, 7, 4, mat(P.sky));
    vset(v, 5, 5, 4, mat(P.skyLight));
  } else {
    vbox(v, 5, 5, 3, 6, 6, 5, mat(P.steel));
    vset(v, 5, 5, 5, mat(accent));
  }
  return {
    size: def.sprite.size || 20,
    body: () => v,
    bodyAnims: { move: 2 },
    rotors: [
      { f: 4, r: -4, z: 2.5, radius: 1.5 },
      { f: 4, r: 4, z: 2.5, radius: 1.5 },
      { f: -4, r: -4, z: 2.5, radius: 1.5 },
      { f: -4, r: 4, z: 2.5, radius: 1.5 },
    ],
    air: true,
    altitude: 5,
  };
}

function commander(def: UnitDef): UnitModel {
  const tier = def.tier;
  const size = def.sprite.size || [16, 20, 24][tier - 1];
  let v: Voxels;
  if (tier === 1) {
    v = voxels(11, 9, 3);
    vpoly(v, [[10.5, 4.5], [2, 0], [4, 4.5], [2, 9]], 1, 2, mat(T2));
    vpoly(v, [[10, 4.5], [3.5, 1.5], [5, 4.5]], 1, 2, mat(T3));
    vbox(v, 3, 3, 0, 9, 6, 2, mat(P.steel));
    vbox(v, 6, 4, 2, 8, 5, 3, mat(P.skyLight));
    vset(v, 2, 4, 1, FLAME_1);
    vset(v, 1, 4, 1, FLAME_2);
    vset(v, 0, 4, 1, FLAME_3);
  } else if (tier === 2) {
    v = voxels(14, 12, 3);
    vpoly(v, [[13.5, 6], [4, 0.5], [6, 6], [4, 11.5]], 1, 2, mat(T2));
    vpoly(v, [[13, 6], [6, 2.2], [7.5, 6]], 1, 2, mat(T3));
    vbox(v, 4, 4, 0, 12, 8, 2, mat(P.steel));
    vbox(v, 8, 5, 2, 11, 7, 3, mat(P.skyLight));
    vbox(v, 2, 1, 0, 7, 3, 2, mat(T1)); // engine pods
    vbox(v, 2, 9, 0, 7, 11, 2, mat(T1));
    for (const y of [1, 2, 9, 10]) {
      vset(v, 1, y, 1, FLAME_1);
      vset(v, 0, y, 1, FLAME_2);
    }
    vset(v, 3, 5, 1, FLAME_1);
    vset(v, 3, 6, 1, FLAME_1);
  } else {
    v = voxels(17, 15, 4);
    vpoly(v, [[16.5, 7.5], [12, 1], [2, 1], [2, 14], [12, 14]], 0, 2, mat(T1));
    vpoly(v, [[15.5, 7.5], [11.5, 2], [3, 2], [3, 13], [11.5, 13]], 2, 3, mat(T2));
    vbox(v, 4, 6, 2, 14, 9, 3, mat(P.slate)); // flight deck
    for (let x = 5; x < 14; x += 3) vset(v, x, 7, 2, mat(P.yellow));
    vbox(v, 11, 3, 3, 14, 5, 4, mat(P.steel)); // bridge
    vset(v, 13, 4, 3, mat(P.skyLight));
    vset(v, 3, 2, 2, LIGHT);
    vset(v, 3, 12, 2, LIGHT);
    for (const y of [3, 4, 7, 10, 11]) {
      vset(v, 1, y, 1, FLAME_1);
      vset(v, 0, y, 1, FLAME_2);
    }
  }
  return { size, body: () => v, bodyAnims: { hover: 2, thrust: 2 }, air: true, altitude: [8, 10, 12][tier - 1] };
}

function modelFor(def: UnitDef, cls: UnitClass): UnitModel {
  switch (cls) {
    case 'light':
      return lightVehicle(def);
    case 'harvester':
      return harvester(def);
    case 'artillery':
      return artillery(def);
    case 'walker':
      return walker(def);
    case 't3':
      return titan(def);
    case 'jet':
      return jet(def);
    case 'heli':
      return heli(def);
    case 'transport':
      return transport(def);
    case 'drone':
      return drone(def);
    case 'commander':
      return commander(def);
    default:
      return mainVehicle(def);
  }
}

function drawBarrels(img: IndexedImage, barrels: readonly Barrel[], angle: number, ax: number, ay: number, recoil: boolean, flash: boolean): void {
  for (const b of barrels) {
    const len = recoil ? b.len - 1 : b.len;
    const a = projectPoint(angle, b.f0, b.r, b.z);
    const e = projectPoint(angle, b.f0 + len, b.r, b.z);
    const x0 = Math.round(ax + a.x - 0.5);
    const y0 = Math.round(ay + a.y - 0.5);
    const x1 = Math.round(ax + e.x - 0.5);
    const y1 = Math.round(ay + e.y - 0.5);
    line(img, x0, y0, x1, y1, b.color);
    setPx(img, x1, y1, b.tip);
    if (flash) {
      const f = projectPoint(angle, b.f0 + len + 1.5, b.r, b.z);
      setPx(img, Math.round(ax + f.x - 0.5), Math.round(ay + f.y - 0.5), P.white);
      const g = projectPoint(angle, b.f0 + len + 2.5, b.r, b.z);
      setPx(img, Math.round(ax + g.x - 0.5), Math.round(ay + g.y - 0.5), P.yellow);
    }
  }
}

function drawRotors(img: IndexedImage, rotors: readonly Rotor[], angle: number, ax: number, ay: number, frame: number): void {
  for (const r of rotors) {
    const p = projectPoint(angle, r.f, r.r, r.z);
    const cx = Math.round(ax + p.x - 0.5);
    const cy = Math.round(ay + p.y - 0.5);
    const R = Math.round(r.radius);
    if (R <= 1) {
      // Tiny drone rotor: a blur ring that flickers between '+' and 'x'.
      const pts = frame === 0 ? [[-1, 0], [1, 0], [0, -1], [0, 1]] : [[-1, -1], [1, 1], [-1, 1], [1, -1]];
      for (const [dx, dy] of pts) setPx(img, cx + dx, cy + dy, P.steel);
      setPx(img, cx, cy, P.night);
      continue;
    }
    if (frame === 0) {
      line(img, cx - R, cy, cx + R, cy, P.lavGrey);
      line(img, cx, cy - R + 2, cx, cy + R - 2, P.lavGrey);
    } else {
      const d = Math.round(R * 0.7);
      line(img, cx - d, cy - d + 1, cx + d, cy + d - 1, P.lavGrey);
      line(img, cx - d, cy + d - 1, cx + d, cy - d + 1, P.lavGrey);
    }
    setPx(img, cx, cy, P.night);
  }
}

/** Dithered ground shadow (§19.1 rule 8: shadows are dithered, never alpha). */
function shadowOf(img: IndexedImage): IndexedImage {
  return silhouette(img, P.ink, 8);
}

function vehicleSheets(def: UnitDef, cls: UnitClass): SpriteSheet[] {
  const m = modelFor(def, cls);
  const S = m.size;
  const W = S * 2;
  const ax = S;
  const ay = S;
  const kind = cls === 't3' ? 't3' : cls === 'commander' ? 'commander' : m.air ? 'aircraft' : 'vehicle';
  const angleOf = (dir: number) => dir * 64;
  const lift = m.air ? (m.altitude ?? 0) : 0;
  const sheets: SpriteSheet[] = [];
  const body = buildSheet(
    { key: unitSpriteKey(def.id), kind, w: W, h: W, dirs: 16, mirror: true, anims: m.bodyAnims, anchor: { x: ax, y: ay }, fps: 10, meta: m.air ? { altitude: lift } : undefined },
    (anim, dir, f) => {
      const img = renderStack(m.body(anim, f), angleOf(dir), { w: W, h: W, ax, ay, remap: frameRemap(anim, f) });
      const out = outline(img);
      if (m.rotors) drawRotors(out, m.rotors, angleOf(dir), ax, ay, f % 2);
      return out;
    },
  );
  sheets.push(body);
  if (m.turret) {
    const turretVox = m.turret;
    const barrels = m.barrels ?? [];
    sheets.push(
      buildSheet(
        {
          key: unitTurretKey(def.id),
          kind: 'turret',
          w: W,
          h: W,
          dirs: 16,
          mirror: true,
          anims: { idle: 1, shoot: 1 },
          anchor: { x: ax, y: ay },
          fps: 10,
          // Muzzle position in model px: forward distance from the pivot and height (screen lift).
          meta: barrels.length ? { muzzleF: barrels[0].f0 + barrels[0].len, muzzleZ: barrels[0].z } : undefined,
        },
        (anim, dir) => {
          const angle = angleOf(dir);
          const shoot = anim === 'shoot';
          const top = renderStack(turretVox, angle, { w: W, h: W, ax, ay });
          const img = createImage(W, W);
          const away = projectPoint(angle, 1, 0, 0).y < -0.1;
          // Shoot = recoil only; the muzzle flash is the separate 'fx/muzzle' sheet placed at meta.muzzle*.
          if (away) {
            drawBarrels(img, barrels, angle, ax, ay, shoot, false);
            blit(img, top, 0, 0);
          } else {
            blit(img, top, 0, 0);
            drawBarrels(img, barrels, angle, ax, ay, shoot, false);
          }
          return outline(img);
        },
      ),
    );
  }
  if (m.air) {
    const shadowSheet = buildSheet(
      { key: unitShadowKey(def.id), kind: 'shadow', w: W, h: W, dirs: 16, mirror: true, anims: { idle: 1 }, anchor: { x: ax, y: ay }, fps: 10 },
      (_a, dir) => shadowOf(renderFootprint(m.body('move', 0), angleOf(dir), { w: W, h: W, ax, ay }, P.ink)),
    );
    // The body is drawn `lift` px above the shadow by the renderer; bake nothing here, but keep both inside one crop.
    sheets.push(shadowSheet);
  }
  centerCrop(sheets, S, S);
  return sheets;
}

/** All sheets for a unit def: body (+ turret layer, + ground shadow for aircraft/commanders). */
export function unitSheets(def: UnitDef): SpriteSheet[] {
  const cls = unitClass(def);
  if (cls === 'infantry') return [infantrySheet(def)];
  if (cls === 'beast') return [beastSheet(def)];
  return vehicleSheets(def, cls);
}

/** Unit-body pixel test helpers (used by tests and sprite-lint). */
export function isOpaque(img: IndexedImage, x: number, y: number): boolean {
  return getPx(img, x, y) !== CLEAR;
}

export { outlineSheet };
