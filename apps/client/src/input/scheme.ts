// Touch schemes: what a one-finger tap, long-press or drag means on the tablet layout (§17.3) and on
// the phone layout (§17.4). The touch adapter (touch.ts) owns the gesture recognizer, camera panning,
// pinch zoom, the two-finger tap and the joystick, and hands everything else to a scheme. The Pencil
// reuses the same schemes with every drag treated as a long-press drag (§17.3 Pencil drag = box).
//
// Shared here: placement gestures, identical on both layouts (§17.4 building steps 2–4):
//  - tap = add a plan (PlacePlan, placement stays active); tap on a pending or own plan = RemovePlanAt;
//  - press on a pending plan and drag = ShiftPlans by whole tiles (all pending plans move together);
//  - long-press then drag ≥ 3 tiles = PlaceLine (shorter = a single plan at the press point);
// the long-press + drag rectangle (box select, or sell / repair rectangle in those modes); and the
// factory rally gesture (§17.4 Troops, used on both layouts): long-press an own factory → its info card
// (which says "Long-press, then tap the map: rally point") and the next tap on the map sets the rally
// point. Pans and pinches in between keep it armed; a two-finger tap, another long-press, a placement
// or a command mode disarms it, and a long-press that turns into a drag never arms it.
// Aim mode (relic / Sweep / Relaunch, game/aim.ts) is shared too: a tap or long-press puts the reticle there,
// pressing on the reticle and dragging moves it, other drags pan; the aim strip's USE fires (D-CLIENT-29).
import { PX_PER_TILE } from '@fallpoint/shared';
import { BoxDrag, LineDrag } from './drags';
import { PICK_SLOP_CSS, cssPx, ownPlanAt, pendingGhostAt, pickAt, targetAt, type InputContext, type Mods } from './context';
import type { HoverTracker } from './hover';

/** §17.4 step 4: a line needs a drag of at least 3 tiles. */
export const LINE_MIN_TILES = 3;
/** A press this close to the aim reticle's centre (CSS px) grabs it: dragging moves it instead of panning. */
export const RETICLE_GRAB_CSS = 28;

type DragMode = 'none' | 'box' | 'line' | 'shift' | 'aim' | 'reticle';

export abstract class TouchScheme {
  protected readonly box: BoxDrag;
  protected readonly line: LineDrag;
  protected drag: DragMode = 'none';
  /** Press point (physical px). */
  protected sx0 = 0;
  protected sy0 = 0;
  /** The press landed on a pending plan ghost (drag = move the plans). */
  protected pressOnGhost = false;
  /** Long-press while placing (not on a ghost): release = one plan, drag = line. */
  protected longPlace = false;
  /** Pick slop in CSS px (finger or Pencil tip). */
  protected readonly slop: number;
  private shiftWx0 = 0;
  private shiftWy0 = 0;
  private shiftDx = 0;
  private shiftDy = 0;
  /** This gesture's long-press opened the info card (a drag that follows closes it again). */
  private cardOpened = false;
  /** The press landed on the aim reticle (drag = move it). */
  private pressOnReticle = false;
  /** Factory whose rally point the next tap sets (0 = none). */
  private rallyFor = 0;

  /** @param precise Pencil: lines start at once instead of after 3 tiles, smaller pick slop. */
  constructor(
    protected readonly ctx: InputContext,
    protected readonly hover: HoverTracker,
    protected readonly precise: boolean,
  ) {
    this.box = new BoxDrag(ctx);
    this.line = new LineDrag(ctx);
    this.slop = precise ? PICK_SLOP_CSS.pen : PICK_SLOP_CSS.touch;
  }

  /** Tap (count 2 = double tap) at a screen point. */
  abstract tap(x: number, y: number, count: 1 | 2, mods: Mods): void;
  /** Long-press outside placement. */
  protected abstract longPressOther(x: number, y: number): void;
  /** Drag outside placement; return true to handle it (false = the camera pans). */
  protected abstract dragStartOther(x0: number, y0: number, long: boolean): boolean;
  /** Release after a long-press outside placement. */
  protected longPressEndOther(): void {}
  protected aimMove(_x: number, _y: number): void {}
  protected aimEnd(): void {}
  /** Forget armed one-shot states (two-finger tap / Cancel). */
  disarm(): void {
    this.rallyFor = 0;
  }
  /** Once per frame. */
  update(): void {}

  /** A factory long-press waits for the rally tap; `cardId` = that factory's info card is the one shown. */
  rallyArmed(cardId?: number): boolean {
    return this.rallyFor !== 0 && (cardId === undefined || cardId === this.rallyFor);
  }

  press(x: number, y: number): void {
    this.sx0 = x;
    this.sy0 = y;
    this.drag = 'none';
    this.longPlace = false;
    this.cardOpened = false;
    const st = this.ctx.st;
    if (st.placement) {
      const w = this.ctx.toWorld(x, y);
      this.pressOnGhost = pendingGhostAt(st, w.x, w.y) >= 0;
    } else this.pressOnGhost = false;
    const at = st.mode === 'aim' ? st.aim?.at : null;
    if (at) {
      const w = this.ctx.toWorld(x, y);
      const grab = cssPx(this.ctx, RETICLE_GRAB_CSS) / this.ctx.scale();
      this.pressOnReticle = Math.hypot(w.x - at.x, w.y - at.y) <= grab;
    } else this.pressOnReticle = false;
  }

  longPress(x: number, y: number): void {
    this.rallyFor = 0;
    if (this.ctx.st.mode === 'aim') {
      const w = this.ctx.toWorld(x, y);
      this.ctx.emit({ t: 'AimAt', x: w.x, y: w.y });
      // The reticle is under the finger now: dragging from here carries it.
      this.pressOnReticle = true;
      return;
    }
    if (this.ctx.st.placement) {
      if (this.pressOnGhost) return;
      // Show where the plan (or the line's first plan) goes.
      this.longPlace = true;
      this.hover.setTouch(this.sx0, this.sy0);
      return;
    }
    this.longPressOther(x, y);
  }

  longPressEnd(_x: number, _y: number, _mods: Mods): void {
    if (this.longPlace) {
      this.longPlace = false;
      this.hover.clearTouch();
      if (this.ctx.st.placement) {
        const w = this.ctx.toWorld(this.sx0, this.sy0);
        this.placeTap(w.x, w.y);
      }
      return;
    }
    this.longPressEndOther();
  }

  /** A one-finger drag began. Returns true if the scheme handles it (false = the camera pans). */
  dragStart(x0: number, y0: number, _x: number, _y: number, long: boolean): boolean {
    const st = this.ctx.st;
    if (this.cardOpened) {
      // The long-press became a drag (box select): no info card, no armed rally.
      this.cardOpened = false;
      this.rallyFor = 0;
      st.infoCard = null;
    }
    if (st.mode === 'aim') {
      if (!this.pressOnReticle) return false;
      this.drag = 'reticle';
      return true;
    }
    if (st.placement) {
      const w = this.ctx.toWorld(x0, y0);
      if (this.pressOnGhost) {
        this.drag = 'shift';
        this.shiftWx0 = w.x;
        this.shiftWy0 = w.y;
        this.shiftDx = this.shiftDy = 0;
        return true;
      }
      if (!long && !this.precise) return false;
      this.longPlace = false;
      if (!this.line.begin(w.x, w.y, this.precise ? 0 : LINE_MIN_TILES)) return false;
      this.drag = 'line';
      // Until it is a line the ghost stays at the anchor; then it follows the finger.
      this.hover.setTouch(x0, y0);
      return true;
    }
    return this.dragStartOther(x0, y0, long);
  }

  dragMove(x: number, y: number): void {
    switch (this.drag) {
      case 'box': {
        const w = this.ctx.toWorld(x, y);
        this.box.update(w.x, w.y);
        return;
      }
      case 'line': {
        const w = this.ctx.toWorld(x, y);
        this.line.update(w.x, w.y);
        if (this.line.isLine) this.hover.setTouch(x, y);
        return;
      }
      case 'shift': {
        const w = this.ctx.toWorld(x, y);
        const dx = Math.round((w.x - this.shiftWx0) / PX_PER_TILE);
        const dy = Math.round((w.y - this.shiftWy0) / PX_PER_TILE);
        if (dx !== this.shiftDx || dy !== this.shiftDy) {
          this.ctx.emit({ t: 'ShiftPlans', dx: dx - this.shiftDx, dy: dy - this.shiftDy });
          this.shiftDx = dx;
          this.shiftDy = dy;
        }
        return;
      }
      case 'aim':
        return this.aimMove(x, y);
      case 'reticle': {
        const w = this.ctx.toWorld(x, y);
        this.ctx.emit({ t: 'AimAt', x: w.x, y: w.y });
        return;
      }
      default:
        return;
    }
  }

  dragEnd(x: number, y: number, mods: Mods): void {
    const d = this.drag;
    this.drag = 'none';
    switch (d) {
      case 'box':
        return this.box.end(mods.shift);
      case 'line': {
        this.hover.clearTouch();
        const w = this.ctx.toWorld(x, y);
        if (this.line.end(w.x, w.y, true) === 'single') this.placeTap(this.line.ax, this.line.ay);
        return;
      }
      case 'aim':
        return this.aimEnd();
      default:
        return;
    }
  }

  /** The gesture was aborted (second finger, pointercancel). */
  cancel(): void {
    this.box.cancel();
    this.line.cancel();
    this.hover.clearTouch();
    this.longPlace = false;
    if (this.drag === 'aim') this.aimEnd();
    this.drag = 'none';
    this.longPressEndOther();
  }

  /** Aim mode takes every tap (true): an ability or contraband goes there (D-CLIENT-51), else the reticle does. */
  protected aimTap(wx: number, wy: number): boolean {
    const { mode, aim } = this.ctx.st;
    if (mode !== 'aim') return false;
    this.ctx.emit({ t: aim?.ability ? 'AimFire' : 'AimAt', x: wx, y: wy });
    return true;
  }

  /** Placement tap (§17.4 step 2): tapping a plan removes it, anywhere else adds one. */
  protected placeTap(wx: number, wy: number): void {
    if (pendingGhostAt(this.ctx.st, wx, wy) >= 0 || ownPlanAt(this.ctx.client, wx, wy)) this.ctx.emit({ t: 'RemovePlanAt', x: wx, y: wy });
    else this.ctx.emit({ t: 'PlacePlan', x: wx, y: wy, keep: true });
  }

  /** Start the long-press rectangle (box select / sell / repair) at a screen point. */
  startBox(x0: number, y0: number): true {
    const w = this.ctx.toWorld(x0, y0);
    this.box.begin(w.x, w.y);
    this.drag = 'box';
    return true;
  }

  /** Entity under a screen point (0 = none), with this scheme's slop. */
  protected pick(x: number, y: number): number {
    const w = this.ctx.toWorld(x, y);
    return pickAt(this.ctx, w.x, w.y, this.slop);
  }

  /** Long-press on an entity: show its info card at the finger (§17.3, HUD draws it). */
  protected openCard(id: number, x: number, y: number): void {
    this.ctx.st.infoCard = { id, sx: Math.round(x), sy: Math.round(y) };
    this.cardOpened = true;
  }

  /** Long-press on an own factory: its info card, and the next tap on the map sets its rally point. */
  protected armRally(id: number, x: number, y: number): void {
    this.openCard(id, x, y);
    this.rallyFor = id;
  }

  /**
   * The armed rally takes this tap: Rally for that factory at the world point (on a unit or structure:
   * follow it, §9.6). Returns false (and disarms) when nothing is armed, a placement or a command mode
   * started since, or the factory is gone; the tap then means what it normally does.
   */
  protected rallyTap(wx: number, wy: number): boolean {
    const factory = this.rallyFor;
    if (!factory) return false;
    this.rallyFor = 0;
    const { st, client } = this.ctx;
    if (st.placement || st.mode !== 'normal' || !client.structures.has(factory)) return false;
    const id = targetAt(this.ctx, wx, wy, this.slop);
    this.ctx.emit({ t: 'Rally', x: wx, y: wy, target: id || undefined, ids: [factory] });
    return true;
  }
}
