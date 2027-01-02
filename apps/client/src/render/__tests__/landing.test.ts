// Landing sequence helpers (§4.4): pod fall progress and path, fall frames, the darkened landing fog.
import '@fallpoint/shared';
import { structureDef } from '@fallpoint/shared';
import { FOG_EXPLORED, FOG_SHROUD, FOG_VISIBLE } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { POD_START_ALT, POD_START_DRIFT, coreVision, landingFog, podFrame, podOffset, podProgress } from '../landing';

describe('pod fall (§4.4)', () => {
  it('progress runs 0 → 1 from leaving orbit to impact, clamped', () => {
    expect(podProgress(590, 600, 650)).toBe(0);
    expect(podProgress(600, 600, 650)).toBe(0);
    expect(podProgress(625, 600, 650)).toBeCloseTo(0.5);
    expect(podProgress(650, 600, 650)).toBe(1);
    expect(podProgress(700, 600, 650)).toBe(1);
    expect(podProgress(600.5, 600, 600)).toBeCloseTo(0.5); // a zero-length fall never divides by zero
  });

  it('drops from high up and off to the side onto the spot, in whole px, never rising', () => {
    const o = { x: 0, y: 0 };
    podOffset(0, o);
    expect(o.x).toBe(POD_START_DRIFT);
    expect(o.y).toBe(-POD_START_ALT);
    podOffset(1, o);
    expect(Math.abs(o.x)).toBe(0);
    expect(Math.abs(o.y)).toBe(0);
    let lx = Infinity;
    let ly = -Infinity;
    for (let t = 0; t <= 1.0001; t += 0.02) {
      podOffset(Math.min(1, t), o);
      expect(Number.isInteger(o.x) && Number.isInteger(o.y)).toBe(true);
      expect(o.x).toBeLessThanOrEqual(lx);
      expect(o.y).toBeGreaterThanOrEqual(ly);
      lx = o.x;
      ly = o.y;
    }
  });

  it('steps through the fall frames (4× → 1×) as it comes down', () => {
    expect(podFrame(-1, 10)).toBe(0);
    expect(podFrame(0, 10)).toBe(0);
    expect(podFrame(0.5, 10)).toBe(5);
    expect(podFrame(0.999, 10)).toBe(9);
    expect(podFrame(1, 10)).toBe(9);
  });
});

describe('landing fog (§4.4 "sky tint darkens")', () => {
  const W = 40;
  const H = 30;

  it('shows the ground within Core vision of the spot as explored, keeps visible tiles visible, leaves the rest', () => {
    const fog = new Uint8Array(W * H).fill(FOG_SHROUD);
    fog[0] = FOG_VISIBLE;
    fog[12 * W + 12] = FOG_VISIBLE;
    fog[29 * W + 39] = FOG_EXPLORED;
    const before = fog.slice();
    const out = landingFog(fog, W, H, 10, 10, 6, new Uint8Array(W * H));
    expect(fog).toEqual(before); // the server's fog is not touched
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const d2 = (x + 0.5 - 12) ** 2 + (y + 0.5 - 12) ** 2;
        if (d2 <= 36) expect(out[i]).toBe(fog[i] === FOG_VISIBLE ? FOG_VISIBLE : FOG_EXPLORED);
        else expect(out[i]).toBe(fog[i]);
      }
    }
  });

  it('clips at the map edges', () => {
    const fog = new Uint8Array(W * H);
    const out = landingFog(fog, W, H, -2, -2, 6, new Uint8Array(W * H));
    expect(out[0]).toBe(FOG_EXPLORED);
    expect(out.length).toBe(W * H);
    const far = landingFog(fog, W, H, W - 2, H - 2, 6, new Uint8Array(W * H));
    expect(far[W * H - 1]).toBe(FOG_EXPLORED);
  });

  it('reaches as far as the Core sees', () => {
    expect(coreVision()).toBe(structureDef('core').vision ?? 12);
    expect(coreVision()).toBeGreaterThan(4);
  });
});
