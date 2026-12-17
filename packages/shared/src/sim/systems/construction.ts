import type { World } from '../types';

/**
 * System 2b (§21.3): construction. Plans & build beam (§7.4): builders in range progress plans, cost is
 * deducted progressively, broke → stall + VOX 'Insufficient funds' (20 s), HP ∝ progress (min 10%), stacking
 * speed capped at 3.0×; selling (§8.9, 2 s deconstruct, 50% cash + 75% materials); Core upgrades (§9.3);
 * Rebuild Ghosts (§10.4); Core Tower link/sever (§9.1) via buildarea.ts.
 * Command handlers: plan_add, plan_remove, plan_shift, sell, rebuild_all, upgrade, config, link.
 */
export function construction(_world: World): void {
  // TODO(implement)
}
