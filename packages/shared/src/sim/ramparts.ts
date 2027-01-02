// Units that have made a wall of themselves (§15.6 Rampart Walker). Each closes the tiles beside it, across the way it looks,
// to other teams, and nobody of theirs on the ground sees past them (vision/bastions.ts). Its own side walks through, as
// through a Gate; shots pass over it.
//
// A unit keeps its tiles in `fx.rampart`, so snapshots carry them; this list is derived from that and lives in world.cache.
// systems/barriers.ts closes and opens the tiles, sim/nav turns them into walls for the others, like beams (beams.ts).

import { beamsChanged } from './beams';
import type { World } from './types';
import { teamOf } from './world';

export interface Rampart {
  unit: number;
  owner: number;
  team: number;
  tiles: readonly number[];
}

export function ramparts(world: World): readonly Rampart[] {
  let list = world.cache.ramparts as Rampart[] | undefined;
  if (!list) {
    list = [];
    for (const u of world.units.values()) {
      const tiles = u.fx.rampart as number[] | undefined;
      if (tiles) list.push({ unit: u.id, owner: u.owner, team: teamOf(world, u.owner), tiles });
    }
    world.cache.ramparts = list;
  }
  return list;
}

export function rampartsChanged(world: World): void {
  world.cache.ramparts = undefined;
  beamsChanged(world);
}
