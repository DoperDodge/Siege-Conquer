// View geometry (§19.1 rule 3, §21.7 step 8, §18.6): the coordinate API must match what is drawn exactly.
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { tacticalTilePx } from '../../game/layout';
import { computeView, createViewGeom, nativeSizeOf, screenToWorld, targetSize, visibleWorldRect, worldToScreen } from '../view';

const screens: [number, number][] = [
  [1280, 720],
  [1281, 719],
  [390 * 3, 844 * 3],
  [2048, 1536],
  [333, 211],
];
const cams: [number, number][] = [
  [0, 0],
  [3872, 3888],
  [17, 9],
  [4095, 1],
];

describe('computeView (pixel zoom)', () => {
  it('places every native pixel on an exact s×s block at an integer screen offset', () => {
    const g = createViewGeom();
    for (const [W, H] of screens)
      for (const [cx, cy] of cams)
        for (let s = 1; s <= 6; s++) {
          computeView(g, W, H, cx, cy, s, 2);
          expect(g.tactical).toBe(false);
          expect(g.scale).toBe(s);
          expect(Number.isInteger(g.originX) && Number.isInteger(g.originY)).toBe(true);
          expect(g.offX).toBeGreaterThan(-s);
          expect(g.offX).toBeLessThanOrEqual(0);
          expect(g.offY).toBeGreaterThan(-s);
          expect(g.offY).toBeLessThanOrEqual(0);
          // Texel (0, 0) of the target is world (viewX, viewY), shown at (offX, offY).
          expect(worldToScreen(g, g.viewX, g.viewY)).toEqual({ x: g.offX, y: g.offY });
          // The target covers the whole screen.
          expect(g.offX + g.rtW * s).toBeGreaterThanOrEqual(W);
          expect(g.offY + g.rtH * s).toBeGreaterThanOrEqual(H);
          expect(g.rtW).toBe(targetSize(W, H, s).w);
          // The camera centre is at the screen centre (whole native px).
          expect(worldToScreen(g, cx, cy)).toEqual({ x: Math.floor(W / 2), y: Math.floor(H / 2) });
        }
  });

  it('round-trips screen ↔ world exactly and maps whole world px to whole screen px', () => {
    const g = createViewGeom();
    for (let s = 1; s <= 6; s++) {
      computeView(g, 1280, 720, 3872, 3888, s, 2);
      for (const [sx, sy] of [
        [0, 0],
        [640.5, 360.25],
        [1279, 719],
        [17, 3],
      ]) {
        const w = screenToWorld(g, sx, sy);
        const b = worldToScreen(g, w.x, w.y);
        expect(b.x).toBeCloseTo(sx, 9);
        expect(b.y).toBeCloseTo(sy, 9);
      }
      const p = worldToScreen(g, 3001, 3777);
      expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
      // Every screen pixel of a block reads back as the same world pixel.
      const base = worldToScreen(g, 3001, 3777);
      for (let dy = 0; dy < s; dy++)
        for (let dx = 0; dx < s; dx++) {
          const w = screenToWorld(g, base.x + dx + 0.5, base.y + dy + 0.5);
          expect([Math.floor(w.x), Math.floor(w.y)]).toEqual([3001, 3777]);
        }
    }
  });

  it('rounds the camera to whole native pixels (no sub-pixel scrolling)', () => {
    const a = computeView(createViewGeom(), 1280, 720, 100.4, 200.4, 3, 2);
    const b = computeView(createViewGeom(), 1280, 720, 100, 200, 3, 2);
    expect(a.originX).toBe(b.originX);
    expect(a.originY).toBe(b.originY);
  });

  it('shows the camera’s point at any whole screen px asked for, in both zooms (D-CLIENT-34)', () => {
    const at = { x: 768, y: 540 };
    for (const zoom of [0, 1, 3, 6]) {
      const g = computeView(createViewGeom(), 1921, 1081, 640, 480, zoom, 3, 0, at);
      const c = computeView(createViewGeom(), 1921, 1081, 640, 480, zoom, 3);
      expect(worldToScreen(g, 640, 480)).toEqual(at);
      expect(worldToScreen(c, 640, 480)).toEqual({ x: 960, y: 540 });
      // The same picture, moved: the target size stays and still covers the whole screen.
      expect([g.rtW, g.rtH, g.scale]).toEqual([c.rtW, c.rtH, c.scale]);
      expect(g.offX).toBeLessThanOrEqual(0);
      expect(g.offX + g.rtW * g.scale).toBeGreaterThanOrEqual(1921);
      expect(g.offY + g.rtH * g.scale).toBeGreaterThanOrEqual(1081);
    }
  });

  it('reports the native size of the visible world and the integer scale', () => {
    const g = computeView(createViewGeom(), 1280, 720, 0, 0, 3, 2);
    expect(nativeSizeOf(g)).toEqual({ w: 427, h: 240, scale: 3 });
    const r = visibleWorldRect(g, 0, { x0: 0, y0: 0, x1: 0, y1: 0 });
    const tl = screenToWorld(g, 0, 0);
    const br = screenToWorld(g, 1280, 720);
    expect(r.x0).toBeLessThanOrEqual(tl.x);
    expect(r.y0).toBeLessThanOrEqual(tl.y);
    expect(r.x1).toBeGreaterThanOrEqual(br.x);
    expect(r.y1).toBeGreaterThanOrEqual(br.y);
  });
});

describe('computeView (Tactical View)', () => {
  it('uses 2..4 screen px per tile from the HUD scale', () => {
    expect(tacticalTilePx(1)).toBe(2);
    expect(tacticalTilePx(2)).toBe(2);
    expect(tacticalTilePx(3)).toBe(3);
    expect(tacticalTilePx(4)).toBe(4);
    expect(tacticalTilePx(6)).toBe(4);
  });

  it('puts tile boundaries on whole screen px and round-trips coordinates', () => {
    const g = createViewGeom();
    for (const hud of [2, 3, 4])
      for (const [cx, cy] of cams) {
        computeView(g, 1280, 720, cx, cy, 0, hud);
        const k = tacticalTilePx(hud);
        expect(g.tactical).toBe(true);
        expect(g.scale).toBe(k);
        expect(g.pxPerWorld).toBe(k / 16);
        for (const tx of [0, 1, 77, 255]) {
          const p = worldToScreen(g, tx * 16, tx * 16);
          expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
          expect(p.x).toBe(g.originX + tx * k);
        }
        const w = screenToWorld(g, 333.5, 222.5);
        const b = worldToScreen(g, w.x, w.y);
        expect(b.x).toBeCloseTo(333.5, 9);
        expect(b.y).toBeCloseTo(222.5, 9);
        expect(nativeSizeOf(g).scale).toBe(k / 16);
      }
  });
});
