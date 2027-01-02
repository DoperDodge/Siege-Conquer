// The strips of the screen under a phone's notch, rounded corners and home indicator (D-CLIENT-37). index.html asks for
// the whole screen (viewport-fit=cover), so the world reaches its edges and everything one reads or presses has to keep
// off them by itself. styles.css works the strips out (--safe-*); this reads them for the HUD canvas and for the menus'
// layout, and tells when they change: turning a phone round swaps the notch's side without resizing the window.
import { NO_INSETS, type Insets } from './layout';

const subs = new Set<() => void>();
/** Two boxes as big as the strips: left × top, and right × bottom. */
let boxes: [HTMLElement, HTMLElement] | null = null;

function probe(): [HTMLElement, HTMLElement] | null {
  if (boxes || typeof document === 'undefined' || !document.body) return boxes;
  const el = document.createElement('div');
  el.className = 'fp-safe';
  el.setAttribute('aria-hidden', 'true');
  boxes = [document.createElement('i'), document.createElement('i')];
  el.append(...boxes);
  document.body.append(el);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      for (const fn of [...subs]) fn();
    });
    for (const b of boxes) ro.observe(b);
  }
  return boxes;
}

/** The strips to keep clear (CSS px). */
export function safeArea(): Insets {
  const p = probe();
  if (!p) return NO_INSETS;
  const [a, b] = p.map((e) => e.getBoundingClientRect());
  return { l: a.width, t: a.height, r: b.width, b: b.height };
}

/** Call `fn` whenever they may have changed; returns the unsubscribe function. */
export function onSafeArea(fn: () => void): () => void {
  probe();
  subs.add(fn);
  return () => subs.delete(fn);
}
