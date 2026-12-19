// Pure gesture recognizers (§17.3 tablet, §17.4 phone, §17.1 double-click / wheel) with an injected
// clock: no DOM, no timers. Adapters feed pointer samples in physical px plus a timestamp (ms) and
// call tick(now) once per frame so long-presses fire while the finger is still down; tests drive the
// same code with synthetic pointer sequences and a fake clock.
//
// Thresholds come from Settings (§17.5): drag threshold (CSS px × devicePixelRatio, so a drag needs
// the same finger travel on every screen), long-press 350 ms, double-tap window.
import { ZOOM_MAX, ZOOM_TACTICAL } from '../game/layout';

export interface GestureConfig {
  /** Travel in physical px before a press becomes a drag (Settings.dragThresholdPx × dpr). */
  dragPx: number;
  /** Hold time before a press becomes a long-press (Settings.longPressMs). */
  longPressMs: number;
  /** Max gap between the first tap's release and the second press (Settings.doubleTapMs). */
  doubleTapMs: number;
  /** Max distance in physical px between the two taps of a double tap. */
  doubleTapPx: number;
  /** Max delay between the first and the second finger of a two-finger tap. */
  twoFingerGapMs: number;
}

/** Physical-px gesture thresholds from the player's settings. */
export function gestureConfig(s: { dragThresholdPx: number; longPressMs: number; doubleTapMs: number }, dpr: number, out?: GestureConfig): GestureConfig {
  const o = out ?? ({} as GestureConfig);
  o.dragPx = Math.max(1, s.dragThresholdPx) * dpr;
  o.longPressMs = Math.max(50, s.longPressMs);
  o.doubleTapMs = Math.max(50, s.doubleTapMs);
  o.doubleTapPx = Math.max(1, s.dragThresholdPx) * 4 * dpr;
  o.twoFingerGapMs = 150;
  return o;
}

/** True when (dx, dy) is longer than `px` (no sqrt). */
export function exceeds(dx: number, dy: number, px: number): boolean {
  return dx * dx + dy * dy > px * px;
}

// ------------------------------------------------------------------------------------------ taps
/** Counts consecutive taps/clicks: 1, then 2 for a quick second tap nearby (a double resets the chain). */
export class TapCounter {
  private lastUp = -Infinity;
  private lastX = 0;
  private lastY = 0;
  private armed = false;

  /** A completed tap at (x, y), pressed at `downT` and released at `upT`. Returns 1 or 2. */
  tap(x: number, y: number, downT: number, upT: number, cfg: Pick<GestureConfig, 'doubleTapMs' | 'doubleTapPx'>): 1 | 2 {
    const second = this.armed && downT - this.lastUp <= cfg.doubleTapMs && !exceeds(x - this.lastX, y - this.lastY, cfg.doubleTapPx);
    this.lastUp = upT;
    this.lastX = x;
    this.lastY = y;
    this.armed = !second;
    return second ? 2 : 1;
  }

  reset(): void {
    this.armed = false;
    this.lastUp = -Infinity;
  }
}

// ------------------------------------------------------------------------------------------ recognizer
/** Callbacks of a GestureRecognizer. Coordinates are physical px. */
export interface GestureHandler {
  /** First finger down (before the gesture is classified). */
  press(x: number, y: number): void;
  /** Released quickly without moving; count 2 = double tap. */
  tap(x: number, y: number, count: 1 | 2): void;
  /** Held still for longPressMs (finger still down). */
  longPress(x: number, y: number): void;
  /** Released after a long-press without dragging. */
  longPressEnd(x: number, y: number): void;
  /** One-finger drag started at (x0, y0); `long` = it began after a long-press. */
  dragStart(x0: number, y0: number, x: number, y: number, long: boolean): void;
  dragMove(x: number, y: number, dx: number, dy: number): void;
  dragEnd(x: number, y: number): void;
  /** The one-finger gesture was aborted (second finger, pointercancel): undo its side effects. */
  abort(): void;
  pinchStart(cx: number, cy: number): void;
  /** `ratio` = finger distance / distance at pinch start; (dcx, dcy) = centroid movement since the last call. */
  pinchMove(ratio: number, cx: number, cy: number, dcx: number, dcy: number): void;
  pinchEnd(): void;
  /** Two fingers landed together and lifted quickly without moving. */
  twoFingerTap(cx: number, cy: number): void;
}

interface Track {
  id: number;
  x0: number;
  y0: number;
  x: number;
  y: number;
  down: boolean;
}

const enum Phase {
  Idle,
  /** One finger: tap / long-press / drag. */
  One,
  /** Two fingers: two-finger tap candidate or pinch; stays here until every finger lifted. */
  Two,
  /** Gesture over or aborted: ignore everything until every finger lifted. */
  Settle,
}

const MAX_TRACKS = 5;

/**
 * Multi-pointer gesture state machine. One instance per input kind (all touch fingers share one;
 * the Pencil has its own) so a finger can pan while the Pencil box-selects (§17.3).
 */
export class GestureRecognizer {
  private phase = Phase.Idle;
  private readonly tracks: Track[] = [];
  private n = 0;
  private t0 = 0;
  private dragging = false;
  private long = false;
  private lastX = 0;
  private lastY = 0;
  // two-finger state
  private tapCandidate = false;
  private pinching = false;
  private d0 = 1;
  private cx0 = 0;
  private cy0 = 0;
  private lcx = 0;
  private lcy = 0;
  readonly taps = new TapCounter();

  constructor(
    public cfg: GestureConfig,
    private readonly h: GestureHandler,
  ) {
    for (let i = 0; i < MAX_TRACKS; i++) this.tracks.push({ id: -1, x0: 0, y0: 0, x: 0, y: 0, down: false });
  }

  /** Fingers currently down. */
  get pointers(): number {
    return this.n;
  }

  /** A one-finger drag is in progress. */
  get isDragging(): boolean {
    return this.phase === Phase.One && this.dragging;
  }

  owns(id: number): boolean {
    return this.find(id) !== null;
  }

  down(id: number, x: number, y: number, t: number): void {
    if (this.find(id)) return;
    const tr = this.alloc(id);
    if (!tr) return; // more fingers than we track: ignore the extra ones
    tr.x0 = tr.x = x;
    tr.y0 = tr.y = y;
    this.n++;
    if (this.phase === Phase.Idle) {
      this.phase = Phase.One;
      this.t0 = t;
      this.dragging = false;
      this.long = false;
      this.lastX = x;
      this.lastY = y;
      this.h.press(x, y);
      return;
    }
    if (this.phase === Phase.One) {
      // Second finger: the one-finger gesture becomes a two-finger tap candidate or a pinch.
      const quick = !this.dragging && !this.long && t - this.t0 <= this.cfg.twoFingerGapMs;
      this.h.abort();
      this.phase = Phase.Two;
      this.tapCandidate = quick;
      this.pinching = false;
      const a = this.firstDown(tr)!;
      const b = tr;
      this.d0 = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      this.cx0 = this.lcx = (a.x + b.x) / 2;
      this.cy0 = this.lcy = (a.y + b.y) / 2;
      return;
    }
    if (this.phase === Phase.Two) {
      // Third finger: not a gesture we know.
      if (this.pinching) this.h.pinchEnd();
      this.pinching = false;
      this.tapCandidate = false;
      this.phase = Phase.Settle;
    }
  }

  move(id: number, x: number, y: number, _t: number): void {
    const tr = this.find(id);
    if (!tr) return;
    tr.x = x;
    tr.y = y;
    if (this.phase === Phase.One) {
      if (!this.dragging && exceeds(x - tr.x0, y - tr.y0, this.cfg.dragPx)) {
        this.dragging = true;
        this.lastX = tr.x0;
        this.lastY = tr.y0;
        this.h.dragStart(tr.x0, tr.y0, x, y, this.long);
        if (this.phase !== Phase.One) return; // the handler detached the pointer (joystick)
      }
      if (this.dragging) {
        const dx = x - this.lastX;
        const dy = y - this.lastY;
        this.lastX = x;
        this.lastY = y;
        if (dx || dy) this.h.dragMove(x, y, dx, dy);
      }
      return;
    }
    if (this.phase !== Phase.Two) return;
    if (exceeds(x - tr.x0, y - tr.y0, this.cfg.dragPx)) this.tapCandidate = false;
    const a = this.firstDown(null);
    const b = a ? this.firstDown(a) : null;
    if (!a || !b) return; // one finger already lifted: wait for the other
    const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    if (!this.pinching) {
      if (!exceeds(d - this.d0, 0, this.cfg.dragPx) && !exceeds(cx - this.cx0, cy - this.cy0, this.cfg.dragPx)) return;
      this.pinching = true;
      this.tapCandidate = false;
      this.h.pinchStart(cx, cy);
    }
    const dcx = cx - this.lcx;
    const dcy = cy - this.lcy;
    this.lcx = cx;
    this.lcy = cy;
    this.h.pinchMove(d / this.d0, cx, cy, dcx, dcy);
  }

  up(id: number, x: number, y: number, t: number): void {
    const tr = this.find(id);
    if (!tr) return;
    tr.x = x;
    tr.y = y;
    this.release(tr);
    if (this.phase === Phase.One) {
      this.phase = Phase.Idle;
      if (this.dragging) this.h.dragEnd(x, y);
      else {
        // A missed tick (frame loop stalled) must not turn a long hold into a tap.
        if (!this.long && t - this.t0 >= this.cfg.longPressMs) {
          this.long = true;
          this.h.longPress(tr.x0, tr.y0);
        }
        if (this.long) this.h.longPressEnd(x, y);
        else this.h.tap(x, y, this.taps.tap(x, y, this.t0, t, this.cfg));
      }
      return;
    }
    if (this.phase === Phase.Two) {
      if (this.pinching) {
        this.pinching = false;
        this.h.pinchEnd();
      }
      if (this.n > 0) return; // wait for the last finger
      this.phase = Phase.Idle;
      if (this.tapCandidate && t - this.t0 <= this.cfg.longPressMs) {
        this.taps.reset();
        this.h.twoFingerTap(this.cx0, this.cy0);
      }
      this.tapCandidate = false;
      return;
    }
    if (this.n === 0) this.phase = Phase.Idle;
  }

  /** pointercancel: abort whatever this pointer was part of. */
  cancel(id: number, _t: number): void {
    const tr = this.find(id);
    if (!tr) return;
    this.release(tr);
    if (this.phase === Phase.One) this.h.abort();
    else if (this.phase === Phase.Two && this.pinching) this.h.pinchEnd();
    this.pinching = false;
    this.tapCandidate = false;
    this.phase = this.n > 0 ? Phase.Settle : Phase.Idle;
  }

  /** Call every frame: fires the long-press while the finger is still down. */
  tick(t: number): void {
    if (this.phase !== Phase.One || this.dragging || this.long) return;
    if (t - this.t0 < this.cfg.longPressMs) return;
    this.long = true;
    const tr = this.firstDown(null);
    if (tr) this.h.longPress(tr.x, tr.y);
  }

  /**
   * Hand the finger of a one-finger gesture to someone else (the joystick, so the other thumb can
   * still tap, pan and pinch): it is forgotten without callbacks. Returns its pointer id, or −1.
   */
  detach(): number {
    if (this.phase !== Phase.One) return -1;
    const tr = this.firstDown(null);
    if (!tr) return -1;
    const id = tr.id;
    this.release(tr);
    this.phase = this.n > 0 ? Phase.Settle : Phase.Idle;
    return id;
  }

  /** Forget every pointer (blur, destroy). Aborts the current gesture. */
  reset(): void {
    if (this.phase === Phase.One) this.h.abort();
    else if (this.phase === Phase.Two && this.pinching) this.h.pinchEnd();
    for (const tr of this.tracks) {
      tr.down = false;
      tr.id = -1;
    }
    this.n = 0;
    this.phase = Phase.Idle;
    this.pinching = false;
    this.tapCandidate = false;
  }

  private find(id: number): Track | null {
    for (const tr of this.tracks) if (tr.down && tr.id === id) return tr;
    return null;
  }

  private firstDown(skip: Track | null): Track | null {
    for (const tr of this.tracks) if (tr.down && tr !== skip) return tr;
    return null;
  }

  private alloc(id: number): Track | null {
    for (const tr of this.tracks) {
      if (!tr.down) {
        tr.down = true;
        tr.id = id;
        return tr;
      }
    }
    return null;
  }

  private release(tr: Track): void {
    tr.down = false;
    tr.id = -1;
    this.n = Math.max(0, this.n - 1);
  }
}

// ------------------------------------------------------------------------------------------ pinch zoom
/** Continuous scale used to compare zoom levels; Tactical View (0) sits below scale 1 (§18.6). */
function levelScale(z: number): number {
  return z >= 1 ? z : 0.5;
}

/**
 * Pinch → integer zoom level (§17.3: snaps to integer scales; pinching out past the smallest goes
 * to Tactical View). `startZoom` = camera.zoom when the pinch began, `ratio` = finger distance /
 * starting distance, `current` = the zoom right now. Level boundaries are the geometric means of
 * neighbouring scales, crossed only `hysteresis` beyond them so the zoom doesn't flicker.
 */
export function pinchZoomLevel(startZoom: number, ratio: number, current: number, hysteresis = 1.08): number {
  const want = levelScale(startZoom) * ratio;
  let z = current;
  while (z < ZOOM_MAX) {
    const next = z === ZOOM_TACTICAL ? 1 : z + 1;
    if (want >= Math.sqrt(levelScale(z) * levelScale(next)) * hysteresis) z = next;
    else break;
  }
  while (z > ZOOM_TACTICAL) {
    const prev = z === 1 ? ZOOM_TACTICAL : z - 1;
    if (want <= Math.sqrt(levelScale(z) * levelScale(prev)) / hysteresis) z = prev;
    else break;
  }
  return z;
}

// ------------------------------------------------------------------------------------------ wheel
/** WheelEvent.deltaY in pixels (deltaMode 1 = lines, 2 = pages). */
export function wheelPixels(deltaY: number, deltaMode: number, pageH: number): number {
  return deltaMode === 1 ? deltaY * 40 : deltaMode === 2 ? deltaY * pageH : deltaY;
}

/**
 * Wheel → integer zoom steps (§17.1 "Zoom (integer pixel scales) | Mouse wheel"). A mouse notch
 * (~100 px) is one step; trackpad scrolls and pinches (ctrlKey wheel, small deltas) accumulate.
 * After a step, input is ignored for `cooldownMs` so trackpad momentum doesn't skip every level.
 */
export class WheelAccumulator {
  private acc = 0;
  private lastT = -Infinity;
  private stepT = -Infinity;
  constructor(
    private readonly stepPx = 100,
    private readonly pinchStepPx = 24,
    private readonly idleMs = 250,
    private readonly cooldownMs = 60,
  ) {}

  /** Push a wheel delta (px, + = away from the user = zoom out). Returns −1, 0 or +1 (+ = zoom in). */
  push(deltaPx: number, pinch: boolean, t: number): number {
    if (t - this.lastT > this.idleMs || Math.sign(deltaPx) !== Math.sign(this.acc)) this.acc = 0;
    this.lastT = t;
    if (t - this.stepT < this.cooldownMs) return 0;
    this.acc += deltaPx;
    if (Math.abs(this.acc) < (pinch ? this.pinchStepPx : this.stepPx)) return 0;
    const step = this.acc > 0 ? -1 : 1;
    this.acc = 0;
    this.stepT = t;
    return step;
  }

  reset(): void {
    this.acc = 0;
    this.lastT = this.stepT = -Infinity;
  }
}
