// How somebody's ground looks on the radar and the Tactical View (§13.1, D-CLIENT-71): a tint in their colour, with an outline
// round it (the maps draw that). The tint goes towards the dark shades of their colours, so that units and buildings, drawn in
// the bright ones, still stand out on it. Ground you are cut off from (Severed, §9.1) is hatched.
import { MASTER_COUNT, MASTER_PALETTE, nearestPaletteIndex, type RampDef } from '@fallpoint/shared/data/palette';
import type { Territory } from '../game/territory';

/** Whose ground is whose, and in which colours. */
export interface Claims extends Pick<Territory, 'holder' | 'severed'> {
  me: number;
  ramp(pid: number): RampDef;
}

/** How far the tint goes from the ground's colour to its holder's, in %: this, or further until it is another colour at all. */
const TINT_PCT = 50;
const TINT_STEP_PCT = 5;

const made = new Map<number, number>();

/** Colour `t` % of the way from one palette colour to another. */
function between(from: number, to: number, t: number): number {
  let rgb = 0;
  for (const s of [16, 8, 0]) {
    const [a, b] = [from, to].map((i) => (MASTER_PALETTE[i] >> s) & 255);
    rgb |= Math.round(a + ((b - a) * t) / 100) << s;
  }
  return rgb;
}

/** What a ground colour becomes where the owner of `ramp` holds it; `seen`: in sight right now, or only remembered. */
export function tinted(ground: number, ramp: RampDef, seen: boolean): number {
  const key = (ramp.id * MASTER_COUNT + ground) * 2 + (seen ? 1 : 0);
  let c = made.get(key);
  if (c !== undefined) return c;
  const [dark, mid, bright, light] = ramp.indices;
  const [goal, other] = seen ? [mid, dark] : [dark, mid];
  const allowed = Array.from({ length: MASTER_COUNT }, (_, i) => i).filter((i) => i !== bright && i !== light);
  const to = goal === ground ? other : goal;
  c = to;
  for (let t = TINT_PCT; t < 100; t += TINT_STEP_PCT) {
    const near = nearestPaletteIndex(between(ground, to, t), allowed);
    if (near === ground) continue;
    c = near;
    break;
  }
  made.set(key, c);
  return c;
}

/** The colour `c` of tile `i`, drawn at (x, y) of the map, with whoever holds it on it. */
export function claimed(c: number, i: number, x: number, y: number, seen: boolean, land: Claims): number {
  const h = land.holder[i];
  if (land.severed?.[i] && ((x + y) & 3) === 0) return land.ramp(land.me).indices[seen ? 2 : 1];
  return h ? tinted(c, land.ramp(h - 1), seen) : c;
}
