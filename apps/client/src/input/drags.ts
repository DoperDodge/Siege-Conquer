// Drag helpers shared by the mouse, touch and Pencil adapters:
//  - BoxDrag: box select (§17.1 LMB drag, §17.3 long-press + drag / Pencil drag, §18.6 also in
//    Tactical View) and the deconstruct / repair rectangle (§17.4). Writes ClientState.dragBox in
//    world px while dragging so the renderer can draw it.
//  - LineDrag: line placement (§9.1 walls, nodes, drills; §17.1 LMB drag while placing; §17.4
//    long-press then drag ≥ 3 tiles). Sets placement.lineStart so the controller previews the line.
import { PX_PER_TILE } from '@fallpoint/shared';
import { placementOrigin } from '../game/placement';
import { ownStructuresInRect, type InputContext } from './context';

export class BoxDrag {
  private readonly rect = { x0: 0, y0: 0, x1: 0, y1: 0 };
  active = false;

  constructor(private readonly ctx: InputContext) {}

  begin(wx: number, wy: number): void {
    const r = this.rect;
    r.x0 = r.x1 = wx;
    r.y0 = r.y1 = wy;
    this.active = true;
    this.ctx.st.dragBox = r;
  }

  update(wx: number, wy: number): void {
    if (!this.active) return;
    this.rect.x1 = wx;
    this.rect.y1 = wy;
    this.ctx.st.dragBox = this.rect;
  }

  /** Finish: BoxSelect, or in sell / repair mode the own structures inside the rectangle (never the Core). */
  end(add: boolean): void {
    if (!this.active) return;
    this.active = false;
    const { st, client } = this.ctx;
    if (st.dragBox === this.rect) st.dragBox = null;
    const { x0, y0, x1, y1 } = this.rect;
    if (st.mode === 'sell' || st.mode === 'repair') {
      const ids = ownStructuresInRect(client, x0, y0, x1, y1);
      if (ids.length) this.ctx.emit(st.mode === 'sell' ? { t: 'Sell', ids } : { t: 'Repair', ids, on: true });
      return;
    }
    this.ctx.emit({ t: 'BoxSelect', x0, y0, x1, y1, add });
  }

  cancel(): void {
    if (!this.active) return;
    this.active = false;
    if (this.ctx.st.dragBox === this.rect) this.ctx.st.dragBox = null;
  }
}

export type LineEnd = 'line' | 'single' | 'none';

export class LineDrag {
  active = false;
  /** The drag covers `minTiles` and is now a line (hover follows the pointer). */
  isLine = false;
  /** Anchor in world px. */
  ax = 0;
  ay = 0;
  private minPx = 0;

  constructor(private readonly ctx: InputContext) {}

  /** Anchor a line at a world point; it becomes a line once the drag covers `minTiles` (0 = at once). */
  begin(wx: number, wy: number, minTiles: number): boolean {
    if (!this.ctx.st.placement) return false;
    this.active = true;
    this.isLine = false;
    this.ax = wx;
    this.ay = wy;
    this.minPx = minTiles * PX_PER_TILE;
    if (minTiles <= 0) this.reach();
    return true;
  }

  update(wx: number, wy: number): void {
    if (!this.active || this.isLine) return;
    if (!this.ctx.st.placement) {
      this.active = false;
      return;
    }
    // Lines follow the dominant axis (game/placement.ts lineOrigins), so measure along it.
    if (Math.max(Math.abs(wx - this.ax), Math.abs(wy - this.ay)) >= this.minPx) this.reach();
  }

  /** 'line' = PlaceLine sent; 'single' = too short for a line (caller treats it as a tap at the anchor). */
  end(wx: number, wy: number, keep: boolean): LineEnd {
    if (!this.active) return 'none';
    this.active = false;
    const pl = this.ctx.st.placement;
    if (!pl) return 'none';
    if (!this.isLine) return 'single';
    // lineStart is cleared when Esc cancelled the line mid-drag: then nothing is placed.
    if (pl.lineStart) this.ctx.emit({ t: 'PlaceLine', x0: this.ax, y0: this.ay, x1: wx, y1: wy, keep });
    return 'line';
  }

  cancel(): void {
    if (!this.active) return;
    this.active = false;
    const pl = this.ctx.st.placement;
    if (this.isLine && pl) pl.lineStart = null;
  }

  private reach(): void {
    const pl = this.ctx.st.placement!;
    this.isLine = true;
    pl.lineStart = placementOrigin(pl.defId, pl.rot, this.ax, this.ay);
  }
}
