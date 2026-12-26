// Continuous per-frame intents (input.update(dt), §17.1):
//  - commander flight: FlyVector + Boost from held keys (Commander preset) or the touch joystick,
//    emitted only when they change (the controller keeps the last vector);
//  - camera panning from held arrow keys (optional WASD in Classic) and the screen edge (mouse only,
//    Settings.edgePanSpeed; 0 turns edge panning off), scaled by dt and by the zoom so the map moves
//    at the same screen speed at every zoom level. Out of the match (§13.10) or after the end (§3.3) there
//    is no ship to fly, so the flight keys pan too, twice as fast with Boost.
import { finaleCovers } from '../game/finale';
import { lookOnly, mapStill } from '../game/state';
import { cssPx, type InputContext } from './context';
import type { HoverTracker } from './hover';
import type { Joystick } from './joystick';
import type { KeyboardAdapter } from './keyboard';

/** Pan speed in CSS px per second: base (edgePanSpeed 0, arrows only) plus a step per setting level. */
export const PAN_BASE_CSS_PER_S = 240;
export const PAN_STEP_CSS_PER_S = 96;
/** The edge zone that pans, in CSS px from each screen edge. */
export const EDGE_PAN_CSS = 8;

export function panSpeedCssPerS(edgePanSpeed: number): number {
  return PAN_BASE_CSS_PER_S + PAN_STEP_CSS_PER_S * Math.max(0, Math.min(10, edgePanSpeed));
}

export class ContinuousOutput {
  private sentX = 0;
  private sentY = 0;
  private sentBoost = false;
  private readonly fly = { x: 0, y: 0, boost: false };
  private readonly keys = { x: 0, y: 0 };

  constructor(
    private readonly ctx: InputContext,
    private readonly keyboard: KeyboardAdapter,
    private readonly hover: HoverTracker,
    private readonly joystick: Joystick,
  ) {}

  /** @param focused the page has keyboard focus (no edge panning behind another window). */
  update(dtMs: number, focused: boolean): void {
    this.flight();
    this.pan(dtMs, focused);
  }

  /** Release the commander (blur, destroy). */
  stop(): void {
    this.send(0, 0, false);
  }

  private flight(): void {
    if (lookOnly(this.ctx.st)) return this.send(0, 0, false);
    let x: number;
    let y: number;
    let boost: boolean;
    if (this.joystick.active) {
      x = this.joystick.fx;
      y = this.joystick.fy;
      boost = false;
    } else {
      const f = this.keyboard.fly(this.fly);
      x = f.x;
      y = f.y;
      boost = f.boost;
    }
    this.send(x, y, boost);
  }

  private send(x: number, y: number, boost: boolean): void {
    if (x !== this.sentX || y !== this.sentY) {
      this.sentX = x;
      this.sentY = y;
      this.ctx.emit({ t: 'FlyVector', x, y });
    }
    if (boost !== this.sentBoost) {
      this.sentBoost = boost;
      this.ctx.emit({ t: 'Boost', on: boost });
    }
  }

  private pan(dtMs: number, focused: boolean): void {
    const st = this.ctx.st;
    if (dtMs <= 0 || st.menuOpen || finaleCovers(st.finale)) return;
    const k = this.keyboard.pan(this.keys);
    let px = k.x;
    let py = k.y;
    let fast = 1;
    if (lookOnly(st)) {
      const f = this.keyboard.fly(this.fly);
      px = Math.sign(px + f.x);
      py = Math.sign(py + f.y);
      if (f.boost) fast = 2;
    }
    // With the whole map on screen there is nothing beyond the edge (D-CLIENT-46).
    if (st.settings.edgePanSpeed > 0 && focused && this.hover.mouseInside && !mapStill(st)) {
      const e = cssPx(this.ctx, EDGE_PAN_CSS);
      const { w, h } = st.screen;
      if (this.hover.px < e) px = -1;
      else if (this.hover.px >= w - e) px = 1;
      if (this.hover.py < e) py = -1;
      else if (this.hover.py >= h - e) py = 1;
    }
    if (!px && !py) return;
    const n = px && py ? Math.SQRT1_2 : 1;
    const worldPx = (cssPx(this.ctx, panSpeedCssPerS(st.settings.edgePanSpeed)) / this.ctx.scale()) * (dtMs / 1000) * n * fast;
    this.ctx.emit({ t: 'Pan', dx: px * worldPx, dy: py * worldPx });
  }
}
