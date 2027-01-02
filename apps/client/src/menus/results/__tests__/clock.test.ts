// The moment the post-match screen shows (D-CLIENT-36): played by the timelapse, pointed at on the graph.
import { describe, expect, it, vi } from 'vitest';
import { MatchClock, NUDGE } from '../clock';

const stops = Array.from({ length: 12 }, (_, i) => (i + 1) * 10);
const make = () => new MatchClock(-10, 120, 5, stops);
const run = (c: MatchClock, ms: number) => {
  for (let t = 0; t < ms; t += 20) c.advance(20);
};

describe('match clock', () => {
  it('starts at the end, with the match as a whole and nothing picked out', () => {
    const c = make();
    expect([c.now, c.whole, c.stop, c.playing, c.fresh]).toEqual([120, true, -1, false, true]);
  });

  it('plays from the opening to the end in the time given, and rests there', () => {
    const c = make();
    c.play();
    expect([c.now, c.playing, c.fresh]).toEqual([-10, true, false]);
    expect(c.stop).toBe(0);
    run(c, 2400);
    expect(c.now).toBeCloseTo(52.4, 5);
    expect(c.stop).toBe(4);
    run(c, 2700);
    expect([c.now, c.playing, c.whole, c.stop]).toEqual([120, false, true, -1]);
  });

  it('goes on where it was paused, and starts over from the end', () => {
    const c = make();
    c.play();
    run(c, 1000);
    c.toggle();
    const at = c.now;
    run(c, 1000);
    expect(c.now).toBe(at);
    c.toggle();
    run(c, 100);
    expect(c.now).toBeGreaterThan(at);
    c.seek(999);
    expect(c.whole).toBe(true);
    c.toggle();
    expect(c.now).toBe(-10);
  });

  it('does not jump ahead after a long gap between frames', () => {
    const c = make();
    c.play();
    c.advance(60_000);
    expect(c.now).toBeLessThan(-7);
  });

  it('waits while the graph is pointed at, then goes on from where it was', () => {
    const c = make();
    c.play();
    run(c, 1000);
    const at = c.now;
    c.point(90);
    expect([c.now, c.stop, c.playing]).toEqual([90, 8, true]);
    run(c, 1000);
    expect(c.now).toBe(90);
    c.point(null);
    expect(c.now).toBe(at);
    run(c, 20);
    expect(c.now).toBeGreaterThan(at);
  });

  it('shows a pointed-at moment of a match seen as a whole, and the whole again after', () => {
    const c = make();
    c.point(40);
    expect([c.whole, c.stop, c.fresh]).toEqual([false, 3, true]);
    c.point(null);
    expect([c.whole, c.stop]).toEqual([true, -1]);
  });

  it('stays where it was sent, inside the match', () => {
    const c = make();
    c.play();
    c.seek(33);
    expect([c.now, c.playing, c.stop]).toEqual([33, false, 2]);
    c.seek(500);
    expect(c.now).toBe(120);
  });

  it('keeps the opening for the timelapse: nobody can go there, and playing from the start includes it', () => {
    const c = make();
    c.seek(-50);
    expect([c.now, c.first]).toEqual([10, 10]);
    c.point(-50);
    expect(c.now).toBe(10);
    c.point(null);
    c.play();
    expect(c.now).toBe(-10);
    // Paused in the middle of it, it goes on from there.
    run(c, 100);
    c.pause();
    const at = c.now;
    expect(at).toBeLessThan(c.first);
    c.play();
    expect(c.now).toBe(at);
  });

  it('steps along the samples with the arrow keys', () => {
    const c = make();
    c.nudge(-NUDGE.step);
    expect(c.now).toBe(110);
    c.nudge(-NUDGE.far);
    expect(c.now).toBe(50);
    c.seek(33);
    c.nudge(NUDGE.step);
    expect(c.now).toBe(40);
    c.seek(33);
    c.nudge(-NUDGE.step);
    expect(c.now).toBe(30);
    c.nudge(-NUDGE.far);
    expect(c.now).toBe(10);
    c.nudge(500);
    expect(c.whole).toBe(true);
  });

  it('steps back from an end that is not on a sample', () => {
    const c = new MatchClock(-5, 97, 5, stops.slice(0, 9));
    c.nudge(-NUDGE.step);
    expect(c.now).toBe(90);
  });

  it('tells its listeners about every change and no more after they leave', () => {
    const c = make();
    const fn = vi.fn();
    const off = c.on(fn);
    c.point(20);
    c.point(20);
    c.point(null);
    c.seek(10);
    expect(fn).toHaveBeenCalledTimes(3);
    off();
    c.play();
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('cannot play a match without a length', () => {
    const c = new MatchClock(0, 0, 0, []);
    c.play();
    expect([c.playing, c.whole, c.stop]).toEqual([false, true, -1]);
    // Over before the first sample: it still starts at touchdown.
    expect(new MatchClock(-5, 8, 5, []).first).toBe(0);
  });
});
