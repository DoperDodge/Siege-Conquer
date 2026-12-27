// KeyboardMouse adapter, mouse half (§17.1):
//  - LMB: select (Shift = add/remove), double-click or Ctrl+click = all of that type on screen,
//    Alt+click = ping, drag = box select (ClientState.dragBox while dragging); in G/P/A-move modes the
//    click gives the order; while placing, click = plan (Shift keeps placing) and drag = line.
//  - RMB: smart command (Ctrl on ground = attack-move, Ctrl on an ally/structure or Ctrl+Alt on
//    ground = force-fire, Alt = force-move, Shift = queue); cancels placement instead while placing;
//    with only factories selected it sets their rally point (C&C convention).
//  - Aim mode (relic / Sweep / Relaunch, game/aim.ts): LMB fires at the cursor (AimFire; an invalid spot
//    keeps the aim), RMB cancels, like a placement.
//  - Out of the match (§13.10) or after the end (§3.3) there is nothing to select or order: every button drags the
//    map, and a click on the whole map (Tactical View) goes there. Alt+click still pings, for a team mate you watch.
//  - MMB drag pans; the wheel zooms by integer steps anchored at the cursor (D-CLIENT-7); over the
//    sidebar (desktop / tablet layouts) it scrolls the cameo grid by whole rows (SidebarScroll, §18.3).
// Everything works in Tactical View too (§18.6): coordinates go through Renderer.screenToWorld.
import { DEFAULT_SETTINGS } from '../game/settings';
import { lookOnly } from '../game/state';
import { BoxDrag, LineDrag } from './drags';
import { PICK_SLOP_CSS, dragPan, goThere, hasProducerSelection, hasUnitSelection, isOwnUnit, isTargetingMode, pickAt, shiftHeld, targetAt, type InputContext, type PointerAdapter, type PointerIn } from './context';
import { TapCounter, WheelAccumulator, exceeds, gestureConfig, wheelPixels } from './gestures';

type PressKind = 'select' | 'place' | 'aim' | 'command' | 'pan' | 'none';

/** PointerEvent.buttons bit for a PointerEvent.button value. */
const BUTTON_BIT = [1, 4, 2, 8, 16];

/** Width of the desktop / tablet sidebar on the right edge, HUD px (hud/layout.ts SIDEBAR_W, §18.2). */
export const SIDEBAR_W_HUD_PX = 128;

export class MouseAdapter implements PointerAdapter {
  private active = false;
  private id = -1;
  private button = 0;
  private kind: PressKind = 'none';
  private dragging = false;
  private x0 = 0;
  private y0 = 0;
  private wx0 = 0;
  private wy0 = 0;
  private t0 = 0;
  private lx = 0;
  private ly = 0;
  private readonly clicks = new TapCounter();
  private readonly wheelAcc = new WheelAccumulator();
  private readonly scrollAcc = new WheelAccumulator();
  private readonly cfg = gestureConfig(DEFAULT_SETTINGS, 1);
  readonly box: BoxDrag;
  private readonly line: LineDrag;

  constructor(private readonly ctx: InputContext) {
    this.box = new BoxDrag(ctx);
    this.line = new LineDrag(ctx);
  }

  down(p: PointerIn): void {
    if (this.active) return; // further buttons of a chord arrive as moves (see chord())
    const { st } = this.ctx;
    gestureConfig(st.settings, st.screen.dpr, this.cfg);
    const w = this.ctx.toWorld(p.x, p.y);
    this.active = true;
    this.id = p.id;
    this.button = p.button;
    this.dragging = false;
    this.x0 = this.lx = p.x;
    this.y0 = this.ly = p.y;
    this.wx0 = w.x;
    this.wy0 = w.y;
    this.t0 = p.t;
    this.kind = lookOnly(st) ? 'pan' : p.button === 0 ? (st.placement ? 'place' : st.mode === 'aim' ? 'aim' : 'select') : p.button === 1 ? 'pan' : p.button === 2 ? 'command' : 'none';
  }

  move(p: PointerIn): void {
    if (!this.active || p.id !== this.id) return;
    // A click that wobbles doesn't drag the map: that would stop following whoever you watch.
    if (this.kind === 'pan' && this.button === 0 && !this.dragging) {
      if (!exceeds(p.x - this.x0, p.y - this.y0, this.cfg.dragPx)) return;
      this.dragging = true;
    }
    const dx = p.x - this.lx;
    const dy = p.y - this.ly;
    this.lx = p.x;
    this.ly = p.y;
    if (this.kind === 'pan') return dragPan(this.ctx, dx, dy);
    if (!this.dragging) {
      if (!exceeds(p.x - this.x0, p.y - this.y0, this.cfg.dragPx)) return;
      this.dragging = true;
      if (this.kind === 'place') this.line.begin(this.wx0, this.wy0, 0);
      else if (this.kind === 'select') this.box.begin(this.wx0, this.wy0);
    }
    this.follow();
  }

  /**
   * A button changed while another is held (pointermove with button ≥ 0, Pointer Events chords).
   * RMB during a box or line drag aborts it; releasing the press's own button ends the press.
   */
  chord(p: PointerIn): void {
    if (!this.active || p.id !== this.id) return;
    if (p.button === this.button && !(p.buttons & BUTTON_BIT[this.button])) return this.up(p);
    if (p.button !== 2 || !(p.buttons & 2)) return;
    if (this.kind === 'select') this.box.cancel();
    else if (this.kind === 'place') this.line.cancel();
    else return;
    this.active = false;
  }

  up(p: PointerIn): void {
    if (!this.active || p.id !== this.id) return;
    this.active = false;
    const { st } = this.ctx;
    const w = this.ctx.toWorld(p.x, p.y);
    const wx = w.x;
    const wy = w.y;
    const shift = shiftHeld(st, p.shift);
    switch (this.kind) {
      case 'place':
        if (this.dragging) this.line.end(wx, wy, shift);
        else if (st.placement) this.ctx.emit({ t: 'PlacePlan', x: wx, y: wy, keep: shift });
        return;
      case 'select':
        if (this.dragging) this.box.end(shift);
        else this.click(p, wx, wy, shift);
        return;
      case 'aim':
        if (!this.dragging && st.mode === 'aim') this.ctx.emit({ t: 'AimFire', x: wx, y: wy });
        return;
      case 'command':
        if (this.dragging) return;
        if (st.placement || st.mode === 'aim') this.ctx.emit({ t: 'Cancel' });
        else this.command(p, wx, wy, shift);
        return;
      case 'pan':
        if (this.button !== 0 || this.dragging) return;
        if (!p.alt) goThere(this.ctx, wx, wy);
        else if (st.spectate) this.ctx.emit({ t: 'Ping', x: wx, y: wy });
        return;
      default:
        return;
    }
  }

  cancel(p: PointerIn): void {
    if (!this.active || p.id !== this.id) return;
    this.abort();
  }

  /** The camera may move under a still cursor (edge / key panning): keep the box corner under it. */
  update(): void {
    if (this.active && this.dragging) this.follow();
  }

  /** Esc during a box drag drops the box (true) instead of cancelling anything else. */
  abortDrag(): boolean {
    if (!this.active || !this.dragging || this.kind !== 'select') return false;
    this.abort();
    return true;
  }

  /**
   * Wheel (physical px): over the world one integer zoom step per notch, anchored at the cursor; over
   * the sidebar (while there is one) a cameo row per notch, clamped by the HUD; over the rest of the HUD nothing.
   */
  wheel(x: number, y: number, deltaY: number, deltaMode: number, pinch: boolean, t: number): void {
    const st = this.ctx.st;
    const px = wheelPixels(deltaY, deltaMode, st.screen.cssH);
    if (this.ctx.hudHit(x, y)) {
      if (pinch || st.layout === 'phone' || lookOnly(st) || x < st.screen.w - st.screen.safe.r - SIDEBAR_W_HUD_PX * st.hudScale) return;
      const rows = this.scrollAcc.push(px, false, t);
      if (rows) this.ctx.emit({ t: 'SidebarScroll', delta: -rows });
      return;
    }
    const step = this.wheelAcc.push(px, pinch, t);
    if (step) this.ctx.emit({ t: 'Zoom', delta: step, anchorX: x, anchorY: y });
  }

  reset(): void {
    this.abort();
    this.clicks.reset();
    this.wheelAcc.reset();
    this.scrollAcc.reset();
  }

  // ---------------------------------------------------------------------------------------- internals
  private abort(): void {
    if (!this.active) return;
    this.active = false;
    this.box.cancel();
    this.line.cancel();
  }

  private follow(): void {
    const w = this.ctx.toWorld(this.lx, this.ly);
    if (this.kind === 'select') this.box.update(w.x, w.y);
    else if (this.kind === 'place') this.line.update(w.x, w.y);
  }

  private click(p: PointerIn, wx: number, wy: number, shift: boolean): void {
    const { st, client } = this.ctx;
    const count = this.clicks.tap(p.x, p.y, this.t0, p.t, this.cfg);
    if (p.alt) return this.ctx.emit({ t: 'Ping', x: wx, y: wy });
    if (isTargetingMode(st.mode)) return this.ctx.emit({ t: 'Command', x: wx, y: wy, target: targetAt(this.ctx, wx, wy, PICK_SLOP_CSS.mouse) || undefined, queue: shift });
    const id = pickAt(this.ctx, wx, wy, PICK_SLOP_CSS.mouse);
    if (id && (p.ctrl || count === 2) && isOwnUnit(client, id)) return this.ctx.emit({ t: 'SelectType', id, scope: 'screen', add: shift });
    this.ctx.emit({ t: 'Select', id: id || null, add: shift });
  }

  private command(p: PointerIn, wx: number, wy: number, shift: boolean): void {
    const { ctrl, alt } = p;
    const { client } = this.ctx;
    // Factories selected (no units): RMB sets their rally point, as in C&C. On a unit it goes along (§9.6), your ship too.
    if (!ctrl && !alt && !hasUnitSelection(client) && hasProducerSelection(client)) {
      return this.ctx.emit({ t: 'Rally', x: wx, y: wy, target: pickAt(this.ctx, wx, wy, PICK_SLOP_CSS.mouse) || undefined });
    }
    const id = targetAt(this.ctx, wx, wy, PICK_SLOP_CSS.mouse);
    this.ctx.emit({
      t: 'Command',
      x: wx,
      y: wy,
      target: id || undefined,
      queue: shift,
      attackMove: ctrl && !alt && !id,
      forceFire: ctrl && (!!id || alt),
      forceMove: alt && !ctrl,
    });
  }
}
