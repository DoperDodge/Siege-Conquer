// Interpolation math (§21.7): ~100 ms behind the newest snapshot, whole-pixel output.
import { describe, expect, it } from 'vitest';
import { INTERP_DELAY_MS, SnapshotTimeline, lerpPx } from '../interp';

const out = { x: 0, y: 0 };
const PX = 256;

describe('SnapshotTimeline', () => {
  it('lerps in sub-units and rounds to whole native pixels', () => {
    expect(lerpPx(0, 10 * PX, 0.5)).toBe(5);
    expect(lerpPx(0, 3 * PX, 0.5)).toBe(2); // 1.5 px → 2 (Math.round)
    expect(lerpPx(100 * PX, 0, 0.25)).toBe(75);
    expect(Number.isInteger(lerpPx(7, 1234567, 0.3333))).toBe(true);
  });

  it('renders INTERP_DELAY_MS behind the newest snapshot', () => {
    const tl = new SnapshotTimeline();
    // Snapshots at ticks 10, 11, 12 arriving exactly every 50 ms.
    tl.push(10, 1000, [{ id: 1, x: 0, y: 0 }]);
    tl.push(11, 1050, [{ id: 1, x: 20 * PX, y: 0 }]);
    tl.push(12, 1100, [{ id: 1, x: 40 * PX, y: 10 * PX }]);
    // At t = 1100 the render time is 1000 → tick 10.
    expect(tl.renderTick(1100)).toBeCloseTo(12 - INTERP_DELAY_MS / 50);
    // Halfway between tick 10 and 11.
    const rt = tl.renderTick(1125);
    expect(rt).toBeCloseTo(10.5);
    expect(tl.sample(1, rt, out)).toBe(true);
    expect(out).toEqual({ x: 10, y: 0 });
    // Between 11 and 12 at 75%.
    expect(tl.sample(1, 11.75, out)).toBe(true);
    expect(out).toEqual({ x: 35, y: 8 }); // y = 7.5 → 8
  });

  it('clamps to the buffered range and never extrapolates', () => {
    const tl = new SnapshotTimeline();
    tl.push(5, 0, [{ id: 1, x: 0, y: 0 }]);
    tl.push(6, 50, [{ id: 1, x: 16 * PX, y: 0 }]);
    expect(tl.renderTick(10_000)).toBe(6);
    expect(tl.renderTick(-10_000)).toBe(5);
    tl.sample(1, tl.renderTick(10_000), out);
    expect(out.x).toBe(16);
  });

  it('handles entering, leaving and teleporting entities', () => {
    const tl = new SnapshotTimeline();
    tl.push(1, 0, [{ id: 1, x: 0, y: 0 }]);
    tl.push(2, 50, [
      { id: 1, x: 100 * 4096, y: 0 }, // teleport (> 6 tiles per tick)
      { id: 2, x: 32 * PX, y: 32 * PX }, // entered at tick 2
    ]);
    tl.sample(1, 1.25, out);
    expect(out.x).toBe(0); // snaps instead of sliding: before the midpoint keep the old position
    tl.sample(1, 1.75, out);
    expect(out.x).toBe(1600);
    expect(tl.sample(2, 1.5, out)).toBe(true);
    expect(out).toEqual({ x: 32, y: 32 });
    expect(tl.sample(99, 1.5, out)).toBe(false);
    tl.push(3, 100, []); // id 2 left
    expect(tl.sample(2, 2.5, out)).toBe(true); // holds last known position until it's gone from both frames
    expect(out).toEqual({ x: 32, y: 32 });
  });

  it('re-anchors after a pause / speed change and freezes while paused', () => {
    const tl = new SnapshotTimeline();
    tl.push(1, 0, [{ id: 1, x: 0, y: 0 }]);
    tl.push(2, 50, [{ id: 1, x: 0, y: 0 }]);
    tl.setPaused(true, 60);
    const frozen = tl.renderTick(60);
    expect(tl.renderTick(5000)).toBe(frozen);
    tl.setPaused(false, 5000);
    tl.setTickMs(12.5); // 4×
    tl.push(3, 5000, [{ id: 1, x: 0, y: 0 }]);
    tl.push(4, 5012.5, [{ id: 1, x: 0, y: 0 }]);
    expect(tl.renderTick(5012.5 + INTERP_DELAY_MS)).toBeCloseTo(4);
  });
});
