// HUD-only generated textures, built once per page from palette-indexed images (so every pixel is
// on-palette, §19.1 rule 6) and cached: dither overlays (disabled cameos, §18.3), clock-wipe frames
// (producing cameos and cooldowns, §18.3/§18.7), the phone button pixel icons (§18.4 hammer, arrows,
// check, cross...), joystick rings, lookups of the shared 8×8 / 12×12 icon sheets, and mini-icons
// (cameo crops, §18.7 group grid / production queue).
import { cameoKey, createImage, iconKey, outline, setPx, type IndexedImage } from '@fallpoint/shared/art/index';
import type { MedalId } from '@fallpoint/shared/data/medals';
import { P, type RampDef } from '@fallpoint/shared/data/palette';
import { Rectangle, Texture } from 'pixi.js';
import { getArt, indexedTexture } from '../assets/art';
import { medalImage } from '../render/medals';
import { stringImage } from '../render/shapes';
import { MINI_H, MINI_W } from './layout';
import { wipeCovered } from './model';

const cache = new Map<string, Texture>();

function cached(key: string, build: () => IndexedImage): Texture {
  let t = cache.get(key);
  if (!t) {
    t = indexedTexture(build());
    cache.set(key, t);
  }
  return t;
}

/** 50% checkerboard of `color` (dithered transparency, §19.1 rule 8). `phase` 0/1 picks the parity. */
export function ditherTexture(w: number, h: number, color: number, phase = 0): Texture {
  return cached(`dither:${w}x${h}:${color}:${phase}`, () => {
    const img = createImage(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (((x + y + phase) & 1) === 0) setPx(img, x, y, color);
    return img;
  });
}

// ------------------------------------------------------------------------------------------ 8-way arrows
/** The two arrowheads the rest are turned from: pointing east and south-east. */
const ARROW_E = ['#....', '##...', '###..', '####.', '#####', '####.', '###..', '##...', '#....'];
const ARROW_SE = ['......#', '.....##', '....###', '...####', '..#####', '.######', '#######'];

/** An arrowhead in `color` with an ink outline, pointing `dir` eighths of a turn clockwise from east (screen y down). */
export function arrowImage(dir: number, color: number): IndexedImage {
  const d = ((Math.round(dir) % 8) + 8) % 8;
  let rows = d & 1 ? ARROW_SE : ARROW_E;
  // Quarter turns clockwise: a column read bottom-up becomes a row.
  for (let q = d >> 1; q > 0; q--) rows = [...rows[0]].map((_, x) => rows.map((r) => r[x]).reverse().join(''));
  const img = createImage(rows[0].length + 2, rows.length + 2);
  rows.forEach((r, y) => [...r].forEach((c, x) => c === '#' && setPx(img, x + 1, y + 1, color)));
  return outline(img, P.ink);
}

export function arrowTexture(dir: number, color: number): Texture {
  return cached(`arrow:${dir}:${color}`, () => arrowImage(dir, color));
}

/** A medal in step `glint` of its glint (−1 = none). */
export function medalTexture(id: MedalId, glint: number): Texture {
  return cached(`medal:${id}:${glint}`, () => medalImage(id, glint));
}

/** Clock-wipe frames: steps per full turn (§18.3 producing cameos, §18.7 ability cooldowns). */
export const WIPE_STEPS = 32;

/** Frame `step` (0..WIPE_STEPS) of a w×h clock wipe: the unfinished sector is dithered dark. */
export function wipeTexture(w: number, h: number, step: number): Texture {
  const s = Math.max(0, Math.min(WIPE_STEPS, step | 0));
  return cached(`wipe:${w}x${h}:${s}`, () => {
    const img = createImage(w, h);
    const frac = s / WIPE_STEPS;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!wipeCovered(x, y, w, h, frac)) continue;
        if (((x + y) & 1) === 0) setPx(img, x, y, P.ink);
      }
    }
    return img;
  });
}

// ------------------------------------------------------------------------------------------ icons
/** 8×8 string-art icons for HUD buttons ('a' primary, 'b' secondary); a 1-px ink outline is added (10×10). */
const ICONS: Record<string, { t: string; a: number; b?: number }> = {
  pause: { t: '........|.aa..aa.|.aa..aa.|.aa..aa.|.aa..aa.|.aa..aa.|.aa..aa.|........', a: P.mist },
  play: { t: '.a......|.aa.....|.aaa....|.aaaa...|.aaaa...|.aaa....|.aa.....|.a......', a: P.brightGreen },
  hammer: { t: '.aaaaaa.|.aaaaaa.|...bb...|...bb...|...bb...|...bb...|...bb...|...bb...', a: P.steel, b: P.copper },
  rotate: { t: '..aaa.a.|.a...aa.|a....aaa|a.......|a.......|a......a|.a....a.|..aaaa..', a: P.skyLight },
  diag: { t: '......aa|......aa|....aa..|....aa..|..aa....|..aa....|aa......|aa......', a: P.skyLight },
  cross: { t: 'aa....aa|aaa..aaa|.aaaaaa.|..aaaa..|..aaaa..|.aaaaaa.|aaa..aaa|aa....aa', a: P.brightRed },
  check: { t: '......aa|.....aaa|....aaa.|aa.aaa..|aaaaa...|.aaa....|..a.....|........', a: P.brightGreen },
  units: { t: '.aa..bb.|.aa..bb.|aaaabbbb|.aa..bb.|.aa..bb.|.a.a.b.b|.a.a.b.b|........', a: P.mist, b: P.steel },
  menu: { t: '........|aaaaaaaa|........|aaaaaaaa|........|aaaaaaaa|........|........', a: P.mist },
  up: { t: '........|........|...aa...|..aaaa..|.aaaaaa.|aaaaaaaa|........|........', a: P.mist },
  down: { t: '........|........|aaaaaaaa|.aaaaaa.|..aaaa..|...aa...|........|........', a: P.mist },
  relic: { t: '...a....|..aab...|.aaabb..|aaaabbb.|.bbbbb..|..bbb...|...b....|........', a: P.pinkPale, b: P.lavender },
  more: { t: '........|.a......|.aa.....|.aaa....|.aaa....|.aa.....|.a......|........', a: P.mist },
  less: { t: '........|......a.|.....aa.|....aaa.|....aaa.|.....aa.|......a.|........', a: P.mist },
  amove: { t: 'a.......|aa......|aaa.....|aaaa..b.|aaa..bbb|aa....b.|a.....b.|........', a: P.brightRed, b: P.salmon },
  queue: { t: 'aaaaaa..|........|aaaaaa..|........|aaaaaa..|.....b..|....bbb.|.....b..', a: P.mist, b: P.yellow },
  army: { t: 'a.a.a.a.|aaaaaaaa|.a.a.a.a|........|a.a.a.a.|aaaaaaaa|.a.a.a.a|........', a: P.brightRed },
  lockon: { t: '..aaaa..|.a....a.|.a....a.|aaaaaaaa|abbbbbba|abbaabba|abbbbbba|aaaaaaaa', a: P.yellow, b: P.amber },
  patrol: { t: '..a.....|.aaaaaa.|..a...a.|......a.|.a......|.a...a..|.aaaaaa.|.....a..', a: P.sky },
  unload: { t: '...aa...|...aa...|.aaaaaa.|..aaaa..|...aa...|b......b|b......b|bbbbbbbb', a: P.yellow, b: P.mist },
  // What the ship does on Q (§15), by the signature's id (signatureIcon).
  smash_and_grab: { t: '...bb...|...bb...|.bbbbbb.|bb....bb|b..aa..b|b.aaaa.b|.baaaab.|...aa...', a: P.yellow, b: P.mist },
  raise_rampart: { t: '...aa...|..aaaa..|.aaaaaa.|...aa...|...aa...|b.b..b.b|bbbbbbbb|bbbbbbbb', a: P.yellow, b: P.orange },
  overcharge: { t: '..aa..bb|.aa..bb.|aaa.bbb.|.aaa.bbb|..aa..bb|.aa..bb.|aa..bb..|a...b...', a: P.yellow, b: P.foam },
  // What units do on Z / X / C and what the ship can throw (§15), by the ability's id (abilityIcon).
  ability: { t: '...a....|...a....|..aba...|aabbbaa.|..aba...|...a....|...a....|........', a: P.yellow, b: P.white },
  harpoon: { t: '...aaaaa|......aa|.....a.a|....a..a|...a...a|..a.....|bb......|bb......', a: P.mist, b: P.copper },
  heist: { t: '..aaaa..|...bb...|..aaaa..|.aabbaa.|aabaaaaa|aaabbaaa|aaaaabaa|.aabbaa.', a: P.sand, b: P.ink },
  grapple: { t: '..aaaa..|..a..a..|...aa...|...aa...|a..aa..a|aa.aa.aa|.aaaaaa.|..aaaa..', a: P.mist },
  deploy: { t: 'aa.aa.aa|aaaaaaaa|.aaaaaa.|..abba..|..abba..|..aaaa..|.aaaaaa.|aaaaaaaa', a: P.mist, b: P.slate },
  ground_out: { t: '..bbbb..|..bbbb..|...aa...|aaaaaaaa|........|.aaaaaa.|........|...aa...', a: P.yellow, b: P.foam },
  field_wall: { t: '........|aaabaaaa|aaabaaaa|bbbbbbbb|abaaaaba|abaaaaba|bbbbbbbb|aaabaaaa', a: P.orange, b: P.ink },
  field_traps: { t: 'a......a|aa....aa|.aabbaa.|..abba..|..abba..|.aabbaa.|aa.bb.aa|a..bb..a', a: P.mist, b: P.steel },
  field_mine: { t: '........|........|...bb...|.aabbaa.|aaaaaaaa|abaabaab|aaaaaaaa|.aaaaaa.', a: P.steel, b: P.brightRed },
  field_node: { t: '...bb...|...bb...|aaaaaaaa|a..aa..a|b..aa..b|...aa...|..aaaa..|.aaaaaa.', a: P.copper, b: P.foam },
  taunt: { t: '......a.|...aaa.b|aaaaaa..|aaaaaa.b|aaaaaa..|.b.aaa.b|.bb...a.|........', a: P.yellow, b: P.mist },
  smoke_bomb: { t: '.....bb.|....b.bb|...ab...|.aaaa...|aabaaa..|aaaaaa..|aaaaaa..|.aaaa...', a: P.lavGrey, b: P.mist },
  sticky_mine: { t: 'a..aa..a|.aaaaaa.|.aabbaa.|aabbbbaa|aabbbbaa|.aabbaa.|.aaaaaa.|a..aa..a', a: P.steel, b: P.brightRed },
  informant: { t: '..aaaa..|..aaaa..|aaaaaaaa|..bbbb..|..bbbb..|...bb...|.aaaaaa.|aaaaaaaa', a: P.lavGrey, b: P.sand },
};

function parseIcon(spec: { t: string; a: number; b?: number }): IndexedImage {
  const rows = spec.t.split('|');
  const img = createImage(10, 10);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const ch = rows[y]?.[x] ?? '.';
      if (ch === 'a') setPx(img, x + 1, y + 1, spec.a);
      else if (ch === 'b') setPx(img, x + 1, y + 1, spec.b ?? spec.a);
    }
  }
  return outline(img, P.ink);
}

export type HudIcon = keyof typeof ICONS;

/** 10×10 HUD icon (8×8 art + ink outline). */
export function hudIcon(name: HudIcon): Texture {
  return cached(`icon:${name}`, () => parseIcon(ICONS[name]));
}

/** The icon with the name of an ability (its `icon`, else its id) or a piece of contraband (a Flare's is the ship's); one star for all that have none. */
export function abilityIcon(id: string): Texture {
  return id in ICONS ? hudIcon(id) : (sharedIcon(id) ?? hudIcon('ability'));
}

/** The icon of a faction's signature; a star for all that have none of their own yet. */
export function signatureIcon(id: string | undefined): Texture | null {
  return id !== undefined && id in ICONS ? hudIcon(id) : sharedIcon('signature');
}

export function hudIconNames(): HudIcon[] {
  return Object.keys(ICONS) as HudIcon[];
}

/** Shared 8×8 icon sheet (art/ui.ts: materials, stances, commands, ranks...), or null if missing. */
export function sharedIcon(name: string, size: 8 | 12 = 8): Texture | null {
  return getArt().frame(iconKey(name, size), 'idle', 0, 0)?.texture ?? null;
}

// ------------------------------------------------------------------------------------------ coins
/** A gold coin turning on its axis (§3.3), in the colours of the cash icon: face, three quarters, edge, the back. */
const COINS: readonly string[] = [
  '..kkkk..|.kaabbk.|kaabdbck|kabbdbck|kbbbdbck|kbbbdcck|.kbccck.|..kkkk..',
  '..kkkk..|.kaabck.|.kabdck.|.kabdck.|.kbbdck.|.kbbdck.|.kbbcck.|..kkkk..',
  '...kk...|..kack..|..kack..|..kabk..|..kabk..|..kbck..|..kbck..|...kk...',
  '..kkkk..|.kabbck.|.kabbck.|.kabbck.|.kbbcck.|.kbbcck.|.kbccck.|..kkkk..',
];
const COIN_COLORS: Readonly<Record<string, number>> = { k: P.ink, a: P.paleYellow, b: P.yellow, c: P.amber, d: P.sandDark };
export const COIN_FRAMES = COINS.length;

/** Spin frame 0..COIN_FRAMES−1 of a gold coin (8×8). */
export function coinTexture(frame: number): Texture {
  return cached(`coin:${frame}`, () => stringImage(COINS[frame].split('|'), COIN_COLORS));
}

// ------------------------------------------------------------------------------------------ joystick
/** Joystick base: 1-px ring + dithered dark disc (no alpha, §19.1 rule 8). */
export function joystickBase(r: number): Texture {
  return cached(`joy:base:${r}`, () => {
    const d = 2 * r + 1;
    const img = createImage(d, d);
    for (let y = 0; y < d; y++) {
      for (let x = 0; x < d; x++) {
        const dx = x - r;
        const dy = y - r;
        const q = dx * dx + dy * dy;
        if (q > r * r) continue;
        if (q > (r - 1) * (r - 1)) setPx(img, x, y, P.mist);
        else if (q > (r - 2) * (r - 2)) setPx(img, x, y, P.ink);
        else if (((x + y) & 1) === 0) setPx(img, x, y, P.ink);
      }
    }
    return img;
  });
}

export function joystickKnob(r: number): Texture {
  return cached(`joy:knob:${r}`, () => {
    const d = 2 * r + 1;
    const img = createImage(d, d);
    for (let y = 0; y < d; y++) {
      for (let x = 0; x < d; x++) {
        const dx = x - r;
        const dy = y - r;
        const q = dx * dx + dy * dy;
        if (q > r * r) continue;
        const c = q > (r - 1) * (r - 1) ? P.ink : dx + dy < -r / 2 ? P.white : dx + dy > r / 2 ? P.lavGrey : P.steel;
        setPx(img, x, y, c);
      }
    }
    return img;
  });
}

// ------------------------------------------------------------------------------------------ mini-icons
const minis = new Map<string, Texture | null>();

/**
 * MINI_W×MINI_H crop from the centre of a def's cameo art (§18.7 group grid / queue): a sub-texture of
 * the shared atlas page (no new pixels, no scaling). Null when the def has no cameo.
 */
export function miniCameo(def: string, ramp: RampDef): Texture | null {
  const k = `${def}|${ramp.id}`;
  const hit = minis.get(k);
  if (hit !== undefined) return hit;
  const f = getArt().frame(cameoKey(def), 'idle', 0, 0, ramp);
  let t: Texture | null = null;
  if (f) {
    const fr = f.texture.frame;
    // Cameo art area is (2, 2)–(54, 29) (art/ui.ts cameoImage); centre the crop on it.
    const x = fr.x + Math.floor((f.w - MINI_W) / 2);
    const y = fr.y + Math.max(0, Math.floor((29 + 2 - MINI_H) / 2));
    t = new Texture({ source: f.texture.source, frame: new Rectangle(x, y, MINI_W, MINI_H) });
  }
  minis.set(k, t);
  return t;
}

// ------------------------------------------------------------------------------------------ status chips
/** Status effect (STATUS_BITS order, §11.7) → shared icon, or a letter chip with a palette colour. */
export const STATUS_CHIPS: Record<string, { icon?: string; letter: string; color: number }> = {
  slow: { letter: 'S', color: P.sky },
  stun: { letter: '!', color: P.yellow },
  chill: { icon: 'freeze', letter: 'C', color: P.skyLight },
  frozen: { icon: 'freeze', letter: 'F', color: P.foam },
  burning: { icon: 'fire', letter: 'B', color: P.orange },
  emp: { icon: 'power', letter: 'E', color: P.yellow },
  revealed: { icon: 'scan', letter: 'R', color: P.white },
  clouded: { letter: 'C', color: P.lavGrey },
  haunted: { letter: 'H', color: P.violet },
  hacked: { letter: 'K', color: P.brightGreen },
  corroded: { letter: 'A', color: P.lime },
  entrenched: { icon: 'guard', letter: 'N', color: P.sky },
  tether_lost: { letter: 'T', color: P.amber },
  glitched: { letter: 'G', color: P.magenta },
  drained: { letter: 'D', color: P.amber },
  overcharged: { letter: 'O', color: P.foam },
};

/** Number of cached HUD textures (tests). */
export function hudTextureCount(): number {
  return cache.size;
}
