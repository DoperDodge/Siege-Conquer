// Tablet "drag a cameo onto the map to place a structure" (§17.3 sidebar cameos).
//
// The HUD owns the cameo: on press it emits Build (placement starts), and index.ts sends presses the
// HUD consumes (hud.hitTest) here instead of to the device adapters. This tracks that pointer at
// window level. Once it has moved past the drag threshold and the press did start a placement, the
// hover point (and so the controller's placement ghost) follows it, floating about 2 tiles above a
// finger so the hand doesn't hide it. Released over the world → PlacePlan at the ghost; released
// over the HUD → nothing (the placement stays armed: tap the map, or ✓, like a plain cameo tap).
// Works for the mouse and the Pencil too (no offset: the cursor / tip doesn't hide the ghost), and on the
// phone, where the drop adds a pending plan like a map tap does (§17.4: confirm with ✓). The HUD leaves
// drag-to-place to this module (D-CLIENT-22).
import { PX_PER_TILE } from '@fallpoint/shared';
import { DEFAULT_SETTINGS } from '../game/settings';
import { cssPx, type InputContext, type PointerIn, type PointerKind } from './context';
import { exceeds, gestureConfig } from './gestures';
import type { HoverTracker } from './hover';

/**
 * A Build intent counts for a cameo press if it came at most this long before it, or any time after
 * it (the HUD emits Build from its own pointerdown listener, which runs after input's).
 */
export const CAMEO_BUILD_WINDOW_MS = 100;
/** The ghost floats this many tiles above the finger... */
export const CAMEO_LIFT_TILES = 2;
/** ...but at least this many CSS px (small zoom levels and Tactical View). */
export const CAMEO_LIFT_MIN_CSS = 48;

export class CameoDrag {
  private id = -1;
  private kind: PointerKind = 'touch';
  private x0 = 0;
  private y0 = 0;
  private t0 = 0;
  private dragging = false;
  private buildT = -Infinity;
  private readonly cfg = gestureConfig(DEFAULT_SETTINGS, 1);
  private readonly offBuild: () => void;

  constructor(
    private readonly ctx: InputContext,
    private readonly hover: HoverTracker,
  ) {
    this.offBuild = ctx.client.intents.on('Build', (i) => {
      if (!i.cancel) this.buildT = ctx.now();
    });
  }

  /** A cameo drag is placing a ghost right now. */
  get isDragging(): boolean {
    return this.dragging;
  }

  owns(id: number): boolean {
    return id === this.id;
  }

  /** A press the HUD consumed. */
  hudDown(p: PointerIn): void {
    const st = this.ctx.st;
    if (this.id >= 0) return;
    gestureConfig(st.settings, st.screen.dpr, this.cfg);
    this.id = p.id;
    this.kind = p.kind;
    this.x0 = p.x;
    this.y0 = p.y;
    this.t0 = p.t;
    this.dragging = false;
  }

  move(p: PointerIn): void {
    if (p.id !== this.id) return;
    if (!this.dragging) {
      if (!exceeds(p.x - this.x0, p.y - this.y0, this.cfg.dragPx)) return;
      // Only a press that started a structure placement drags a ghost (not a unit cameo, not a scroll).
      if (!this.ctx.st.placement || this.buildT < this.t0 - CAMEO_BUILD_WINDOW_MS) {
        this.id = -1;
        return;
      }
      this.dragging = true;
    }
    if (this.ctx.hudHit(p.x, p.y)) this.hover.clearOverride();
    else this.hover.setOverride(p.x, p.y - this.lift());
  }

  up(p: PointerIn): void {
    if (p.id !== this.id) return;
    this.id = -1;
    if (!this.dragging) return;
    this.dragging = false;
    this.hover.clearOverride();
    if (!this.ctx.st.placement || this.ctx.hudHit(p.x, p.y)) return;
    const w = this.ctx.toWorld(p.x, p.y - this.lift());
    this.ctx.emit({ t: 'PlacePlan', x: w.x, y: w.y, keep: false });
  }

  cancel(p: PointerIn): void {
    if (p.id === this.id) this.reset();
  }

  reset(): void {
    this.id = -1;
    if (this.dragging) this.hover.clearOverride();
    this.dragging = false;
  }

  destroy(): void {
    this.reset();
    this.offBuild();
  }

  /** How far above the pointer the ghost floats (physical px). */
  private lift(): number {
    if (this.kind !== 'touch') return 0;
    return Math.max(CAMEO_LIFT_TILES * PX_PER_TILE * this.ctx.scale(), cssPx(this.ctx, CAMEO_LIFT_MIN_CSS));
  }
}
