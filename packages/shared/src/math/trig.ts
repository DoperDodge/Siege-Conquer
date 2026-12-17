import { ATAN_TABLE, SIN_QUARTER } from './tables.gen';

/**
 * Integer trig (§21.3): angles are 0..1023 (1024 units per full turn), with 0 = +x (east) and
 * angles increasing toward +y (south, screen-down). sin/cos return values scaled by 4096.
 */
export const ANGLE_UNITS = 1024;
export const ANGLE_MASK = 1023;
export const TRIG_ONE = 4096;

export function normAngle(a: number): number {
  return ((a % ANGLE_UNITS) + ANGLE_UNITS) & ANGLE_MASK;
}

export function sinInt(angle: number): number {
  const a = normAngle(angle);
  if (a <= 256) return SIN_QUARTER[a];
  if (a <= 512) return SIN_QUARTER[512 - a];
  if (a <= 768) return -SIN_QUARTER[a - 512];
  return -SIN_QUARTER[1024 - a];
}

export function cosInt(angle: number): number {
  return sinInt(angle + 256);
}

/**
 * Table-based atan2 returning an angle 0..1023 for vector (dx, dy) (dy positive = south).
 * Returns 0 for (0,0).
 */
export function atan2Int(dy: number, dx: number): number {
  if (dx === 0 && dy === 0) return 0;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  // Angle within first octant pair (0..256) of the absolute vector.
  let a: number;
  if (ax >= ay) {
    const idx = Math.floor((ay * 256) / ax);
    a = ATAN_TABLE[idx];
  } else {
    const idx = Math.floor((ax * 256) / ay);
    a = 256 - ATAN_TABLE[idx];
  }
  // Map into the correct quadrant.
  if (dx >= 0 && dy >= 0) return a & ANGLE_MASK;
  if (dx < 0 && dy >= 0) return (512 - a) & ANGLE_MASK;
  if (dx < 0 && dy < 0) return (512 + a) & ANGLE_MASK;
  return (1024 - a) & ANGLE_MASK;
}

/** Shortest signed difference b - a in angle units (-512..511). */
export function angleDiff(a: number, b: number): number {
  let d = normAngle(b - a);
  if (d >= 512) d -= 1024;
  return d;
}

/** Rotate `from` toward `to` by at most `step` units. */
export function turnToward(from: number, to: number, step: number): number {
  const d = angleDiff(from, to);
  if (d > step) return normAngle(from + step);
  if (d < -step) return normAngle(from - step);
  return normAngle(to);
}

/** 16-direction index (0 = east, clockwise on screen) from an angle (§19.1 rule 4). */
export function dir16(angle: number): number {
  return ((normAngle(angle) + 32) >> 6) & 15;
}

/** 8-direction index (0 = east) from an angle. */
export function dir8(angle: number): number {
  return ((normAngle(angle) + 64) >> 7) & 7;
}

/** Unit vector (scaled by `len`) for an angle, integer. */
export function polar(angle: number, len: number): { x: number; y: number } {
  return {
    x: Math.trunc((cosInt(angle) * len) / TRIG_ONE),
    y: Math.trunc((sinInt(angle) * len) / TRIG_ONE),
  };
}
