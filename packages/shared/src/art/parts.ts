// What the generated art is put together from: the team ramp and the markers that change per frame, what a unit's body and a
// building consist of, and the pieces both are made of. units.ts and structures.ts build the common bodies from it,
// factions/*.ts each faction's own (§15 "Silhouettes").
import type { StructureDef, UnitDef } from '../data/types';
import { P } from '../data/palette';
import { FONT_5x7, measureLine, renderText } from './font';
import { dither, line, setPx, type IndexedImage } from './image';
import type { ArtRng } from './rng';
import { MARKER_BASE, mat, vbox, vset, type Voxels } from './stack';

export const T0 = P.team0;
export const T1 = P.team1;
export const T2 = P.team2;
export const T3 = P.team3;

// ================================================================================================== markers

/** Tread / wheel stripe markers (alternate per frame so tracks appear to roll). */
export const TREAD_A = MARKER_BASE;
export const TREAD_B = MARKER_BASE + 1;
/** Thruster flame markers: near / mid / far (far only while thrusting). */
export const FLAME_1 = MARKER_BASE + 10;
export const FLAME_2 = MARKER_BASE + 11;
export const FLAME_3 = MARKER_BASE + 12;
/** Blinking team light. */
export const LIGHT = MARKER_BASE + 13;

/** Glow markers flicker between two warm (or cold) shades per frame. */
export const GLOW_HOT = MARKER_BASE + 20;
export const GLOW_COLD = MARKER_BASE + 21;
export const GLOW_AETHER = MARKER_BASE + 22;

// ================================================================================================= infantry

export type InfWeapon = 'rifle' | 'rocket' | 'tool' | 'flamer' | 'zapper' | 'sniper' | 'none';

/** One frame of a figure on its feet: `d` 0 = east … 7 = north-east, `y` the row of its helmet, `step` 0 = standing, 1 / 2 = a stride. */
export interface FigureFrame {
  img: IndexedImage;
  d: number;
  y: number;
  step: number;
  anim: string;
}

export interface InfStyle {
  helmet: number;
  /** Silhouette extras: merc wide-brim hat, engineer side tool pack. */
  brim: boolean;
  sidePack: boolean;
  skin: number;
  pants: number;
  pack: number;
  weapon: InfWeapon;
  gun: number;
  /** The end of the gun: its color, and whether it opens like a trumpet. */
  tip?: number;
  flared?: boolean;
  /** Drawn over uniform and helmet: a coat, a hat. */
  wear?: (f: FigureFrame) => void;
}

// ================================================================================================== vehicles

export interface Barrel {
  /** Start / length along the forward axis (model px from the pivot). */
  f0: number;
  len: number;
  /** Lateral offset (right +). */
  r: number;
  z: number;
  /** How much higher its tip is than where it starts: it looks up at the sky. */
  rise?: number;
  color: number;
  tip: number;
}

export interface Rotor {
  f: number;
  r: number;
  z: number;
  radius: number;
}

export interface UnitModel {
  size: number;
  /** Body voxels (may vary by frame for walkers). */
  body: (anim: string, frame: number) => Voxels;
  bodyAnims: Record<string, number>;
  turret?: Voxels;
  barrels?: Barrel[];
  /** It has no barrel: lightning comes out of the turret here, px ahead of its middle and above the ground. */
  glass?: { f: number; z: number };
  /**
   * What it sets itself up as (§11.6): the steps on the way there, the last one when it is; how high its extra guns stand, or the
   * ball of the coil it is then (it has no turret meanwhile), px.
   */
  setUp?: { steps: readonly Voxels[]; gunZ?: number; fireZ?: number };
  rotors?: Rotor[];
  air?: boolean;
  /** Screen lift of airborne bodies above their shadow (px), stored in meta.altitude. */
  altitude?: number;
}

export function treads(v: Voxels, x0: number, x1: number, y0: number, y1: number, h: number): void {
  for (let x = x0; x < x1; x++) {
    const m = x % 2 === 0 ? TREAD_A : TREAD_B;
    for (let y = y0; y < y1; y++) {
      for (let z = 0; z < h - 1; z++) vset(v, x, y, z, mat(P.night));
      vset(v, x, y, h - 1, m);
    }
  }
}

export function wheel(v: Voxels, x: number, y: number, len = 2): void {
  for (let k = 0; k < len; k++) {
    vset(v, x + k, y, 0, mat(P.night));
    vset(v, x + k, y, 1, (x + k) % 2 === 0 ? TREAD_A : TREAD_B);
  }
}

// ================================================================================================= buildings

/** Screen-space decoration drawn after voxel rendering; `oh` = overhang rows above the footprint. */
export type Deco = (img: IndexedImage, frame: number, toScreen: (x: number, y: number, z: number) => [number, number]) => void;

export interface Build {
  W: number;
  H: number;
  v: Voxels;
  decos: Deco[];
  /** Roof rectangle (model coords) for the letter, or null. */
  roof: { x0: number; y0: number; x1: number; y1: number; z: number } | null;
  letter: string | null;
  /** Extra rows needed above the model by decorations (antennas, smoke). */
  decoTop: number;
  accent: number;
  /** Turret barrel spec (pivot at footprint centre). */
  barrel?: { z: number; len: number; twin: boolean; color: number; tip: number; head: number; headR: number; style: 'gun' | 'coil' | 'laser' | 'mortar' | 'rail' | 'flak' };
  /** It is a coil: its lightning jumps from a ball this far above the middle of the footprint, px. */
  fireZ?: number;
}

export type Builder = (b: Build, def: StructureDef, rng: ArtRng) => void;

/** Footprint pad: concrete slab under most structures (z 0). */
export function pad(b: Build, inset = 1, color: number = P.slate): void {
  vbox(b.v, inset, inset, 0, b.W - inset, b.H - inset, 1, mat(color));
}

/**
 * A building block: walls (south face shows the wall color's darker partner), roof, team trim on the roof rim
 * and an accent band on the walls. Returns the roof rectangle.
 */
export function block(b: Build, x0: number, y0: number, x1: number, y1: number, h: number, opts: { wall?: number; roof?: number; trim?: boolean; band?: boolean; z0?: number } = {}): NonNullable<Build['roof']> {
  const z0 = opts.z0 ?? 1;
  const wall = opts.wall ?? P.steel;
  const roof = opts.roof ?? P.mist;
  vbox(b.v, x0, y0, z0, x1, y1, z0 + h - 1, mat(wall));
  vbox(b.v, x0, y0, z0 + h - 1, x1, y1, z0 + h, mat(roof));
  const zr = z0 + h - 1;
  if (opts.trim !== false) {
    for (let x = x0; x < x1; x++) {
      vset(b.v, x, y0, zr, mat(T2));
      vset(b.v, x, y1 - 1, zr, mat(T1));
    }
    for (let y = y0; y < y1; y++) {
      vset(b.v, x0, y, zr, mat(T2));
      vset(b.v, x1 - 1, y, zr, mat(T1));
    }
  }
  if (opts.band !== false && h >= 4) vbox(b.v, x0, y1 - 1, z0 + 1, x1, y1, z0 + 2, mat(b.accent));
  return { x0, y0, x1, y1, z: zr };
}

export function lights(b: Build, pts: readonly (readonly [number, number, number])[]): void {
  for (const [x, y, z] of pts) vset(b.v, x, y, z, LIGHT);
}

export function roofCorners(r: NonNullable<Build['roof']>): [number, number, number][] {
  return [
    [r.x0 + 1, r.y0 + 1, r.z + 1],
    [r.x1 - 2, r.y0 + 1, r.z + 1],
  ];
}

/** Door on the south wall of a block (screen-space; drawn dark with a team lintel). */
export function door(b: Build, x0: number, x1: number, ySouth: number, h: number, hazard = false): void {
  b.decos.push((img, _f, ts) => {
    for (let z = 1; z < 1 + h; z++) {
      for (let x = x0; x < x1; x++) {
        const [sx, sy] = ts(x, ySouth, z);
        const stripe = hazard && ((x + z) & 3) < 2;
        setPx(img, sx, sy, hazard ? (stripe ? P.yellow : P.night) : z === h ? T1 : P.night);
      }
    }
  });
}

export function chimney(b: Build, x: number, y: number, zBase: number, h: number, smoke = true): void {
  vbox(b.v, x, y, zBase, x + 2, y + 2, zBase + h, mat(P.lavGrey));
  vset(b.v, x, y, zBase + h - 1, mat(P.night));
  if (!smoke) return;
  b.decoTop = Math.max(b.decoTop, 5);
  b.decos.push((img, f, ts) => {
    const [sx, sy] = ts(x, y, zBase + h);
    const puffs = f === 0 ? [[0, -2], [1, -4]] : [[1, -3], [0, -5], [1, -6]];
    for (const [dx, dy] of puffs) {
      setPx(img, sx + dx, sy + dy, P.steel);
      if (dither(sx + dx + 1, sy + dy, 8)) setPx(img, sx + dx + 1, sy + dy, P.mist);
    }
  });
}

export function antenna(b: Build, x: number, y: number, z: number, len: number): void {
  b.decoTop = Math.max(b.decoTop, len + 1);
  b.decos.push((img, f, ts) => {
    const [sx, sy] = ts(x, y, z);
    line(img, sx, sy, sx, sy - len, P.lavGrey);
    setPx(img, sx, sy - len - 1, f === 0 ? T3 : T1);
  });
}

export function dish(b: Build, x: number, y: number, z: number, r: number, spin: boolean): void {
  b.decos.push((img, f, ts) => {
    const [sx, sy] = ts(x, y, z);
    const flip = spin && f === 1;
    for (let dx = -r; dx <= r; dx++) {
      const yy = Math.round(Math.abs(dx) * 0.5);
      setPx(img, sx + (flip ? -dx : dx), sy - 1 - (r - yy) + r, P.mist);
    }
    for (let dx = -r + 1; dx <= r - 1; dx++) setPx(img, sx + dx, sy - 1, P.steel);
    line(img, sx, sy - 1, sx + (flip ? -1 : 1), sy - 3, P.lavGrey);
    setPx(img, sx + (flip ? -1 : 1), sy - 3, P.brightRed);
  });
}

export function glyphDeco(b: Build, text: string, color: number): void {
  b.letter = null;
  b.decos.push((img, _f, ts) => {
    const r = b.roof;
    if (!r) return;
    const [x0, y0] = ts(r.x0, r.y0, r.z);
    const [x1, y1] = ts(r.x1, r.y1, r.z);
    const w = measureLine(text, FONT_5x7);
    renderText(img, text, Math.floor((x0 + x1 - w) / 2), Math.floor((y0 + y1 - 7) / 2), color, { shadow: P.night });
  });
}

// ================================================================================================== factions

/** Where the infantry in a building stands (§11.9), one place for each it has room for. The first ones are taken first. */
export interface Posts {
  /** Their feet, px from the footprint's top left as drawn (the building's height taken off), and where they look: 0–7, 0 = east, clockwise. */
  at: readonly (readonly [x: number, y: number, dir: number])[];
  /** How many of a figure's lowest rows the parapet in front of it hides. */
  hidden: number;
}

/** What sets a faction's own units and buildings apart from the common ones, by def id. */
export interface FactionLooks {
  /** Infantry: how the figure differs from the common one. */
  figures?: Record<string, Partial<InfStyle>>;
  /** Everything else: a body of its own. */
  models?: Record<string, (def: UnitDef) => UnitModel>;
  buildings?: Record<string, Builder>;
  posts?: Record<string, Posts>;
}
