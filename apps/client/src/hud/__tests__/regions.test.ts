// Hit regions and the gesture classifier (§17.3 tap / double-tap / long-press / drag).
import { describe, expect, it } from 'vitest';
import { Gesture, Region, RegionSet, Z_BUTTON, Z_PANEL, Z_POPUP } from '../regions';

describe('RegionSet', () => {
  it('returns the topmost active region (z, then latest added)', () => {
    const set = new RegionSet();
    const panel = set.add(new Region('panel').set(0, 0, 100, 100));
    panel.z = Z_PANEL;
    const button = set.add(new Region('button', { tap: () => {} }).set(10, 10, 20, 20));
    button.z = Z_BUTTON;
    const popup = set.add(new Region('popup').set(15, 15, 50, 50));
    popup.z = Z_POPUP;
    expect(set.at(5, 5)).toBe(panel);
    expect(set.at(12, 12)).toBe(button);
    expect(set.at(20, 20)).toBe(popup);
    expect(set.at(150, 150)).toBeNull();
    popup.active = false;
    expect(set.at(20, 20)).toBe(button);
    expect(set.any(99.5, 99.5)).toBe(true);
    expect(set.any(100, 50)).toBe(false); // right edge is exclusive
  });

  it('ignores zero-size and inactive regions; clear() drops everything', () => {
    const set = new RegionSet();
    set.add(new Region('empty').set(0, 0, 0, 10));
    set.add(new Region('hidden').set(0, 0, 10, 10, false));
    expect(set.any(5, 5)).toBe(false);
    expect(set.size).toBe(2);
    set.clear();
    expect(set.size).toBe(0);
  });

  it('copies only handler keys from option bags', () => {
    const r = new Region('b', { tap: () => {}, ...({ z: undefined, label: 'X' } as object) });
    expect(r.z).toBe(0);
    expect(r.passive).toBe(false);
    expect(new Region('p').passive).toBe(true);
  });
});

describe('Gesture', () => {
  const cfg = { longPressMs: 350, doubleTapMs: 300, dragThreshold: 6 };
  const r = new Region('r').set(0, 0, 10, 10);
  const r2 = new Region('r2').set(20, 0, 10, 10);

  it('tap, then double-tap inside the window, then a fresh tap', () => {
    const g = new Gesture({ ...cfg });
    g.down(r, 1, 0, 0, 0);
    expect(g.up(100)).toBe('tap');
    g.down(r, 1, 0, 0, 200);
    expect(g.up(250)).toBe('double');
    g.down(r, 1, 0, 0, 400);
    expect(g.up(450)).toBe('tap');
    // Too slow for a double.
    g.down(r, 1, 0, 0, 900);
    expect(g.up(950)).toBe('tap');
  });

  it('double-tap needs the same region', () => {
    const g = new Gesture({ ...cfg });
    g.down(r, 1, 0, 0, 0);
    expect(g.up(50)).toBe('tap');
    g.down(r2, 1, 0, 0, 100);
    expect(g.up(150)).toBe('tap');
  });

  it('long-press fires once and suppresses the tap', () => {
    const g = new Gesture({ ...cfg });
    g.down(r, 1, 0, 0, 0);
    expect(g.pollLong(200)).toBe(false);
    expect(g.pollLong(360)).toBe(true);
    expect(g.pollLong(500)).toBe(false);
    expect(g.up(600)).toBe('none');
  });

  it('drag past the threshold reports deltas and cancels tap / long-press', () => {
    const g = new Gesture({ ...cfg });
    g.down(r, 1, 0, 0, 0);
    expect(g.move(3, 3)).toBeNull(); // under the threshold
    expect(g.move(10, 0)).toEqual({ dx: 10, dy: 0 });
    expect(g.move(12, 5)).toEqual({ dx: 2, dy: 5 });
    expect(g.pollLong(1000)).toBe(false);
    expect(g.up(1000)).toBe('none');
    expect(g.active).toBe(false);
  });

  it('cancel ends the gesture without a result', () => {
    const g = new Gesture({ ...cfg });
    g.down(r, 7, 0, 0, 0);
    expect(g.active).toBe(true);
    expect(g.pointerId).toBe(7);
    g.cancel();
    expect(g.active).toBe(false);
  });
});
