// Flying along the edge of a Grace Veil (§5.1 "cannot enter"). The sim moves every flier with it, and a client predicts
// its commander's flight with the same rule (§21.7).
import { MOVEMENT } from '../../data/constants';
import { SUB_PER_TILE } from '../../math/fixed';
import { atan2Int, cosInt, sinInt } from '../../math/trig';

/** From along the edge to straight away from the Core: the edge is made of tiles, so it has corners. */
const TURNS = [256, 224, 192, 160, 128, 96, 64, 32, 0];

const LOOK = MOVEMENT.veilLookTiles * SUB_PER_TILE;

/** Does a flier at (x, y) on its way (dx, dy), `d` long, meet a veil: on its next step, or shortly if it touched one just now? */
export function meetsVeil(x: number, y: number, dx: number, dy: number, d: number, step: number, touching: boolean, inVeil: (x: number, y: number) => boolean): boolean {
  const at = (k: number): boolean => inVeil(x + Math.trunc((dx * k) / d), y + Math.trunc((dy * k) / d));
  return at(step) || (touching && at(Math.min(d, LOOK)));
}

export interface Slide {
  dx: number;
  dy: number;
  /** The way around it takes: 1 clockwise, -1 the other way. */
  side: number;
}

/**
 * The step of a flier at (x, y) whose own step, in direction `want`, would lead into the veil around the Core at
 * (cx, cy): just as long, but along the edge. It goes around on `side`, or if that is 0 on the side its way points to.
 * Null when the map ends there.
 */
export function slideStep(x: number, y: number, cx: number, cy: number, want: number, step: number, side: number, inVeil: (x: number, y: number) => boolean, maxX: number, maxY: number): Slide | null {
  const out = atan2Int(y - cy, x - cx);
  const s = side || (((want - out) & 1023) < 512 ? 1 : -1);
  for (const turn of TURNS) {
    const a = out + s * turn;
    const dx = Math.trunc((cosInt(a) * step) / 4096);
    const dy = Math.trunc((sinInt(a) * step) / 4096);
    if (x + dx < 0 || y + dy < 0 || x + dx > maxX || y + dy > maxY) return null;
    if (!inVeil(x + dx, y + dy)) return { dx, dy, side: s };
  }
  return null;
}
