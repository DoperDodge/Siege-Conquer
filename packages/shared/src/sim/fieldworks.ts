// Field works (§9.1): what abilities put up in the field (a Sapper's walls, traps and mines), inside the Build Area or out of
// it, finished and paid for at once.

import { factionStructureId, structureDef } from '../data/registry';
import type { AbilityHandler } from './abilities';
import { validatePlacement } from './buildarea';
import { rowAcross } from './placerules';
import { costFor, LACK_VOX, lackFor, spend } from './resources';
import { buildTicks, inTheWay, noteWork, placeBuilt, stepAside } from './systems/construction';
import type { Unit, World } from './types';
import { emit, vox } from './world';

/**
 * Puts one of these on every tile where it may stand, as long as there is enough to pay for it. False = there's not a
 * single one, and the player has been told why.
 */
export function layWorks(world: World, pid: number, defId: string, tiles: readonly (readonly [number, number])[]): boolean {
  const p = world.players[pid];
  const d = structureDef(defId);
  const cost = costFor(world, p, 'structure', d);
  const aside: Unit[] = [];
  let laid = false;
  let why: string | undefined;
  for (const [tx, ty] of tiles) {
    const v = validatePlacement(world, pid, defId, tx, ty, 0, undefined, true);
    const men = v.ok ? inTheWay(world, pid, tx, ty, d.size[0], d.size[1]) : null;
    if (!men) {
      why ??= v.reason ?? 'Units in the way';
      continue;
    }
    const lack = lackFor(p, cost);
    if (lack) {
      vox(world, pid, LACK_VOX[lack], 2);
      why = undefined;
      break;
    }
    spend(p, cost);
    const s = placeBuilt(world, defId, pid, tx, ty);
    s.fx.fieldWork = true;
    if (d.flags?.includes('landmine')) s.fx.liveTick = world.tick + buildTicks(world, p, d);
    aside.push(...men);
    noteWork(world, s, 'fx', 'field_work');
    laid = true;
  }
  for (const u of aside) stepAside(world, u);
  if (!laid && why) emit(world, { t: 'alert', to: pid, kind: `placement:${why}`, x: 0, y: 0 });
  return laid;
}

/** An ability that puts up `count` of a `structure`: a row across the way from where the caster was told to, or a single one. */
export const castWorks: AbilityHandler = ({ world, caster, ability, x, y, from }) => {
  const q = ability.params as { structure: string; count: number };
  const def = factionStructureId(world.players[caster.owner].faction, q.structure);
  return layWorks(world, caster.owner, def, rowAcross(from.x, from.y, x, y, q.count));
};
