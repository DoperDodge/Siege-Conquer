// Pixel-styled DOM primitives for out-of-match menus (§18.1: "DOM/React styled with the same pixel
// font and 9-slice panels"). Text is rendered from the shared bitmap fonts (art/font.ts) into tiny
// canvases scaled by an integer (image-rendering: pixelated), so menus never use vector text.
import { FONT_5x7, FONT_7x9, forEachTextPixel, measureText, type PixelFont } from '@fallpoint/shared/art/font';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { menuScale } from '../game/layout';

/** Palette hexes used by the menus (Resurrect 64 indices noted). */
export const C = {
  bg: '#2e222f', // 0
  panel: '#3e3546', // 1
  edge: '#625565', // 2
  dim: '#7f708a', // 6
  text: '#c7dcd0', // 8
  white: '#ffffff', // 9
  accent: '#f9c22b', // 18
  orange: '#fb6b1d', // 16
  red: '#e83b3b', // 15
  green: '#1ebc73', // 31
  blue: '#4d9be6', // 47
} as const;

/** Integer menu scale (CSS px per art pixel). */
export const ScaleContext = createContext(2);
export const useScale = () => useContext(ScaleContext);

export function useMenuScale(): number {
  const get = () => (typeof window === 'undefined' ? 2 : menuScale(window.innerWidth, window.innerHeight));
  const [s, setS] = useState(get);
  useEffect(() => {
    const on = () => setS(get());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return s;
}

export interface PixelTextProps {
  text: string;
  color?: string;
  /** Extra integer multiplier on top of the menu scale (titles). */
  mul?: number;
  font?: 'body' | 'header';
  shadow?: string;
  className?: string;
  style?: CSSProperties;
}

/** Bitmap text: a canvas at native resolution, upscaled by an integer. */
export function PixelText({ text, color = C.text, mul = 1, font = 'body', shadow, className, style }: PixelTextProps) {
  const scale = useScale() * mul;
  const ref = useRef<HTMLCanvasElement>(null);
  const f: PixelFont = font === 'header' ? FONT_7x9 : FONT_5x7;
  const upper = text.toUpperCase();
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
  const color = disabled ? C.dim : primary ? C.bg : danger ? C.white : C.text;
  return (
    <button type="button" className={`fp-btn${primary ? ' fp-primary' : ''}${danger ? ' fp-danger' : ''}${wide ? ' fp-wide' : ''}`} onClick={onClick} disabled={disabled} aria-label={note ? `${label} (${note})` : label} autoFocus={autoFocus}>
      <PixelText text={label} color={color} />
      {note ? <PixelText text={note} color={C.dim} className="fp-note" /> : null}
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
