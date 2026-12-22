// The end of the match over the game view (§3.3, game/finale.ts). HudImpl builds it in place of the normal HUD once
// ClientState.finale is set, like a layout kind of its own.
//
//  - cut: letterbox bars slide in round the last explosion, the title drops in (VICTORY in gold, or who won in their
//    colour), a line under it types itself out, and the lower bar says how to go on (the press itself is a DOM button);
//  - results: the post-match screen (menus/PostMatch.tsx) covers the view, so the bars and the text go;
//  - look: nothing but the map;
//  - all of them: "confetti of pixel gold coins" for the winners. Coins burst from the bottom corners, then rain for a
//    while, on behind the results.
import { FONT_7x9, createImage, dither, forEachTextPixel, measureLine, outline, setPx, type IndexedImage } from '@fallpoint/shared/art/index';
import { P, paletteRGB } from '@fallpoint/shared/data/palette';
import { Container, Graphics, Sprite, type Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { FINALE, finaleTitle, type FinaleState } from '../game/finale';
import { tileHash } from '../render/tiles';
import type { HudCtx } from './context';
import type { FinaleLayout } from './layout';
import { INK } from './panel';
import { FONT_METRICS, PixelText, textWidth } from './text';
import { COIN_FRAMES, coinTexture, ditherTexture } from './textures';

// ------------------------------------------------------------------------------------------ the title
/** Biggest whole scale of the title's 7×9 letters. */
export const TITLE_MAX_SCALE = 3;
/** The title drops in over this long, a little past its place and back (ms). */
export const TITLE_DROP_MS = 340;
/** The line under it starts this long after the title and types a letter every TYPE_MS. */
const SUB_AFTER_MS = 420;
const TYPE_MS = 28;
/** Letterbox slide-in. */
const BARS_IN_MS = 300;
/** The hint shows once the title has been read. */
const HINT_AT_MS = 2600;

/** Colours of the title's letters: its lit top edge, then light, middle and dark from top to bottom, and its side. */
export interface TitleShades {
  edge: number;
  light: number;
  mid: number;
  dark: number;
  side: number;
}

export const GOLD_SHADES: TitleShades = { edge: P.white, light: P.paleYellow, mid: P.yellow, dark: P.amber, side: P.rust };

/** A player's colour as title shades (dark → light team ramp). */
export function rampShades(ramp: readonly number[]): TitleShades {
  return { edge: P.white, light: ramp[3], mid: ramp[2], dark: ramp[1], side: ramp[0] };
}

/** The biggest scale (1..TITLE_MAX_SCALE) at which the title is at most `maxW` px wide. */
export function titleScale(text: string, maxW: number): number {
  const w = measureLine(text, FONT_7x9);
  return Math.max(1, Math.min(TITLE_MAX_SCALE, Math.floor((maxW - 2) / Math.max(1, w))));
}

/** The title as pixel art: header letters `k` times as big, shaded top to bottom, with a side k px deep and an ink outline. */
export function titleImage(text: string, k: number, c: TitleShades): IndexedImage {
  const w = measureLine(text, FONT_7x9) * k;
  const h = FONT_7x9.cellH * k;
  const on = new Uint8Array(w * h);
  forEachTextPixel(text, 0, 0, FONT_7x9, (x, y) => {
    for (let b = 0; b < k; b++) on.fill(1, (y * k + b) * w + x * k, (y * k + b) * w + (x + 1) * k);
  });
  const img = createImage(w + 2, h + k + 2);
  // The side first, then the face over it.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (on[y * w + x]) for (let d = 1; d <= k; d++) setPx(img, x + 1, y + 1 + d, c.side);
  for (let y = 0; y < h; y++) {
    // 0 at the top → 2 at the bottom: light, middle, dark, dithered into each other.
    const t = (y / (h - 1)) * 2;
    for (let x = 0; x < w; x++) {
      if (!on[y * w + x]) continue;
      const up = dither(x, y, Math.round((t < 1 ? t : t - 1) * 16));
      const shade = t < 1 ? (up ? c.mid : c.light) : up ? c.dark : c.mid;
      const lit = k > 1 && (y === 0 || !on[(y - 1) * w + x]);
      setPx(img, x + 1, y + 1, lit ? c.edge : k > 1 ? shade : t < 0.7 ? c.light : t < 1.4 ? c.mid : c.dark);
    }
  }
  return outline(img, P.ink, true);
}

/** The title's top edge `ageMs` after it started to drop: from above the screen to `y` (whole px). */
export function titleY(ageMs: number, y: number, h: number): number {
  if (ageMs <= 0) return -h;
  const t = Math.min(1, ageMs / TITLE_DROP_MS) - 1;
  const s = 1.4;
  return Math.round(-h + (y + h) * (t * t * ((s + 1) * t + s) + 1));
}

// ------------------------------------------------------------------------------------------ coins
/** The coins burst from the corners this long after the end, then rain until COINS_STOP_MS (ms). */
export const COINS_AT_MS = 500;
export const COINS_RAIN_MS = 1500;
export const COINS_STOP_MS = 13_000;
const COIN = 8;
const SPIN_MS = 90;

/** How many coins a canvas gets: about one per 60×60 px. */
export function coinCount(W: number, H: number): number {
  return Math.max(20, Math.min(72, Math.round((W * H) / 3600)));
}

const rnd = (i: number, salt: number, loop = 0) => (tileHash(i, loop, salt) % 1024) / 1024;

/**
 * Where coin `i` is `t` ms into the finale: its top-left corner in HUD px and its spin frame, or null when it isn't on
 * the screen. Odd coins fly up from a bottom corner first; every coin then rains down again and again until the stop.
 */
export function coinAt(i: number, t: number, W: number, H: number, out: { x: number; y: number; frame: number }): typeof out | null {
  out.frame = Math.floor(t / SPIN_MS + rnd(i, 1) * COIN_FRAMES) % COIN_FRAMES;
  if (i & 1) {
    // Gravity follows the height, so a burst takes as long on a phone as on a monitor.
    const s = (t - COINS_AT_MS - rnd(i, 2) * 500) / 1000;
    const g = H * 1.1;
    const vy = Math.sqrt(2 * g * H * (0.55 + 0.45 * rnd(i, 3)));
    if (s >= 0 && s < (2 * vy) / g + 0.1) {
      const reach = (W * (0.05 + 0.8 * rnd(i, 4)) * s * g) / (2 * vy);
      out.x = Math.round(i & 2 ? reach : W - COIN - reach);
      out.y = Math.round(H - vy * s + (g * s * s) / 2);
      return out;
    }
  }
  const fall = 2200 + 1800 * rnd(i, 5);
  const from = COINS_RAIN_MS + rnd(i, 6) * fall + (i & 1 ? 2500 : 0);
  const s = t - from;
  if (s < 0) return null;
  const loop = Math.floor(s / fall);
  if (from + loop * fall > COINS_STOP_MS) return null;
  const u = s / fall - loop;
  out.x = Math.round(rnd(i, 7, loop) * (W - COIN) + Math.sin(t / 260 + i) * 3);
  out.y = Math.round(u * (H + 2 * COIN)) - COIN;
  return out;
}

// ------------------------------------------------------------------------------------------ the overlay
export class FinaleHud {
  readonly view = new Container();
  private readonly bars = new Graphics();
  private readonly edgeTop = new Sprite();
  private readonly edgeBottom = new Sprite();
  private readonly coins = new Container();
  private readonly coinSprites: Sprite[] = [];
  private readonly title = new Sprite();
  /** The title's texture: this overlay's own (the coins and the dither are shared). */
  private titleTex: Texture | null = null;
  private readonly sub = new PixelText({ font: 'header', color: P.white, shadow: P.ink });
  private readonly subSmall = new PixelText({ color: P.white, shadow: P.ink });
  private readonly hint = new PixelText({ color: INK.dim, align: 'center' });
  private l: FinaleLayout | null = null;
  private barKey = -1;
  /** The finale the title was drawn for, and its place. */
  private shown: FinaleState | null = null;
  private titleAt = 0;
  private subText = '';
  private readonly pos = { x: 0, y: 0, frame: 0 };

  constructor(private readonly ctx: HudCtx) {
    for (const c of [this.view, this.edgeTop, this.edgeBottom, this.coins, this.title]) c.eventMode = 'none';
    this.view.addChild(this.bars, this.edgeTop, this.edgeBottom, this.coins, this.title, this.sub, this.subSmall, this.hint);
    ctx.layers.base.addChild(this.view);
  }

  layout(l: FinaleLayout): void {
    this.l = l;
    this.barKey = -1;
    this.shown = null;
    this.hint.setText(l.touch ? 'TAP TO CONTINUE' : 'PRESS ANY KEY');
    this.hint.position.set(l.canvas.W >> 1, l.canvas.H - l.barH + ((l.barH - FONT_METRICS.body.capH) >> 1));
  }

  update(now: number): void {
    const f = this.ctx.st.finale;
    const l = this.l;
    if (!f || !l) return;
    const age = now - f.t0;
    const cut = f.stage === 'cut';
    this.setBars(cut ? Math.round(l.barH * easeOut(age / BARS_IN_MS)) : 0);
    this.title.visible = this.sub.visible = this.subSmall.visible = cut;
    this.hint.visible = cut && age >= HINT_AT_MS;
    if (cut) this.updateTitle(f, l, age);
    this.updateCoins(f, l, age);
  }

  private updateTitle(f: FinaleState, l: FinaleLayout, age: number): void {
    const { W } = l.canvas;
    if (this.shown !== f) {
      this.shown = f;
      const c = this.ctx.client;
      const text = finaleTitle(f, c.info!, c.view!.you.placement);
      const k = titleScale(text.title, W - 12);
      const img = titleImage(text.title, k, f.won ? GOLD_SHADES : rampShades(this.ctx.rampOf(f.winner).indices));
      const old = this.titleTex;
      this.title.texture = this.titleTex = indexedTexture(img);
      old?.destroy(true);
      this.title.x = Math.floor((W - img.w) / 2);
      this.titleAt = Math.max(l.barH + 3, l.titleY - (img.h >> 1));
      this.subText = text.sub;
      const big = textWidth(text.sub, 'header') <= W - 12;
      const line = big ? this.sub : this.subSmall;
      (big ? this.subSmall : this.sub).setText('');
      line.setText('');
      line.position.set(Math.floor((W - textWidth(text.sub, big ? 'header' : 'body')) / 2), this.titleAt + img.h + 5);
    }
    this.title.y = titleY(age - FINALE.titleAt, this.titleAt, this.titleTex!.height);
    const n = Math.max(0, Math.floor((age - FINALE.titleAt - SUB_AFTER_MS) / TYPE_MS));
    const line = textWidth(this.subText, 'header') <= W - 12 ? this.sub : this.subSmall;
    line.setText(this.subText.slice(0, n));
  }

  private updateCoins(f: FinaleState, l: FinaleLayout, age: number): void {
    const { W, H } = l.canvas;
    const n = f.won ? coinCount(W, H) : 0;
    while (this.coinSprites.length < n) {
      const s = new Sprite();
      s.eventMode = 'none';
      this.coinSprites.push(s);
      this.coins.addChild(s);
    }
    for (let i = 0; i < this.coinSprites.length; i++) {
      const s = this.coinSprites[i];
      const p = i < n ? coinAt(i, age, W, H, this.pos) : null;
      s.visible = p !== null;
      if (!p) continue;
      s.texture = coinTexture(p.frame);
      s.position.set(p.x, p.y);
    }
  }

  /** Letterbox bars of height h (0 hides them), with a dithered row on their inner edge. */
  private setBars(h: number): void {
    if (h === this.barKey) return;
    this.barKey = h;
    const g = this.bars;
    const on = h > 0;
    g.clear();
    this.edgeTop.visible = this.edgeBottom.visible = on;
    if (!on) return;
    const { W, H } = this.l!.canvas;
    const ink = paletteRGB(INK.shadow);
    g.rect(0, 0, W, h).fill(ink);
    g.rect(0, H - h, W, h).fill(ink);
    this.edgeTop.texture = this.edgeBottom.texture = ditherTexture(W, 1, INK.shadow);
    this.edgeTop.position.set(0, h);
    this.edgeBottom.position.set(0, H - h - 1);
  }

  destroy(): void {
    this.view.destroy({ children: true });
    this.titleTex?.destroy(true);
    this.titleTex = null;
  }
}

function easeOut(t: number): number {
  const u = 1 - Math.max(0, Math.min(1, t));
  return 1 - u * u;
}
