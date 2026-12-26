// Input once you are out of the match (§13.10, D-CLIENT-38): whom you watch, the camera, pings for a team mate, and
// nothing that plays.
import { describe, expect, it } from 'vitest';
import { ZOOM_TACTICAL } from '../../game/layout';
import { ContinuousOutput } from '../continuous';
import { HoverTracker } from '../hover';
import { Joystick } from '../joystick';
import { KeyboardAdapter, type KeyIn } from '../keyboard';
import { MouseAdapter } from '../mouse';
import { TouchAdapter } from '../touch';
import { HUD_W, SCREEN_W, fallen, ptr, setup, types, type FixtureOptions } from './helpers';

/** Watching player 1; players 3 and 2 come after them on the list. */
function out(o: FixtureOptions = {}) {
  const f = setup(o);
  fallen(f, 1, { options: [1, 3, 2].map((player) => ({ player, behind: 0 })) });
  if (o.settings?.preset) f.st.preset = o.settings.preset;
  const hover = new HoverTracker();
  const keyboard = new KeyboardAdapter(f.ctx, { aim: () => false, abortDrag: () => false });
  const cont = new ContinuousOutput(f.ctx, keyboard, hover, new Joystick(f.st));
  const key = (code: string, m: Partial<KeyIn> = {}) =>
    keyboard.keyDown({ code, key: code.startsWith('Key') ? code.slice(3).toLowerCase() : '', repeat: false, shift: false, ctrl: false, alt: false, meta: false, typing: false, t: f.clock.t, ...m });
  f.take();
  return { ...f, hover, keyboard, cont, key };
}

describe('keyboard', () => {
  it('Q and E go through the players, 1 to 0 pick one off the list', () => {
    const t = out();
    for (const code of ['KeyQ', 'KeyE', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit0']) t.key(code);
    // There is no fourth and no tenth.
    expect(t.take()).toEqual([{ t: 'Spectate', step: -1 }, { t: 'Spectate', step: 1 }, { t: 'Spectate', player: 1 }, { t: 'Spectate', player: 3 }, { t: 'Spectate', player: 2 }]);
  });

  it('keeps the camera, the map, the scoreboard, the chat and the menu', () => {
    const t = out();
    for (const code of ['KeyF', 'Space', 'Home', 'Backspace', 'KeyM', 'Tab', 'Enter', 'Escape']) expect(t.key(code), code).toBe(true);
    expect(types(t.take())).toEqual(['CameraFollow', 'SnapToCommander', 'JumpCore', 'JumpAlert', 'ToggleOverlay', 'ToggleOverlay', 'OpenChat', 'Cancel']);
  });

  it('nothing else: no orders, building, powers or control groups, in either preset', () => {
    for (const preset of ['commander', 'classic'] as const) {
      const t = out({ settings: { preset } });
      // The open tab has Riflemen on R and a Barracks on B: Classic's cameo letters are off too.
      t.st.sidebar.tab = 'INF';
      for (const code of ['KeyR', 'KeyB', 'KeyG', 'KeyH', 'KeyX', 'KeyZ', 'KeyV', 'KeyC', 'KeyT', 'KeyN', 'KeyP', 'KeyL', 'KeyU', 'KeyJ', 'KeyK', 'KeyY', 'F1', 'F2', 'F3']) t.key(code);
      t.key('Digit1', { ctrl: true });
      const list = types(t.take()).filter((x) => x !== 'Spectate' && x !== 'CameraFollow' && x !== 'ToggleOverlay');
      expect(list, preset).toEqual([]);
    }
  });

  it('X, Y and Z vote on where the next cache lands while a vote is on, by the letter on the key (D-CLIENT-47)', () => {
    const t = out();
    const vote = (n: number) => fallen(t, 1, {}, (v) => (v.you.vote = { until: 900, zones: [1, 2, 3].slice(0, n).map((i) => ({ x: i, y: i, votes: 0 })), mine: -1 }));
    for (const code of ['KeyX', 'KeyY', 'KeyZ']) t.key(code);
    expect(t.take()).toEqual([]);
    vote(3);
    for (const code of ['KeyX', 'KeyY', 'KeyZ']) expect(t.key(code), code).toBe(true);
    // A German keyboard has its Z where others have their Y.
    t.key('KeyY', { key: 'z' });
    t.key('KeyZ', { key: 'Y', shift: true });
    expect(t.take()).toEqual([0, 1, 2, 2, 1].map((zone) => ({ t: 'Vote', zone })));
    t.key('KeyX', { repeat: true });
    t.key('KeyX', { ctrl: true });
    t.key('KeyA');
    vote(2);
    t.key('KeyZ');
    expect(t.take()).toEqual([]);
    // Q and E are still there for something else.
    t.key('KeyQ');
    expect(t.take()).toEqual([{ t: 'Spectate', step: -1 }]);
  });

  it('while you play X, Y and Z stay what they are, vote or not', () => {
    const f = setup();
    const keyboard = new KeyboardAdapter(f.ctx, { aim: () => false, abortDrag: () => false });
    const v = f.client.view!;
    f.transport.views.emit({ ...v, tick: v.tick + 1, events: [], you: { ...v.you, vote: { until: 900, zones: [{ x: 1, y: 1, votes: 0 }], mine: -1 } } });
    f.take();
    keyboard.keyDown({ code: 'KeyX', key: 'x', repeat: false, shift: false, ctrl: false, alt: false, meta: false, typing: false, t: f.clock.t });
    expect(types(f.take())).not.toContain('Vote');
  });

  it('there is no ship to fly: the flight keys pan as the arrows do', () => {
    const pan = (code: string) => {
      const t = out();
      t.key(code);
      t.cont.update(100, true);
      const list = t.take();
      expect(types(list), code).toEqual(['Pan']);
      return list[0];
    };
    expect(pan('KeyD')).toEqual(pan('ArrowRight'));
    expect(pan('KeyW')).toEqual(pan('ArrowUp'));
  });

  it('a ship under way stops when you fall', () => {
    const f = setup();
    const hover = new HoverTracker();
    const keyboard = new KeyboardAdapter(f.ctx, { aim: () => false, abortDrag: () => false });
    const cont = new ContinuousOutput(f.ctx, keyboard, hover, new Joystick(f.st));
    keyboard.keyDown({ code: 'KeyD', key: 'd', repeat: false, shift: false, ctrl: false, alt: false, meta: false, typing: false, t: f.clock.t });
    cont.update(16, true);
    expect(f.take()).toMatchObject([{ t: 'FlyVector', x: 1, y: 0 }]);
    fallen(f, 0);
    cont.update(16, true);
    expect(f.take()).toMatchObject([{ t: 'FlyVector', x: 0, y: 0 }, { t: 'Pan' }]);
  });
});

describe('mouse', () => {
  it('drags the map with any button; a click that wobbles is still a click', () => {
    for (const button of [0, 1, 2]) {
      const t = out();
      const m = new MouseAdapter(t.ctx);
      const a = t.tile(12, 10); // a rifleman stands here
      const ev = (x: number, y: number, b: number) => ptr('mouse', 1, x, y, t.clock.t, { button: b, buttons: [1, 4, 2][button] });
      const s = t.ctx.scale();
      m.down(ev(a.x, a.y, button));
      m.move(ev(a.x + 2, a.y + 2, -1));
      m.up(ev(a.x + 2, a.y + 2, button));
      // The left button waits for a real drag; the others pan at once.
      expect(t.take()).toEqual(button ? [{ t: 'Pan', dx: -2 / s, dy: -2 / s }] : []);
      m.down(ev(a.x, a.y, button));
      m.move(ev(a.x + 30, a.y - 10, -1));
      m.move(ev(a.x + 31, a.y - 10, -1));
      m.up(ev(a.x + 31, a.y - 10, button));
      const list = t.take() as { t: string; dx: number; dy: number }[];
      expect(new Set(types(list as never))).toEqual(new Set(['Pan']));
      expect([list.reduce((n, i) => n + i.dx, 0), list.reduce((n, i) => n + i.dy, 0)].map((v) => Math.round(v * s))).toEqual([-31, 10]);
      expect(t.st.dragBox).toBeNull();
    }
  });

  it('a click on the whole map goes there, zoomed in; on the close map it does nothing', () => {
    const click = (t: ReturnType<typeof out>, at: { x: number; y: number }, extra = {}) => {
      const m = new MouseAdapter(t.ctx);
      m.down(ptr('mouse', 1, at.x, at.y, t.clock.t, extra));
      m.up(ptr('mouse', 1, at.x, at.y, t.clock.t, { buttons: 0, ...extra }));
      return t.take();
    };
    const near = out();
    expect(click(near, near.tile(12, 10))).toEqual([]);
    const map = out({ zoom: ZOOM_TACTICAL });
    const at = map.tile(30, 20);
    const w = map.ctx.toWorld(at.x, at.y);
    expect(click(map, at)).toEqual([{ t: 'PanTo', x: w.x, y: w.y }, { t: 'ToggleOverlay', overlay: 'tactical', on: false }]);
    // Alt+click points something out, on either.
    for (const t of [near, map]) {
      const p = t.tile(30, 20);
      const q = t.ctx.toWorld(p.x, p.y);
      expect(click(t, p, { alt: true })).toEqual([{ t: 'Ping', x: q.x, y: q.y }]);
    }
  });

  it('the wheel zooms over the map and does nothing over the HUD, which has no build list', () => {
    const t = out();
    const m = new MouseAdapter(t.ctx);
    m.wheel(300, 200, -100, 0, false, 1000);
    m.wheel(SCREEN_W - HUD_W / 2, 200, 100, 0, false, 2000);
    expect(t.take()).toEqual([{ t: 'Zoom', delta: 1, anchorX: 300, anchorY: 200 }]);
  });
});

describe('touch', () => {
  for (const layout of ['tablet', 'phone'] as const) {
    it(`${layout}: drags pan anywhere, a long-press pings, taps do nothing on the close map`, () => {
      const t = out({ layout, settings: { touchFlight: 'joystick' } });
      const a = new TouchAdapter(t.ctx, t.hover);
      const at = t.tile(12, 10);
      const w = t.ctx.toWorld(at.x, at.y);
      const wait = (ms: number) => a.update((t.clock.t += ms));
      const p = (id: number, x: number, y: number) => ptr('touch', id, x, y, t.clock.t);
      const tap = (hold: number) => {
        a.down(p(1, at.x, at.y));
        wait(hold);
        a.up(p(1, at.x, at.y));
        wait(400);
      };
      tap(40);
      expect(t.take()).toEqual([]);
      tap(600);
      expect(t.take()).toEqual([{ t: 'Ping', x: w.x, y: w.y }]);
      // Two fingers: a tap cancels nothing, there is nothing to cancel.
      a.down(p(1, 400, 300));
      a.down(p(2, 500, 300));
      wait(40);
      a.up(p(1, 400, 300));
      a.up(p(2, 500, 300));
      wait(400);
      expect(t.take()).toEqual([]);
      for (const x of [200, SCREEN_W - 400]) {
        a.down(p(1, x, 300));
        wait(16);
        for (let k = 1; k <= 4; k++) {
          a.move(p(1, x + 20 * k, 300));
          wait(16);
        }
        a.up(p(1, x + 80, 300));
        wait(400);
        expect(new Set(types(t.take()))).toEqual(new Set(['Pan']));
      }
      expect([t.st.joystick, t.st.dragBox]).toEqual([null, null]);
    });

    it(`${layout}: a tap on the whole map goes there`, () => {
      const t = out({ layout, zoom: ZOOM_TACTICAL });
      const a = new TouchAdapter(t.ctx, t.hover);
      const at = t.tile(30, 20);
      const w = t.ctx.toWorld(at.x, at.y);
      a.down(ptr('touch', 1, at.x, at.y, t.clock.t));
      a.update((t.clock.t += 40));
      a.up(ptr('touch', 1, at.x, at.y, t.clock.t));
      a.update((t.clock.t += 400));
      expect(t.take()).toEqual([{ t: 'PanTo', x: w.x, y: w.y }, { t: 'ToggleOverlay', overlay: 'tactical', on: false }]);
    });
  }

  it('looking around after the end works the same, without the pings', () => {
    const t = setup({ layout: 'phone', zoom: ZOOM_TACTICAL });
    t.st.finale = { t0: 0, stage: 'look', won: true, winner: 0, blast: null };
    const a = new TouchAdapter(t.ctx, new HoverTracker());
    const at = t.tile(30, 20);
    for (const hold of [600, 40]) {
      a.down(ptr('touch', 1, at.x, at.y, t.clock.t));
      a.update((t.clock.t += hold));
      a.up(ptr('touch', 1, at.x, at.y, t.clock.t));
      a.update((t.clock.t += 400));
    }
    expect(types(t.take())).toEqual(['PanTo', 'ToggleOverlay']);
    const m = new MouseAdapter(t.ctx);
    m.down(ptr('mouse', 1, at.x, at.y, t.clock.t, { alt: true }));
    m.up(ptr('mouse', 1, at.x, at.y, t.clock.t, { alt: true, buttons: 0 }));
    expect(t.take()).toEqual([]);
  });
});
