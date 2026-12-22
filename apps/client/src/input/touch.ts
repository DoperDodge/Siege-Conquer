// Touch adapter (§17.3 tablet, §17.4 phone) and, with `pencil`, the Apple Pencil adapter (§17.3).
// Owns the gesture recognizer (gestures.ts) and the gestures both layouts share:
//  - one-finger drag pans the camera (Pan in world px, so the map stays under the finger);
//  - pinch zooms by integer steps anchored at the fingers, pinching out past zoom 1 enters Tactical
//    View (§18.6), and moving both fingers pans;
//  - two-finger tap = Cancel (placement / mode / chat), or deselect when there is nothing to cancel;
//  - the floating joystick (Settings.touchFlight 'joystick'): a plain drag that starts in the
//    joystick half of the screen flies the commander; that finger then leaves the recognizer so the
//    other thumb can still tap, pan and pinch;
//  - the next press closes an open info card, and that tap does nothing else, unless the card is a
//    factory's whose long-press armed the rally point: then the tap sets it (scheme.ts).
// Out of the match (§13.10) or after the end (§3.3) there is only the map to look at: every drag pans, and a tap on the
// whole map (Tactical View) goes there. A long-press still pings, for a team mate you watch.
// Taps, long-presses and the other drags go to the layout's scheme (tablet.ts / phone.ts), picked
// when the first finger lands so a layout switch never changes the meaning of a gesture mid-way.
//
// Pencil: its own recognizer and schemes, so a finger can pan while the Pencil selects. Every Pencil
// drag is a "long" drag (box select, or a line at once while placing); lines and picks are precise.
import { flightMode, lookOnly } from '../game/state';
import { goThere, hasSomethingToCancel, type InputContext, type Mods, type PointerAdapter, type PointerIn } from './context';
import { GestureRecognizer, gestureConfig, pinchZoomLevel, type GestureHandler } from './gestures';
import type { HoverTracker } from './hover';
import { Joystick, inJoystickZone } from './joystick';
import { PhoneScheme } from './phone';
import type { TouchScheme } from './scheme';
import { TabletScheme } from './tablet';

export class TouchAdapter implements PointerAdapter, GestureHandler {
  readonly rec: GestureRecognizer;
  readonly tablet: TabletScheme;
  readonly phone: PhoneScheme;
  readonly joystick: Joystick;
  private scheme: TouchScheme;
  /** Pointer id driving the joystick (−1 = none). */
  private joyId = -1;
  /** The first finger landed in the joystick zone: a plain drag from it becomes the joystick. */
  private joyCandidate = false;
  private panning = false;
  private schemeDrag = false;
  /** This gesture's press closed the info card: its tap does nothing else. */
  private swallowTap = false;
  private pinchZoom0 = 1;
  private readonly mods: Mods = { shift: false, ctrl: false, alt: false };

  constructor(
    private readonly ctx: InputContext,
    hover: HoverTracker,
    readonly pencil = false,
  ) {
    const st = ctx.st;
    this.rec = new GestureRecognizer(gestureConfig(st.settings, st.screen.dpr), this);
    this.tablet = new TabletScheme(ctx, hover, pencil);
    this.phone = new PhoneScheme(ctx, hover, pencil);
    this.scheme = this.tablet;
    this.joystick = new Joystick(st);
  }

  // ------------------------------------------------------------------------------------------ pointers
  down(p: PointerIn): void {
    this.setMods(p);
    if (p.id === this.joyId) return;
    const st = this.ctx.st;
    if (this.rec.pointers === 0) {
      gestureConfig(st.settings, st.screen.dpr, this.rec.cfg);
      this.scheme = st.layout === 'phone' ? this.phone : this.tablet;
      this.swallowTap = false;
      const card = st.infoCard;
      if (card) {
        st.infoCard = null;
        this.swallowTap = !this.scheme.rallyArmed(card.id ?? -1);
      }
      this.joyCandidate = !this.pencil && !this.joystick.active && flightMode(st) === 'joystick' && inJoystickZone(st, p.x);
    }
    this.rec.down(p.id, p.x, p.y, p.t);
  }

  move(p: PointerIn): void {
    if (p.id === this.joyId) return this.joystick.move(p.x, p.y);
    this.setMods(p);
    this.rec.move(p.id, p.x, p.y, p.t);
  }

  up(p: PointerIn): void {
    if (p.id === this.joyId) return this.endJoystick();
    this.setMods(p);
    this.rec.up(p.id, p.x, p.y, p.t);
  }

  cancel(p: PointerIn): void {
    if (p.id === this.joyId) return this.endJoystick();
    this.rec.cancel(p.id, p.t);
  }

  update(now: number): void {
    this.rec.tick(now);
    this.scheme.update();
  }

  reset(): void {
    this.rec.reset();
    this.endJoystick();
  }

  // ------------------------------------------------------------------------------------------ gestures
  press(x: number, y: number): void {
    this.panning = this.schemeDrag = false;
    this.scheme.press(x, y);
  }

  tap(x: number, y: number, count: 1 | 2): void {
    if (lookOnly(this.ctx.st)) {
      const w = this.ctx.toWorld(x, y);
      return goThere(this.ctx, w.x, w.y);
    }
    if (this.swallowTap) {
      this.swallowTap = false;
      return;
    }
    this.scheme.tap(x, y, count, this.mods);
  }

  longPress(x: number, y: number): void {
    const st = this.ctx.st;
    if (lookOnly(st)) {
      const w = this.ctx.toWorld(x, y);
      if (st.spectate) this.ctx.emit({ t: 'Ping', x: w.x, y: w.y });
      return;
    }
    this.swallowTap = false;
    this.scheme.longPress(x, y);
  }

  longPressEnd(x: number, y: number): void {
    this.scheme.longPressEnd(x, y, this.mods);
  }

  dragStart(x0: number, y0: number, x: number, y: number, long: boolean): void {
    this.swallowTap = false;
    if (lookOnly(this.ctx.st)) {
      this.panning = true;
      return;
    }
    if (this.scheme.dragStart(x0, y0, x, y, long || this.pencil)) {
      this.schemeDrag = true;
      return;
    }
    if (this.pencil) {
      // "Pencil drag = box select" (§17.3) even where the layout has no box select of its own.
      this.scheme.startBox(x0, y0);
      this.schemeDrag = true;
      return;
    }
    if (this.joyCandidate && !long) {
      const id = this.rec.detach();
      if (id >= 0) {
        this.joyId = id;
        this.joystick.start(x0, y0, x, y);
        return;
      }
    }
    this.panning = true;
  }

  dragMove(x: number, y: number, dx: number, dy: number): void {
    if (this.schemeDrag) return this.scheme.dragMove(x, y);
    if (this.panning) this.pan(dx, dy);
  }

  dragEnd(x: number, y: number): void {
    if (this.schemeDrag) this.scheme.dragEnd(x, y, this.mods);
    this.schemeDrag = this.panning = false;
  }

  abort(): void {
    this.scheme.cancel();
    this.schemeDrag = this.panning = false;
  }

  pinchStart(): void {
    this.pinchZoom0 = this.ctx.st.camera.zoom;
  }

  pinchMove(ratio: number, cx: number, cy: number, dcx: number, dcy: number): void {
    if (dcx || dcy) this.pan(dcx, dcy);
    const z0 = this.ctx.st.camera.zoom;
    const z = pinchZoomLevel(this.pinchZoom0, ratio, z0);
    if (z !== z0) this.ctx.emit({ t: 'Zoom', delta: z - z0, anchorX: cx, anchorY: cy });
  }

  pinchEnd(): void {}

  twoFingerTap(): void {
    const st = this.ctx.st;
    if (lookOnly(st)) return;
    this.tablet.disarm();
    this.phone.disarm();
    st.infoCard = null;
    if (hasSomethingToCancel(st)) this.ctx.emit({ t: 'Cancel' });
    else this.ctx.emit({ t: 'Select', id: null });
  }

  // ------------------------------------------------------------------------------------------ internals
  /** Move the camera so the map follows a finger that moved by (dx, dy) screen px. */
  private pan(dx: number, dy: number): void {
    const s = this.ctx.scale();
    this.ctx.emit({ t: 'Pan', dx: -dx / s, dy: -dy / s });
  }

  private endJoystick(): void {
    this.joyId = -1;
    this.joystick.end();
  }

  private setMods(p: PointerIn): void {
    this.mods.shift = p.shift;
    this.mods.ctrl = p.ctrl;
    this.mods.alt = p.alt;
  }
}
