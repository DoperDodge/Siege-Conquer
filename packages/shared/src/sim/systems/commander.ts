import type { World } from '../types';

/**
 * Commander (§7): flight with WASD/follow vector, boost, auto-shoot handled by combat, mining (§7.2),
 * cargo auto-deposit near Core/Refinery, Assist mode (auto-build/repair within 20 tiles after 3 s idle),
 * repair of own structures (2%/s, 25% cost), Flare (E), signature (Q, faction hook), payload (T3),
 * death drops cargo as a loot pile, respawn 10 s + 5 s/death (max 40 s) at Core or Outpost Beacon (§7.3).
 * Command handlers: cmdr, cmdr_ability, respawn_at.
 */
export function commander(_world: World): void {
  // TODO(implement)
}
