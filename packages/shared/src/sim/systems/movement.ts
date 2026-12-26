import { buildBuckets, crushPass, layerFor, prepass, separate } from '../nav/collide';
import { dragStep } from '../nav/drag';
import { syncNav, teamKeyOf } from '../nav/grid';
import { terrainHazards, veilPush } from '../nav/hazards';
import { moveInfo } from '../nav/info';
import { moveAir, moveGround, slotNudge } from '../nav/locomotion';
import type { NavState } from '../nav/types';
import { canAct } from '../status';
import type { Unit, World } from '../types';

const crushers: Unit[] = [];

/**
 * System 6 (§21.3): movement & collision. Follow paths with terrain speed multipliers (§12.6), local
 * steering (separation), infantry sub-cell slots (5 per tile), vehicles reserve next tile, stuck detection
 * → repath, air units soft-separate and ignore terrain, crush (§11.1), Grace Veil push-out (§5.1).
 * Units are processed in id order; implementation lives in sim/nav/*.
 */
export function movement(world: World): void {
  const nav = syncNav(world);
  prepass(world, nav);
  crushers.length = 0;
  for (const u of world.units.values()) {
    if (u.inside || u.hp <= 0) continue;
    const mi = moveInfo(u.def);
    const tk = teamKeyOf(world, u.owner);
    const air = mi.air && !u.burrowed;
    const layer = air ? null : layerFor(world, nav, u);
    terrainHazards(world, nav, u, mi);
    if (nav.graceActive && veilPush(world, nav, u, mi, layer, tk)) continue;
    if (u.fx.drag && dragStep(world, nav, u, mi, layer, tk)) continue;
    const st = u.fx.nav as NavState | undefined;
    if (!st) continue;
    if (!st.active) {
      if (st.slotTile >= 0 && layer && canAct(u)) slotNudge(world, nav, u, st, mi, layer, tk);
      continue;
    }
    if (!canAct(u) || u.deployed || u.speed <= 0 || st.queued) {
      u.vx = 0;
      u.vy = 0;
      continue;
    }
    if (air) {
      moveAir(world, nav, u, st, mi, tk);
      continue;
    }
    if (layer && moveGround(world, nav, u, st, mi, layer, tk) && mi.crushes) crushers.push(u);
  }
  buildBuckets(world, nav);
  if (crushers.length > 0) crushPass(world, nav, crushers);
  separate(world, nav);
}
