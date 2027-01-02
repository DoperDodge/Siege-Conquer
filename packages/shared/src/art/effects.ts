// Placeholder effects (§19.1 rules 4, 5, 8, 9, 12; §19.4): projectiles as 1–3 px shapes or 16-direction frames,
// pre-drawn explosion sheets (no runtime scaling), hand-drawn pixel halos instead of blur glows, dithered smoke,
// plus world pickups (wrecks, loot, Orbital Cache pods, Core Vault beacons, relics).

import { MATERIALS } from '../data/constants';
import type { DamageType, WeaponDef } from '../data/types';
import { P } from '../data/palette';
import { cosInt, sinInt, TRIG_ONE } from '../math/trig';
import { createImage, dither, fillRect, getPx, line, outline, setPx, CLEAR, strokeRect, type IndexedImage } from './image';
import { hash2 } from './rng';
import { buildSheet } from './sheet';
import type { SpriteSheet } from './types';
import { iconColors } from './ui';

const T1 = P.team1;
const T2 = P.team2;
const T3 = P.team3;

/** Unit vector (float) of a 16-direction index, from the integer trig tables. */
function dirVec(dir: number): [number, number] {
  return [cosInt(dir * 64) / TRIG_ONE, sinInt(dir * 64) / TRIG_ONE];
}

function streak(img: IndexedImage, dir: number, colors: readonly number[], cx: number, cy: number): void {
  // colors[0] is the head; the streak extends backwards from the centre.
  const [dx, dy] = dirVec(dir);
  const n = colors.length;
  for (let k = 0; k < n; k++) {
    const t = (n - 1) / 2 - k;
    setPx(img, Math.round(cx + dx * t - 0.5), Math.round(cy + dy * t - 0.5), colors[k]);
  }
}

// ---------------------------------------------------------------------------------------------- projectiles

export const PROJECTILE_KEYS = {
  bullet: 'fx/proj/bullet',
  tracer: 'fx/proj/tracer',
  shell: 'fx/proj/shell',
  rocket: 'fx/proj/rocket',
  artillery: 'fx/proj/artillery',
  laser: 'fx/proj/laser',
  plasma: 'fx/proj/plasma',
  flak: 'fx/proj/flak',
  cryo: 'fx/proj/cryo',
  acid: 'fx/proj/acid',
  fire: 'fx/proj/fire',
  electric: 'fx/proj/electric',
  rail: 'fx/proj/rail',
} as const;

/** Projectile sheet for a weapon (renderer helper). */
export function projectileKey(w: Pick<WeaponDef, 'damageType' | 'projectile' | 'pierce' | 'damage'>): string {
  const t: DamageType = w.damageType;
  if (w.pierce) return PROJECTILE_KEYS.rail;
  switch (t) {
    case 'bullet':
      return w.damage >= 15 ? PROJECTILE_KEYS.tracer : PROJECTILE_KEYS.bullet;
    case 'explosive':
      return w.projectile ? PROJECTILE_KEYS.rocket : PROJECTILE_KEYS.shell;
    case 'kinetic':
      return w.projectile?.arc ? PROJECTILE_KEYS.artillery : PROJECTILE_KEYS.shell;
    case 'energy':
      return PROJECTILE_KEYS.laser;
    case 'electric':
      return PROJECTILE_KEYS.electric;
    case 'fire':
      return PROJECTILE_KEYS.fire;
    case 'cryo':
      return PROJECTILE_KEYS.cryo;
    case 'acid':
      return PROJECTILE_KEYS.acid;
    case 'flak':
      return PROJECTILE_KEYS.flak;
    default:
      return PROJECTILE_KEYS.bullet;
  }
}

function small(key: string, w: number, h: number, frames: number, draw: (img: IndexedImage, f: number) => void): SpriteSheet {
  return buildSheet({ key, kind: 'projectile', w, h, dirs: 1, mirror: false, anims: { fly: frames }, anchor: { x: w >> 1, y: h >> 1 }, fps: 12 }, (_a, _d, f) => {
    const img = createImage(w, h);
    draw(img, f);
    return img;
  });
}

function directional(key: string, size: number, frames: number, draw: (img: IndexedImage, dir: number, f: number) => void, doOutline = false): SpriteSheet {
  return buildSheet({ key, kind: 'projectile', w: size, h: size, dirs: 16, mirror: true, anims: { fly: frames }, anchor: { x: size >> 1, y: size >> 1 }, fps: 12 }, (_a, dir, f) => {
    const img = createImage(size, size);
    draw(img, dir, f);
    return doOutline ? outline(img) : img;
  });
}

function projectileSheets(): SpriteSheet[] {
  return [
    small(PROJECTILE_KEYS.bullet, 2, 2, 1, (img) => {
      fillRect(img, 0, 0, 2, 2, P.yellow);
      setPx(img, 0, 0, P.white);
    }),
    directional(PROJECTILE_KEYS.tracer, 8, 1, (img, d) => streak(img, d, [P.white, P.paleYellow, P.yellow, P.amber], 4, 4)),
    small(PROJECTILE_KEYS.shell, 3, 3, 1, (img) => {
      fillRect(img, 0, 0, 3, 3, P.amber);
      setPx(img, 1, 1, P.white);
      for (const [x, y] of [[0, 0], [2, 0], [0, 2], [2, 2]] as const) setPx(img, x, y, CLEAR);
    }),
    directional(
      PROJECTILE_KEYS.rocket,
      9,
      2,
      (img, d, f) => {
        streak(img, d, [P.mist, P.steel, P.lavGrey], 4.5, 4.5);
        const [dx, dy] = dirVec(d);
        const flame = f === 0 ? [P.yellow, P.orange] : [P.paleYellow, P.orange, P.redOrange];
        for (let k = 0; k < flame.length; k++) setPx(img, Math.round(4.5 - dx * (2 + k) - 0.5), Math.round(4.5 - dy * (2 + k) - 0.5), flame[k]);
      },
      false,
    ),
    small(PROJECTILE_KEYS.artillery, 4, 4, 2, (img, f) => {
      fillRect(img, 0, 0, 4, 4, P.night);
      setPx(img, 1, 1, P.steel);
      for (const [x, y] of [[0, 0], [3, 0], [0, 3], [3, 3]] as const) setPx(img, x, y, CLEAR);
      if (f === 1) setPx(img, 2, 1, P.yellow);
    }),
    directional(PROJECTILE_KEYS.laser, 8, 1, (img, d) => streak(img, d, [P.white, P.pinkLight, P.hotPink, P.hotPink, P.magenta], 4, 4)),
    small(PROJECTILE_KEYS.plasma, 5, 5, 2, (img, f) => {
      const ring = f === 0 ? P.lavender : P.violet;
      for (const [x, y] of [[1, 0], [2, 0], [3, 0], [0, 1], [4, 1], [0, 2], [4, 2], [0, 3], [4, 3], [1, 4], [2, 4], [3, 4]] as const) setPx(img, x, y, ring);
      fillRect(img, 1, 1, 3, 3, P.pinkPale);
      setPx(img, 2, 2, P.white);
    }),
    small(PROJECTILE_KEYS.flak, 3, 3, 1, (img) => {
      setPx(img, 1, 1, P.orange);
      for (const [x, y] of [[0, 0], [2, 0], [0, 2], [2, 2]] as const) setPx(img, x, y, P.slate);
    }),
    small(PROJECTILE_KEYS.cryo, 4, 4, 2, (img, f) => {
      line(img, 0, f === 0 ? 0 : 1, 3, f === 0 ? 3 : 2, P.foam);
      line(img, 3, f === 0 ? 0 : 1, 0, f === 0 ? 3 : 2, P.foam);
      setPx(img, 1, 1, P.white);
    }),
    small(PROJECTILE_KEYS.acid, 3, 3, 1, (img) => {
      fillRect(img, 0, 0, 3, 3, P.brightGreen);
      setPx(img, 1, 0, P.leaf);
      setPx(img, 0, 0, CLEAR);
      setPx(img, 2, 2, CLEAR);
    }),
    small(PROJECTILE_KEYS.fire, 4, 4, 2, (img, f) => {
      fillRect(img, 0, 1, 4, 3, P.orange);
      fillRect(img, 1, f, 2, 2, P.yellow);
      setPx(img, f === 0 ? 0 : 3, 0, P.redOrange);
      setPx(img, 0, 3, CLEAR);
      setPx(img, 3, 3, CLEAR);
    }),
    small(PROJECTILE_KEYS.electric, 8, 8, 4, (img, f) => {
      let y = 1 + (f % 2);
      for (let x = 0; x < 8; x++) {
        setPx(img, x, y, x % 3 === f % 3 ? P.white : P.aquaLight);
        y = Math.max(0, Math.min(7, y + ((hash2(x, f, 77) & 3) - 1)));
      }
    }),
    directional(PROJECTILE_KEYS.rail, 16, 1, (img, d) => {
      const [dx, dy] = dirVec(d);
      for (let k = -7; k <= 7; k++) setPx(img, Math.round(8 + dx * k - 0.5), Math.round(8 + dy * k - 0.5), k > 4 ? P.white : k > -3 ? P.foam : P.aqua);
    }),
  ];
}

// ----------------------------------------------------------------------------------------------- explosions

/** Fireball → smoke explosion, pre-drawn per frame (no runtime scaling, §19.1 rule 5). */
function explosionFrame(size: number, frames: number, f: number, seed: number, palette: { core: number; hot: number; mid: number; cool: number; smoke: number }): IndexedImage {
  const img = createImage(size, size);
  const c = size / 2;
  const R = size / 2 - 1;
  const t = (f + 1) / frames; // 0..1
  const grow = Math.min(1, t * 2.2);
  const fire = Math.max(0, 1 - t * 1.25); // fireball fades into smoke
  const r = R * (0.35 + 0.65 * grow);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - c;
      const dy = y + 0.5 - c;
      const n = (hash2(x >> 1, y >> 1, seed + f) / 255 - 0.5) * 0.35;
      const d = Math.sqrt(dx * dx + dy * dy) / r + n;
      if (d > 1) continue;
      // Smoke ring, dithered thinner each frame (no alpha, §19.1 rule 8).
      const smokeLevel = Math.round(16 * Math.max(0, 1 - t) + 2);
      if (d > fire * 0.95) {
        if (dither(x, y, Math.min(16, smokeLevel)) && t > 0.25) setPx(img, x, y, d > 0.8 ? palette.smoke : P.lavGrey);
        continue;
      }
      const k = d / Math.max(0.01, fire);
      setPx(img, x, y, k < 0.3 && t < 0.6 ? palette.core : k < 0.55 ? palette.hot : k < 0.8 ? palette.mid : palette.cool);
    }
  }
  // Sparks / debris flying outwards (1×1 palette squares, §19.1 rule 12).
  if (t < 0.7) {
    for (let k = 0; k < 6; k++) {
      const a = (hash2(k, 3, seed) * 4) & 1023;
      const dist = R * (0.5 + t * 0.6);
      setPx(img, Math.round(c + (cosInt(a) * dist) / TRIG_ONE - 0.5), Math.round(c + (sinInt(a) * dist) / TRIG_ONE - 0.5), k % 2 ? palette.hot : palette.core);
    }
  }
  return img;
}

function explosionSheet(key: string, size: number, frames: number, seed: number, palette: Parameters<typeof explosionFrame>[4]): SpriteSheet {
  return buildSheet({ key, kind: 'explosion', w: size, h: size, dirs: 1, mirror: false, anims: { play: frames }, anchor: { x: size >> 1, y: size >> 1 }, fps: 12 }, (_a, _d, f) =>
    explosionFrame(size, frames, f, seed, palette),
  );
}

/** Flak: a flash, then a dark cloud made of lobes ([x, y, r] in shares of its radius) that grows (% of that) and thins out (0..16). */
const FLAK_SIZE = 13;
const FLAK_LOBES = [[0, 0, 0.62], [0.45, 0.18, 0.54], [-0.03, 0.48, 0.62], [-0.47, 0.12, 0.46], [-0.26, -0.41, 0.54], [0.31, -0.37, 0.62]] as const;
const FLAK_GROWN = [55, 75, 90, 95, 100, 100];
const FLAK_THICK = [16, 16, 16, 12, 8, 4];

function flakFrame(f: number): IndexedImage {
  const img = createImage(FLAK_SIZE, FLAK_SIZE);
  const c = FLAK_SIZE / 2;
  const R = ((c - 0.5) * FLAK_GROWN[f]) / 100;
  const cloud = (x: number, y: number) => FLAK_LOBES.some(([lx, ly, r]) => (x + 0.5 - c - lx * R) ** 2 + (y + 0.5 - c - ly * R) ** 2 <= (r * R) ** 2);
  for (let y = 0; y < FLAK_SIZE; y++) {
    for (let x = 0; x < FLAK_SIZE; x++) {
      if (!cloud(x, y) || !dither(x, y, FLAK_THICK[f])) continue;
      const d = Math.sqrt((x + 0.5 - c) ** 2 + (y + 0.5 - c) ** 2) / R;
      let color: number = !cloud(x - 1, y - 1) ? P.slate : !cloud(x + 1, y + 1) ? P.ink : P.night;
      if (f === 0) color = d < 0.45 ? P.white : d < 0.8 ? P.amber : P.orange;
      else if (f === 1 && d < 0.55) color = d < 0.3 ? P.white : P.amber;
      else if (f === 2 && d < 0.3) color = P.orange;
      setPx(img, x, y, color);
    }
  }
  return img;
}

const FIRE = { core: P.white, hot: P.paleYellow, mid: P.yellow, cool: P.orange, smoke: P.slate };
const FIRE_DEEP = { core: P.paleYellow, hot: P.yellow, mid: P.orange, cool: P.redOrange, smoke: P.slate };

// A Core going up (§13.4; the last one ends the match, §3.3): one big fireball and thirteen smaller ones around it, each
// swelling fast, cooling from white to dark red, then thinning out as rising smoke. Not a sheet of the atlas: it has
// many frames, so that it still moves in slow motion, and most matches show it a few times only, so the client draws
// each frame when it first needs it.
/** Canvas of the Core's explosion, and the spot in it that sits on the Core's middle. */
export const CORE_BLAST_W = 148;
export const CORE_BLAST_H = 144;
export const CORE_BLAST_CX = CORE_BLAST_W / 2;
export const CORE_BLAST_CY = 82;
export const CORE_BLAST_FRAMES = 32;
export const CORE_BLAST_FPS = 24;
/** How far its smoke climbs (px). */
const CORE_BLAST_RISE = 20;

/** A fireball: its middle's offset from the Core's at full size, its full radius, when it goes off (0..1), how fast it cools. */
interface Lobe {
  dx: number;
  dy: number;
  r: number;
  at: number;
  cool: number;
}

let coreLobeList: Lobe[] | null = null;

function coreLobes(): readonly Lobe[] {
  if (coreLobeList) return coreLobeList;
  const out: Lobe[] = [];
  const ring = (n: number, dist: number, r: number, at: number, seed: number) => {
    for (let k = 0; k < n; k++) {
      const a = Math.round(((k + (hash2(k, seed, 61) / 255 - 0.5) * 0.7) * 1024) / n) & 1023;
      const d = dist + (hash2(k, seed, 62) % 7) - 3;
      out.push({
        dx: (cosInt(a) * d) / TRIG_ONE,
        dy: (sinInt(a) * d * 0.8) / TRIG_ONE,
        r: r + (hash2(k, seed, 63) % 5) - 2,
        at: at + (hash2(k, seed, 64) / 255) * 0.12,
        cool: 1.7 + (hash2(k, seed, 65) / 255) * 0.7,
      });
    }
  };
  ring(7, 47, 17, 0.14, 1);
  ring(6, 28, 25, 0.04, 2);
  out.push({ dx: 0, dy: 0, r: 39, at: 0, cool: 2 });
  // Back to front.
  return (coreLobeList = out.sort((a, b) => a.dy - b.dy));
}

/** A fireball's color by its heat in 1/50ths (white-hot from 0.86 up, burnt out at 0.04). */
const CORE_HEAT = Uint8Array.from({ length: 64 }, (_, k) => (k >= 43 ? P.white : k >= 34 ? P.paleYellow : k >= 26 ? P.yellow : k >= 19 ? P.amber : k >= 12 ? P.orange : k >= 6 ? P.redOrange : P.rust));
const CORE_BURNT_OUT = 0.04;

/** Frame f (0..CORE_BLAST_FRAMES − 1) of the Core's explosion. */
export function coreBlastFrame(f: number): IndexedImage {
  const lobes = coreLobes();
  const W = CORE_BLAST_W;
  const H = CORE_BLAST_H;
  const img = createImage(W, H);
  const heat = new Float32Array(W * H).fill(-1);
  const t = f / CORE_BLAST_FRAMES;
  for (let n = 0; n < lobes.length; n++) {
    const l = lobes[n];
    const u = (t - l.at) / (1 - l.at);
    if (u < 0) continue;
    const g = 1 - Math.pow(1 - Math.min(1, u * 2.4 + 0.12), 3);
    const r = l.r * (0.25 + 0.75 * g);
    const cx = CORE_BLAST_CX + l.dx * (0.4 + 0.6 * g);
    const cy = CORE_BLAST_CY + l.dy * (0.4 + 0.6 * g) - CORE_BLAST_RISE * u * u;
    const thin = Math.round(16 * Math.min(1, (1 - u) / 0.3)); // smoke thins out by dithering (§19.1 rule 8)
    for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(H, cy + r + 1); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(W, cx + r + 1); x++) {
        const dx = (x + 0.5 - cx) / r;
        const dy = (y + 0.5 - cy) / r;
        const d2 = dx * dx + dy * dy;
        if (d2 > 1.21) continue;
        // Ragged by 2-px blocks that stay with the fireball, so slow motion doesn't make it boil.
        const d = Math.sqrt(d2) + (hash2(Math.floor((x - cx) / 2), Math.floor((y - cy) / 2), n) / 255 - 0.5) * 0.2;
        if (d > 1) continue;
        const i = y * W + x;
        const lit = -0.6 * dx - 0.8 * dy; // from the upper left
        const h = 1.18 - l.cool * u - 0.5 * d * d + 0.1 * lit;
        if (h > CORE_BURNT_OUT) {
          if (h <= heat[i]) continue;
          heat[i] = h;
          img.px[i] = CORE_HEAT[Math.min(63, Math.floor(h * 50))];
          continue;
        }
        // Smoke never hides fire.
        if (heat[i] > 0 || !dither(x, y, thin)) continue;
        img.px[i] = d > 0.9 && lit < 0.3 ? P.night : lit > 0.45 ? P.lavGrey : lit > 0 ? P.plumGrey : P.slate;
      }
    }
  }
  return img;
}

function ringSheet(key: string, size: number, frames: number, colors: readonly number[]): SpriteSheet {
  // Shockwave: an expanding 1–2 px ring drawn per frame (§19.1 rule 5: integer steps, no scaling).
  return buildSheet({ key, kind: 'effect', w: size, h: size, dirs: 1, mirror: false, anims: { play: frames }, anchor: { x: size >> 1, y: size >> 1 }, fps: 12 }, (_a, _d, f) => {
    const img = createImage(size, size);
    const c = size / 2;
    const r = ((size / 2 - 1) * (f + 1)) / frames;
    const col = colors[Math.min(colors.length - 1, Math.floor((f / frames) * colors.length))];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x + 0.5 - c;
        const dy = (y + 0.5 - c) * 1.25; // flattened: ground plane in 3/4 view
        const d = Math.sqrt(dx * dx + dy * dy);
        if (Math.abs(d - r) < 0.75) setPx(img, x, y, col);
        else if (Math.abs(d - r + 1.5) < 0.75 && dither(x, y, 8)) setPx(img, x, y, col);
      }
    }
    return img;
  });
}

// The beam of an Energy Barrier (§10.1), in its owner's colours, cut into pieces 8 px long: 'h' is the curtain between
// two emitters west and east of each other, seen from the front; 'v' the one between north and south, seen
// edge-on. Pulses run along it (west to east, north to south): `barrierBeamFrame` picks the frame that lets them pass
// from one piece to the next. '_rise' shows it shooting up from the ground, '_fall' fizzling out.
export const BARRIER_BEAM = 'fx/barrier_beam';
export const BARRIER_BEAM_PIECE = 8;
export const BARRIER_BEAM_STAGES = 3;
const BEAM_FRAMES = 12;
/** Pixels from one pulse to the next, and how far one frame moves them. */
const BEAM_PERIOD = 24;
const BEAM_STEP = BEAM_PERIOD / BEAM_FRAMES;
/** Rows of the curtain above the ground line, and its three rails (z). */
const BEAM_TOP = 9;
const BEAM_RAILS = [2, 5, 9];

/** The frame of the piece that starts at `at` (px along the beam's axis) when the clock shows frame `f`. */
export function barrierBeamFrame(at: number, f: number): number {
  const n = f - Math.round(at / BARRIER_BEAM_PIECE) * (BARRIER_BEAM_PIECE / BEAM_STEP);
  return ((n % BEAM_FRAMES) + BEAM_FRAMES) % BEAM_FRAMES;
}

function barrierBeamSheet(): SpriteSheet {
  const L = BARRIER_BEAM_PIECE;
  /** Distance behind the head of the nearest pulse, 0 at the head. */
  const behind = (u: number, f: number, shift = 0) => (((f * BEAM_STEP + shift - u) % BEAM_PERIOD) + BEAM_PERIOD) % BEAM_PERIOD;
  return buildSheet(
    {
      key: BARRIER_BEAM,
      kind: 'effect',
      w: L,
      h: BEAM_TOP + 2,
      dirs: 1,
      mirror: false,
      anims: { h: BEAM_FRAMES, v: BEAM_FRAMES, h_rise: BARRIER_BEAM_STAGES, v_rise: BARRIER_BEAM_STAGES, h_fall: BARRIER_BEAM_STAGES, v_fall: BARRIER_BEAM_STAGES },
      // On the ground line: the middle of an 'h' piece, the north end of a 'v' piece.
      anchor: { x: L / 2, y: BEAM_TOP },
      fps: 12,
    },
    (anim, _d, f) => {
      const img = createImage(L, BEAM_TOP + 2);
      const rising = anim.endsWith('_rise');
      const falling = anim.endsWith('_fall');
      const thin = 7 - f * 2;
      if (anim[0] === 'h') {
        const top = rising ? Math.round((BEAM_TOP * (f + 1)) / BARRIER_BEAM_STAGES) : falling ? BEAM_TOP - f * 2 : BEAM_TOP;
        for (let x = 0; x < L; x++) {
          for (let z = 1; z <= top; z++) {
            const rail = BEAM_RAILS.indexOf(z);
            const y = BEAM_TOP - z;
            if (rising) setPx(img, x, y, z === top ? P.white : dither(x, y, 9) ? T3 : CLEAR);
            else if (falling) setPx(img, x, y, dither(x, y, thin) ? (z === top ? P.white : T2) : CLEAR);
            else if (rail >= 0) {
              const d = behind(x, f, rail * 8);
              setPx(img, x, y, d < 2 ? P.white : d < 6 || rail === 2 ? T3 : T2);
            } else if (dither(x, y, 5)) setPx(img, x, y, T2);
          }
        }
        return img;
      }
      // Edge-on: a bright core between two darker sides, lifted to about half the height of the curtain.
      const c = L / 2;
      for (let u = 0; u < L; u++) {
        const y = u + BEAM_TOP - 6;
        const d = behind(u, f);
        const wide = rising ? f : 2;
        for (let k = -wide; k <= wide; k++) {
          const a = Math.abs(k);
          if (falling) {
            if (dither(c + k, y, thin)) setPx(img, c + k, y, a === 0 ? P.white : T2);
          } else if (a === 0) setPx(img, c, y, rising || d < 5 ? P.white : T3);
          else if (a === 1) setPx(img, c + k, y, rising || d < 3 ? T3 : T2);
          else if (dither(c + k, y, 8)) setPx(img, c + k, y, T2);
        }
      }
      return img;
    },
  );
}

// ---------------------------------------------------------------------------- Mass Driver bundles (§8.5.7)
/** One animation per material, named like it: a bale in the colours of its icon, the strap in the owner's. */
export const BUNDLE_KEY = 'fx/bundle';
/** What a projectile of the view carries, by its weapon id ('bundle_iron' → 'iron'); '' for a shot. */
export const bundleCargo = (weapon: string): string => (weapon.startsWith('bundle_') ? weapon.slice(7) : '');
const BALE = ['..kkkkkk..', '.kaaaabbk.', 'kaabbbbbbk', 'kabbbbbbck', 'kabbbbbcck', 'kbbbbbbcck', '.kbbcccck.', '..kkkkkk..'];
/** Where the strap is while the bale rolls over (left column). */
const STRAP = [1, 3, 5, 7];

function bundleSheet(): SpriteSheet {
  const w = BALE[0].length;
  const h = BALE.length;
  const anims: Record<string, number> = {};
  for (const m of [...MATERIALS, 'gold']) if (m !== 'water') anims[m] = STRAP.length;
  return buildSheet({ key: BUNDLE_KEY, kind: 'projectile', w, h, dirs: 1, mirror: false, anims, anchor: { x: w >> 1, y: h >> 1 }, fps: 12 }, (mat, _d, f) => {
    const img = createImage(w, h);
    const { a, b, c } = iconColors(mat);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const ch = BALE[y][x];
        if (ch === '.') continue;
        const strap = ch !== 'k' && (x === STRAP[f] || x === STRAP[f] + 1);
        setPx(img, x, y, ch === 'k' ? P.ink : strap ? (y < 3 ? T3 : y < 5 ? T2 : T1) : ch === 'a' ? a : ch === 'b' ? b : c);
      }
    }
    return img;
  });
}

function effectSheets(): SpriteSheet[] {
  const sheets: SpriteSheet[] = [
    explosionSheet('fx/explosion_small', 16, 6, 11, FIRE),
    explosionSheet('fx/explosion_large', 32, 8, 23, FIRE_DEEP),
    explosionSheet('fx/explosion_air', 12, 5, 37, { core: P.white, hot: P.yellow, mid: P.orange, cool: P.slate, smoke: P.night }),
    explosionSheet('fx/explosion_plasma', 16, 6, 41, { core: P.white, hot: P.pinkPale, mid: P.lavender, cool: P.violet, smoke: P.plumDark }),
    explosionSheet('fx/explosion_acid', 12, 5, 53, { core: P.paleLime, hot: P.leaf, mid: P.brightGreen, cool: P.green, smoke: P.forest }),
    buildSheet({ key: 'fx/flak', kind: 'explosion', w: FLAK_SIZE, h: FLAK_SIZE, dirs: 1, mirror: false, anims: { play: FLAK_THICK.length }, anchor: { x: FLAK_SIZE >> 1, y: FLAK_SIZE >> 1 }, fps: 12 }, (_a, _d, f) => flakFrame(f)),
    ringSheet('fx/shockwave', 32, 6, [P.white, P.mist, P.steel]),
    ringSheet('fx/move_marker', 12, 4, [P.brightGreen, P.leaf, P.green]),
    ringSheet('fx/attack_marker', 12, 4, [P.brightRed, P.red, P.bloodDark]),
    barrierBeamSheet(),
    bundleSheet(),
  ];
  sheets.push(
    buildSheet({ key: 'fx/muzzle', kind: 'effect', w: 5, h: 5, dirs: 1, mirror: false, anims: { play: 2 }, anchor: { x: 2, y: 2 }, fps: 12 }, (_a, _d, f) => {
      const img = createImage(5, 5);
      if (f === 0) {
        for (const [x, y] of [[2, 0], [0, 2], [4, 2], [2, 4]] as const) setPx(img, x, y, P.yellow);
        fillRect(img, 1, 1, 3, 3, P.paleYellow);
        setPx(img, 2, 2, P.white);
      } else {
        setPx(img, 2, 2, P.yellow);
        for (const [x, y] of [[1, 1], [3, 1], [1, 3], [3, 3]] as const) setPx(img, x, y, P.orange);
      }
      return img;
    }),
    buildSheet({ key: 'fx/hit_spark', kind: 'effect', w: 7, h: 7, dirs: 1, mirror: false, anims: { play: 3 }, anchor: { x: 3, y: 3 }, fps: 12 }, (_a, _d, f) => {
      const img = createImage(7, 7);
      const r = f + 1;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
        if ((dx + dy + f) % 2 === 0 || f === 0) setPx(img, 3 + dx * r, 3 + dy * r, f === 2 ? P.amber : P.yellow);
      }
      if (f === 0) setPx(img, 3, 3, P.white);
      return img;
    }),
    buildSheet({ key: 'fx/zap', kind: 'effect', w: 12, h: 12, dirs: 1, mirror: false, anims: { play: 4 }, anchor: { x: 6, y: 6 }, fps: 12 }, (_a, _d, f) => {
      const img = createImage(12, 12);
      for (let k = 0; k < 4; k++) {
        let x = 6;
        let y = 6;
        const a = ((hash2(k, f, 91) * 4) & 1023) >> 0;
        for (let s = 0; s < 5 - (f >> 1); s++) {
          x += Math.round(cosInt(a) / TRIG_ONE + ((hash2(s, k, f) & 3) - 1.5) / 2);
          y += Math.round(sinInt(a) / TRIG_ONE + ((hash2(k, s, f) & 3) - 1.5) / 2);
          setPx(img, x, y, s === 0 ? P.white : P.aquaLight);
        }
      }
      setPx(img, 6, 6, P.white);
      return img;
    }),
    buildSheet({ key: 'fx/smoke', kind: 'effect', w: 8, h: 8, dirs: 1, mirror: false, anims: { play: 6 }, anchor: { x: 4, y: 6 }, fps: 8 }, (_a, _d, f) => {
      const img = createImage(8, 8);
      const r = 1.5 + f * 0.45;
      const cy = 5.5 - f * 0.6;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const dx = x + 0.5 - 4;
          const dy = y + 0.5 - cy;
          if (dx * dx + dy * dy <= r * r && dither(x, y, 16 - f * 2)) setPx(img, x, y, dx + dy < 0 ? P.steel : P.lavGrey);
        }
      }
      return img;
    }),
    buildSheet({ key: 'fx/flare', kind: 'effect', w: 9, h: 9, dirs: 1, mirror: false, anims: { play: 4 }, anchor: { x: 4, y: 4 }, fps: 10 }, (_a, _d, f) => {
      // Hand-drawn pixel halo (§19.1 rule 9: no blur glows).
      const img = createImage(9, 9);
      const halo = f % 2 === 0 ? 3 : 4;
      for (let y = 0; y < 9; y++) {
        for (let x = 0; x < 9; x++) {
          const d = Math.abs(x - 4) + Math.abs(y - 4);
          if (d === halo && dither(x, y, 8)) setPx(img, x, y, P.amber);
          else if (d <= 1) setPx(img, x, y, d === 0 ? P.white : P.paleYellow);
          else if (d === 2) setPx(img, x, y, P.yellow);
        }
      }
      return img;
    }),
  );
  return sheets;
}

// -------------------------------------------------------------------------------------------------- pickups

function pickup(key: string, w: number, h: number, frames: number, draw: (img: IndexedImage, f: number) => void, team = false, fps = 8): SpriteSheet {
  return buildSheet(
    { key, kind: 'pickup', w, h, dirs: 1, mirror: false, anims: { idle: frames }, anchor: { x: w >> 1, y: h - 3 }, fps, meta: team ? { team: true } : undefined },
    (_a, _d, f) => {
      const img = createImage(w, h);
      draw(img, f);
      return outline(img);
    },
  );
}

function wreck(img: IndexedImage, w: number, h: number, seed: number): void {
  const x0 = 2;
  const y0 = Math.floor(h / 3);
  fillRect(img, x0, y0, w - 4, h - y0 - 3, P.night);
  fillRect(img, x0 + 1, y0, w - 6, 2, P.slate);
  for (let k = 0; k < (w * h) / 12; k++) {
    const x = hash2(k, 1, seed) % w;
    const y = y0 + (hash2(k, 2, seed) % (h - y0 - 2));
    if (getPx(img, x, y) === CLEAR) setPx(img, x, y, k % 3 === 0 ? P.rust : P.charcoal);
    else setPx(img, x, y, k % 2 ? P.lavGrey : P.rust);
  }
  line(img, x0 + 2, y0 + 1, w - 4, y0 - 2, P.lavGrey); // bent barrel
}

function pickupSheets(): SpriteSheet[] {
  return [
    pickup('pickup/wreck_small', 16, 14, 1, (img) => wreck(img, 16, 14, 5)),
    pickup('pickup/wreck_large', 24, 20, 1, (img) => wreck(img, 24, 20, 9)),
    pickup('pickup/loot', 12, 12, 2, (img, f) => {
      fillRect(img, 2, 4, 8, 6, P.sandDark);
      fillRect(img, 2, 4, 8, 2, P.sand);
      strokeRect(img, 2, 4, 8, 6, P.rust);
      line(img, 6, 4, 6, 9, P.rust);
      setPx(img, 6, 6, P.yellow);
      if (f === 1) {
        setPx(img, 9, 2, P.white);
        setPx(img, 9, 1, P.paleYellow);
        setPx(img, 8, 2, P.paleYellow);
        setPx(img, 10, 2, P.paleYellow);
      }
    }),
    pickup(
      'pickup/cache_pod',
      16,
      20,
      4,
      (img, f) => {
        // Orbital Cache pod (§13.2): capsule with fins and a blinking beacon.
        fillRect(img, 4, 7, 8, 10, P.steel);
        fillRect(img, 5, 5, 6, 2, P.mist);
        fillRect(img, 4, 7, 2, 10, P.lavGrey);
        fillRect(img, 7, 9, 2, 6, P.amber);
        line(img, 2, 15, 4, 12, P.slate);
        line(img, 13, 15, 11, 12, P.slate);
        setPx(img, 8, 3, f % 2 === 0 ? P.brightRed : P.bloodDark);
        setPx(img, 8, 4, P.lavGrey);
        if (f === 0) for (const [x, y] of [[6, 2], [10, 2], [8, 0]] as const) setPx(img, x, y, P.red);
      },
      false,
    ),
    pickup('pickup/vault_beacon', 16, 24, 4, (img, f) => {
      // Core Vault beacon (§13.4): pillar with a rotating light, team colored.
      fillRect(img, 4, 18, 8, 4, P.slate);
      fillRect(img, 6, 6, 4, 13, P.steel);
      fillRect(img, 6, 6, 1, 13, P.mist);
      fillRect(img, 5, 3, 6, 4, T2);
      fillRect(img, 5, 3, 6, 1, T3);
      const side = [5, 7, 9, 7][f];
      setPx(img, side, 5, P.white);
      setPx(img, side + 1, 5, T3);
      for (let k = 1; k <= 2; k++) if (f % 2 === 0) setPx(img, 8, 2 - k + 1, T3);
      setPx(img, 8, 19, T1);
    }, true),
    pickup('pickup/relic', 12, 12, 4, (img, f) => {
      const glow = [P.violet, P.lavender, P.pinkPale, P.lavender][f];
      for (const [x, y] of [[6, 2], [5, 3], [7, 3], [4, 4], [8, 4], [4, 5], [8, 5], [5, 6], [7, 6], [6, 7]] as const) setPx(img, x, y, glow);
      fillRect(img, 5, 4, 3, 2, P.pinkPale);
      setPx(img, 6, 3, P.white);
      if (f % 2 === 0) {
        setPx(img, 2, 2, P.lavender);
        setPx(img, 10, 8, P.lavender);
      }
    }),
    pickup('pickup/gold', 10, 8, 2, (img, f) => {
      fillRect(img, 1, 3, 8, 3, P.amber);
      fillRect(img, 2, 2, 6, 1, P.yellow);
      setPx(img, 3 + f * 3, 2, P.paleYellow);
    }),
  ];
}

// -------------------------------------------------------------------------------------------------- landing

/**
 * Drop pod sizes per 'fall' frame (§4.4): 4× → 3× → 2× → 1× of native with two in-between sizes per step. Every
 * frame is rasterized from the pod's outline at its own size (each size drawn, never a scaled bitmap).
 */
export const POD_SCALES: readonly number[] = [4, 11 / 3, 10 / 3, 3, 8 / 3, 7 / 3, 2, 5 / 3, 4 / 3, 1];
/** Native drop pod size (1×). */
export const POD_W = 12;
export const POD_H = 16;

/** One pod frame of `scale` × native size, centred in a 4×-sized frame: heat shield down, team band, fins. */
function podFrame(scale: number): IndexedImage {
  const W = POD_W * 4;
  const H = POD_H * 4;
  const img = createImage(W, H);
  const w = POD_W * scale;
  const h = POD_H * scale;
  const x0 = (W - w) / 2;
  const y0 = (H - h) / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Pod-local coords: u in −1..1 across, v in 0..1 from nose to heat shield (pixel centres).
      const u = ((x + 0.5 - x0) / w) * 2 - 1;
      const v = (y + 0.5 - y0) / h;
      if (v < 0 || v > 1) continue;
      // Half-width profile: rounded nose, straight body, flared heat shield.
      const half = v < 0.28 ? 0.25 + 0.5 * Math.sqrt(v / 0.28) : v < 0.78 ? 0.75 : 0.75 + (v - 0.78) * 1.1;
      if (Math.abs(u) > half) {
        // Fins: small wedges at the shoulders of the shield.
        if (v > 0.6 && v < 0.84 && Math.abs(u) <= half + 0.22 - (0.84 - v) * 0.6) setPx(img, x, y, P.slate);
        continue;
      }
      let c: number = u < -half * 0.45 ? P.mist : u > half * 0.55 ? P.steel : P.lavGrey;
      if (v >= 0.42 && v < 0.54) c = u < -half * 0.45 ? T3 : u > half * 0.55 ? T1 : T2; // team band
      else if (v >= 0.84) c = v > 0.94 ? P.orange : u < 0 ? P.yellow : P.amber; // glowing heat shield
      else if (v > 0.18 && v < 0.32 && Math.abs(u) < half * 0.4) c = P.skyLight; // window
      setPx(img, x, y, c);
    }
  }
  return outline(img);
}

/** Dust plume canvas (px) and its ground centre row: the ring reaches 57 px, past the Core's 32-px half-width. */
const PLUME_W = 128;
const PLUME_H = 84;
const PLUME_CY = 44;

function landingSheets(): SpriteSheet[] {
  return [
    buildSheet({ key: 'fx/drop_pod', kind: 'effect', w: POD_W * 4, h: POD_H * 4, dirs: 1, mirror: false, anims: { fall: POD_SCALES.length }, anchor: { x: POD_W * 2, y: POD_H * 2 }, fps: 4 }, (_a, _d, f) =>
      podFrame(POD_SCALES[f]),
    ),
    // Shadow under the falling pod: grows and darkens (dither density up) as the pod nears the ground.
    buildSheet({ key: 'fx/pod_shadow', kind: 'effect', w: 40, h: 20, dirs: 1, mirror: false, anims: { play: 8 }, anchor: { x: 20, y: 10 }, fps: 4 }, (_a, _d, f) => {
      const img = createImage(40, 20);
      const rx = 5 + f * 2;
      const ry = rx / 2;
      for (let y = 0; y < 20; y++) {
        for (let x = 0; x < 40; x++) {
          const dx = (x + 0.5 - 20) / rx;
          const dy = (y + 0.5 - 10) / ry;
          const d = dx * dx + dy * dy;
          if (d <= 1 && dither(x, y, d > 0.6 ? 3 + f : 5 + f)) setPx(img, x, y, P.ink);
        }
      }
      return img;
    }),
    // Dust plume at impact (§4.4: pre-drawn 8-frame animation): a flattened ring of dust rolling outward from under
    // the Core's 64-px footprint, over the crater, and thinning.
    buildSheet({ key: 'fx/dust_plume', kind: 'effect', w: PLUME_W, h: PLUME_H, dirs: 1, mirror: false, anims: { play: 8 }, anchor: { x: PLUME_W / 2, y: PLUME_CY }, fps: 12 }, (_a, _d, f) => {
      const img = createImage(PLUME_W, PLUME_H);
      const r = 20 + f * 5.2;
      const thick = 9 - f * 0.6;
      const density = 15 - f * 1.3;
      for (let y = 0; y < PLUME_H; y++) {
        for (let x = 0; x < PLUME_W; x++) {
          const dx = x + 0.5 - PLUME_W / 2;
          const dy = (y + 0.5 - PLUME_CY) * 1.6; // ground plane in 3/4 view
          const d = Math.sqrt(dx * dx + dy * dy);
          const rise = Math.max(0, (PLUME_CY - y) * 0.35); // billows rise a little behind the ring
          if (Math.abs(d - r) > thick + rise * 0.3) continue;
          const h = hash2(x, y, 977 + f);
          if (!dither(x, y, Math.max(1, Math.round(density - (h & 3))))) continue;
          // Light dust (it reads on dark ground and on the grey Core): pale billows behind, tan and steel in the ring.
          setPx(img, x, y, dy < -4 ? P.mist : h & 4 ? P.tan : P.steel);
        }
      }
      return img;
    }),
  ];
}

export function fxSheets(): SpriteSheet[] {
  return [...projectileSheets(), ...effectSheets(), ...pickupSheets(), ...landingSheets()];
}
