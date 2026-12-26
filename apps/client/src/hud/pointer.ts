// HUD pointer router: listens on the game canvas and routes presses that land on a HUD region to it as
// gestures (press · tap · double-tap · long-press · drag · release, §17.3), plus desktop hover for the
// button highlight and tooltips. The input module ignores pointerdowns where Hud.hitTest is true, so
// the HUD owns those pointers end to end (contracts.ts). Presses elsewhere are left alone, except that
// any press dismisses the long-press info card (§17.3 "long-press = info").
//
// Coordinates: PointerEvent client px → physical backing-store px (same formula as the input module) →
// HUD px through the current HudCanvas. One HUD gesture at a time; extra fingers on the HUD are ignored.
import type { ClientState } from '../game/state';
import { toHud, type HudCanvas } from './layout';
import { Gesture, type HudPointerEvent, type Region, type RegionSet } from './regions';
import type { UiPointerState } from './widgets';

/** Hover time before a tooltip appears (desktop). */
export const TOOLTIP_DELAY_MS = 450;

export class HudPointer {
  readonly gesture: Gesture;
  /** Last mouse/pen position in HUD px (NaN when outside the canvas or on touch). */
  hoverX = NaN;
  hoverY = NaN;
  /** Region under the mouse and since when (for tooltips). */
  hoverRegion: Region | null = null;
  hoverSince = 0;
  /** A press hides the tooltip until the pointer reaches another region (or another part of it: a cameo cell). */
  private tipSuppressed = false;
  private hoverPart = -1;
  private lastX = 0;
  private lastY = 0;
  private readonly ev: HudPointerEvent = { hx: 0, hy: 0, button: 0, shift: false, ctrl: false, alt: false, touch: false };
  private readonly pt = { x: 0, y: 0 };
  private readonly unsub: (() => void)[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly regions: RegionSet,
    private readonly ui: UiPointerState,
    private readonly st: ClientState,
    private readonly geom: () => HudCanvas,
    private readonly now: () => number,
    /** Any pointerdown on the canvas (HUD or not), before routing. */
    private readonly onAnyDown: () => void,
    /** A finger was held where only a tooltip waits for that (HUD px). */
    private readonly onRead: (r: Region, at: { x: number; y: number }) => void,
  ) {
    this.gesture = new Gesture({ longPressMs: st.settings.longPressMs, doubleTapMs: st.settings.doubleTapMs, dragThreshold: 6 });
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      canvas.addEventListener(type, fn as EventListener);
      this.unsub.push(() => canvas.removeEventListener(type, fn as EventListener));
    };
    on('pointerdown', (e) => this.down(e));
    on('pointermove', (e) => this.move(e));
    on('pointerup', (e) => this.up(e, false));
    on('pointercancel', (e) => this.up(e, true));
    on('pointerleave', (e) => {
      if (e.pointerType !== 'touch') this.setHover(NaN, NaN);
    });
    on('contextmenu', (e) => {
      const h = this.hud(e);
      if (this.regions.any(h.x, h.y)) e.preventDefault();
    });
  }

  destroy(): void {
    for (const u of this.unsub) u();
    this.unsub.length = 0;
  }

  /** Event → HUD px (reuses one scratch point). */
  private hud(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const sx = ((e.clientX - r.left) * this.st.screen.w) / Math.max(1, r.width);
    const sy = ((e.clientY - r.top) * this.st.screen.h) / Math.max(1, r.height);
    return toHud(this.geom(), sx, sy, this.pt);
  }

  private fill(e: PointerEvent, hx: number, hy: number): HudPointerEvent {
    const ev = this.ev;
    ev.hx = hx;
    ev.hy = hy;
    ev.button = e.button < 0 ? 0 : e.button;
    ev.shift = e.shiftKey;
    ev.ctrl = e.ctrlKey || e.metaKey;
    ev.alt = e.altKey;
    ev.touch = e.pointerType === 'touch' || e.pointerType === 'pen';
    return ev;
  }

  private down(e: PointerEvent): void {
    this.onAnyDown();
    const h = this.hud(e);
    if (e.pointerType !== 'touch') this.setHover(h.x, h.y);
    this.tipSuppressed = true;
    const g = this.gesture;
    if (g.active) return;
    const r = this.regions.at(h.x, h.y);
    if (!r) return;
    const s = this.st.settings;
    g.cfg.longPressMs = s.longPressMs;
    g.cfg.doubleTapMs = s.doubleTapMs;
    // The gesture is fed client (CSS) px, so the threshold stays in CSS px (Settings.dragThresholdPx).
    g.cfg.dragThreshold = s.dragThresholdPx;
    g.down(r, e.pointerId, e.clientX, e.clientY, this.now());
    this.lastX = h.x;
    this.lastY = h.y;
    this.ui.pressed = r;
    const ev = this.fill(e, h.x, h.y);
    r.press?.(ev);
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events / already released
    }
  }

  private move(e: PointerEvent): void {
    const h = this.hud(e);
    if (e.pointerType !== 'touch') this.setHover(h.x, h.y);
    const g = this.gesture;
    if (!g.active || e.pointerId !== g.pointerId) return;
    const prevX = this.lastX;
    const prevY = this.lastY;
    this.lastX = h.x;
    this.lastY = h.y;
    const d = g.move(e.clientX, e.clientY);
    if (!d || !g.region) return;
    // Leaving the pressed region cancels the press highlight (drag a cameo out onto the map, §17.3).
    if (!g.region.contains(h.x, h.y) && this.ui.pressed === g.region) this.ui.pressed = null;
    g.region.drag?.(this.fill(e, h.x, h.y), h.x - prevX, h.y - prevY);
  }

  private up(e: PointerEvent, cancelled: boolean): void {
    const g = this.gesture;
    if (!g.active || e.pointerId !== g.pointerId) return;
    const r = g.region!;
    const h = this.hud(e);
    const ev = this.fill(e, h.x, h.y);
    this.ui.pressed = null;
    if (cancelled) {
      g.cancel();
    } else {
      const res = g.up(this.now());
      if (res === 'tap') r.tap?.(ev);
      else if (res === 'double') (r.doubleTap ?? r.tap)?.(ev);
    }
    r.release?.(ev);
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // not captured
    }
  }

  private setHover(hx: number, hy: number): void {
    this.hoverX = hx;
    this.hoverY = hy;
    const r = Number.isNaN(hx) ? null : this.regions.at(hx, hy);
    const part = r?.part ? r.part(hx, hy) : -1;
    if (r !== this.hoverRegion) {
      this.hoverRegion = r;
      this.hoverSince = this.now();
      this.tipSuppressed = false;
    } else if (part !== this.hoverPart) this.tipSuppressed = false; // the delay already ran: the next cell's tip shows at once
    this.hoverPart = part;
    this.ui.hover = r;
  }

  /**
   * Per frame: long-press detection, for fingers and pencils (§17.3, §17.4); a mouse has its right button and modifier
   * keys, and its slow clicks are clicks. A finger can't rest on a button without pressing it: held on one without a
   * long press of its own it reads the tooltip.
   */
  poll(now: number): void {
    const g = this.gesture;
    const r = g.region;
    const ev = this.ev;
    if (!r || !ev.touch) return;
    const at = { x: this.lastX, y: this.lastY };
    if (!r.longPress && !r.tooltip?.(at)) return;
    if (!g.pollLong(now)) return;
    this.ui.pressed = null;
    ev.hx = at.x;
    ev.hy = at.y;
    if (r.longPress) r.longPress(ev);
    else this.onRead(r, at);
  }

  /** The hovered region's tooltip is due (desktop pointer resting on it). */
  tooltipDue(now: number): boolean {
    return !!this.hoverRegion?.tooltip && !this.tipSuppressed && !this.gesture.active && now - this.hoverSince >= TOOLTIP_DELAY_MS;
  }

  /** Re-evaluate hover after a layout change (regions moved under a still pointer). */
  refreshHover(): void {
    if (!Number.isNaN(this.hoverX)) this.setHover(this.hoverX, this.hoverY);
  }
}
