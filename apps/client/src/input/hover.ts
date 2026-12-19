// Hover tracking (§17.1 tooltips / placement ghost, §17.3 Pencil hover, cameo drag). Adapters report
// where the hovering pointer is; write() turns that into ClientState.hover once per frame, so the
// world point stays right while the camera moves under a still cursor.
//
// Sources, highest priority first:
//  - override: the tablet cameo drag (ghost floats above the finger, §17.3);
//  - touch: a finger dragging a line / box / manual-fire aim (touch has no hover otherwise);
//  - pointer: the mouse or a hovering Pencil (last one that moved).
// With no source the hover is NaN (pointer left the canvas) and the controller hides the ghost.
import { PX_PER_TILE } from '@fallpoint/shared';
import { PICK_SLOP_CSS, pickAt, type InputContext, type PointerKind } from './context';

export class HoverTracker {
  /** Mouse / Pencil position (physical px) and which one it is; NaN when outside the canvas. */
  px = NaN;
  py = NaN;
  kind: PointerKind | null = null;
  private tx = NaN;
  private ty = NaN;
  private ox = NaN;
  private oy = NaN;

  setPointer(kind: PointerKind, x: number, y: number): void {
    this.kind = kind;
    this.px = x;
    this.py = y;
  }

  /** The pointer of this kind left the canvas (or the Pencil left hover range). */
  leave(kind: PointerKind): void {
    if (this.kind !== kind) return;
    this.kind = null;
    this.px = this.py = NaN;
  }

  setTouch(x: number, y: number): void {
    this.tx = x;
    this.ty = y;
  }

  clearTouch(): void {
    this.tx = this.ty = NaN;
  }

  setOverride(x: number, y: number): void {
    this.ox = x;
    this.oy = y;
  }

  clearOverride(): void {
    this.ox = this.oy = NaN;
  }

  /** The mouse is over the canvas (edge panning). */
  get mouseInside(): boolean {
    return this.kind === 'mouse' && !Number.isNaN(this.px);
  }

  /** Current hover point by priority, written into `out`; false if there is none. */
  point(out: { x: number; y: number }): boolean {
    if (!Number.isNaN(this.ox)) {
      out.x = this.ox;
      out.y = this.oy;
    } else if (!Number.isNaN(this.tx)) {
      out.x = this.tx;
      out.y = this.ty;
    } else if (!Number.isNaN(this.px)) {
      out.x = this.px;
      out.y = this.py;
    } else return false;
    return true;
  }

  /** Write ClientState.hover for this frame (sx, sy, wx, wy, tx, ty, entityId, overHud). */
  write(ctx: InputContext): void {
    const h = ctx.st.hover;
    if (!this.point(pt)) {
      h.sx = h.sy = h.wx = h.wy = NaN;
      h.tx = h.ty = -1;
      h.entityId = 0;
      h.overHud = false;
      return;
    }
    h.sx = pt.x;
    h.sy = pt.y;
    h.overHud = ctx.hudHit(pt.x, pt.y);
    const w = ctx.toWorld(pt.x, pt.y);
    h.wx = w.x;
    h.wy = w.y;
    h.tx = Math.floor(w.x / PX_PER_TILE);
    h.ty = Math.floor(w.y / PX_PER_TILE);
    h.entityId = h.overHud ? 0 : pickAt(ctx, h.wx, h.wy, PICK_SLOP_CSS.hover);
  }

  reset(): void {
    this.kind = null;
    this.px = this.py = NaN;
    this.clearTouch();
    this.clearOverride();
  }
}

const pt = { x: 0, y: 0 };
