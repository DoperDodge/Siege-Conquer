import type { Polygon, TileXY } from '../types';

/** Axis-aligned rectangle polygon (x, y, w, h in tiles). */
export function rect(x: number, y: number, w: number, h: number): Polygon {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

/** Regular-ish polygon approximating a circle (integer vertices). */
export function circle(cx: number, cy: number, r: number, sides = 16): Polygon {
  // Precomputed unit circle (16 sides) scaled — avoids float trig in shared code paths that ship to the sim.
  const UNIT16: [number, number][] = [
    [1000, 0], [924, 383], [707, 707], [383, 924], [0, 1000], [-383, 924], [-707, 707], [-924, 383],
    [-1000, 0], [-924, -383], [-707, -707], [-383, -924], [0, -1000], [383, -924], [707, -707], [924, -383],
  ];
  const step = Math.max(1, Math.floor(16 / sides));
  const out: Polygon = [];
  for (let i = 0; i < 16; i += step) out.push({ x: cx + Math.round((UNIT16[i][0] * r) / 1000), y: cy + Math.round((UNIT16[i][1] * r) / 1000) });
  return out;
}

/** Ring band between two radii, as 4 quadrant polygons is overkill — callers use plateaus with inner holes via two calls. */
export function pt(x: number, y: number): TileXY {
  return { x, y };
}

/** Mirror a point 4 ways around the map center (for symmetric layouts). */
export function mirror4(p: TileXY, w: number, h: number): TileXY[] {
  return [p, { x: w - 1 - p.x, y: p.y }, { x: p.x, y: h - 1 - p.y }, { x: w - 1 - p.x, y: h - 1 - p.y }];
}
