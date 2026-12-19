// Placeholder structure sprites (§19.6, §19.2): footprint × 16 px boxes (+ up to 8 px top overhang) drawn in
// the game's 3/4 oblique view with voxel stacking, a 1-px ink outline, the faction/category accent color,
// team-ramp roof trim + blinking team lights, a letter/glyph on the roof, and role details (doors, chimneys,
// dishes, drills, silos...). Every structure sheet has:
//   idle 2 frames · damaged 2 frames (cracks, fire, smoke) · build 3 frames (construction stages)
// Turret structures also get a direction-framed barrel layer (`s/<id>#barrel`, 16 dirs, idle/shoot).

import type { StructureDef } from '../data/types';
import { P, quantizeHex } from '../data/palette';
import { FACTIONS } from '../data/factions';
import { createImage, dither, fillRect, getPx, line, outline, setPx, blit, CLEAR, strokeRect, type IndexedImage } from './image';
import { mat, MARKER_BASE, projectPoint, renderStack, vbox, vcyl, vdome, voxels, vset, type Voxels } from './stack';
import { buildSheet, cropImage, opaqueBounds } from './sheet';
import { ArtRng } from './rng';
import { cosInt, sinInt, TRIG_ONE } from '../math/trig';
import { renderText, FONT_5x7, measureLine } from './font';
import { structureBarrelKey, structureSpriteKey, type SpriteSheet } from './types';

const T1 = P.team1;
const T2 = P.team2;
const T3 = P.team3;

/** Blinking team light marker. */
const LIGHT = MARKER_BASE + 13;
/** Glow markers flicker between two warm (or cold) shades per frame. */
const GLOW_HOT = MARKER_BASE + 20;
const GLOW_COLD = MARKER_BASE + 21;
const GLOW_AETHER = MARKER_BASE + 22;

function remapFor(frame: number): (m: number) => number {
  return (m) => {
    switch (m) {
      case LIGHT:
        return mat(frame % 2 === 0 ? T3 : T1);
      case GLOW_HOT:
        return mat(frame % 2 === 0 ? P.yellow : P.orange);
      case GLOW_COLD:
        return mat(frame % 2 === 0 ? P.foam : P.aquaLight);
      case GLOW_AETHER:
        return mat(frame % 2 === 0 ? P.pinkPale : P.lavender);
      default:
        return 0;
    }
  };
}

const CATEGORY_ACCENT: Record<StructureDef['category'], number> = {
  command: P.sand,
  industry: P.copper,
  power: P.yellow,
  defense: P.red,
  special: P.violet,
};

/** Faction accent (§15 palettes quantized to the master palette) or a category color for common structures. */
export function structureAccent(def: StructureDef): number {
  if (def.faction !== 'common') {
    const pal = FACTIONS[def.faction]?.palette;
    if (pal && pal.length) return quantizeHex(pal[0]);
  }
  return CATEGORY_ACCENT[def.category];
}

/** Screen-space decoration drawn after voxel rendering; `oh` = overhang rows above the footprint. */
type Deco = (img: IndexedImage, frame: number, toScreen: (x: number, y: number, z: number) => [number, number]) => void;

interface Build {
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
}

function newBuild(def: StructureDef, w: number, h: number): Build {
  const W = w * 16;
  const H = h * 16;
  return { W, H, v: voxels(W, H, 24), decos: [], roof: null, letter: initials(def.name, w), decoTop: 0, accent: structureAccent(def) };
}

function initials(name: string, w: number): string {
  const words = name.replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (w >= 2 && words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return words[0][0].toUpperCase();
}

/** Footprint pad: concrete slab under most structures (z 0). */
function pad(b: Build, inset = 1, color: number = P.slate): void {
  vbox(b.v, inset, inset, 0, b.W - inset, b.H - inset, 1, mat(color));
}

/**
 * A building block: walls (south face shows the wall color's darker partner), roof, team trim on the roof rim
 * and an accent band on the walls. Returns the roof rectangle.
 */
function block(b: Build, x0: number, y0: number, x1: number, y1: number, h: number, opts: { wall?: number; roof?: number; trim?: boolean; band?: boolean; z0?: number } = {}): NonNullable<Build['roof']> {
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

function lights(b: Build, pts: readonly (readonly [number, number, number])[]): void {
  for (const [x, y, z] of pts) vset(b.v, x, y, z, LIGHT);
}

function roofCorners(r: NonNullable<Build['roof']>): [number, number, number][] {
  return [
    [r.x0 + 1, r.y0 + 1, r.z + 1],
    [r.x1 - 2, r.y0 + 1, r.z + 1],
  ];
}

/** Door on the south wall of a block (screen-space; drawn dark with a team lintel). */
function door(b: Build, x0: number, x1: number, ySouth: number, h: number, hazard = false): void {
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

function chimney(b: Build, x: number, y: number, zBase: number, h: number, smoke = true): void {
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

function antenna(b: Build, x: number, y: number, z: number, len: number): void {
  b.decoTop = Math.max(b.decoTop, len + 1);
  b.decos.push((img, f, ts) => {
    const [sx, sy] = ts(x, y, z);
    line(img, sx, sy, sx, sy - len, P.lavGrey);
    setPx(img, sx, sy - len - 1, f === 0 ? T3 : T1);
  });
}

function dish(b: Build, x: number, y: number, z: number, r: number, spin: boolean): void {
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

function glyphDeco(b: Build, text: string, color: number): void {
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

// ----------------------------------------------------------------------------------------------- builders

type Builder = (b: Build, def: StructureDef, rng: ArtRng) => void;

const genericBlock: Builder = (b) => {
  pad(b);
  const inset = b.W <= 16 ? 2 : 3;
  const h = Math.min(10, 4 + Math.max(b.W, b.H) / 8);
  b.roof = block(b, inset, inset + 1, b.W - inset, b.H - inset, Math.round(h));
  lights(b, roofCorners(b.roof));
};

const core: Builder = (b) => {
  pad(b);
  b.roof = block(b, 4, 10, b.W - 4, b.H - 4, 6, { roof: P.steel });
  vcyl(b.v, b.W / 2, b.H / 2 + 3, 13, 6, 9, mat(T1));
  vcyl(b.v, b.W / 2, b.H / 2 + 3, 12, 9, 10, mat(T2));
  vdome(b.v, b.W / 2, b.H / 2 + 3, 9, 10, 6, mat(P.skyLight));
  for (const [x, y] of [[8, 14], [b.W - 9, 14], [8, b.H - 8], [b.W - 9, b.H - 8]] as const) vbox(b.v, x - 2, y - 2, 6, x + 2, y + 2, 9, mat(P.lavGrey));
  lights(b, [[8, 14, 9], [b.W - 9, 14, 9], [8, b.H - 8, 9], [b.W - 9, b.H - 8, 9]]);
  antenna(b, b.W / 2, b.H / 2 + 3, 16, 6);
  door(b, b.W / 2 - 5, b.W / 2 + 5, b.H - 5, 4, true);
  b.letter = null;
};

const barracks: Builder = (b) => {
  pad(b);
  b.roof = block(b, 3, 5, b.W - 3, b.H - 4, 7, { roof: P.sageLight, wall: P.sage });
  // Gabled ridge.
  vbox(b.v, 4, b.H / 2 - 3, 8, b.W - 4, b.H / 2 + 1, 9, mat(P.sage));
  door(b, b.W / 2 - 3, b.W / 2 + 3, b.H - 5, 4);
  b.decoTop = Math.max(b.decoTop, 6);
  b.decos.push((img, f, ts) => {
    const [sx, sy] = ts(5, 6, 8);
    line(img, sx, sy, sx, sy - 9, P.lavGrey);
    const wave = f === 0 ? [0, 0, 1] : [1, 0, 0];
    for (let k = 0; k < 4; k++) for (let r = 0; r < 3; r++) setPx(img, sx + 1 + k, sy - 9 + r + (k > 1 ? wave[r] : 0), r === 0 ? T3 : T2);
  });
  lights(b, [[b.W - 5, 6, 8]]);
};

const factory: Builder = (b, _d) => {
  pad(b);
  b.roof = block(b, 2, 6, b.W - 2, b.H - 3, 9, { roof: P.steel, wall: P.steel });
  for (let x = 4; x < b.W - 4; x += 4) vbox(b.v, x, 7, 9, x + 2, b.H - 4, 10, mat(T2)); // roof ribs
  door(b, 6, b.W - 6, b.H - 4, 6, true);
  chimney(b, b.W - 8, 8, 10, 3);
  lights(b, [[3, 7, 10], [b.W - 4, 7, 10]]);
};

const refinery: Builder = (b) => {
  pad(b);
  b.roof = block(b, 2, 18, b.W - 2, b.H - 3, 6, { roof: P.mist });
  vcyl(b.v, b.W / 2 - 6, 13, 7, 1, 11, mat(P.steel)); // silo
  vcyl(b.v, b.W / 2 - 6, 13, 6, 11, 12, mat(T2));
  vcyl(b.v, b.W / 2 - 6, 13, 4, 11, 12, mat(P.amber));
  vbox(b.v, b.W - 16, 8, 1, b.W - 4, 18, 5, mat(P.yellow)); // gold hopper
  vbox(b.v, b.W - 15, 9, 5, b.W - 5, 17, 6, mat(P.amber));
  door(b, 6, 14, b.H - 4, 3, true);
  lights(b, [[b.W - 4, 19, 7]]);
};

const airpad: Builder = (b) => {
  pad(b, 1, P.night);
  vbox(b.v, 2, 2, 1, b.W - 2, b.H - 2, 2, mat(P.slate));
  b.decos.push((img, f, ts) => {
    const [cx, cy] = ts(b.W / 2, b.H / 2 + 2, 2);
    const r = Math.min(b.W, b.H) / 2 - 6;
    for (let a = 0; a < 1024; a += 16) setPx(img, Math.round(cx + (cosInt(a) * r) / TRIG_ONE), Math.round(cy + (sinInt(a) * r) / TRIG_ONE), P.yellow);
    renderText(img, 'H', cx - 2, cy - 4, P.white);
    for (const [x, y] of [[4, 4], [b.W - 5, 4], [4, b.H - 5], [b.W - 5, b.H - 5]] as const) {
      const [lx, ly] = ts(x, y, 2);
      setPx(img, lx, ly, f === 0 ? T3 : T1);
    }
  });
  b.roof = block(b, b.W - 12, 3, b.W - 3, 12, 8, { roof: P.skyLight }); // control tower
  b.letter = null;
};

const tower: Builder = (b, def) => {
  pad(b);
  const c = b.W / 2;
  const r = Math.max(3, Math.min(b.W, b.H) / 4);
  vcyl(b.v, c, b.H / 2 + 2, r + 1, 1, 3, mat(P.lavGrey));
  b.roof = block(b, Math.round(c - r), Math.round(b.H / 2 + 2 - r), Math.round(c + r), Math.round(b.H / 2 + 2 + r), Math.min(12, 6 + b.W / 8), { roof: P.steel, band: false });
  const top = b.roof.z + 1;
  const id = def.id;
  if (/locator|sensor|comms|jammer|spire/.test(id)) dish(b, c, b.H / 2 + 2, top, Math.max(2, Math.round(r)), true);
  else if (/core_tower|beacon/.test(id)) {
    vbox(b.v, Math.round(c) - 1, Math.round(b.H / 2 + 1), top, Math.round(c) + 1, Math.round(b.H / 2 + 3), top + 2, LIGHT);
  }
  antenna(b, Math.round(c + r) - 1, Math.round(b.H / 2 + 3 - r), top, 4);
  // The tower roof is too small for a letter: paint the initials on the pad in front instead.
  const text = b.letter;
  b.letter = null;
  if (text && b.W >= 32) {
    b.decos.push((img, _f, ts) => {
      const [sx, sy] = ts(2, b.H - 9, 1);
      renderText(img, text, sx + 1, sy, P.mist, { shadow: P.night });
    });
  }
};

const lab: Builder = (b, def) => {
  pad(b);
  b.roof = block(b, 3, 6, b.W - 3, b.H - 3, 6, { roof: P.mist, wall: P.mist });
  const adv = /advanced/.test(def.id);
  vdome(b.v, b.W / 2, b.H / 2 + 1, adv ? 11 : 9, 6, adv ? 6 : 5, mat(adv ? P.lavender : P.skyLight));
  lights(b, roofCorners(b.roof));
  door(b, b.W / 2 - 3, b.W / 2 + 3, b.H - 4, 3);
  b.letter = null;
};

const superweapon: Builder = (b) => {
  pad(b, 1, P.night);
  b.roof = block(b, 3, 6, b.W - 3, b.H - 3, 5, { roof: P.slate, wall: P.lavGrey });
  vcyl(b.v, b.W / 2, b.H / 2 + 2, 14, 5, 7, mat(T1));
  vcyl(b.v, b.W / 2, b.H / 2 + 2, 12, 7, 8, mat(T2));
  vcyl(b.v, b.W / 2, b.H / 2 + 2, 8, 7, 13, mat(P.lavGrey));
  vcyl(b.v, b.W / 2, b.H / 2 + 2, 5, 13, 14, GLOW_HOT);
  vcyl(b.v, b.W / 2, b.H / 2 + 2, 3, 13, 14, mat(P.crimson));
  lights(b, [[5, 7, 6], [b.W - 6, 7, 6], [5, b.H - 4, 6], [b.W - 6, b.H - 4, 6]]);
  b.letter = null;
};

const drill: Builder = (b, def) => {
  pad(b);
  b.roof = block(b, 2, 4, b.W - 2, b.H - 2, 4, { roof: P.steel, wall: P.lavGrey, trim: true });
  const laser = /laser/.test(def.id);
  const aether = /aether/.test(def.id);
  const cx = b.W / 2;
  const cy = b.H / 2 + 1;
  const r = Math.min(b.W, b.H) / 2 - 4;
  vcyl(b.v, cx, cy, r, 4, 6, mat(P.slate));
  vcyl(b.v, cx, cy, 2, 6, 8, aether ? GLOW_AETHER : laser ? GLOW_HOT : mat(P.mist));
  b.decos.push((img, f, ts) => {
    const [sx, sy] = ts(cx, cy, 6);
    const R = Math.round(r) - 1;
    const pts = f === 0 ? [[R, 0], [-R, 0], [0, R], [0, -R]] : [[R - 1, R - 1], [-R + 1, -R + 1], [R - 1, -R + 1], [-R + 1, R - 1]];
    for (const [dx, dy] of pts) line(img, sx, sy, sx + dx, sy + dy, laser ? P.red : P.lavGrey);
  });
  b.letter = null;
  lights(b, [[3, 5, 4]]);
  if ((def.tier ?? 1) >= 2 && !laser && !aether) {
    // Pneumatic: twin piston stacks above the roof corners (distinct silhouette from the mechanical drill).
    vbox(b.v, 3, b.H - 6, 4, 5, b.H - 4, 9, mat(P.lavGrey));
    vbox(b.v, b.W - 5, b.H - 6, 4, b.W - 3, b.H - 4, 9, mat(P.lavGrey));
    vbox(b.v, 3, b.H - 6, 9, 5, b.H - 4, 10, mat(T2));
    vbox(b.v, b.W - 5, b.H - 6, 9, b.W - 3, b.H - 4, 10, mat(T2));
  }
};

const pump: Builder = (b, def) => {
  pad(b);
  if (def.placeOn !== 'water') {
    // Water extractor (works anywhere): condenser tower with fins beside a smaller tank.
    const r0 = Math.min(b.W, b.H) / 2 - 5;
    vcyl(b.v, b.W / 2 + 3, b.H / 2 + 2, r0, 1, 5, mat(P.steel));
    vcyl(b.v, b.W / 2 + 3, b.H / 2 + 2, r0 - 1.5, 5, 6, GLOW_COLD);
    vbox(b.v, 3, 3, 1, 8, 8, 11, mat(P.lavGrey));
    for (let z = 3; z < 11; z += 2) vbox(b.v, 2, 2, z, 9, 9, z + 1, mat(P.steel));
    vbox(b.v, 4, 4, 11, 7, 7, 12, mat(T2));
    b.roof = null;
    b.letter = null;
    lights(b, [[2, b.H - 3, 2]]);
    return;
  }
  const r = Math.min(b.W, b.H) / 2 - 2.5;
  vcyl(b.v, b.W / 2, b.H / 2 + 1, r, 1, 6, mat(P.steel));
  vcyl(b.v, b.W / 2, b.H / 2 + 1, r - 1, 6, 7, mat(P.sky));
  vcyl(b.v, b.W / 2, b.H / 2 + 1, r - 2.5, 6, 7, GLOW_COLD);
  b.roof = null;
  b.letter = null;
  lights(b, [[2, b.H / 2, 2]]);
};

const crafter: Builder = (b, def) => {
  pad(b);
  const id = def.id;
  const roofColor = /circuit/.test(id) ? P.forest : /silicon/.test(id) ? P.indigo : /vulcan|rubber/.test(id) ? P.charcoal : /latex/.test(id) ? P.sageDark : P.mist;
  b.roof = block(b, 2, 5, b.W - 2, b.H - 2, 6, { roof: roofColor });
  if (/circuit/.test(id)) {
    for (let x = 5; x < b.W - 5; x += 3) vbox(b.v, x, 7, 6, x + 1, b.H - 4, 7, mat(P.lime));
  }
  if (/foundry|smelter|vulcan|recycler/.test(id)) {
    chimney(b, b.W - 7, 6, 7, 4);
    b.decos.push((img, f, ts) => {
      for (let x = 5; x < 9; x++) {
        const [sx, sy] = ts(x, b.H - 3, 3);
        setPx(img, sx, sy, f === 0 ? P.orange : P.yellow);
      }
    });
  }
  if (/salvager|recycler/.test(id)) vbox(b.v, 4, 7, 6, 8, 11, 8, mat(P.rust));
  lights(b, roofCorners(b.roof));
};

const storage: Builder = (b, def) => {
  pad(b);
  if (/water|tank/.test(def.id)) {
    vcyl(b.v, b.W / 2, b.H / 2 + 1, b.W / 2 - 3, 1, 9, mat(P.steel));
    vcyl(b.v, b.W / 2, b.H / 2 + 1, b.W / 2 - 3, 9, 10, mat(P.sky));
    vcyl(b.v, b.W / 2, b.H / 2 + 1, b.W / 2 - 5, 9, 10, mat(T2));
    b.roof = null;
    b.letter = null;
    return;
  }
  // Depot: stacked crates.
  b.roof = block(b, 3, 6, b.W - 3, b.H - 3, 4, { roof: P.sand, wall: P.tan });
  vbox(b.v, 5, 7, 4, 13, 14, 8, mat(P.sand));
  vbox(b.v, 16, 9, 4, b.W - 5, b.H - 5, 7, mat(P.sandDark));
  vbox(b.v, 5, 7, 7, 13, 8, 8, mat(T2));
  b.letter = null;
};

const massDriver: Builder = (b) => {
  pad(b);
  b.roof = block(b, 4, 8, b.W - 4, b.H - 4, 5, { roof: P.steel });
  vbox(b.v, b.W / 2 - 2, 3, 5, b.W / 2 + 2, b.H - 6, 7, mat(P.lavGrey));
  vbox(b.v, b.W / 2 - 1, 3, 7, b.W / 2 + 1, b.H - 6, 8, mat(T2));
  lights(b, [[b.W / 2, 4, 8]]);
  b.letter = null;
};

const node: Builder = (b, def) => {
  const big = /large/.test(def.id) || b.W > 16;
  vcyl(b.v, b.W / 2, b.H / 2 + 1, big ? 5 : 3, 0, 2, mat(P.lavGrey));
  vbox(b.v, b.W / 2 - 1, b.H / 2, 2, b.W / 2 + 1, b.H / 2 + 2, big ? 12 : 9, mat(P.steel));
  vbox(b.v, b.W / 2 - (big ? 4 : 3), b.H / 2, big ? 12 : 9, b.W / 2 + (big ? 4 : 3), b.H / 2 + 2, big ? 13 : 10, mat(T2));
  lights(b, [[b.W / 2 - (big ? 4 : 3), b.H / 2, big ? 13 : 10], [b.W / 2 + (big ? 3 : 2), b.H / 2, big ? 13 : 10]]);
  b.letter = null;
};

const generator: Builder = (b, def) => {
  const id = def.id;
  if (/solar/.test(id)) {
    pad(b, 1, P.lavGrey);
    for (let y = 3; y < b.H - 2; y += 6) {
      for (let x = 2; x < b.W - 2; x++) for (let k = 0; k < 4; k++) vset(b.v, x, y + k, 1 + (k >> 1), mat((x % 4 === 0) ? P.indigo : k === 0 ? P.sky : P.blue));
    }
    lights(b, [[2, 2, 1]]);
    b.letter = null;
    return;
  }
  if (/wind/.test(id)) {
    pad(b);
    vcyl(b.v, b.W / 2, b.H / 2 + 2, 3, 1, 3, mat(P.lavGrey));
    vbox(b.v, b.W / 2 - 1, b.H / 2 + 1, 3, b.W / 2 + 1, b.H / 2 + 3, 13, mat(P.mist));
    b.decoTop = 8;
    b.decos.push((img, f, ts) => {
      const [hx, hy] = ts(b.W / 2, b.H / 2 + 2, 13);
      const blades = f === 0 ? [[0, -7], [6, 4], [-6, 4]] : [[0, 7], [6, -4], [-6, -4]];
      for (const [dx, dy] of blades) line(img, hx, hy, hx + dx, hy + dy, P.white);
      setPx(img, hx, hy, T2);
    });
    b.letter = null;
    return;
  }
  if (/battery/.test(id)) {
    pad(b);
    const n = Math.max(1, Math.floor((b.W - 4) / 6));
    for (let k = 0; k < n; k++) {
      const x = 3 + k * 6;
      vbox(b.v, x, 4, 1, x + 4, b.H - 3, 7, mat(P.lavGrey));
      vbox(b.v, x + 1, 5, 7, x + 3, b.H - 4, 8, mat(k % 2 === 0 ? P.brightGreen : P.lime));
      vset(b.v, x + 1, 4, 7, mat(T2));
    }
    b.letter = null;
    lights(b, [[2, 2, 2]]);
    return;
  }
  if (/geothermal/.test(id)) {
    pad(b, 1, P.charcoal);
    vcyl(b.v, b.W / 2 + 4, b.H / 2 + 4, 9, 1, 3, mat(P.slate));
    vcyl(b.v, b.W / 2 + 4, b.H / 2 + 4, 7, 2, 3, mat(P.night));
    vcyl(b.v, b.W / 2 + 4, b.H / 2 + 4, 3.5, 2, 3, GLOW_HOT);
    vcyl(b.v, b.W / 2 + 4, b.H / 2 + 4, 1.5, 2, 3, mat(P.paleYellow));
    b.roof = block(b, 3, 3, 12, 11, 6);
    chimney(b, b.W - 9, 4, 1, 9);
    b.letter = null;
    return;
  }
  // Combustion / steam: block + chimneys.
  pad(b);
  b.roof = block(b, 2, 5, b.W - 2, b.H - 2, b.W <= 16 ? 5 : 7, { roof: P.sandDark, wall: P.rust });
  chimney(b, b.W - 6, 6, b.roof.z + 1, 3);
  if (b.W > 16) chimney(b, 4, 6, b.roof.z + 1, 4);
  b.decos.push((img, f, ts) => {
    const [sx, sy] = ts(b.W / 2 - 1, b.H - 2, 2);
    setPx(img, sx, sy, f === 0 ? P.orange : P.yellow);
    setPx(img, sx + 1, sy, f === 0 ? P.yellow : P.orange);
  });
  if (b.W <= 16) b.letter = null;
};

const WALL_COLORS: Record<string, [number, number]> = {
  copper: [P.copper, P.sandDark],
  steel: [P.steel, P.mist],
  titanium: [P.sage, P.sageLight],
  rubber: [P.charcoal, P.slate],
};

const wall: Builder = (b, def) => {
  const id = def.id;
  const key = Object.keys(WALL_COLORS).find((k) => id.includes(k)) ?? 'steel';
  const [wallC, topC] = WALL_COLORS[key];
  if (/tank_trap/.test(id)) {
    for (const [x, y] of [[4, 5], [10, 9], [5, 11]] as const) {
      for (let k = -2; k <= 2; k++) {
        vset(b.v, x + k, y + k, 1, mat(P.steel));
        vset(b.v, x + k, y - k, 1, mat(P.steel));
        vset(b.v, x, y, 1 + Math.abs(k), mat(P.lavGrey));
      }
      vset(b.v, x, y, 4, mat(T2)); // owner-colored cap
      vset(b.v, x + 2, y + 2, 1, mat(T1));
      vset(b.v, x - 2, y - 2, 1, mat(T1));
    }
    b.letter = null;
    return;
  }
  const h = 7;
  const x0 = 1;
  const y0 = 3;
  const x1 = b.W - 1;
  const y1 = b.H - 1;
  vbox(b.v, x0, y0, 0, x1, y1, h - 1, mat(wallC));
  vbox(b.v, x0, y0, h - 1, x1, y1, h, mat(topC));
  // Team cap stripe along the top edge.
  for (let x = x0; x < x1; x++) vset(b.v, x, y0, h - 1, mat(T2));
  // Brick seams on the south face and the top.
  b.decos.push((img, _f, ts) => {
    for (let z = 1; z < h - 1; z++) {
      for (let x = x0; x < x1; x++) {
        const [sx, sy] = ts(x, y1 - 1, z);
        if (z % 3 === 0 || (x + (z % 6 < 3 ? 0 : 3)) % 6 === 0) setPx(img, sx, sy, P.night);
      }
    }
    if (key === 'rubber') {
      for (let x = x0; x < x1; x += 4) {
        const [sx, sy] = ts(x, y1 - 1, 3);
        setPx(img, sx, sy, P.yellow);
        setPx(img, sx + 1, sy, P.yellow);
      }
    }
  });
  if (def.gate) {
    door(b, b.W / 2 - 6, b.W / 2 + 6, y1 - 1, 5, true);
  }
  b.letter = null;
};

const mine: Builder = (b) => {
  vcyl(b.v, 8, 9, 4, 0, 1, mat(P.oliveDark));
  vcyl(b.v, 8, 9, 3, 1, 2, mat(P.olive));
  vset(b.v, 8, 9, 2, LIGHT);
  b.letter = null;
};

const barrier: Builder = (b) => {
  for (const x of [2, b.W - 4]) vbox(b.v, x, 6, 0, x + 2, 9, 8, mat(P.lavGrey));
  for (const x of [2, b.W - 4]) vset(b.v, x, 6, 8, LIGHT);
  b.decos.push((img, f, ts) => {
    for (let z = 1; z < 8; z++) {
      for (let x = 4; x < b.W - 4; x++) {
        const [sx, sy] = ts(x, 8, z);
        if (dither(sx + f, sy, 6)) setPx(img, sx, sy, (z + f) % 3 === 0 ? P.foam : P.aquaLight);
      }
    }
  });
  b.letter = null;
};

/** Turret base: low armoured ring + team rim; the barrel layer is a separate sheet. */
function turretBase(b: Build, def: StructureDef): void {
  const w = def.turret!;
  const r = Math.min(b.W, b.H) / 2 - 2;
  const cx = b.W / 2;
  const cy = b.H / 2 + 1;
  if (b.W > 16) pad(b);
  vcyl(b.v, cx, cy, r, b.W > 16 ? 1 : 0, 4, mat(P.lavGrey));
  vcyl(b.v, cx, cy, r, 4, 5, mat(T2));
  vcyl(b.v, cx, cy, r - 1.5, 4, 5, mat(P.slate));
  const id = def.id;
  const style: NonNullable<Build['barrel']>['style'] =
    w.damageType === 'electric' ? 'coil' : w.damageType === 'energy' ? 'laser' : w.damageType === 'flak' ? 'flak' : w.projectile?.arc ? 'mortar' : w.pierce || /rail/.test(id) ? 'rail' : 'gun';
  const size = Math.min(b.W, b.H);
  b.barrel = {
    z: 6,
    len: Math.round(size / 2.4) + (style === 'rail' ? 6 : 0),
    twin: style === 'flak' || style === 'rail',
    color: style === 'laser' ? P.mist : P.steel,
    tip: style === 'laser' ? P.brightRed : style === 'coil' ? P.aquaLight : P.night,
    head: T2,
    headR: Math.max(2, Math.round(size / 6)),
    style,
  };
  if (style === 'coil') b.barrel.len = 0;
  if (style === 'mortar') b.barrel.len = Math.round(size / 4);
  // Style-specific base furniture so same-size turrets differ in silhouette, not just barrel.
  if (b.W > 16) {
    if (style === 'flak') {
      vbox(b.v, 1, b.H - 6, 1, 5, b.H - 2, 4, mat(P.olive)); // ammo crates
      vbox(b.v, b.W - 5, b.H - 6, 1, b.W - 1, b.H - 2, 4, mat(P.olive));
      vbox(b.v, 2, b.H - 5, 4, 4, b.H - 3, 5, mat(P.oliveDark));
    } else if (style === 'laser') {
      vbox(b.v, 1, 2, 1, 4, 5, 8, mat(P.indigo)); // capacitor pylons
      vbox(b.v, b.W - 4, 2, 1, b.W - 1, 5, 8, mat(P.indigo));
      vbox(b.v, 2, 3, 8, 3, 4, 9, GLOW_COLD);
      vbox(b.v, b.W - 3, 3, 8, b.W - 2, 4, 9, GLOW_COLD);
    } else if (style === 'coil') {
      for (const [x, y] of [[2, 3], [b.W - 4, 3], [2, b.H - 5], [b.W - 4, b.H - 5]] as const) vbox(b.v, x, y, 1, x + 2, y + 2, 6, mat(P.copper));
    } else if (style === 'mortar') {
      vbox(b.v, 1, 1, 1, b.W - 1, 3, 3, mat(P.tan)); // sandbag wall
    }
  }
  lights(b, [[Math.round(cx - r) + 1, Math.round(cy), 4]]);
  b.letter = null;
}

const special: Builder = (b, def, rng) => {
  const id = def.id;
  if (/derrick/.test(id)) {
    pad(b, 2, P.oliveDark);
    b.decoTop = 8;
    b.decos.push((img, f, ts) => {
      const [bx0, by] = ts(6, b.H - 4, 1);
      const [bx1] = ts(b.W - 6, b.H - 4, 1);
      const [tx, ty] = ts(b.W / 2, b.H / 2, 18);
      line(img, bx0, by, tx, ty, P.rust);
      line(img, bx1, by, tx, ty, P.rust);
      for (let k = 1; k < 4; k++) {
        const yy = by + Math.round(((ty - by) * k) / 4);
        const half = Math.round(((bx1 - bx0) / 2) * (1 - k / 4));
        line(img, tx - half, yy, tx + half, yy, P.copper);
      }
      setPx(img, tx, ty - 1, f === 0 ? T3 : T1);
    });
    b.letter = null;
    return;
  }
  if (/relic|fallen_star/.test(id)) {
    pad(b, 2, /fallen/.test(id) ? P.charcoal : P.lavGrey);
    if (/fallen/.test(id)) vcyl(b.v, b.W / 2, b.H / 2 + 1, b.W / 2 - 5, 0, 2, mat(P.night));
    for (let k = 0; k < 6; k++) {
      const a = Math.round((k * 1024) / 6);
      const x = Math.round(b.W / 2 + (cosInt(a) * (b.W / 2 - 6)) / TRIG_ONE);
      const y = Math.round(b.H / 2 + 1 + (sinInt(a) * (b.H / 2 - 6)) / TRIG_ONE);
      if (!/fallen/.test(id)) vbox(b.v, x - 1, y - 1, 1, x + 1, y + 1, 4 + rng.int(3), mat(P.steel));
    }
    vbox(b.v, b.W / 2 - 2, b.H / 2 - 1, 1, b.W / 2 + 2, b.H / 2 + 3, 7, GLOW_AETHER);
    vbox(b.v, b.W / 2 - 1, b.H / 2, 7, b.W / 2 + 1, b.H / 2 + 2, 9, mat(P.pinkPale));
    b.letter = null;
    return;
  }
  if (/spire/.test(id)) {
    pad(b, 3, P.plumDark);
    vcyl(b.v, b.W / 2, b.H / 2 + 4, 8, 1, 4, mat(P.purple));
    vcyl(b.v, b.W / 2, b.H / 2 + 4, 5, 4, 14, mat(P.violet));
    vcyl(b.v, b.W / 2, b.H / 2 + 4, 3, 14, 20, mat(P.lavender));
    vcyl(b.v, b.W / 2, b.H / 2 + 4, 1.5, 20, 22, GLOW_AETHER);
    b.letter = null;
    return;
  }
  if (/derelict/.test(id)) {
    core(b, def, rng);
    // Broken and dead: carve chunks out of the roof and recolor the dome.
    for (let k = 0; k < 40; k++) vbox(b.v, rng.int(b.W), rng.int(b.H), 5 + rng.int(8), 1, 1, 24, 0);
    for (let i = 0; i < b.v.data.length; i++) {
      const m = b.v.data[i];
      if (m === mat(P.skyLight)) b.v.data[i] = mat(P.slate);
      if (m === mat(T2) || m === mat(T1) || m === LIGHT) b.v.data[i] = mat(P.lavGrey);
    }
    b.letter = null;
    return;
  }
  if (/vault/.test(id)) {
    pad(b);
    b.roof = block(b, 3, 6, b.W - 3, b.H - 3, 8, { roof: P.steel, wall: P.lavGrey });
    b.decos.push((img, _f, ts) => {
      const [sx, sy] = ts(b.W / 2 - 4, b.H - 3, 6);
      fillRect(img, sx, sy, 8, 5, P.amber);
      strokeRect(img, sx, sy, 8, 5, P.sandDark);
      setPx(img, sx + 4, sy + 2, P.night);
    });
    glyphDeco(b, '$', P.yellow);
    return;
  }
  if (/dig_site/.test(id)) {
    pad(b, 2, P.sandDark);
    vbox(b.v, 6, 8, 0, b.W - 6, b.H - 5, 2, mat(P.night));
    vbox(b.v, 3, 3, 1, 8, 7, 3, mat(P.copper));
    vbox(b.v, b.W - 9, 4, 1, b.W - 4, 8, 4, mat(P.rust));
    b.letter = null;
    return;
  }
  if (/magrail/.test(id)) {
    pad(b, 1, P.lavGrey);
    for (const y of [6, b.H - 8]) vbox(b.v, 0, y, 1, b.W, y + 2, 2, mat(P.steel));
    b.roof = block(b, 6, 12, b.W - 6, b.H - 12, 6, { roof: P.skyLight });
    return;
  }
  if (/comms_tower/.test(id)) {
    tower(b, def, rng);
    return;
  }
  genericBlock(b, def, rng);
};

function builderFor(def: StructureDef): Builder {
  const id = def.id;
  const flags = def.flags ?? [];
  if (def.turret) return (b) => turretBase(b, def);
  if (flags.includes('landmine')) return mine;
  if (/energy_barrier/.test(id)) return barrier;
  if (flags.includes('wall') || def.armor === 'wall' || def.gate) return wall;
  if (def.category === 'special' && id !== 'superweapon') return special;
  if (id === 'core' || /core$/.test(id)) return core;
  if (id === 'superweapon' || /superweapon/.test(id)) return superweapon;
  if (/barracks|pit/.test(id)) return barracks;
  if (/war_factory|den|guardian_bay|repair_depot/.test(id)) return factory;
  if (/refinery/.test(id)) return refinery;
  if (/airpad|roost/.test(id)) return airpad;
  if (/lab/.test(id)) return lab;
  if (/tower|array|beacon|jammer|spire|uplink/.test(id) || /point_defense|shield_projector/.test(id)) return tower;
  if (/drill|extractor/.test(id) && !/water/.test(id)) return drill;
  if (/pump|water_extractor/.test(id)) return pump;
  if (/node/.test(id)) return node;
  if (/depot|tank/.test(id)) return storage;
  if (/mass_driver/.test(id)) return massDriver;
  if (def.category === 'power') return generator;
  if (def.extractor || def.crafter || def.category === 'industry') return crafter;
  if (/mender/.test(id)) {
    return (b) => {
      genericBlock(b, def, new ArtRng(id));
      glyphDeco(b, '+', P.brightGreen);
    };
  }
  return genericBlock;
}

// ------------------------------------------------------------------------------------------------ rendering

/** Rotate a footprint build by 90° steps (structures with sprite.rotations 4): door/front faces another side. */
function rotateVoxels(v: Voxels, rot: number): Voxels {
  if (rot % 4 === 0) return v;
  const swap = rot % 2 === 1;
  const out = voxels(swap ? v.sy : v.sx, swap ? v.sx : v.sy, v.sz);
  for (let z = 0; z < v.sz; z++) {
    for (let y = 0; y < v.sy; y++) {
      for (let x = 0; x < v.sx; x++) {
        const m = v.data[(z * v.sy + y) * v.sx + x];
        if (!m) continue;
        let nx = x;
        let ny = y;
        if (rot === 1) {
          nx = v.sy - 1 - y;
          ny = x;
        } else if (rot === 2) {
          nx = v.sx - 1 - x;
          ny = v.sy - 1 - y;
        } else if (rot === 3) {
          nx = y;
          ny = v.sx - 1 - x;
        }
        vset(out, nx, ny, z, m);
      }
    }
  }
  return out;
}

const MAX_OVERHANG = 8;

/** Drop empty rows above the tallest pixel of any frame so the overhang is as small as possible (≤ 8 px). */
function trimTop(sheets: SpriteSheet[]): void {
  let top = MAX_OVERHANG;
  for (const s of sheets) {
    for (const f of s.frames) {
      const b = opaqueBounds(f.img);
      if (b) top = Math.min(top, b.y0);
    }
  }
  if (top <= 0) return;
  for (const s of sheets) {
    for (const f of s.frames) f.img = cropImage(f.img, 0, top, s.w, s.h - top);
    s.h -= top;
    s.anchor = { x: s.anchor.x, y: s.anchor.y - top };
    if (s.meta) s.meta.overhang = s.anchor.y;
  }
}

function damageOverlay(img: IndexedImage, frame: number, seed: number): void {
  const rng = new ArtRng(seed);
  const { w, h } = img;
  // Scorch: dithered darkening blotches.
  for (let k = 0; k < Math.max(2, (w * h) / 400); k++) {
    const cx = rng.int(w);
    const cy = rng.int(h);
    const r = 2 + rng.int(4);
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > r * r) continue;
        const c = getPx(img, x, y);
        if (c === CLEAR || c === P.ink) continue;
        if (dither(x, y, 8)) setPx(img, x, y, c >= 64 ? P.team0 : P.night);
      }
    }
  }
  // Cracks: short random walks of ink.
  for (let k = 0; k < Math.max(2, (w * h) / 300); k++) {
    let x = rng.int(w);
    let y = rng.int(h);
    for (let s = 0; s < 6; s++) {
      if (getPx(img, x, y) !== CLEAR) setPx(img, x, y, P.ink);
      x += rng.range(-1, 1);
      y += rng.int(2);
    }
  }
  // Fires with flickering flames and smoke puffs above them.
  for (let k = 0; k < Math.max(1, Math.floor((w * h) / 900)); k++) {
    const fx = 3 + rng.int(Math.max(1, w - 6));
    const fy = 4 + rng.int(Math.max(1, h - 8));
    if (getPx(img, fx, fy) === CLEAR) continue;
    const flame = frame === 0 ? [[0, 0, P.yellow], [0, -1, P.orange], [1, 0, P.orange], [-1, 0, P.redOrange]] : [[0, 0, P.orange], [0, -1, P.yellow], [0, -2, P.orange], [1, 0, P.redOrange]];
    for (const [dx, dy, c] of flame) setPx(img, fx + dx, fy + dy, c);
    const sy = fy - 3 - frame;
    for (let k2 = 0; k2 < 3; k2++) if (dither(fx + k2, sy - k2, 8)) setPx(img, fx + (k2 & 1), sy - k2, P.slate);
  }
}

function scaffold(img: IndexedImage, oh: number, W: number, H: number, upto: number): void {
  // Scaffold posts and diagonal bracing in tan (§19.2: 3 construction stages).
  for (const x of [1, W - 2]) for (let y = oh + 1 - upto; y < oh + H - 1; y++) if (y >= 0) setPx(img, x, y, P.tan);
  for (let x = 1; x < W - 1; x++) {
    setPx(img, x, oh + H - 2, P.tan);
    const y = oh + 1 - upto + ((x * 2) % Math.max(2, H + upto - 3));
    if ((x & 1) === 0 && y < oh + H - 2) setPx(img, x, y, P.rust);
  }
}

interface RenderedStructure {
  sheets: SpriteSheet[];
}

function structureForRotation(def: StructureDef, rot: number): RenderedStructure {
  const rotated = rot % 2 === 1;
  const fw = rotated ? def.size[1] : def.size[0];
  const fh = rotated ? def.size[0] : def.size[1];
  const rng = new ArtRng(`structure:${def.id}`);
  const b = newBuild(def, def.size[0], def.size[1]);
  builderFor(def)(b, def, rng);
  const v = rotateVoxels(b.v, rot);
  const W = fw * 16;
  const H = fh * 16;
  // Render with the maximum 8-px overhang (§19.2), then trim unused rows from the top (see trimTop below).
  const oh = MAX_OVERHANG;
  const CH = H + oh;
  const ax = W / 2;
  const ay = oh + H / 2;
  const toScreen = (x: number, y: number, z: number): [number, number] => {
    // Decorations are authored in unrotated model coords; rotate them like the voxels.
    let nx = x;
    let ny = y;
    if (rot === 1) {
      nx = b.H - y;
      ny = x;
    } else if (rot === 2) {
      nx = b.W - x;
      ny = b.H - y;
    } else if (rot === 3) {
      nx = y;
      ny = b.W - x;
    }
    return [Math.floor(nx), Math.floor(ny - z + oh)];
  };
  const letterColor = P.night;
  const base = (frame: number, zMax?: number, details = true): IndexedImage => {
    const img = renderStack(v, 0, { w: W, h: CH, ax, ay, remap: remapFor(frame), zMax });
    if (details) {
      for (const d of b.decos) d(img, frame, toScreen);
      if (b.letter && b.roof && rot === 0) {
        const [x0, y0] = toScreen(b.roof.x0, b.roof.y0, b.roof.z);
        const [x1, y1] = toScreen(b.roof.x1, b.roof.y1, b.roof.z);
        const tw = measureLine(b.letter, FONT_5x7);
        if (x1 - x0 >= tw + 2 && y1 - y0 >= 8) renderText(img, b.letter, Math.floor((x0 + x1 - tw) / 2), Math.floor((y0 + y1 - 7) / 2), letterColor);
      }
    }
    return outline(img);
  };
  const seed = rng.next();
  const key = structureSpriteKey(def.id, rot);
  const zTop = v.sz;
  const body = buildSheet(
    {
      key,
      kind: 'structure',
      w: W,
      h: CH,
      dirs: 1,
      mirror: false,
      // The Core also unfolds after its pod lands (§4.4: 6 frames, the shell rises, lights blink on).
      anims: def.id === 'core' ? { idle: 2, damaged: 2, build: 3, unfold: 6 } : { idle: 2, damaged: 2, build: 3 },
      anchor: { x: 0, y: oh },
      fps: 8,
      // Neutral map sites (relics, ruins, …) are never owned: no team ramp by design (§15).
      meta: { footprintW: fw, footprintH: fh, overhang: oh, rotation: rot, ...(def.category === 'special' && def.hidden ? { neutralSite: true } : {}) },
    },
    (anim, _dir, f) => {
      if (anim === 'idle') return base(f);
      if (anim === 'unfold') {
        // 0–3: the folded shell rises out of the pod; 4: full height, details out, lights dark; 5: lights on.
        if (f >= 5) return base(0);
        return base(1, f >= 4 ? zTop : Math.max(2, Math.round((zTop * (f + 1)) / 5)), f >= 4);
      }
      if (anim === 'damaged') {
        const img = base(f);
        damageOverlay(img, f, seed);
        return img;
      }
      // Construction stages: 0 foundation + scaffold, 1 lower half, 2 shell without details.
      if (f === 0) {
        const img = base(0, 2, false);
        scaffold(img, oh, W, H, 0);
        return outline(img);
      }
      const img = base(0, f === 1 ? Math.max(3, Math.floor(zTop / 4)) : zTop, false);
      scaffold(img, oh, W, H, f === 1 ? 3 : 6);
      return img;
    },
  );
  const sheets = [body];
  if (b.barrel && rot === 0) sheets.push(barrelSheet(def, b.barrel, W, CH, oh));
  trimTop(sheets);
  return { sheets };
}

function barrelSheet(def: StructureDef, spec: NonNullable<Build['barrel']>, W: number, CH: number, oh: number): SpriteSheet {
  const H = CH - oh;
  const ax = W / 2;
  const ay = oh + H / 2 + 1;
  const head = voxels(16, 16, 10);
  const c = 8;
  if (spec.style === 'coil') {
    vcyl(head, c, c, spec.headR, spec.z - 1, spec.z + 1, mat(P.lavGrey));
    vcyl(head, c, c, spec.headR - 0.5, spec.z + 1, spec.z + 3, mat(P.copper));
    vdome(head, c, c, spec.headR, spec.z + 3, 2, mat(P.aquaLight));
  } else if (spec.style === 'mortar') {
    vcyl(head, c, c, spec.headR + 1, spec.z - 1, spec.z + 1, mat(spec.head));
    vbox(head, c - 1, c - 2, spec.z + 1, c + 3, c + 2, spec.z + 3, mat(P.slate));
  } else {
    vbox(head, c - spec.headR, c - spec.headR, spec.z - 1, c + spec.headR, c + spec.headR, spec.z, mat(P.team1));
    vbox(head, c - spec.headR, c - spec.headR + 1, spec.z, c + spec.headR - 1, c + spec.headR - 1, spec.z + 1, mat(spec.head));
  }
  const drawBarrel = (img: IndexedImage, angle: number, recoil: boolean, flash: boolean) => {
    if (spec.len <= 0) return;
    const offs = spec.twin ? [-1, 1] : [0];
    const z = spec.style === 'mortar' ? spec.z + 2 : spec.z;
    for (const r of offs) {
      const a = projectPoint(angle, spec.headR - 1, r, z);
      const e = projectPoint(angle, spec.headR - 1 + spec.len - (recoil ? 1 : 0), r, z);
      const x0 = Math.round(ax + a.x - 0.5);
      const y0 = Math.round(ay + a.y - 0.5);
      const x1 = Math.round(ax + e.x - 0.5);
      const y1 = Math.round(ay + e.y - 0.5);
      line(img, x0, y0, x1, y1, spec.color);
      if (spec.style === 'mortar') line(img, x0 + 1, y0, x1 + 1, y1, P.slate);
      setPx(img, x1, y1, spec.tip);
      if (flash) {
        const f = projectPoint(angle, spec.headR + spec.len + 1, r, z);
        setPx(img, Math.round(ax + f.x - 0.5), Math.round(ay + f.y - 0.5), spec.style === 'laser' ? P.hotPink : P.white);
      }
    }
  };
  return buildSheet(
    { key: structureBarrelKey(def.id), kind: 'barrel', w: W, h: CH, dirs: 16, mirror: true, anims: { idle: 1, shoot: 1 }, anchor: { x: 0, y: oh }, fps: 10 },
    (anim, dir) => {
      const angle = dir * 64;
      const shoot = anim === 'shoot';
      const top = renderStack(head, angle, { w: W, h: CH, ax, ay });
      if (spec.style === 'coil' && shoot) {
        // Arc crackle above the ball.
        const [sx, sy] = [Math.round(ax) - 1, Math.round(ay) - spec.z - 6];
        line(top, sx - 2, sy, sx, sy - 2, P.foam);
        line(top, sx, sy - 2, sx + 2, sy - 1, P.white);
      }
      const img = createImage(W, CH);
      const away = projectPoint(angle, 1, 0, 0).y < -0.1;
      if (away) {
        drawBarrel(img, angle, shoot, shoot);
        blit(img, top, 0, 0);
      } else {
        blit(img, top, 0, 0);
        drawBarrel(img, angle, shoot, shoot);
      }
      return outline(img);
    },
  );
}

/** All sheets for a structure def: body (+ rotated variants for rotations: 4, + barrel layer for turrets). */
export function structureSheets(def: StructureDef): SpriteSheet[] {
  const out: SpriteSheet[] = [];
  const rots = def.sprite?.rotations === 4 ? [0, 1, 2, 3] : [0];
  for (const r of rots) out.push(...structureForRotation(def, r).sheets);
  return out;
}
