// Status effects API (owned by the combat agent). §11.7.
import type { StatusId } from '../data/types';
import type { Entity, World } from './types';

/** Apply (or refresh/stack) a status effect. */
export function applyStatus(_world: World, _e: Entity, _id: StatusId, _stacks: number, _durationTicks: number, _magnitude = 0, _source = 0): void {}

export function hasStatus(e: Entity, id: StatusId): boolean {
  return e.statuses.some((s) => s.id === id);
}

/** Speed multiplier percent from statuses (slow, chill, stun → 0). */
export function statusSpeedPct(_e: Entity): number {
  return 100;
}

/** Can act (not stunned/frozen/EMP'd)? */
export function canAct(_e: Entity): boolean {
  return true;
}
