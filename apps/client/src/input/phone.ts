// Phone touch scheme (§17.4, Mindustry mobile scheme). One-finger drag pans and the commander follows
// the camera (the controller does the flying, flightMode 'follow_camera'); pinch zooms (touch.ts).
//
// Normal mode (the ship):
//  - tap an enemy → Command on it (nothing selected: the commander's priority target);
//  - tap ore → Command there (the commander mines it); with Settings.doubleTapToMine only a double tap;
//  - tap an own unit/structure → Select (compact command card / structure panel); empty ground → deselect;
//  - with soldiers selected, tap a transport or garrison that has room for one of them → they get in;
//  - long-press empty ground → ManualFire toward the finger while held (null on release);
//  - long-press a factory → select it, show its info card and arm its rally point: the next tap on
//    the map sets it (§17.4 Troops; scheme.ts);
//  - long-press anything else → info card.
// Building (plan-then-confirm, scheme.ts): tap adds a plan, tap a plan removes it, press-drag a plan
// shifts all pending plans, long-press + drag ≥ 3 tiles lays a line; ✓ / ✗ are HUD buttons.
// Deconstruct (sell) / repair mode: tap structures, or long-press + drag a rectangle.
// Command mode (units button): tap own units to toggle them in the selection, double-tap = all of that
// type on screen, long-press + drag = rectangle, tap ground = move, tap an enemy = attack (Command;
// the controller adds the Queue toggle), tap an own transport or garrison with room = the selected get
// in. One-finger drag still pans.
// Taps go through your own ship: it follows the camera, so it hovers over whatever you look at. A finger
// held on it opens its info card.
import { isForSelected, isHostile, isOreAt, isOwnProducer, isOwnUnit, isTargetingMode, relationOf, shiftHeld, targetAt, type Mods } from './context';
import { TouchScheme } from './scheme';

export class PhoneScheme extends TouchScheme {
  /** Manual fire is held (long-press on empty ground). */
  private aiming = false;
  private aimSx = 0;
  private aimSy = 0;
  private sentX = NaN;
  private sentY = NaN;

  tap(x: number, y: number, count: 1 | 2, mods: Mods): void {
    const { st, client } = this.ctx;
    const emit = this.ctx.emit;
    const w = this.ctx.toWorld(x, y);
    const wx = w.x;
    const wy = w.y;
    if (this.aimTap(wx, wy)) return;
    if (this.rallyTap(wx, wy)) return;
    if (st.placement) return this.placeTap(wx, wy);
    const id = targetAt(this.ctx, wx, wy, this.slop);
    const queue = shiftHeld(st, mods.shift);
    if (isTargetingMode(st.mode)) return emit({ t: 'Command', x: wx, y: wy, target: id || undefined, queue });
    if (st.mode === 'sell' || st.mode === 'repair') return emit({ t: 'Select', id: id || null });
    if (st.mode === 'command') {
      if (id && isOwnUnit(client, id)) {
        if (count === 2) return emit({ t: 'SelectType', id, scope: 'screen', add: true });
        if (!isForSelected(client, id)) return emit({ t: 'Select', id, add: true });
      }
      return emit({ t: 'Command', x: wx, y: wy, target: id || undefined, queue });
    }
    // Normal mode: the commander, unless a tap has just selected somebody who can get in there.
    if (id && isForSelected(client, id)) return emit({ t: 'Command', x: wx, y: wy, target: id, queue });
    if (id && relationOf(client, id) === 'own') return emit({ t: 'Select', id });
    if (id && isHostile(client, id)) return emit({ t: 'Command', x: wx, y: wy, target: id, queue });
    if (isOreAt(client, wx, wy) && (count === 2 || !st.settings.doubleTapToMine)) return emit({ t: 'Command', x: wx, y: wy, queue });
    emit({ t: 'Select', id: id || null });
  }

  protected longPressOther(x: number, y: number): void {
    const { st, client } = this.ctx;
    const id = this.pick(x, y);
    if (st.mode === 'normal') {
      if (id && isOwnProducer(client, id)) {
        this.ctx.emit({ t: 'Select', id });
        this.armRally(id, x, y);
        return;
      }
      if (!id) {
        this.aiming = true;
        this.aimSx = x;
        this.aimSy = y;
        this.sentX = this.sentY = NaN;
        this.hover.setTouch(x, y);
        this.sendAim();
        return;
      }
    }
    if (id) this.openCard(id, x, y);
  }

  protected dragStartOther(x0: number, y0: number, long: boolean): boolean {
    if (this.aiming) {
      this.drag = 'aim';
      return true;
    }
    if (!long) return false;
    const mode = this.ctx.st.mode;
    if (mode === 'command' || mode === 'sell' || mode === 'repair') return this.startBox(x0, y0);
    return false;
  }

  protected override aimMove(x: number, y: number): void {
    this.aimSx = x;
    this.aimSy = y;
    this.hover.setTouch(x, y);
    this.sendAim();
  }

  protected override aimEnd(): void {
    this.stopAim();
  }

  protected override longPressEndOther(): void {
    this.stopAim();
  }

  /** The world point under a still finger moves when the camera does: keep the aim on it. */
  override update(): void {
    if (this.aiming) this.sendAim();
  }

  private sendAim(): void {
    const w = this.ctx.toWorld(this.aimSx, this.aimSy);
    const x = Math.round(w.x);
    const y = Math.round(w.y);
    if (x === this.sentX && y === this.sentY) return;
    this.sentX = x;
    this.sentY = y;
    this.ctx.emit({ t: 'ManualFire', x, y });
  }

  private stopAim(): void {
    if (!this.aiming) return;
    this.aiming = false;
    this.hover.clearTouch();
    this.ctx.emit({ t: 'ManualFire', x: null, y: null });
  }
}
