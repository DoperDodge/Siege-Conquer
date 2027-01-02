// Mass Drivers (§8.5.7, D-ECON-11): who fires at whom, and what. Pure, so that the client can tell the same from its view.
import { MASS_DRIVER, MATERIALS } from '../data/constants';
import { structureDef } from '../data/registry';
import { MILLI, SUB_PER_TILE } from '../math/fixed';
import type { CargoId } from './types';

/** A full bundle (milli): drivers fire no other. */
export const BUNDLE = MASS_DRIVER.bundle * MILLI;

/** What can be sent (ties go to the first). Water stays where it is (§8.5.3). */
const CARGO: readonly CargoId[] = [...MATERIALS.filter((m) => m !== 'water'), 'gold'];

/** What a Grid lives on itself: its generators' fuel, the inputs of its crafters. It keeps a bundle's worth of each. */
export function gridNeeds(members: Iterable<{ def: string; on: boolean }>): Set<string> {
  const out = new Set<string>();
  for (const s of members) {
    if (!s.on) continue;
    const d = structureDef(s.def);
    for (const list of [d.fuel?.inputs, d.crafter?.inputs]) for (const m in list) out.add(m);
  }
  return out;
}

/**
 * What a driver fires next: the material its Grid has most of to spare, at least `least` (milli), of those the other end
 * has room for (`fits`). Null if there is none.
 */
export function pickCargo(least: number, has: (m: CargoId) => number, needs: () => ReadonlySet<string>, fits: (m: CargoId) => boolean): { mat: CargoId; spare: number } | null {
  let best: { mat: CargoId; spare: number } | null = null;
  let kept: ReadonlySet<string> | null = null;
  for (const mat of CARGO) {
    const most = best ? best.spare : least - 1;
    let spare = has(mat);
    if (spare <= most) continue;
    if ((kept ??= needs()).has(mat)) spare -= BUNDLE;
    if (spare > most && fits(mat)) best = { mat, spare };
  }
  return best;
}

export interface DriverNode {
  id: number;
  /** Its Grid (0 = none). */
  gridId: number;
  /** Its middle, sub-units. */
  x: number;
  y: number;
  /** Standing, switched on and powered. */
  ready: boolean;
}

export function inDriverRange(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  const r = MASS_DRIVER.range * SUB_PER_TILE;
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2 <= r * r;
}

/**
 * Which driver each of a player's Mass Drivers fires at: driver id → driver id. Bundles go towards the Main Grid by the
 * fewest shots: a Grid with a driver in range of the Main Grid's fires there, one farther out at a Grid that is one shot
 * closer. Within a Grid everything is shared, so any of its drivers may do it. Drivers on the Main Grid only catch.
 */
export function driverRoutes(list: readonly DriverNode[], main: number): Map<number, number> {
  const out = new Map<number, number>();
  if (!main) return out;
  const ready = list.filter((d) => d.ready && d.gridId);
  /** Shots from each Grid to the Main Grid. */
  const shots = new Map<number, number>([[main, 0]]);
  for (let n = 0; ; n++) {
    const next: number[] = [];
    for (const a of ready) {
      if (shots.has(a.gridId) || next.includes(a.gridId)) continue;
      if (ready.some((b) => shots.get(b.gridId) === n && inDriverRange(a, b))) next.push(a.gridId);
    }
    if (!next.length) break;
    for (const g of next) shots.set(g, n + 1);
  }
  for (const a of ready) {
    const n = shots.get(a.gridId);
    if (!n) continue;
    let best = 0;
    let bd = 0;
    for (const b of ready) {
      if (shots.get(b.gridId) !== n - 1 || !inDriverRange(a, b)) continue;
      const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
      if (best && d >= bd) continue;
      best = b.id;
      bd = d;
    }
    if (best) out.set(a.id, best);
  }
  return out;
}
