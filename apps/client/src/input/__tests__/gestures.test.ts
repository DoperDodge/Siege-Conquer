// Pure gesture recognizers with synthetic pointer sequences and a fake clock (§17.3 thresholds).
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../game/settings';
import { GestureRecognizer, TapCounter, WheelAccumulator, gestureConfig, pinchZoomLevel, wheelPixels, type GestureHandler } from '../gestures';

/** Records every callback as a compact string. */
function recorder(): GestureHandler & { log: string[] } {
  const log: string[] = [];
  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    log,
    press: (x, y) => log.push(`press ${x},${y}`),
    tap: (x, y, c) => log.push(`tap ${x},${y} x${c}`),
    longPress: (x, y) => log.push(`long ${x},${y}`),
    longPressEnd: () => log.push('longEnd'),
    dragStart: (x0, y0, x, y, long) => log.push(`dragStart ${x0},${y0}→${x},${y}${long ? ' long' : ''}`),
    dragMove: (_x, _y, dx, dy) => log.push(`drag ${dx},${dy}`),
    dragEnd: () => log.push('dragEnd'),
    abort: () => log.push('abort'),
    pinchStart: () => log.push('pinchStart'),
    pinchMove: (ratio) => log.push(`pinch ${r(ratio)}`),
    pinchEnd: () => log.push('pinchEnd'),
    twoFingerTap: () => log.push('twoFingerTap'),
  };
}

function make(dpr = 1, over: Partial<typeof DEFAULT_SETTINGS> = {}) {
  const h = recorder();
  const rec = new GestureRecognizer(gestureConfig({ ...DEFAULT_SETTINGS, ...over }, dpr), h);
  return { h, rec };
}

describe('gestureConfig', () => {
  it('scales the drag threshold by devicePixelRatio (CSS px → physical px)', () => {
    expect(gestureConfig(DEFAULT_SETTINGS, 1).dragPx).toBe(6);
    expect(gestureConfig(DEFAULT_SETTINGS, 3).dragPx).toBe(18);
    expect(gestureConfig({ ...DEFAULT_SETTINGS, dragThresholdPx: 10 }, 2)).toMatchObject({ dragPx: 20, longPressMs: 350, doubleTapMs: 300, doubleTapPx: 80 });
  });
});

describe('GestureRecognizer: one finger', () => {
  it('a press that moves less than the threshold is a tap; more is a drag (physical px × dpr)', () => {
    const { h, rec } = make(2); // threshold 12 physical px
    rec.down(1, 100, 100, 0);
    rec.move(1, 111, 100, 20);
    rec.up(1, 111, 100, 60);
    expect(h.log).toEqual(['press 100,100', 'tap 111,100 x1']);
    h.log.length = 0;
    rec.down(2, 100, 100, 1000);
    rec.move(2, 113, 100, 1020);
    rec.move(2, 120, 104, 1040);
    rec.up(2, 120, 104, 1060);
    expect(h.log).toEqual(['press 100,100', 'dragStart 100,100→113,100', 'drag 13,0', 'drag 7,4', 'dragEnd']);
  });

  it('fires the long-press on tick() after longPressMs while the finger is still down', () => {
    const { h, rec } = make();
    rec.down(1, 50, 60, 1000);
    rec.tick(1349);
    expect(h.log).toEqual(['press 50,60']);
    rec.tick(1350);
    expect(h.log.at(-1)).toBe('long 50,60');
    rec.tick(1500); // once only
    rec.up(1, 51, 60, 1600);
    expect(h.log).toEqual(['press 50,60', 'long 50,60', 'longEnd']);
  });

  it('a long hold released without a tick (stalled frame loop) is still a long-press, not a tap', () => {
    const { h, rec } = make();
    rec.down(1, 10, 10, 0);
    rec.up(1, 10, 10, 400);
    expect(h.log).toEqual(['press 10,10', 'long 10,10', 'longEnd']);
  });

  it('long-press then drag reports a long drag', () => {
    const { h, rec } = make();
    rec.down(1, 10, 10, 0);
    rec.tick(360);
    rec.move(1, 40, 10, 400);
    rec.up(1, 40, 10, 450);
    expect(h.log).toEqual(['press 10,10', 'long 10,10', 'dragStart 10,10→40,10 long', 'drag 30,0', 'dragEnd']);
  });

  it('honours Settings.longPressMs', () => {
    const { h, rec } = make(1, { longPressMs: 600 });
    rec.down(1, 0, 0, 0);
    rec.tick(500);
    rec.up(1, 0, 0, 550);
    expect(h.log).toEqual(['press 0,0', 'tap 0,0 x1']);
  });

  it('counts a double tap inside the window and near the first tap only', () => {
    const { h, rec } = make();
    const tap = (x: number, t: number) => {
      rec.down(1, x, 100, t);
      rec.up(1, x, 100, t + 50);
    };
    tap(100, 0);
    tap(104, 350); // 300 ms after the first release
    tap(104, 700); // a third tap starts a new chain
    tap(104, 1051); // 301 ms gap: too late
    tap(104, 1400);
    tap(300, 1500); // too far away
    expect(h.log.filter((s) => s.startsWith('tap'))).toEqual(['tap 100,100 x1', 'tap 104,100 x2', 'tap 104,100 x1', 'tap 104,100 x1', 'tap 104,100 x2', 'tap 300,100 x1']);
  });

  it('pointercancel aborts the gesture', () => {
    const { h, rec } = make();
    rec.down(1, 0, 0, 0);
    rec.move(1, 50, 0, 10);
    rec.cancel(1, 20);
    rec.up(1, 50, 0, 30);
    expect(h.log).toEqual(['press 0,0', 'dragStart 0,0→50,0', 'drag 50,0', 'abort']);
  });
});

describe('GestureRecognizer: two fingers', () => {
  it('two fingers landing together and lifting without moving = two-finger tap', () => {
    const { h, rec } = make();
    rec.down(1, 100, 100, 0);
    rec.down(2, 200, 100, 40);
    rec.up(1, 100, 100, 120);
    rec.up(2, 200, 100, 140);
    expect(h.log).toEqual(['press 100,100', 'abort', 'twoFingerTap']);
  });

  it('no two-finger tap when the second finger is late, the fingers moved, or they were held too long', () => {
    for (const [t2, move, up] of [
      [200, 0, 260],
      [40, 30, 140],
      [40, 0, 500],
    ]) {
      const { h, rec } = make();
      rec.down(1, 100, 100, 0);
      rec.down(2, 200, 100, t2);
      if (move) rec.move(2, 200 + move, 100, t2 + 10);
      rec.up(1, 100, 100, up);
      rec.up(2, 200 + move, 100, up + 10);
      expect(h.log).not.toContain('twoFingerTap');
    }
  });

  it('pinch reports the distance ratio and a second finger aborts a one-finger drag', () => {
    const { h, rec } = make();
    rec.down(1, 100, 100, 0);
    rec.move(1, 120, 100, 20); // one-finger drag (pan)
    rec.down(2, 220, 100, 300); // distance 100
    rec.move(2, 270, 100, 320); // 150 → ratio 1.5
    rec.move(1, 70, 100, 340); // 200 → ratio 2
    rec.up(2, 270, 100, 400);
    rec.move(1, 60, 100, 410); // one finger left: nothing
    rec.up(1, 60, 100, 420);
    expect(h.log).toEqual(['press 100,100', 'dragStart 100,100→120,100', 'drag 20,0', 'abort', 'pinchStart', 'pinch 1.5', 'pinch 2', 'pinchEnd']);
  });

  it('a third finger ends the gesture; nothing fires until every finger lifted', () => {
    const { h, rec } = make();
    rec.down(1, 0, 0, 0);
    rec.down(2, 100, 0, 10);
    rec.down(3, 200, 0, 20);
    rec.move(1, 50, 50, 30);
    rec.up(1, 50, 50, 40);
    rec.up(2, 100, 0, 50);
    rec.up(3, 200, 0, 60);
    expect(h.log).toEqual(['press 0,0', 'abort']);
    rec.down(4, 5, 5, 1000);
    rec.up(4, 5, 5, 1050);
    expect(h.log.at(-1)).toBe('tap 5,5 x1');
  });

  it('detach() hands the finger away without callbacks (joystick), and the next finger starts fresh', () => {
    const { h, rec } = make();
    rec.down(7, 10, 10, 0);
    expect(rec.detach()).toBe(7);
    expect(rec.owns(7)).toBe(false);
    rec.move(7, 80, 10, 10);
    rec.up(7, 80, 10, 20);
    rec.down(8, 300, 300, 30);
    rec.up(8, 300, 300, 60);
    expect(h.log).toEqual(['press 10,10', 'press 300,300', 'tap 300,300 x1']);
  });
});

describe('pinchZoomLevel', () => {
  it('snaps to integer zoom levels with hysteresis', () => {
    expect(pinchZoomLevel(2, 1.2, 2)).toBe(2); // 2.4 < boundary 2.45 × 1.08
    expect(pinchZoomLevel(2, 1.5, 2)).toBe(3);
    expect(pinchZoomLevel(2, 2.1, 3)).toBe(4);
    expect(pinchZoomLevel(2, 10, 2)).toBe(6); // ZOOM_MAX
    expect(pinchZoomLevel(3, 0.62, 3)).toBe(2);
    // Hysteresis: back at the start ratio after stepping up stays at the new level until well past the boundary.
    expect(pinchZoomLevel(2, 1.25, 3)).toBe(3);
    expect(pinchZoomLevel(2, 1.1, 3)).toBe(2);
  });

  it('pinching out past zoom 1 enters Tactical View (0) and back in leaves it', () => {
    expect(pinchZoomLevel(1, 0.7, 1)).toBe(1);
    expect(pinchZoomLevel(1, 0.6, 1)).toBe(0);
    expect(pinchZoomLevel(2, 0.3, 2)).toBe(0);
    expect(pinchZoomLevel(0, 1.4, 0)).toBe(0);
    expect(pinchZoomLevel(0, 1.6, 0)).toBe(1);
    expect(pinchZoomLevel(0, 4.4, 0)).toBe(2);
  });
});

describe('TapCounter', () => {
  it('needs the second press inside doubleTapMs of the first release', () => {
    const c = new TapCounter();
    const cfg = { doubleTapMs: 300, doubleTapPx: 24 };
    expect(c.tap(0, 0, 0, 80, cfg)).toBe(1);
    expect(c.tap(0, 0, 380, 420, cfg)).toBe(2);
    expect(c.tap(0, 0, 500, 550, cfg)).toBe(1);
    c.reset();
    expect(c.tap(0, 0, 600, 650, cfg)).toBe(1);
  });
});

describe('wheel', () => {
  it('converts deltaMode lines and pages to pixels', () => {
    expect(wheelPixels(3, 1, 800)).toBe(120);
    expect(wheelPixels(-1, 2, 800)).toBe(-800);
    expect(wheelPixels(53, 0, 800)).toBe(53);
  });

  it('one mouse notch = one integer zoom step; trackpad deltas accumulate; momentum is damped', () => {
    const w = new WheelAccumulator();
    expect(w.push(-100, false, 0)).toBe(1); // wheel up = zoom in
    expect(w.push(100, false, 1000)).toBe(-1);
    expect(w.push(30, false, 2000)).toBe(0);
    expect(w.push(30, false, 2010)).toBe(0);
    expect(w.push(45, false, 2020)).toBe(-1);
    expect(w.push(200, false, 2030)).toBe(0); // cooldown after a step
    expect(w.push(-30, false, 3000)).toBe(0);
    expect(w.push(30, false, 3010)).toBe(0); // direction change resets
    expect(w.push(-12, true, 4000)).toBe(0);
    expect(w.push(-12, true, 4010)).toBe(1); // ctrlKey pinch: smaller step
  });
});
