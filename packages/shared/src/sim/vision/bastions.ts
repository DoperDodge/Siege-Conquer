// Bastion Walls (§15.6): what has the flag 'blocksVision' hides whatever is behind it from everybody on the ground but its
// own side. One that is nobody's hides it from all, unless somebody mans it. Derived from the buildings on every update;
// only what has changed is painted.

import { structureDef } from '../../data/registry';
import { holderOf } from '../garrison';
import type { Structure, World } from '../types';
import { setBastion, type Bastion, type VisionState } from './state';

const hiding = new Map<string, boolean>();

/** Does this kind of building block the view of whoever isn't on its side? */
export function hidesView(def: string): boolean {
  let h = hiding.get(def);
  if (h === undefined) hiding.set(def, (h = !!structureDef(def).flags?.includes('blocksVision')));
  return h;
}

/** Whose it is: a team + 1, −1 = nobody's. */
function sideOf(world: World, s: Structure): number {
  const pid = holderOf(world, s);
  return pid >= 0 ? world.players[pid].team + 1 : -1;
}

export function syncBastions(world: World, st: VisionState): void {
  let changed = false;
  // The old ones go first: a new one may stand on the same spot.
  for (const [id, b] of st.bastions) {
    const s = world.structures.get(id);
    if (s && s.state === 'active' && sideOf(world, s) === b.side) continue;
    st.bastions.delete(id);
    changed = paint(st, b, 0) || changed;
  }
  for (const s of world.structures.values()) {
    if (!hidesView(s.def) || s.state !== 'active' || st.bastions.has(s.id)) continue;
    const b = { tx: s.tx, ty: s.ty, w: s.w, h: s.h, side: sideOf(world, s) };
    st.bastions.set(s.id, b);
    changed = paint(st, b, b.side) || changed;
  }
  if (changed) st.fpCache.clear();
}

function paint(st: VisionState, b: Bastion, side: number): boolean {
  let changed = false;
  for (let y = b.ty; y < b.ty + b.h; y++) for (let x = b.tx; x < b.tx + b.w; x++) changed = setBastion(st, y * st.W + x, side) || changed;
  return changed;
}
