// Floating virtual joystick for touch commander flight (§17.3 "Option: floating virtual joystick on
// the left thumb"; Settings.touchFlight === 'joystick'). A one-finger drag that starts in the
// joystick half of the screen (left; right in left-handed mode, §17.4 "mirrors everything") drops the
// base where the finger landed and the knob follows the finger, clamped to the radius. Input writes
// ClientState.joystick (screen px) and the fly vector; the HUD draws base + knob.
import type { ClientState } from '../game/state';

/**
 * Knob travel in HUD px (× hudScale = physical px): full thrust exactly where the HUD's drawn knob
 * stops (hud/popups.ts: base radius 30, knob radius 11, travel 30 − 11 + 2 = 21).
 */
export const JOYSTICK_RADIUS_HUD_PX = 21;
/** Fraction of the radius that counts as centred (no thrust). */
export const JOYSTICK_DEADZONE = 0.15;

/** The joystick zone: the left half of the screen, or the right half in left-handed mode. */
export function inJoystickZone(st: ClientState, sx: number): boolean {
  return st.settings.leftHanded ? sx >= st.screen.w / 2 : sx < st.screen.w / 2;
}

export function joystickRadius(st: ClientState): number {
  return JOYSTICK_RADIUS_HUD_PX * st.hudScale;
}

/**
 * Knob position and fly vector for a finger at (x, y) on a base at (cx, cy) with radius r. The knob
 * is clamped to the circle; the vector has length 0..1 with the dead zone removed (rescaled so the
 * thrust starts at 0 just outside it).
 */
export function joystickVector(cx: number, cy: number, x: number, y: number, r: number, out: { kx: number; ky: number; fx: number; fy: number }): typeof out {
  const dx = x - cx;
  const dy = y - cy;
  const d = Math.hypot(dx, dy);
  const k = d > r ? r / d : 1;
  out.kx = cx + dx * k;
  out.ky = cy + dy * k;
  const m = Math.min(1, d / Math.max(1, r));
  if (m <= JOYSTICK_DEADZONE || d === 0) {
    out.fx = out.fy = 0;
    return out;
  }
  const s = (m - JOYSTICK_DEADZONE) / (1 - JOYSTICK_DEADZONE) / d;
  out.fx = dx * s;
  out.fy = dy * s;
  return out;
}

export class Joystick {
  active = false;
  /** Current fly vector (−1..1 per axis). */
  fx = 0;
  fy = 0;
  private readonly view = { cx: 0, cy: 0, x: 0, y: 0 };
  private readonly v = { kx: 0, ky: 0, fx: 0, fy: 0 };

  constructor(private readonly st: ClientState) {}

  start(cx: number, cy: number, x: number, y: number): void {
    this.active = true;
    this.view.cx = Math.round(cx);
    this.view.cy = Math.round(cy);
    this.move(x, y);
  }

  move(x: number, y: number): void {
    if (!this.active) return;
    joystickVector(this.view.cx, this.view.cy, x, y, joystickRadius(this.st), this.v);
    this.view.x = Math.round(this.v.kx);
    this.view.y = Math.round(this.v.ky);
    this.fx = this.v.fx;
    this.fy = this.v.fy;
    this.st.joystick = this.view;
  }

  end(): void {
    if (!this.active) return;
    this.active = false;
    this.fx = this.fy = 0;
    if (this.st.joystick === this.view) this.st.joystick = null;
  }
}
