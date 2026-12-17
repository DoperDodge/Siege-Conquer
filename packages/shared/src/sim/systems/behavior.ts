import type { World } from '../types';

/**
 * System 4 (§21.3): unit behaviors. Order state machines (move, attack, attack-move, force-move,
 * attack-ground, guard, patrol, capture, enter/unload, deploy, waypoint queues — §11.6), stances
 * (aggressive / guard / hold / hold fire), auto-targeting & target acquisition, Guardian tether (§10.3),
 * entrench, stealth state, unit abilities (Z/X/C).
 * Command handlers: move, attack, attack_ground, stop, stance, guard, patrol, capture, enter, unload, deploy, ability, claim.
 */
export function behavior(_world: World): void {
  // TODO(implement)
}
