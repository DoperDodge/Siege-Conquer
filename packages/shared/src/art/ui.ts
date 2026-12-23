// Placeholder UI art: icons (§19.2: 8×8 / 12×12) and sidebar cameos (§19.2: 56×40, one per buildable; §18.3).
// Icons are authored as tiny string-art templates with per-icon color keys; cameos are generated from the unit /
// structure sheets (silhouette at an integer scale, or a majority-vote integer downsample for big structures)
// plus the name in the 5×7 pixel font.

import { P } from '../data/palette';
import { createImage, blit, dither, fillRect, outline, setPx, strokeEllipse, line, CLEAR, type IndexedImage } from './image';
import { buildSheet, opaqueBounds, cropImage } from './sheet';
import { fitText, renderText, FONT_5x7 } from './font';
import { cameoKey, iconKey, findFrame, type SpriteSheet } from './types';

// -------------------------------------------------------------------------------------------------- icons

const TEMPLATES: Record<string, string> = {
  nugget: '........|...kkk..|..kabbk.|.kabbbck|.kbbbcck|..kbcck.|...kkk..|........',
  ingot: '........|........|..kkkkk.|.kaaaabk|kbbbbbck|kcccccck|.kkkkkk.|........',
  drop: '...kk...|...kbk..|..kabbk.|.kabbbck|.kabbbck|.kbbbcck|..kccck.|...kkk..',
  crystal: '...k....|..kak...|..kabk.k|.kabbkak|.kabbkbk|.kbbckck|..kcckk.|...kk...',
  gear: '.k.kk.k.|kbkbbkbk|.kabbck.|kbbkkbck|kbbkkbck|.kbccck.|kbkcckck|.k.kk.k.',
  pile: '........|........|...kk...|..kaak..|.kabbbk.|kabbbbck|kbbbccck|.kkkkkk.',
  roll: '..kkkk..|.kbbbbk.|kbakkbck|kbk..kck|kbk..kck|kbbkkcck|.kcccck.|..kkkk..',
  chip: '.k.k.k..|kkkkkkk.|.kaabk..|kkabdbkk|.kbdbck.|kkbbcckk|.kkkkkk.|..k.k.k.',
  bolt: '....kk..|...kak..|..kabk..|.kabbkk.|.kkkbbk.|..kbck..|..kck...|..kk....',
  coin: '..kkkk..|.kaabbk.|kaabdbck|kabbdbck|kbbbdbck|kbbbdcck|.kbccck.|..kkkk..',
  person: '...kk...|..kaak..|..kbbk..|.kkkkkk.|kaabbbck|kbbbbcck|kbbkkcck|.kk..kk.',
  clock: '..kkkk..|.kaaaak.|kaakaaak|kaakaaak|kaakkkak|kaaaaaak|.kaaaak.|..kkkk..',
  sword: '......kk|.....kak|....kabk|.k.kabk.|.kkabk..|..kck...|.kkckk..|kk..kk..',
  shield: '.kkkkkk.|kaaabbbk|kaabbbck|kabbbbck|kabbbcck|.kbbcck.|..kcck..|...kk...',
  stopsign: '..kkkk..|.kbbbbk.|kbbbbbbk|kbaaaabk|kbaaaabk|kbbbbbbk|.kbbbbk.|..kkkk..',
  chevrons: '........|kk..kk..|kak.kak.|.kak.kak|.kak.kak|kak.kak.|kk..kk..|........',
  star: '...kk...|...kk...|kkkaakkk|.kaaaak.|..kaak..|.kabbak.|.kk..kk.|........',
  pickaxe: '..kkkk..|.kaaaak.|kak.kbak|kk.kbk.k|..kbk...|.kbk....|kbk.....|kk......',
  wrench: '....k.k.|....kak.|...kabk.|..kabk..|.kabk...|kabk....|kbk.....|.k......',
  arrow: '...kkkkk|....kaak|...kabak|..kabk.k|.kabk...|kabk....|kbk.....|.k......',
  square: '........|.kkkkkk.|.kaaabk.|.kabbbk.|.kabbbk.|.kbbbck.|.kkkkkk.|........',
  flag: '.kkkkk..|.kaabbk.|.kabbbk.|.kbbkk..|.kkk....|.k......|.k......|.kk.....',
  eye: '........|..kkkk..|.kaaaak.|kaakkaak|kaakkaak|.kaaaak.|..kkkk..|........',
  flame: '...k....|..kak...|..kabk..|.kabbkk.|.kabdbak|kabdddbk|kbbdddck|.kkkkkk.',
  hook: '...kk...|...kk...|...kb...|...kb...|.k.kb...|kak.bk..|kaakbk..|.kkkk...',
  upgrade: '...kk...|..kaak..|.kaaaak.|kkkaakkk|..kbbk..|..kbbk..|..kcck..|..kkkk..',
  rank: '........|k......k|ka....ak|.ka..ak.|..kaak..|...kk...|........|........',
  rank2: 'k......k|ka....ak|.ka..ak.|..kaak..|k..kk..k|ka....ak|.ka..ak.|..kaak..',
  rank3: '...kk...|..kaak..|.kaaaak.|kaaaaaak|.kaaaak.|..kaak..|...kk...|........',
  lock: '..kkkk..|.kk..kk.|.k....k.|kkkkkkkk|kaaabbbk|kabbkbck|kbbbbcck|kkkkkkkk',
  link: '........|.kkk....|kaaak...|ka.kkkk.|.kkkk.ak|....kaak|....kkk.|........',
};

/** Icon name → template + colors (a = highlight, b = base, c = shade, d = detail). */
const ICONS: Record<string, { t: string; a: number; b: number; c: number; d?: number }> = {
  // Materials (§8.4).
  copper: { t: 'nugget', a: P.peach, b: P.orangeLight, c: P.copper },
  iron: { t: 'nugget', a: P.sageLight, b: P.sage, c: P.sageDark },
  coal: { t: 'nugget', a: P.slate, b: P.night, c: P.ink },
  sand: { t: 'pile', a: P.paleYellow, b: P.sand, c: P.sandDark },
  titanium: { t: 'nugget', a: P.foam, b: P.aqua, c: P.teal },
  latex: { t: 'drop', a: P.white, b: P.mist, c: P.steel },
  water: { t: 'drop', a: P.skyLight, b: P.sky, c: P.blue },
  scrap: { t: 'gear', a: P.mist, b: P.steel, c: P.lavGrey },
  aetherite: { t: 'crystal', a: P.pinkPale, b: P.lavender, c: P.violet },
  rubber: { t: 'roll', a: P.slate, b: P.night, c: P.ink },
  steel: { t: 'ingot', a: P.white, b: P.steel, c: P.lavGrey },
  silicon: { t: 'chip', a: P.skyLight, b: P.sky, c: P.blue, d: P.indigo },
  circuits: { t: 'chip', a: P.leaf, b: P.green, c: P.forest, d: P.lime },
  biomass: { t: 'drop', a: P.leaf, b: P.brightGreen, c: P.green },
  // Economy / HUD.
  power: { t: 'bolt', a: P.paleYellow, b: P.yellow, c: P.amber },
  cash: { t: 'coin', a: P.paleYellow, b: P.yellow, c: P.amber, d: P.sandDark },
  gold: { t: 'ingot', a: P.paleYellow, b: P.yellow, c: P.amber },
  supply: { t: 'person', a: P.mist, b: P.steel, c: P.lavGrey },
  clock: { t: 'clock', a: P.white, b: P.mist, c: P.steel },
  sell: { t: 'coin', a: P.salmon, b: P.brightRed, c: P.red, d: P.bloodDark },
  upgrade: { t: 'upgrade', a: P.leaf, b: P.brightGreen, c: P.green },
  lock: { t: 'lock', a: P.paleYellow, b: P.yellow, c: P.amber },
  grid: { t: 'link', a: P.aquaLight, b: P.aqua, c: P.teal },
  // Stances (sim/types.ts Stance, §11.6).
  aggressive: { t: 'sword', a: P.white, b: P.steel, c: P.brightRed },
  guard: { t: 'shield', a: P.skyLight, b: P.sky, c: P.blue },
  hold: { t: 'stopsign', a: P.white, b: P.amber, c: P.sandDark },
  // Commands / abilities (§7.2, §17).
  move: { t: 'arrow', a: P.leaf, b: P.brightGreen, c: P.green },
  stop: { t: 'square', a: P.salmon, b: P.brightRed, c: P.red },
  rally: { t: 'flag', a: P.leaf, b: P.brightGreen, c: P.green },
  capture: { t: 'flag', a: P.paleYellow, b: P.yellow, c: P.amber },
  boost: { t: 'chevrons', a: P.skyLight, b: P.sky, c: P.blue },
  signature: { t: 'star', a: P.paleYellow, b: P.yellow, c: P.amber },
  mine: { t: 'pickaxe', a: P.mist, b: P.copper, c: P.rust },
  repair: { t: 'wrench', a: P.mist, b: P.steel, c: P.lavGrey },
  assist: { t: 'gear', a: P.paleYellow, b: P.yellow, c: P.amber },
  payload: { t: 'hook', a: P.mist, b: P.steel, c: P.lavGrey },
  scan: { t: 'eye', a: P.white, b: P.sky, c: P.blue },
  fire: { t: 'flame', a: P.yellow, b: P.orange, c: P.red, d: P.paleYellow },
  rank1: { t: 'rank', a: P.yellow, b: P.yellow, c: P.amber },
  rank2: { t: 'rank2', a: P.yellow, b: P.yellow, c: P.amber },
  rank3: { t: 'rank3', a: P.paleYellow, b: P.yellow, c: P.amber },
};

/** Highlight, base and shade of an icon: things that stand for the same (a material in the world) use its colours. */
export function iconColors(name: string): { a: number; b: number; c: number } {
  return ICONS[name];
}

/** Procedurally drawn icons (shapes that don't suit 8×8 string art). */
const PROC_ICONS: Record<string, (img: IndexedImage) => void> = {
  hold_fire: (img) => {
    strokeEllipse(img, 4, 4, 3.6, 3.6, P.brightRed);
    line(img, 2, 2, 5, 5, P.brightRed);
    setPx(img, 4, 1, P.white);
  },
  attack: (img) => {
    strokeEllipse(img, 4, 4, 3.6, 3.6, P.brightRed);
    for (const [x, y] of [[4, 0], [4, 7], [0, 4], [7, 4]] as const) setPx(img, x, y, P.salmon);
    setPx(img, 3, 3, P.white);
    setPx(img, 4, 4, P.white);
  },
  flare: (img) => {
    for (let k = 1; k <= 3; k++) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) setPx(img, 4 + dx * k, 4 + dy * k, k === 3 ? P.amber : P.yellow);
      if (k < 3) for (const [dx, dy] of [[1, 1], [-1, -1], [1, -1], [-1, 1]] as const) setPx(img, 4 + dx * k, 4 + dy * k, P.orange);
    }
    setPx(img, 4, 4, P.white);
  },
  freeze: (img) => {
    line(img, 4, 0, 4, 7, P.foam);
    line(img, 1, 1, 6, 6, P.skyLight);
    line(img, 6, 1, 1, 6, P.skyLight);
    line(img, 0, 4, 7, 4, P.foam);
    setPx(img, 4, 4, P.white);
  },
};

function parseTemplate(src: string, colors: { a: number; b: number; c: number; d?: number }): IndexedImage {
  const rows = src.split('|');
  const img = createImage(8, 8);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const ch = rows[y]?.[x] ?? '.';
      const c = ch === 'k' ? P.ink : ch === 'a' ? colors.a : ch === 'b' ? colors.b : ch === 'c' ? colors.c : ch === 'd' ? (colors.d ?? colors.c) : CLEAR;
      setPx(img, x, y, c);
    }
  }
  return img;
}

export function iconNames(): string[] {
  return [...Object.keys(ICONS), ...Object.keys(PROC_ICONS)];
}

function icon8(name: string): IndexedImage {
  const spec = ICONS[name];
  if (spec) return parseTemplate(TEMPLATES[spec.t], spec);
  const img = createImage(8, 8);
  PROC_ICONS[name](img);
  return outline(img);
}

/** 12×12 button badge: dark bevelled panel with the 8×8 icon centred. */
function icon12(name: string): IndexedImage {
  const img = createImage(12, 12);
  fillRect(img, 1, 1, 10, 10, P.night);
  for (let k = 1; k < 11; k++) {
    setPx(img, k, 0, P.ink);
    setPx(img, k, 11, P.ink);
    setPx(img, 0, k, P.ink);
    setPx(img, 11, k, P.ink);
    setPx(img, k, 1, P.slate);
    setPx(img, 1, k, P.slate);
  }
  blit(img, icon8(name), 2, 2);
  return img;
}

export function iconSheets(): SpriteSheet[] {
  const out: SpriteSheet[] = [];
  for (const name of iconNames()) {
    out.push(buildSheet({ key: iconKey(name, 8), kind: 'icon', w: 8, h: 8, dirs: 1, mirror: false, anims: { idle: 1 }, anchor: { x: 0, y: 0 } }, () => icon8(name)));
    out.push(buildSheet({ key: iconKey(name, 12), kind: 'icon', w: 12, h: 12, dirs: 1, mirror: false, anims: { idle: 1 }, anchor: { x: 0, y: 0 } }, () => icon12(name)));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------- cameos

export const CAMEO_W = 56;
export const CAMEO_H = 40;
/** The cameo's name strip under the picture: one line of 5×7 text on ink (the HUD greys it when the cameo is disabled). */
export const CAMEO_NAME = { x: 1, y: 30, w: CAMEO_W - 2, h: 9 } as const;

/** Majority-vote integer downsample (keeps the palette; used for structures too big for the cameo). */
function downsample(img: IndexedImage, m: number): IndexedImage {
  const w = Math.ceil(img.w / m);
  const h = Math.ceil(img.h / m);
  const out = createImage(w, h);
  const counts = new Map<number, number>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      counts.clear();
      let opaque = 0;
      for (let j = 0; j < m; j++) {
        for (let i = 0; i < m; i++) {
          const sx = x * m + i;
          const sy = y * m + j;
          if (sx >= img.w || sy >= img.h) continue;
          const c = img.px[sy * img.w + sx];
          if (c === CLEAR) continue;
          opaque++;
          counts.set(c, (counts.get(c) ?? 0) + 1);
        }
      }
      if (opaque * 2 < m * m) continue;
      let best = CLEAR;
      let bestN = -1;
      // Prefer non-ink colors on ties so downsampled art doesn't turn into outline mush.
      for (const [c, n] of counts) if (n > bestN || (n === bestN && best === P.ink)) {
        best = c;
        bestN = n;
      }
      out.px[y * w + x] = best;
    }
  }
  return out;
}

function upscale(img: IndexedImage, k: number): IndexedImage {
  if (k === 1) return img;
  const out = createImage(img.w * k, img.h * k);
  for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) out.px[y * out.w + x] = img.px[((y / k) | 0) * img.w + ((x / k) | 0)];
  return out;
}

/** Portrait frame for a cameo: body (+ turret, + offset shadow for aircraft) composited, cropped to content. */
export function portraitOf(sheets: readonly SpriteSheet[]): IndexedImage | null {
  const body = sheets[0];
  if (!body) return null;
  const pickDir = body.dirs === 16 ? 2 : body.dirs === 8 ? 1 : 0;
  const anim = Object.keys(body.anims)[0];
  const f = findFrame(body, anim, pickDir, 0);
  if (!f) return null;
  const img = createImage(body.w, body.h);
  const shadow = sheets.find((s) => s.kind === 'shadow');
  if (shadow) {
    const sf = findFrame(shadow, 'idle', pickDir, 0);
    const lift = Number(body.meta?.altitude ?? 0);
    if (sf) {
      blit(img, sf.img, 0, 0);
      const lifted = createImage(body.w, body.h);
      blit(lifted, f.img, 0, -Math.min(lift, 3));
      blit(img, lifted, 0, 0);
    }
  } else blit(img, f.img, 0, 0);
  const turret = sheets.find((s) => s.kind === 'turret' || s.kind === 'barrel');
  if (turret) {
    const tf = findFrame(turret, 'idle', pickDir, 0);
    if (tf) blit(img, tf.img, 0, 0);
  }
  const b = opaqueBounds(img);
  return b ? cropImage(img, b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0) : null;
}

/** Where the portrait went in a cameo (cameoImage's `decorate` draws around it). */
export interface CameoArtBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function cameoImage(name: string, portrait: IndexedImage | null, decorate?: (img: IndexedImage, box: CameoArtBox) => void): IndexedImage {
  const img = createImage(CAMEO_W, CAMEO_H, P.night);
  // Background: navy → night dithered gradient (§19.1 rule 8: no alpha gradients).
  for (let y = 1; y < 30; y++) for (let x = 1; x < CAMEO_W - 1; x++) if (dither(x, y, Math.max(0, (14 - y) >> 1))) setPx(img, x, y, P.navy);
  for (let x = 0; x < CAMEO_W; x++) {
    setPx(img, x, 0, P.plumGrey);
    setPx(img, x, CAMEO_H - 1, P.ink);
  }
  for (let y = 0; y < CAMEO_H; y++) {
    setPx(img, 0, y, P.plumGrey);
    setPx(img, CAMEO_W - 1, y, P.ink);
  }
  fillRect(img, CAMEO_NAME.x, CAMEO_NAME.y, CAMEO_NAME.w, CAMEO_NAME.h, P.ink);
  if (portrait) {
    const aw = CAMEO_W - 4;
    const ah = 27;
    let art = portrait;
    const k = Math.floor(Math.min(aw / art.w, ah / art.h));
    if (k >= 1) art = upscale(art, Math.min(k, 3));
    else art = downsample(art, Math.ceil(Math.max(art.w / aw, art.h / ah)));
    const box = { x: 2 + ((aw - art.w) >> 1), y: 2 + ((ah - art.h) >> 1), w: art.w, h: art.h };
    blit(img, art, box.x, box.y);
    decorate?.(img, box);
  }
  renderText(img, fitText(name, CAMEO_W - 4, FONT_5x7), CAMEO_W >> 1, CAMEO_NAME.y + 1, P.white, { align: 'center' });
  return img;
}

/** A pixel inside the cameo's art area (above the name strip, inside the frame). */
function artPx(img: IndexedImage, x: number, y: number, c: number): void {
  if (x >= 1 && x < CAMEO_W - 1 && y >= 1 && y < 30) setPx(img, x, y, c);
}

/** A dotted circle (every other point of a midpoint circle) clipped to the art area. */
function dottedRing(img: IndexedImage, cx: number, cy: number, r: number, c: number): void {
  let x = r;
  let y = 0;
  let err = 1 - r;
  for (let k = 0; x >= y; k++) {
    if ((k & 1) === 0) {
      for (const [dx, dy] of [[x, y], [y, x], [-y, x], [-x, y], [-x, -y], [-y, -x], [y, -x], [x, -y]]) artPx(img, cx + dx, cy + dy, c);
    }
    y++;
    if (err < 0) err += 2 * y + 1;
    else {
      x--;
      err += 2 * (y - x) + 1;
    }
  }
}

/** An upward chevron, 5 px wide and 3 tall, tip at (cx, cy). */
function chevronUp(img: IndexedImage, cx: number, cy: number, c: number): void {
  artPx(img, cx, cy, c);
  artPx(img, cx - 1, cy + 1, c);
  artPx(img, cx + 1, cy + 1, c);
  artPx(img, cx - 2, cy + 2, c);
  artPx(img, cx + 2, cy + 2, c);
}

/** What the powers' cameos call them. */
export const POWER_CAMEO_NAME = { sweep: 'Sweep', relaunch: 'Relaunch' } as const;

/**
 * Cameos for the SPC tab's powers (D-CLIENT-32), from the structures that grant them: Sweep is the Comms Array inside
 * dotted scan rings; Core Relaunch is the Core on thruster flames between lift-off chevrons.
 */
export function powerCameoSheet(id: keyof typeof POWER_CAMEO_NAME, sheets: readonly SpriteSheet[]): SpriteSheet {
  const portrait = portraitOf(sheets);
  const decorate = (img: IndexedImage, b: CameoArtBox): void => {
    const cx = b.x + (b.w >> 1);
    const cy = b.y + (b.h >> 1);
    if (id === 'sweep') {
      const r = Math.max(b.w, b.h) >> 1;
      dottedRing(img, cx, cy, r + 3, P.skyLight);
      dottedRing(img, cx, cy, r + 7, P.sky);
      line(img, cx, cy, cx + r + 5, cy - r - 2, P.skyLight);
      return;
    }
    // Thrusters under the Core (yellow cores, orange edges) and chevrons rising on both sides.
    const fy = b.y + b.h;
    for (const fx of [b.x + (b.w >> 2), cx, b.x + b.w - 1 - (b.w >> 2)]) {
      for (let y = fy; y < fy + 3; y++) artPx(img, fx, y, y === fy ? P.paleYellow : P.yellow);
      artPx(img, fx - 1, fy, P.orange);
      artPx(img, fx + 1, fy, P.orange);
    }
    for (const x of [b.x - 5, b.x + b.w + 4]) for (const y of [cy - 7, cy - 2, cy + 3]) chevronUp(img, x, y, P.aquaLight);
  };
  return buildSheet({ key: cameoKey(id), kind: 'cameo', w: CAMEO_W, h: CAMEO_H, dirs: 1, mirror: false, anims: { idle: 1 }, anchor: { x: 0, y: 0 } }, () => cameoImage(POWER_CAMEO_NAME[id], portrait, decorate));
}

export function cameoSheet(defId: string, name: string, sheets: readonly SpriteSheet[]): SpriteSheet {
  const portrait = portraitOf(sheets);
  return buildSheet({ key: cameoKey(defId), kind: 'cameo', w: CAMEO_W, h: CAMEO_H, dirs: 1, mirror: false, anims: { idle: 1 }, anchor: { x: 0, y: 0 } }, () => cameoImage(name, portrait));
}
