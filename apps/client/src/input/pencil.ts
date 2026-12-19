// Apple Pencil adapter (§17.3, PointerEvent.pointerType 'pen'):
//  - Pencil drag = box select (a finger pans at the same time: the Pencil has its own recognizer);
//    while placing, a Pencil drag lays a line at once (no 3-tile minimum, the tip is precise);
//  - Pencil hover (iPad Pro hover, or the tip touching) drives ClientState.hover, so tooltips, the
//    placement ghost and weapon range rings follow it like a mouse cursor;
//  - taps and long-presses mean the same as finger taps for the current layout, with a smaller pick slop.
import type { InputContext, PointerIn } from './context';
import type { HoverTracker } from './hover';
import { TouchAdapter } from './touch';

export class PencilAdapter extends TouchAdapter {
  constructor(
    ctx: InputContext,
    private readonly hoverTracker: HoverTracker,
  ) {
    super(ctx, hoverTracker, true);
  }

  /** The Pencil moved over the canvas (hovering or touching). */
  hover(p: PointerIn): void {
    this.hoverTracker.setPointer('pen', p.x, p.y);
  }

  /** The Pencil left the canvas or hover range. */
  leave(): void {
    this.hoverTracker.leave('pen');
  }

  override down(p: PointerIn): void {
    this.hover(p);
    super.down(p);
  }
}
