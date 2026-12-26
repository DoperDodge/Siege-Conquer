// 9-slice pixel panels and 1-px outlines (§19.1 rule 11, §18.1) in exact palette colours.
//
// A panel is a 9-slice in the classic pixel-UI sense: a 1-px ink outline with cut corners, a 1-px bevel
// ring (light top/left, dark bottom/right) and a flat fill. It is drawn as whole-pixel rects into a Pixi
// Graphics at HUD-pixel coordinates, so at the integer hudScale every edge lands on physical pixels
// (no texture stretching, no sampling seams). Dynamic bars use `Solid` (a tinted 1×1 white sprite).
import { P, paletteRGB } from '@fallpoint/shared/data/palette';
import { Graphics, Sprite, Texture } from 'pixi.js';

export interface PanelStyle {
  outline: number;
  light: number;
  dark: number;
  fill: number;
  /** Cut the outline's corner pixels (rounded pixel look). */
  cut?: boolean;
}

/** Palette-index styles shared by every HUD element. */
export const STYLE = {
  panel: { outline: P.ink, light: P.slate, dark: P.ink, fill: P.night, cut: true },
  inset: { outline: P.ink, light: P.ink, dark: P.slate, fill: P.ink, cut: false },
  /** An inset standing on its own over the map: a closed ring, or its edges are lost in the shroud. */
  frame: { outline: P.ink, light: P.slate, dark: P.slate, fill: P.ink, cut: true },
  button: { outline: P.ink, light: P.lavGrey, dark: P.ink, fill: P.slate, cut: true },
  /** Something to read that can be pressed too: raised like a button, dark like a panel. */
  readout: { outline: P.ink, light: P.lavGrey, dark: P.ink, fill: P.night, cut: true },
  hover: { outline: P.ink, light: P.steel, dark: P.ink, fill: P.lavGrey, cut: true },
  pressed: { outline: P.ink, light: P.ink, dark: P.slate, fill: P.night, cut: true },
  active: { outline: P.ink, light: P.sky, dark: P.navy, fill: P.indigo, cut: true },
  disabled: { outline: P.ink, light: P.slate, dark: P.ink, fill: P.night, cut: true },
  warn: { outline: P.ink, light: P.salmon, dark: P.bloodDark, fill: P.red, cut: true },
  tooltip: { outline: P.ink, light: P.lavGrey, dark: P.ink, fill: P.night, cut: false },
} as const satisfies Record<string, PanelStyle>;

export type StyleName = keyof typeof STYLE;

/** Palette indices for text and accents: at least 4.5:1 on a panel, except `info` (4.0) and what's switched `off`. */
export const INK = {
  text: P.mist,
  /** Secondary text: labels, hints. */
  dim: P.steel,
  /** Labels of disabled buttons and cameos. */
  off: P.lavGrey,
  white: P.white,
  accent: P.yellow,
  good: P.brightGreen,
  /** The same on a button, whose grey is lighter than a panel. */
  gain: P.lime,
  bad: P.salmon,
  warn: P.amber,
  info: P.sky,
  /** An Overcharge Surge, as it is marked on the map. */
  surge: P.lavender,
  shadow: P.ink,
} as const;

/** Draw a beveled pixel panel into `g` (HUD px, integers). */
export function drawPanel(g: Graphics, x: number, y: number, w: number, h: number, s: PanelStyle): void {
  if (w <= 0 || h <= 0) return;
  const o = paletteRGB(s.outline);
  if (w < 4 || h < 4) {
    g.rect(x, y, w, h).fill(o);
    return;
  }
  const c = s.cut ? 1 : 0;
  // Outline (corners cut when `cut`).
  g.rect(x + c, y, w - 2 * c, 1).fill(o);
  g.rect(x + c, y + h - 1, w - 2 * c, 1).fill(o);
  g.rect(x, y + 1, 1, h - 2).fill(o);
  g.rect(x + w - 1, y + 1, 1, h - 2).fill(o);
  // Bevel ring.
  g.rect(x + 1, y + 1, w - 3, 1).fill(paletteRGB(s.light));
  g.rect(x + 1, y + 2, 1, h - 4).fill(paletteRGB(s.light));
  g.rect(x + 1, y + h - 2, w - 2, 1).fill(paletteRGB(s.dark));
  g.rect(x + w - 2, y + 1, 1, h - 3).fill(paletteRGB(s.dark));
  // Fill.
  if (w > 4 && h > 4) g.rect(x + 2, y + 2, w - 4, h - 4).fill(paletteRGB(s.fill));
}

/** 1-px outline rectangle (selection highlights, camera box). */
export function drawOutline(g: Graphics, x: number, y: number, w: number, h: number, color: number): void {
  const c = paletteRGB(color);
  g.rect(x, y, w, 1).fill(c);
  g.rect(x, y + h - 1, w, 1).fill(c);
  g.rect(x, y + 1, 1, h - 2).fill(c);
  g.rect(x + w - 1, y + 1, 1, h - 2).fill(c);
}

/** Filled rect in a palette colour. */
export function drawRect(g: Graphics, x: number, y: number, w: number, h: number, color: number): void {
  if (w > 0 && h > 0) g.rect(x, y, w, h).fill(paletteRGB(color));
}

/** A solid palette-coloured rectangle as a sprite (cheap to move/resize every frame). */
export class Solid extends Sprite {
  private colorIndex = -1;

  constructor(color: number = P.ink) {
    super(Texture.WHITE);
    this.eventMode = 'none';
    this.setColor(color);
  }

  setColor(color: number): void {
    if (color === this.colorIndex) return;
    this.colorIndex = color;
    this.tint = paletteRGB(color);
  }

  /** Position and size in HUD px (integers). Zero size hides it. */
  place(x: number, y: number, w: number, h: number): void {
    this.position.set(x, y);
    this.width = Math.max(0, w);
    this.height = Math.max(0, h);
    this.visible = w > 0 && h > 0;
  }
}

/** Four Solids forming a 1-px outline (cheap to move per frame, e.g. the radar camera box). */
export class OutlineBox {
  readonly sides: [Solid, Solid, Solid, Solid];

  constructor(color: number) {
    this.sides = [new Solid(color), new Solid(color), new Solid(color), new Solid(color)];
  }

  place(x: number, y: number, w: number, h: number): void {
    const [t, b, l, r] = this.sides;
    t.place(x, y, w, 1);
    b.place(x, y + h - 1, w, 1);
    l.place(x, y + 1, 1, h - 2);
    r.place(x + w - 1, y + 1, 1, h - 2);
  }

  set visible(v: boolean) {
    for (const s of this.sides) s.visible = v;
  }

  setColor(color: number): void {
    for (const s of this.sides) s.setColor(color);
  }
}
