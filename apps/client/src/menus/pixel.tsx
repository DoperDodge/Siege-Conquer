// Pixel-styled DOM primitives for out-of-match menus (§18.1: "DOM/React styled with the same pixel
// font and 9-slice panels"). Text is rendered from the shared bitmap fonts (art/font.ts) into tiny
// canvases scaled by an integer (image-rendering: pixelated), so menus never use vector text.
import { FONT_5x7, FONT_7x9, forEachTextPixel, measureText, wrapText, type PixelFont } from '@fallpoint/shared/art/font';
import { toRGBA, type IndexedImage } from '@fallpoint/shared/art/index';
import type { RampDef } from '@fallpoint/shared/data/palette';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { menuScale } from '../game/layout';
import { onSafeArea, safeArea } from '../game/safearea';

/** Palette hexes used by the menus (Resurrect 64 indices noted). */
export const C = {
  bg: '#2e222f', // 0
  panel: '#3e3546', // 1
  edge: '#625565', // 2
  /** Labels of disabled buttons, empty table cells. */
  off: '#7f708a', // 6
  /** Secondary text: labels, hints. */
  dim: '#9babb2', // 7
  text: '#c7dcd0', // 8
  white: '#ffffff', // 9
  accent: '#f9c22b', // 18
  orange: '#fb6b1d', // 16
  /** Errors. */
  bad: '#f68181', // 61
  green: '#1ebc73', // 31
  blue: '#4d9be6', // 47
} as const;

/** Integer menu scale (CSS px per art pixel). */
export const ScaleContext = createContext(2);
export const useScale = () => useContext(ScaleContext);

/** The part of the screen menus may use, in art pixels (CSS px ÷ menu scale), for layouts that change on small screens. */
export interface ArtView {
  w: number;
  h: number;
}
export const ViewContext = createContext<ArtView>({ w: 480, h: 300 });
export const useArtView = () => useContext(ViewContext);

/** Menu scale plus that view, kept up to date on resize and rotation. */
export function useMenuView(): { scale: number; view: ArtView } {
  const get = () => {
    const safe = safeArea();
    const w = (typeof window === 'undefined' ? 960 : window.innerWidth) - safe.l - safe.r;
    const h = (typeof window === 'undefined' ? 600 : window.innerHeight) - safe.t - safe.b;
    const scale = menuScale(w, h);
    return { scale, view: { w: Math.floor(w / scale), h: Math.floor(h / scale) } };
  };
  const [m, setM] = useState(get);
  useEffect(() => {
    const on = () => {
      const n = get();
      setM((o) => (o.scale === n.scale && o.view.w === n.view.w && o.view.h === n.view.h ? o : n));
    };
    window.addEventListener('resize', on);
    const off = onSafeArea(on);
    return () => {
      window.removeEventListener('resize', on);
      off();
    };
  }, []);
  return m;
}

/**
 * Art pixels a line of menu text may use before it wraps: the viewport less the page and panel padding around it
 * (4 + 5 + 1 art px a side on phones, plus slack for nested boxes). Desktop text never comes near it.
 */
export const PAGE_TEXT_MARGIN = 28;
/** Text width inside a .fp-form panel on wide screens (300 art px less 8 px padding a side). */
export const FORM_TEXT_W = 284;

export interface PixelTextProps {
  text: string;
  color?: string;
  /** Extra integer multiplier on top of the menu scale (titles). */
  mul?: number;
  font?: 'body' | 'header';
  shadow?: string;
  className?: string;
  style?: CSSProperties;
  /** Wrap at spaces past this many art px (before `mul`). Text always wraps before it would leave the screen. */
  maxW?: number;
  /** Never wrap (labels whose box clips them). */
  nowrap?: boolean;
}

/** Bitmap text: a canvas at native resolution, upscaled by an integer. Lines too long for the screen wrap. */
export function PixelText({ text, color = C.text, mul = 1, font = 'body', shadow, className, style, maxW, nowrap }: PixelTextProps) {
  const scale = useScale() * mul;
  const view = useArtView();
  const ref = useRef<HTMLCanvasElement>(null);
  const f: PixelFont = font === 'header' ? FONT_7x9 : FONT_5x7;
  const cap = Math.min(maxW ?? Infinity, Math.floor((view.w - PAGE_TEXT_MARGIN) / mul) - (shadow ? 1 : 0));
  const raw = text.toUpperCase();
  const upper = !nowrap && measureText(raw, f).w > cap ? wrapText(raw, Math.max(24, cap), f).join('\n') : raw;
  const m = measureText(upper, f);
  const w = Math.max(1, m.w + (shadow ? 1 : 0));
  const h = Math.max(1, m.h + f.descent + (shadow ? 1 : 0));
  useLayoutEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (shadow) {
      ctx.fillStyle = shadow;
      forEachTextPixel(upper, 1, 1, f, (x, y) => ctx.fillRect(x, y, 1, 1));
    }
    ctx.fillStyle = color;
    forEachTextPixel(upper, 0, 0, f, (x, y) => ctx.fillRect(x, y, 1, 1));
  }, [upper, color, shadow, f, w, h]);
  return <canvas ref={ref} role="img" aria-label={text} className={`fp-text ${className ?? ''}`} style={{ width: w * scale, height: h * scale, ...style }} />;
}

const buffers = new WeakMap<HTMLCanvasElement, ImageData>();

/** Copy an indexed image to a canvas of its size (kept between calls, so an animation allocates nothing). */
export function putImage(cv: HTMLCanvasElement, img: IndexedImage, ramp: RampDef | null = null): void {
  let data = buffers.get(cv);
  if (!data || data.width !== img.w || data.height !== img.h) {
    data = new ImageData(img.w, img.h);
    buffers.set(cv, data);
    cv.width = img.w;
    cv.height = img.h;
  }
  toRGBA(img, ramp, new Uint8Array(data.data.buffer));
  cv.getContext('2d')?.putImageData(data, 0, 0);
}

/** Indexed pixel art (cameos, icons, charts) at `mul` art pixels per image pixel. */
export function PixelImage({ img, ramp = null, mul = 1, label, className }: { img: IndexedImage; ramp?: RampDef | null; mul?: number; label?: string; className?: string }) {
  const s = useScale() * mul;
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (ref.current) putImage(ref.current, img, ramp);
  }, [img, ramp]);
  return <canvas ref={ref} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={`fp-img ${className ?? ''}`} style={{ width: img.w * s, height: img.h * s }} />;
}

export function Panel({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={`fp-panel ${className ?? ''}`} style={style}>
      {children}
    </div>
  );
}

export interface ButtonProps {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  /** Small note under/after the label (e.g. "M2"). */
  note?: string;
  primary?: boolean;
  danger?: boolean;
  wide?: boolean;
  autoFocus?: boolean;
}

export function Button({ label, onClick, disabled, note, primary, danger, wide, autoFocus }: ButtonProps) {
  const color = disabled ? C.off : primary ? C.bg : danger ? C.white : C.text;
  const ref = useRef<HTMLButtonElement>(null);
  // Not the autoFocus attribute: that scrolls a long page down to the button.
  useLayoutEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  return (
    <button ref={ref} type="button" className={`fp-btn${primary ? ' fp-primary' : ''}${danger ? ' fp-danger' : ''}${wide ? ' fp-wide' : ''}`} onClick={onClick} disabled={disabled} aria-label={note ? `${label} (${note})` : label}>
      <PixelText text={label} color={color} />
      {note ? <PixelText text={note} color={disabled ? C.off : primary ? C.edge : C.dim} className="fp-note" /> : null}
    </button>
  );
}

export interface OptionRowProps<T> {
  label: string;
  value: T;
  options: readonly T[];
  format?: (v: T) => string;
  onChange: (v: T) => void;
  hint?: string;
}

/** "LABEL   ◀ VALUE ▶" cycler (touch-friendly, keeps the pixel look instead of native <select>). */
export function OptionRow<T>({ label, value, options, format = String as (v: T) => string, onChange, hint }: OptionRowProps<T>) {
  const i = Math.max(0, options.indexOf(value));
  const step = (d: number) => onChange(options[(i + d + options.length) % options.length]);
  return (
    <div className="fp-row">
      <PixelText text={label} color={C.dim} className="fp-row-label" />
      <div className="fp-cycler">
        <button type="button" className="fp-arrow" onClick={() => step(-1)} aria-label={`${label}: previous`}>
          <PixelText text={'\u2190'} color={C.accent} />
        </button>
        <span className="fp-value">
          <PixelText text={format(options[i])} color={C.white} />
          {hint ? <PixelText text={hint} color={C.dim} className="fp-hint" /> : null}
        </span>
        <button type="button" className="fp-arrow" onClick={() => step(1)} aria-label={`${label}: next`}>
          <PixelText text={'\u2192'} color={C.accent} />
        </button>
      </div>
    </div>
  );
}

export function ToggleRow({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <OptionRow label={label} value={value} options={[false, true]} format={(v) => (v ? 'ON' : 'OFF')} onChange={onChange} />;
}

/** Palette swatch strip (faction palettes, team colours). */
export function Swatches({ colors }: { colors: readonly string[] }) {
  const s = useScale();
  return (
    <span className="fp-swatches">
      {colors.map((c, i) => (
        <span key={i} style={{ background: c, width: 4 * s, height: 4 * s }} />
      ))}
    </span>
  );
}

export interface TextInputProps {
  value: string;
  onChange: (v: string) => void;
  /** Enter key (forms submit on their own; this is for single inputs). */
  onEnter?: () => void;
  onBlur?: () => void;
  placeholder?: string;
  maxLength?: number;
  /** Width in art pixels. */
  width?: number;
  type?: 'text' | 'password';
  label: string;
  autoFocus?: boolean;
  /** Upper-case as you type (codes). */
  upper?: boolean;
  name?: string;
}

/** Native text entry (mobile keyboards need one) styled close to the pixel font: monospace capitals. */
export function TextInput({ value, onChange, onEnter, onBlur, placeholder, maxLength = 64, width = 120, type = 'text', label, autoFocus, upper, name }: TextInputProps) {
  const s = useScale();
  return (
    <input
      className="fp-input"
      type={type}
      name={name}
      value={value}
      placeholder={placeholder}
      maxLength={maxLength}
      aria-label={label}
      autoFocus={autoFocus}
      autoComplete="off"
      autoCapitalize={upper ? 'characters' : 'off'}
      spellCheck={false}
      style={{ width: width * s }}
      onChange={(e) => onChange(upper ? e.target.value.toUpperCase() : e.target.value)}
      onBlur={onBlur}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && onEnter) {
          e.preventDefault();
          onEnter();
        }
      }}
    />
  );
}

/** One colour square (slot colours). */
export function Swatch({ color, size = 7 }: { color: string; size?: number }) {
  const s = useScale();
  return <span className="fp-swatch" style={{ background: color, width: size * s, height: size * s }} />;
}

/** Split text into lines of at most `max` characters, at spaces where possible. */
export function wrapLines(text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      let w = word;
      while (w.length > max) {
        if (line) {
          out.push(line);
          line = '';
        }
        out.push(w.slice(0, max));
        w = w.slice(max);
      }
      if (!line) line = w;
      else if (line.length + 1 + w.length <= max) line += ` ${w}`;
      else {
        out.push(line);
        line = w;
      }
    }
    out.push(line);
  }
  return out;
}

/** Wrapped bitmap text, one PixelText per line. */
export function PixelLines({ text, max = 48, color = C.text }: { text: string; max?: number; color?: string }) {
  return (
    <span className="fp-lines">
      {wrapLines(text, max).map((l, i) => (
        <PixelText key={i} text={l || ' '} color={color} />
      ))}
    </span>
  );
}
