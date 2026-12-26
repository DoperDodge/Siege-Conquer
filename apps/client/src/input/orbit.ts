// Orbital View input (§4.1): while the drop phase or the landing runs, every press on the map goes here instead of
// the mouse / touch / Pencil adapters (there is nothing to select, command, pan or zoom).
//  - Release a press (mouse LMB, a finger, the Pencil) on the map → DropPick at that point, drop phase only. The
//    controller snaps it to the nearest valid spot and ignores it once LOCK IN was pressed.
//  - A finger or Pencil on the glass is the hover point while it is down (touch has no hover otherwise), so the Core
//    footprint and its Build Area ring follow the finger (§4.1) and the pin lands where it was let go.
//  - One press at a time; a second finger, the other mouse buttons and drags that end on the HUD do nothing.
import { orbitPhase } from '../game/drop';
import type { InputContext, PointerIn, PointerKind } from './context';
import type { HoverTracker } from './hover';

export class OrbitInput {
  private id = -1;
  private kind: PointerKind = 'mouse';

  constructor(
    private readonly ctx: InputContext,
    private readonly hover: HoverTracker,
  ) {}

  /** The Orbital View owns the map right now. */
  active(): boolean {
    return orbitPhase(this.ctx.client.view) !== null;
  }

  owns(id: number): boolean {
    return id === this.id;
  }

  down(p: PointerIn): void {
    if (this.id >= 0) return;
    if (p.kind === 'mouse' && p.button !== 0) return;
    this.id = p.id;
    this.kind = p.kind;
    if (p.kind !== 'mouse') this.hover.setTouch(p.x, p.y);
  }

  move(p: PointerIn): void {
    if (p.id !== this.id) return;
    if (this.kind !== 'mouse') this.hover.setTouch(p.x, p.y);
  }

  up(p: PointerIn): void {
    if (p.id !== this.id) return;
    this.release();
    if (orbitPhase(this.ctx.client.view) !== 'drop' || this.ctx.hudHit(p.x, p.y)) return;
    const w = this.ctx.toWorld(p.x, p.y);
    this.ctx.emit({ t: 'DropPick', x: w.x, y: w.y });
  }

  cancel(p: PointerIn): void {
    if (p.id === this.id) this.release();
  }

  reset(): void {
    if (this.id >= 0) this.release();
  }

  private release(): void {
    if (this.kind !== 'mouse') this.hover.clearTouch();
    this.id = -1;
  }
}
