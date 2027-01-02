// Input after the end (§3.3, D-CLIENT-35): nothing while the last explosion or the results are up (those are DOM screens
// with buttons of their own), then only the camera while looking around the map.
import { describe, expect, it } from 'vitest';
import type { FinaleStage } from '../../game/finale';
import { ContinuousOutput } from '../continuous';
import { HoverTracker } from '../hover';
import { Joystick } from '../joystick';
import { KeyboardAdapter, type KeyIn } from '../keyboard';
import { MouseAdapter } from '../mouse';
import { TouchAdapter } from '../touch';
import { SCREEN_W, ptr, setup, types, type FixtureOptions } from './helpers';

function after(stage: FinaleStage, o: FixtureOptions = {}) {
  const f = setup(o);
  f.st.finale = { t0: 0, stage, won: true, winner: 0, blast: null };
  const hover = new HoverTracker();
  const keyboard = new KeyboardAdapter(f.ctx, { aim: () => false, abortDrag: () => false });
  const joystick = new Joystick(f.st);
  const out = new ContinuousOutput(f.ctx, keyboard, hover, joystick);
  const key = (code: string, m: Partial<KeyIn> = {}) => keyboard.keyDown({ code, key: '', repeat: false, shift: false, ctrl: false, alt: false, meta: false, typing: false, t: f.clock.t, ...m });
  return { ...f, hover, keyboard, out, key };
}

/** Every key a match uses that must do nothing any more. */
const DEAD = ['KeyG', 'KeyH', 'KeyX', 'KeyZ', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'Space', 'Backspace', 'Digit1'];

describe('keyboard', () => {
  it('leaves every key to the page during the explosion and over the results', () => {
    for (const stage of ['cut', 'results'] as const) {
      const t = after(stage);
      for (const code of [...DEAD, 'Enter', 'Escape', 'Tab', 'KeyM', 'KeyW', 'ArrowLeft']) expect(t.key(code), code).toBe(false);
      t.out.update(16, true);
      expect(t.take()).toEqual([]);
    }
  });

  it('looking around: the camera, the Tactical View, chat and back to the results', () => {
    const t = after('look');
    for (const code of DEAD) t.key(code);
    expect(t.take()).toEqual([]);
    t.key('KeyM');
    t.key('Enter');
    t.key('Escape');
    expect(types(t.take())).toEqual(['ToggleOverlay', 'OpenChat', 'Cancel']);
  });

  it('the arrows and the flight keys pan at the same speed, twice as fast with Boost', () => {
    const pan = (...codes: string[]) => {
      const t = after('look');
      for (const c of codes) t.key(c);
      t.out.update(100, true);
      const list = t.take();
      expect(types(list)).toEqual(['Pan']);
      return list[0] as { dx: number; dy: number };
    };
    const right = pan('ArrowRight');
    expect(right.dx).toBeGreaterThan(0);
    expect(pan('KeyD')).toEqual(right);
    expect(pan('ArrowRight', 'KeyD')).toEqual(right);
    expect(pan('KeyD', 'ShiftLeft').dx).toBeCloseTo(2 * right.dx);
    expect(pan('KeyW').dy).toBeCloseTo(-right.dx);
  });

  it('pushing the mouse against the edge pans only while looking around', () => {
    for (const stage of ['cut', 'results', 'look'] as const) {
      const t = after(stage, { settings: { edgePanSpeed: 5 } });
      t.hover.setPointer('mouse', SCREEN_W - 1, 300);
      t.out.update(100, true);
      expect(types(t.take())).toEqual(stage === 'look' ? ['Pan'] : []);
    }
  });
});

describe('mouse', () => {
  it('drags the map with any button and never selects or orders', () => {
    for (const button of [0, 1, 2]) {
      const t = after('look');
      const m = new MouseAdapter(t.ctx);
      const a = t.tile(12, 10);
      const ev = (x: number, y: number, b: number) => ptr('mouse', 1, x, y, t.clock.t, { button: b, buttons: [1, 4, 2][button] });
      m.down(ev(a.x, a.y, button));
      m.up(ev(a.x, a.y, button));
      expect(t.take()).toEqual([]);
      m.down(ev(a.x, a.y, button));
      m.move(ev(a.x + 30, a.y - 10, -1));
      m.up(ev(a.x + 30, a.y - 10, button));
      const s = t.ctx.scale();
      expect(t.take()).toEqual([{ t: 'Pan', dx: -30 / s, dy: 10 / s }]);
    }
  });
});

describe('touch', () => {
  it('drags and pinches the map; taps, long-presses and two-finger taps do nothing', () => {
    for (const layout of ['tablet', 'phone'] as const) {
      const t = after('look', { layout, settings: { touchFlight: 'joystick' } });
      const a = new TouchAdapter(t.ctx, t.hover);
      const at = t.tile(12, 10);
      const wait = (ms: number) => a.update((t.clock.t += ms));
      const p = (id: number, x: number, y: number) => ptr('touch', id, x, y, t.clock.t);
      // Tap, double tap, long press on a rifleman.
      for (const hold of [40, 40, 600]) {
        a.down(p(1, at.x, at.y));
        wait(hold);
        a.up(p(1, at.x, at.y));
        wait(30);
      }
      // Two-finger tap.
      a.down(p(1, 400, 300));
      a.down(p(2, 500, 300));
      wait(40);
      a.up(p(1, 400, 300));
      a.up(p(2, 500, 300));
      wait(400);
      expect(t.take()).toEqual([]);
      // Drags from both halves of the screen (one of them is the joystick's), short and long.
      for (const x of [200, SCREEN_W - 300]) {
        for (const hold of [16, 600]) {
          a.down(p(1, x, 300));
          wait(hold);
          for (let k = 1; k <= 4; k++) {
            a.move(p(1, x + 20 * k, 300));
            wait(16);
          }
          a.up(p(1, x + 80, 300));
          wait(400);
          const list = t.take();
          expect(new Set(types(list))).toEqual(new Set(['Pan']));
        }
      }
      expect(t.st.joystick).toBeNull();
      expect(t.st.dragBox).toBeNull();
    }
  });
});
