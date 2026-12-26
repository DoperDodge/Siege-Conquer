// Units dragged along by somebody else (§15.1 Harpoon, Grapple): straight toward whoever pulls, through nothing they
// couldn't pass themselves, until they are near enough, the rope is in or something holds them up.
import { SUB_PER_TILE, isqrt, tpsToSubPerTick } from '../../math/fixed';
import type { Unit, World } from '../types';
import { moveInfo, type MoveInfo } from './info';
import { DIAG_OK, tryMove } from './locomotion';
import { requestPath } from './planner';
import type { NavLayer, NavState, NavWorld } from './types';

/** u.fx.drag of a unit on the rope; lengths in sub-units, the speed per tick. */
interface Drag {
  by: number;
  speed: number;
  left: number;
  stop: number;
}

/** Can anything drag this unit: on the ground, not one of the big ones, not dug in? */
export function canDrag(u: Unit): boolean {
  const mi = moveInfo(u.def);
  return !mi.air && !mi.large && !u.deployed && !u.burrowed && !u.inside;
}

/** Puts `u` on a rope: `by` pulls it in by this many tiles, but no closer than `stopTiles`. */
export function drag(u: Unit, by: Unit, tiles: number, tilesPerSec: number, stopTiles = 1): void {
  u.fx.drag = { by: by.id, speed: tpsToSubPerTick(tilesPerSec), left: Math.round(tiles * SUB_PER_TILE), stop: Math.round(stopTiles * SUB_PER_TILE) } satisfies Drag;
}

/** A dragged unit's tick. Returns false when the rope is off: from now on it moves by itself again. */
export function dragStep(world: World, nav: NavWorld, u: Unit, mi: MoveInfo, layer: NavLayer | null, tk: number): boolean {
  const g = u.fx.drag as Drag;
  const by = world.units.get(g.by);
  if (by && layer) {
    const dx = by.x - u.x;
    const dy = by.y - u.y;
    const d = isqrt(dx * dx + dy * dy);
    const step = Math.min(g.speed, g.left, d - g.stop);
    const { x, y } = u;
    if (step > 0 && tryMove(world, nav, u, null, mi, layer, tk, Math.trunc((dx * step) / d), Math.trunc((dy * step) / d), false) === DIAG_OK) {
      g.left -= step;
      u.vx = u.x - x;
      u.vy = u.y - y;
      u.lastMovedTick = world.tick;
      return true;
    }
  }
  delete u.fx.drag;
  u.vx = 0;
  u.vy = 0;
  const st = u.fx.nav as NavState | undefined;
  if (st) {
    st.slotTile = -1;
    if (st.active) requestPath(world, nav, u, st); // the way it was on starts somewhere else
  }
  return false;
}
