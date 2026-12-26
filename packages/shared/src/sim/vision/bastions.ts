// Bastion Walls (§15.6): what has the flag 'blocksVision' hides whatever is behind it from everybody on the ground but its
// own side. One that is nobody's hides it from all, unless somebody mans it. So do units that have made a wall of themselves
// (../ramparts.ts). Derived from what stands on every update; only what has changed is painted.

import { structureDef } from '../../data/registry';
import { holderOf } from '../garrison';
import { ramparts, type Rampart } from '../ramparts';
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
  const units = new Map(ramparts(world).map((r) => [r.unit, r]));
  // The old ones go first: a new one may stand on the same spot.
  for (const [id, b] of st.bastions) {
    const s = world.structures.get(id);
    if (s ? s.state === 'active' && sideOf(world, s) === b.side : still(b, units.get(id))) continue;
    st.bastions.delete(id);
    changed = paint(st, b, 0) || changed;
  }
  const add = (id: number, b: Bastion) => {
    st.bastions.set(id, b);
    changed = paint(st, b, b.side) || changed;
  };
  for (const s of world.structures.values()) {
    if (hidesView(s.def) && s.state === 'active' && !st.bastions.has(s.id)) add(s.id, { tiles: tilesOf(st, s), side: sideOf(world, s) });
  }
  for (const [id, r] of units) if (!st.bastions.has(id)) add(id, { tiles: r.tiles, side: r.team + 1 });
  if (changed) st.fpCache.clear();
}

/** Is the unit's wall what was painted? */
function still(b: Bastion, r: Rampart | undefined): boolean {
  return !!r && r.team + 1 === b.side && r.tiles.length === b.tiles.length && r.tiles.every((t, i) => t === b.tiles[i]);
}

function tilesOf(st: VisionState, s: Structure): number[] {
  const tiles: number[] = [];
  for (let y = s.ty; y < s.ty + s.h; y++) for (let x = s.tx; x < s.tx + s.w; x++) tiles.push(y * st.W + x);
  return tiles;
}

function paint(st: VisionState, b: Bastion, side: number): boolean {
  let changed = false;
  for (const t of b.tiles) changed = setBastion(st, t, side) || changed;
  return changed;
}
