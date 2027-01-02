// HUD hit regions (pure, no Pixi): every opaque panel and button registers a rect in HUD pixels.
// `Hud.hitTest` is exactly "is there an active region under this point" (the input module ignores
// presses there, §17.0), and the HUD's own pointer router (pointer.ts) routes gestures to the topmost
// one: tap, double-tap, long-press (§17.3: 0.35 s) and drag.
//
// Regions are long-lived objects toggled with `active` (no per-frame allocation). Later-added regions
// win ties unless `z` says otherwise (popups use a higher z).
import type { InfoText } from '../game/state';

/** Region priorities: panels under their buttons, popups (lists, info card, full map) above everything. */
export const Z_PANEL = 0;
export const Z_BUTTON = 1;
export const Z_POPUP = 10;
export const Z_POPUP_BUTTON = 11;

export interface HudPointerEvent {
  /** HUD px (fractional). */
  hx: number;
  hy: number;
  button: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  /** A finger or a pencil: neither has another button, and a tooltip can only be read by holding it. */
  touch: boolean;
}

export interface TooltipSpec extends InfoText {
  /** Preferred anchor (HUD px); defaults to the pointer. */
  ax?: number;
  ay?: number;
}

export interface RegionHandlers {
  /** pointerdown inside the region. */
  press?(e: HudPointerEvent): void;
  /** Release without drag / long-press (button 0 or 2). */
  tap?(e: HudPointerEvent): void;
  /** Second tap within the double-tap window (replaces `tap`). */
  doubleTap?(e: HudPointerEvent): void;
  /** Held without moving for Settings.longPressMs. */
  longPress?(e: HudPointerEvent): void;
  /** Pointer moved past the drag threshold (called on every move after that, HUD px). */
  drag?(e: HudPointerEvent, dx: number, dy: number): void;
  /** Gesture finished (any outcome). */
  release?(e: HudPointerEvent): void;
  /** What it says to a mouse resting on it and to a finger held there (§17.3 "long-press = info"), at that point. */
  tooltip?(at?: { x: number; y: number }): TooltipSpec | null;
  /**
   * Which part of the region is under (hx, hy), for regions made of several items with their own tooltips (the
   * cameo grid's cells): reaching another part ends a click's tooltip suppression, as reaching another region does.
   */
  part?(hx: number, hy: number): number;
}

export class Region implements RegionHandlers {
  x = 0;
  y = 0;
  w = 0;
  h = 0;
  active = false;
  /** Draw/priority order: higher wins. */
  z = 0;
  press?: RegionHandlers['press'];
  tap?: RegionHandlers['tap'];
  doubleTap?: RegionHandlers['doubleTap'];
  longPress?: RegionHandlers['longPress'];
  drag?: RegionHandlers['drag'];
  release?: RegionHandlers['release'];
  tooltip?: RegionHandlers['tooltip'];
  part?: RegionHandlers['part'];

  constructor(
    readonly name: string,
    h: RegionHandlers = {},
  ) {
    // Copy handler keys only (callers pass option bags with extra fields).
    this.press = h.press;
    this.tap = h.tap;
    this.doubleTap = h.doubleTap;
    this.longPress = h.longPress;
    this.drag = h.drag;
    this.release = h.release;
    this.tooltip = h.tooltip;
    this.part = h.part;
  }

  set(x: number, y: number, w: number, h: number, active = true): this {
    this.x = x;
    this.y = y;
    this.w = w;
    this.h = h;
    this.active = active && w > 0 && h > 0;
    return this;
  }

  setRect(r: { x: number; y: number; w: number; h: number }, active = true): this {
    return this.set(r.x, r.y, r.w, r.h, active);
  }

  contains(hx: number, hy: number): boolean {
    return this.active && hx >= this.x && hy >= this.y && hx < this.x + this.w && hy < this.y + this.h;
  }

  /** True when the region only blocks the pointer (a plain panel). */
  get passive(): boolean {
    return !this.press && !this.tap && !this.doubleTap && !this.longPress && !this.drag && !this.tooltip;
  }
}

export class RegionSet {
  private readonly list: Region[] = [];

  add(r: Region): Region {
    this.list.push(r);
    return r;
  }

  remove(r: Region): void {
    const i = this.list.indexOf(r);
    if (i >= 0) this.list.splice(i, 1);
  }

  /** Topmost active region at a HUD point: highest z, then the latest added. */
  at(hx: number, hy: number): Region | null {
    let best: Region | null = null;
    for (let i = 0; i < this.list.length; i++) {
      const r = this.list[i];
      if (!r.contains(hx, hy)) continue;
      if (!best || r.z >= best.z) best = r;
    }
    return best;
  }

  any(hx: number, hy: number): boolean {
    for (let i = 0; i < this.list.length; i++) if (this.list[i].contains(hx, hy)) return true;
    return false;
  }

  deactivateAll(): void {
    for (const r of this.list) r.active = false;
  }

  /** Drop every region (layout rebuild). */
  clear(): void {
    this.list.length = 0;
  }

  get size(): number {
    return this.list.length;
  }
}

// ------------------------------------------------------------------------------------------ gestures
export interface GestureConfig {
  longPressMs: number;
  doubleTapMs: number;
  /** CSS px of travel before a press becomes a drag (Settings.dragThresholdPx). */
  dragThreshold: number;
}

/**
 * Press → tap / double-tap / long-press / drag classifier for one pointer (pure state machine; the
 * caller feeds times and positions, so tests don't need timers). Positions are client (CSS) px.
 */
export class Gesture {
  region: Region | null = null;
  pointerId = -1;
  private sx = 0;
  private sy = 0;
  private lastX = 0;
  private lastY = 0;
  private t0 = 0;
  dragging = false;
  longFired = false;
  private lastTapRegion: Region | null = null;
  private lastTapTime = -Infinity;
  private readonly delta = { dx: 0, dy: 0 };

  constructor(public cfg: GestureConfig) {}

  get active(): boolean {
    return this.region !== null;
  }

  down(region: Region, pointerId: number, x: number, y: number, now: number): void {
    this.region = region;
    this.pointerId = pointerId;
    this.sx = this.lastX = x;
    this.sy = this.lastY = y;
    this.t0 = now;
    this.dragging = false;
    this.longFired = false;
  }

  /** Returns the move delta (CSS px) once dragging, else null. The object is reused. */
  move(x: number, y: number): { dx: number; dy: number } | null {
    if (!this.region) return null;
    if (!this.dragging && Math.hypot(x - this.sx, y - this.sy) > this.cfg.dragThreshold && !this.longFired) this.dragging = true;
    if (!this.dragging) return null;
    const d = this.delta;
    d.dx = x - this.lastX;
    d.dy = y - this.lastY;
    this.lastX = x;
    this.lastY = y;
    return d;
  }

  /** Long-press due? (call from a timer or every frame). Fires at most once. */
  pollLong(now: number): boolean {
    if (!this.region || this.dragging || this.longFired) return false;
    if (now - this.t0 >= this.cfg.longPressMs) {
      this.longFired = true;
      return true;
    }
    return false;
  }

  /** Release: 'tap' | 'double' | 'none' (drag or long-press already handled it). */
  up(now: number): 'tap' | 'double' | 'none' {
    const r = this.region;
    this.region = null;
    this.pointerId = -1;
    if (!r || this.dragging || this.longFired) return 'none';
    if (this.lastTapRegion === r && now - this.lastTapTime <= this.cfg.doubleTapMs) {
      this.lastTapRegion = null;
      this.lastTapTime = -Infinity;
      return 'double';
    }
    this.lastTapRegion = r;
    this.lastTapTime = now;
    return 'tap';
  }

  cancel(): void {
    this.region = null;
    this.pointerId = -1;
  }
}
