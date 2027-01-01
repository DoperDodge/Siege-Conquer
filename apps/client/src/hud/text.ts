// Bitmap pixel text for the in-match HUD (§19.1 rule 11: 5×7 body / 7×9 header fonts, no vector text).
// A PixelText is a Container of glyph sprites cut from the white font atlas (assets/art.ts) and tinted
// with an exact palette colour (white × tint = the palette colour, so pixels stay on-palette). Glyph
// sprites are pooled per instance and only re-laid-out when the string or colours change.
import { FONT_5x7, FONT_7x9 } from '@fallpoint/shared/art/font';
import { paletteRGB } from '@fallpoint/shared/data/palette';
import { Container, Sprite, type Texture } from 'pixi.js';
import { getArt, type FontTexture } from '../assets/art';

export type FontId = 'body' | 'header';

/** Font metrics we need without touching textures (cap height, line height, glyph spacing). */
export const FONT_METRICS: Record<FontId, { capH: number; lineH: number; spacing: number }> = {
  body: { capH: FONT_5x7.cellH, lineH: FONT_5x7.lineH, spacing: FONT_5x7.spacing },
  header: { capH: FONT_7x9.cellH, lineH: FONT_7x9.lineH, spacing: FONT_7x9.spacing },
};

function fontTex(f: FontId): FontTexture {
  return getArt().font(f);
}

/** Advance width of a single line in the given font (same glyph fallback as the sprites). */
export function textWidth(text: string, font: FontId = 'body'): number {
  const ft = fontTex(font);
  const sp = FONT_METRICS[font].spacing;
  let w = 0;
  let first = true;
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp === 10) break;
    w += (first ? 0 : sp) + ft.glyph(cp).frame.width;
    first = false;
  }
  return w;
}

/** Cut `text` to fit `maxW` px, ending in '.' when shortened. */
export function fitWidth(text: string, maxW: number, font: FontId = 'body'): string {
  if (textWidth(text, font) <= maxW) return text;
  let t = text;
  while (t.length > 1 && textWidth(`${t}.`, font) > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}.`;
}

/** Greedy word wrap to `maxW` px. A number keeps its unit: "6 s", "3 min". */
export function wrapWidth(text: string, maxW: number, font: FontId = 'body'): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    const words = para.split(' ');
    for (let i = 0; i < words.length; i++) {
      let word = words[i];
      if (/\d$/.test(word) && /^(s|min)\b/.test(words[i + 1] ?? '')) word += ` ${words[++i]}`;
      const cand = line ? `${line} ${word}` : word;
      if (line && textWidth(cand, font) > maxW) {
        out.push(line);
        line = word;
      } else line = cand;
    }
    out.push(line);
  }
  return out;
}

export interface TextSegment {
  text: string;
  /** Palette index. */
  color: number;
}

/** fitWidth for a line in several colours: the piece at the edge ends in '.', the ones beyond it are left out. */
export function fitSegments(segments: readonly TextSegment[], maxW: number, font: FontId = 'body'): TextSegment[] {
  const line = fitWidth(segments.map((s) => s.text).join(''), maxW, font);
  let at = 0;
  return segments.map((s) => ({ text: line.slice(at, (at += s.text.length)), color: s.color })).filter((s) => s.text);
}

/** The pieces of a line that fit, and the others for a second one. (A first one that is too long by itself is cut.) */
export function flowSegments(segments: readonly TextSegment[], maxW: number, font: FontId = 'body'): [TextSegment[], TextSegment[]] {
  let n = 1;
  while (n < segments.length && textWidth(segments.slice(0, n + 1).map((s) => s.text).join(''), font) <= maxW) n++;
  return [fitSegments(segments.slice(0, n), maxW, font), segments.slice(n).map((s, i) => (i ? s : { ...s, text: s.text.trimStart() }))];
}

export type Align = 'left' | 'center' | 'right';

export interface PixelTextOptions {
  font?: FontId;
  /** Palette index of the ink. */
  color?: number;
  /** Palette index of a 1-px drop shadow (down-right), for text over the game view. */
  shadow?: number | null;
  align?: Align;
}

/**
 * One block of bitmap text. Position the container on whole HUD pixels; with align 'right' / 'center'
 * the glyphs are laid out to the left of / around x. Multi-line via '\n'.
 */
export class PixelText extends Container {
  readonly font: FontId;
  private color: number;
  private readonly shadowColor: number | null;
  private align: Align;
  private glyphs: Sprite[] = [];
  private shadows: Sprite[] = [];
  private used = 0;
  private key = '';
  /** Segments of the last setSegments (kept for re-layout on align changes). */
  private segs: readonly TextSegment[] | null = null;
  /** Width/height of the laid-out text in HUD px (excluding the shadow). */
  textW = 0;
  textH = 0;
  text = '';

  constructor(opts: PixelTextOptions = {}) {
    super();
    this.font = opts.font ?? 'body';
    this.color = opts.color ?? 8;
    this.shadowColor = opts.shadow ?? null;
    this.align = opts.align ?? 'left';
    this.eventMode = 'none';
    this.interactiveChildren = false;
  }

  /** Set plain text (no-op when unchanged). Returns true if it changed. */
  setText(text: string, color = this.color): boolean {
    if (text === this.text && color === this.color && this.key === '') return false;
    this.text = text;
    this.color = color;
    this.key = '';
    this.segs = null;
    this.layoutSegments(text, null);
    return true;
  }

  /** Multi-colour text; `key` identifies the content (skip relayout when equal). */
  setSegments(segments: readonly TextSegment[], key: string): boolean {
    if (key === this.key && key !== '') return false;
    this.key = key;
    let s = '';
    for (const seg of segments) s += seg.text;
    this.text = s;
    this.segs = segments.slice();
    this.layoutSegments(s, segments);
    return true;
  }

  setColor(color: number): void {
    if (color === this.color) return;
    this.color = color;
    if (this.key !== '') return; // segments keep their own colours
    const rgb = paletteRGB(color);
    for (let i = 0; i < this.used; i++) this.glyphs[i].tint = rgb;
  }

  setAlign(a: Align): void {
    if (a === this.align) return;
    this.align = a;
    this.layoutSegments(this.text, this.segs);
  }

  private glyph(i: number, tex: Texture, shadow: boolean): Sprite {
    const arr = shadow ? this.shadows : this.glyphs;
    let s = arr[i];
    if (!s) {
      s = new Sprite(tex);
      s.eventMode = 'none';
      arr[i] = s;
      // Shadows go below every ink glyph.
      if (shadow) this.addChildAt(s, 0);
      else this.addChild(s);
    } else s.texture = tex;
    s.visible = true;
    return s;
  }

  private layoutSegments(text: string, segments: readonly TextSegment[] | null): void {
    const ft = fontTex(this.font);
    const m = FONT_METRICS[this.font];
    const lines = text.split('\n');
    // Width per line for alignment.
    let maxW = 0;
    const widths: number[] = [];
    for (const l of lines) {
      const w = textWidth(l, this.font);
      widths.push(w);
      if (w > maxW) maxW = w;
    }
    let n = 0;
    let seg = 0;
    let segLeft = segments ? segments[0]?.text.length ?? 0 : Infinity;
    const baseRgb = paletteRGB(this.color);
    let rgb = segments && segments[0] ? paletteRGB(segments[0].color) : baseRgb;
    let y = 0;
    let li = 0;
    let x = this.alignX(widths[0]);
    let first = true;
    for (let i = 0; i < text.length; i++) {
      while (segments && segLeft === 0 && seg < segments.length - 1) {
        seg++;
        segLeft = segments[seg].text.length;
        rgb = paletteRGB(segments[seg].color);
      }
      segLeft--;
      const cp = text.charCodeAt(i);
      if (cp === 10) {
        li++;
        y += m.lineH;
        x = this.alignX(widths[li] ?? 0);
        first = true;
        continue;
      }
      const tex = ft.glyph(cp);
      if (!first) x += m.spacing;
      first = false;
      if (cp !== 32) {
        const g = this.glyph(n, tex, false);
        g.position.set(x, y);
        g.tint = rgb;
        if (this.shadowColor !== null) {
          const sh = this.glyph(n, tex, true);
          sh.position.set(x + 1, y + 1);
          sh.tint = paletteRGB(this.shadowColor);
        }
        n++;
      }
      x += tex.frame.width;
    }
    for (let i = n; i < this.used; i++) {
      this.glyphs[i].visible = false;
      if (this.shadows[i]) this.shadows[i].visible = false;
    }
    this.used = n;
    this.textW = maxW;
    this.textH = text.length ? (lines.length - 1) * m.lineH + m.capH : 0;
  }

  private alignX(w: number): number {
    return this.align === 'right' ? -w : this.align === 'center' ? -Math.floor(w / 2) : 0;
  }
}
