// Small parts of the post-match screen (§3.3): boxes, tabs, buttons with short labels, and the sliders over the match's
// time (the graph is one, the timelapse's bar the other).
import { useRef, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { C, PixelText, useScale } from '../pixel';
import { NUDGE, type MatchClock } from './clock';

/** A panel of a given size in art px (its edge included). `scroll`: what doesn't fit scrolls inside. */
export function Box({ w, h, pad, label, scroll, className, children }: { w?: number; h?: number; pad: number; label?: string; scroll?: boolean; className?: string; children: ReactNode }) {
  const s = useScale();
  const style: CSSProperties = { width: w === undefined ? undefined : w * s, height: h === undefined ? undefined : h * s, padding: (pad - 1) * s };
  return (
    <section className={`fp-rbox${scroll ? ' fp-rscroll' : ''} ${className ?? ''}`} style={style} aria-label={label}>
      {children}
    </section>
  );
}

/** One of a few views. `fill`: as wide as their box; `two`: that, in two columns. */
export function Tabs<T extends string>({ items, value, onChange, label, fill, two }: { items: readonly { id: T; text: string; title?: string }[]; value: T; onChange: (v: T) => void; label: string; fill?: boolean; two?: boolean }) {
  return (
    <div className={`fp-rtabs${two ? ' fp-rtwo' : fill ? ' fp-rfill' : ''}`} role="group" aria-label={label}>
      {items.map((it) => {
        const on = it.id === value;
        return (
          <button key={it.id} type="button" aria-pressed={on} aria-label={it.title ?? it.text} className={`fp-tab${on ? ' fp-tab-on' : ''}`} onClick={() => onChange(it.id)}>
            <PixelText text={it.text} color={on ? C.bg : C.text} nowrap />
          </button>
        );
      })}
    </div>
  );
}

/** A button whose label takes one line, or a line per word where space is short (`stack`). */
export function BarButton({ label, onClick, primary, stack }: { label: string; onClick: () => void; primary?: boolean; stack?: boolean }) {
  return (
    <button type="button" className={`fp-btn fp-rbtn${primary ? ' fp-primary' : ''}`} onClick={onClick} aria-label={label}>
      {(stack ? label.split(' ') : [label]).map((l) => (
        <PixelText key={l} text={l} color={primary ? C.bg : C.text} nowrap />
      ))}
    </button>
  );
}

/** Follow something about the clock; the component renders again only when it changes. */
export function useClock<T extends number | boolean>(clock: MatchClock, get: (c: MatchClock) => T): T {
  return useSyncExternalStore(clock.on, () => get(clock));
}

export interface TimeSliderOptions {
  /** The moment at a column of the element (art px). */
  toSec: (x: number) => number;
  label: string;
  /** What the slider says about the moment on screen. */
  text: string;
  /** The mouse shows a moment just by resting there. */
  hover?: boolean;
  /** Pressed at (art px). */
  onPress?: (x: number, y: number) => void;
}

/** Props that make an element a slider over the match: press or drag, arrow keys (Shift = a minute), Home, End, Space. */
export function useTimeSlider(clock: MatchClock, o: TimeSliderOptions) {
  const s = useScale();
  /** While pressed: what was shown before, to go back to when the press turns out to be a scroll. */
  const held = useRef<{ t: number; playing: boolean } | null>(null);
  const at = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s };
  };
  return {
    role: 'slider',
    tabIndex: 0,
    'aria-label': o.label,
    'aria-valuemin': Math.floor(clock.first),
    'aria-valuemax': Math.floor(clock.to),
    'aria-valuenow': Math.floor(Math.max(clock.first, clock.now)),
    'aria-valuetext': o.text,
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      held.current = { t: clock.now, playing: clock.playing };
      e.currentTarget.setPointerCapture(e.pointerId);
      const p = at(e);
      o.onPress?.(p.x, p.y);
      clock.seek(o.toSec(p.x));
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (held.current !== null) clock.seek(o.toSec(at(e).x));
      else if (o.hover && e.pointerType === 'mouse') clock.point(o.toSec(at(e).x));
    },
    onPointerUp: () => {
      held.current = null;
    },
    onPointerCancel: () => {
      const was = held.current;
      held.current = null;
      if (!was) return;
      clock.seek(was.t);
      if (was.playing) clock.play();
    },
    onPointerLeave: () => clock.point(null),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      const d = e.shiftKey ? NUDGE.far : NUDGE.step;
      switch (e.key) {
        case 'ArrowLeft':
        case 'ArrowDown':
          clock.nudge(-d);
          break;
        case 'ArrowRight':
        case 'ArrowUp':
          clock.nudge(d);
          break;
        case 'Home':
          clock.seek(clock.first);
          break;
        case 'End':
        case 'Escape':
          clock.seek(clock.to);
          break;
        case ' ':
        case 'Enter':
          clock.toggle();
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
