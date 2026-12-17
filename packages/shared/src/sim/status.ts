// Status effects API (§11.7). OWNER: combat track. Used by movement (speed, canAct), vision (revealed,
// clouded — read directly from `statuses`), combat, behavior and deaths.
// STUB: signatures fixed; the combat track implements the bodies (statusTick runs inside combat()).
import type { StatusId } from '../data/types';
import type { Entity, World } from './types';

/** Apply (or refresh/stack) a status effect. Chill at 3 stacks becomes Frozen; EMP ignores infantry. */
export function applyStatus(_world: World, _e: Entity, _id: StatusId, _stacks: number, _durationTicks: number, _magnitude = 0, _source = 0): void {}

export function hasStatus(e: Entity, id: StatusId): boolean {
  return e.statuses.some((s) => s.id === id);
}

/** Remove a status entirely. */
export function removeStatus(e: Entity, id: StatusId): void {
  if (e.statuses.length) e.statuses = e.statuses.filter((s) => s.id !== id);
}

/** Speed multiplier percent from statuses (slow, chill, tether_lost; stun/frozen/EMP → 0). */
export function statusSpeedPct(_e: Entity): number {
  return 100;
}

/** Can act (move / fire / use abilities)? False while stunned, frozen or EMP'd. */
export function canAct(_e: Entity): boolean {
  return true;
}

/** Per-tick status upkeep: expiry, burning damage, etc. Called by combat() once per tick. */
export function statusTick(_world: World): void {}
