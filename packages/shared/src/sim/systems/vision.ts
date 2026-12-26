import type { World } from '../types';
import { emit } from '../world';
import { syncBastions } from '../vision/bastions';
import { updateGhosts } from '../vision/ghosts';
import { syncShroud, syncVeil, syncVeilSeen } from '../vision/masks';
import { syncSmoke } from '../vision/smoke';
import { updateRevealers, updateStructureSources, updateUnitSources } from '../vision/sources';
import { clearDirty, ensureState, rebuildTeam, sweepStale, syncTerrain, type VisionState } from '../vision/state';

/**
 * System 10 (§21.3, every 2nd tick): vision. Per-team visCount + explored bitset, recursive shadowcasting
 * with elevation and blockers (§12.3), detection coverage, ghosts of enemy structures (§12.4),
 * Grace Veil masks (§5.1), Disciple shroud mask hook (§15.2).
 *
 * Incremental (§21.6): a source is repainted only when its tile, radius, detection, team or LOS changed;
 * masks (veils, shroud) changing triggers a full rebuild of the teams they affect.
 */
export function vision(world: World): void {
  const st = ensureState(world);
  st.stamp++;
  for (let t = 0; t < st.teams; t++) {
    st.changed[t].length = 0;
    st.full[t] = false;
  }

  // 1. LOS inputs: terrain version, smoke clouds, Bastion Walls.
  syncTerrain(world, st);
  syncSmoke(world, st);
  syncBastions(world, st);

  // 2. Masks: Grace Veils (all teams) and shroud providers (per team) → full rebuilds.
  if (syncVeil(world, st)) st.rebuild.fill(true);
  syncShroud(world, st);
  for (let t = 0; t < st.teams; t++) {
    if (!st.rebuild[t]) continue;
    st.rebuild[t] = false;
    rebuildTeam(world, st, t);
  }

  // 3. Sources.
  updateUnitSources(world, st);
  updateStructureSources(world, st);
  updateRevealers(world, st);
  sweepStale(world, st);
  clearDirty(st);

  // 4. Veil edges seen (minimap), ghosts.
  syncVeilSeen(world, st, (team, v) => alertTeam(world, team, 'veil_spotted', v.x, v.y));
  updateGhosts(world, st);
}

function alertTeam(world: World, team: number, kind: string, x: number, y: number): void {
  for (const p of world.players) if (p.team === team) emit(world, { t: 'alert', to: p.id, kind, x, y });
}

/** Drop all derived vision state; the next vision() call rebuilds everything from the entities. */
export function resetVisionCache(world: World): void {
  delete world.cache.vision;
}

export type { VisionState };
