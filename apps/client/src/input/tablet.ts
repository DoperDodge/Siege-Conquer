// Tablet touch scheme (§17.3, C&C look, touch-first); also used for touch on the desktop layout.
//
// | Tap unit/structure                    | Select (Shift on a hardware keyboard = add/remove)          |
// | Tap an own transport / garrison       | The selected get in, if there is room for one of them       |
// | Tap ground / enemy with a selection   | Smart command (Command; the controller picks move/attack/…) |
// | Tap the map with a factory selected   | Rally point (C&C convention, D-INPUT decision)              |
// | Tap empty ground with nothing selected| Deselect                                                    |
// | One-finger drag                       | Pan (touch.ts)                                              |
// | Long-press (0.35 s) + drag            | Box select (sell / repair rectangle in those modes)         |
// | Double-tap a unit                     | Select all of that type on screen                           |
// | Long-press a unit / structure         | Info card (ClientState.infoCard; the HUD draws it)          |
// | Long-press an own factory, tap the map| Info card, then that tap sets its rally point (scheme.ts)    |
// Pinch, two-finger tap and the joystick live in touch.ts; placement gestures in scheme.ts.
// Command-card targeting modes (A-Move, Force Fire, Guard, Patrol) take the next tap as the target.
// Orders and rally points go through your own ship, which follows the camera; with nothing selected a tap picks it.
import { hasProducerSelection, hasUnitSelection, isOwnProducer, isOwnUnit, isTargetingMode, pickAt, relationOf, shiftHeld, takesSelected, targetAt, type Mods } from './context';
import { TouchScheme } from './scheme';

export class TabletScheme extends TouchScheme {
  tap(x: number, y: number, count: 1 | 2, mods: Mods): void {
    const { st, client } = this.ctx;
    const w = this.ctx.toWorld(x, y);
    const wx = w.x;
    const wy = w.y;
    if (this.aimTap(wx, wy)) return;
    if (this.rallyTap(wx, wy)) return;
    if (st.placement) return this.placeTap(wx, wy);
    const shift = shiftHeld(st, mods.shift);
    const emit = this.ctx.emit;
    if (isTargetingMode(st.mode)) return emit({ t: 'Command', x: wx, y: wy, target: targetAt(this.ctx, wx, wy, this.slop) || undefined, queue: shift });
    const ordering = hasUnitSelection(client) || hasProducerSelection(client);
    const id = ordering ? targetAt(this.ctx, wx, wy, this.slop) : pickAt(this.ctx, wx, wy, this.slop);
    // Sell / repair mode: the controller sells or repairs the tapped own structure.
    if (st.mode === 'sell' || st.mode === 'repair') return emit({ t: 'Select', id: id || null });
    const own = id !== 0 && relationOf(client, id) === 'own';
    if (own) {
      if (count === 2 && isOwnUnit(client, id)) return emit({ t: 'SelectType', id, scope: 'screen', add: shift });
      if (!shift && takesSelected(client, id)) return emit({ t: 'Command', x: wx, y: wy, target: id, queue: false });
      return emit({ t: 'Select', id, add: shift });
    }
    if (hasUnitSelection(client)) return emit({ t: 'Command', x: wx, y: wy, target: id || undefined, queue: shift });
    if (hasProducerSelection(client)) return emit({ t: 'Rally', x: wx, y: wy, target: id || undefined });
    emit({ t: 'Select', id: id || null, add: shift });
  }

  protected longPressOther(x: number, y: number): void {
    const id = this.pick(x, y);
    if (!id) return;
    if (this.ctx.st.mode === 'normal' && isOwnProducer(this.ctx.client, id)) this.armRally(id, x, y);
    else this.openCard(id, x, y);
  }

  protected dragStartOther(x0: number, y0: number, long: boolean): boolean {
    return long ? this.startBox(x0, y0) : false;
  }
}
