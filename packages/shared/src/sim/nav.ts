// Movement/pathfinding API (owned by the movement agent; implemented in sim/nav/*, systems/pathing.ts,
// systems/movement.ts). Other systems ONLY use these functions to move units.
import type { MoveClass } from '../data/types';
import type { Unit, World } from './types';

/** Order a unit to move toward a point (sub-units). Requests a path (time-sliced) and starts moving. */
export function issueMove(_world: World, _u: Unit, _x: number, _y: number, _opts?: { force?: boolean; arriveRange?: number }): void {}

/** Stop moving (clears path/goal). */
export function stopMoving(_world: World, _u: Unit): void {}

/** True while the unit has a goal it hasn't reached. */
export function isMoving(_u: Unit): boolean {
  return false;
}

/** True if the unit is within `rangeSub` sub-units of (x, y). */
export function arrived(_u: Unit, _x: number, _y: number, _rangeSub: number): boolean {
  return false;
}

/** Can a unit of this movement class (and owner, for gates) stand on this tile right now? */
export function passable(_world: World, _tile: number, _move: MoveClass, _owner: number): boolean {
  return true;
}

/** Movement class of a unit (accounts for burrowing). */
export function moveClassOf(_u: Unit): MoveClass {
  return 'foot';
}
