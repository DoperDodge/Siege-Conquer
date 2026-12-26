// Vision sources (§12.2): units, structures, captured neutral sites and temporary revealers.
// Each update computes a source's (team, tile, radius, detection) and lets state.syncSource decide
// whether anything must be repainted (§21.6: only on tile / radius / LOS changes).

import { VISION } from '../../data/constants';
import { structureDef, structureRole, unitDef } from '../../data/registry';
import { UPGRADES } from '../../data/structures';
import type { StructureDef, UnitDef } from '../../data/types';
import { postOf } from '../garrison';
import { modifyStat } from '../traits';
import type { Structure, Unit, World } from '../types';
import { LOS_TREE, MAX_RADIUS } from './los';
import { syncSource, tileAt, type VisionState } from './state';

/** Night: vision −2, but never pushed below 3 (§12.7). Radii already ≤ 3 are untouched. */
export function nightRadius(world: World, r: number): number {
  if (!world.night || r <= VISION.nightVisionMin) return r;
  return Math.max(VISION.nightVisionMin, r - VISION.nightVisionPenalty);
}

function clampRadius(r: number): number {
  return r < 0 ? 0 : r > MAX_RADIUS ? MAX_RADIUS : r;
}

/** Fog Blind (§15.2): sources standing inside their team's shroud mask see at most insideCap tiles. */
function shroudCap(st: VisionState, team: number, tile: number, r: number): number {
  const sm = st.shroud[team];
  if (sm === null || sm[tile] === 0) return r;
  return Math.min(r, st.shroudCap[team]);
}

// ------------------------------------------------------------------------------------------ units
function hasStatus(u: Unit, id: string): boolean {
  for (let k = 0; k < u.statuses.length; k++) if (u.statuses[k].id === id) return true;
  return false;
}

/** Vision radius of a unit on `tile` (def vision; commanders by tier via their def; §12.2–§12.3). */
export function unitVisionRadius(world: World, st: VisionState, u: Unit, d: UnitDef, tile: number, air: boolean): number {
  const p = world.players[u.owner];
  let r = Math.floor(modifyStat(world, p, 'unit', d, 'vision', d.vision));
  if (!air && (st.cls[tile] & LOS_TREE) !== 0) r = Math.min(r, VISION.forestInsideVision);
  if (u.statuses.length && hasStatus(u, 'clouded')) r = Math.floor((r * (100 - VISION.cloudedVisionPct)) / 100);
  r = nightRadius(world, r);
  return clampRadius(shroudCap(st, p.team, tile, r));
}

export function updateUnitSources(world: World, st: VisionState): void {
  for (const u of world.units.values()) {
    // From inside a building one looks out, over its walls; from inside a transport one doesn't (§11.9).
    if (u.owner < 0 || (u.inside !== 0 && !postOf(world, u))) {
      syncSource(world, st, u.id, -1, -1, 0, 0, false, false);
      continue;
    }
    const team = world.players[u.owner].team;
    const tile = tileAt(st, u.x, u.y);
    const d = unitDef(u.def);
    const air = d.move === 'air' && !u.burrowed;
    const r = unitVisionRadius(world, st, u, d, tile, air);
    const dr = clampRadius(d.detection ?? 0);
    syncSource(world, st, u.id, team, tile, r, dr, air, false);
  }
}

// ------------------------------------------------------------------------------------------ structures
interface StructInfo {
  vision: number;
  detection: number;
  isComms: boolean;
}
const structInfo = new WeakMap<StructureDef, StructInfo>();

/** Base vision/detection of a structure def: def.vision, else turret range + 1, else 6 (§12.2). */
function infoFor(d: StructureDef): StructInfo {
  let info = structInfo.get(d);
  if (!info) {
    const vision = d.vision ?? (d.turret ? Math.ceil(d.turret.range) + VISION.turretVisionBonus : VISION.structure);
    info = { vision, detection: d.detection ?? 0, isComms: structureRole(d.id) === 'comms_array' };
    structInfo.set(d, info);
  }
  return info;
}

/** Vision radius of a structure in its current state (plans: none; under construction: 2). */
export function structureVisionRadius(world: World, s: Structure, d: StructureDef): number {
  if (s.state === 'plan' || s.fx.flying) return 0; // a Core in flight sees nothing (§13.8)
  let r: number;
  if (s.state === 'building' || s.state === 'packed') r = VISION.constructionVision;
  else r = Math.floor(modifyStat(world, world.players[s.owner], 'structure', d, 'vision', infoFor(d).vision));
  return nightRadius(world, r);
}

/** Detection radius: Sensor Tower 10, Comms Array + Detection Suite 8 (§9.2, §11.8). Active only. */
export function structureDetection(world: World, s: Structure, d: StructureDef): number {
  if (s.state !== 'active') return 0;
  const info = infoFor(d);
  let dr = info.detection;
  if (info.isComms && (world.players[s.owner].upgrades.has('detection_suite') || s.upgrades.includes('detection_suite'))) {
    dr = Math.max(dr, UPGRADES.detection_suite.detection);
  }
  return dr;
}

export function updateStructureSources(world: World, st: VisionState): void {
  for (const s of world.structures.values()) {
    // Neutral sites and derelicts see nothing; captured sites see for their new owner (comms tower 20).
    if (s.owner < 0 || s.state === 'plan') {
      syncSource(world, st, s.id, -1, -1, 0, 0, false, false);
      continue;
    }
    const team = world.players[s.owner].team;
    const tile = tileAt(st, s.x, s.y);
    const d = structureDef(s.def);
    const r = clampRadius(shroudCap(st, team, tile, structureVisionRadius(world, s, d)));
    const dr = clampRadius(structureDetection(world, s, d));
    syncSource(world, st, s.id, team, tile, r, dr, false, false);
  }
}

// ------------------------------------------------------------------------------------------ revealers
/** Record key of a revealer (negative, never collides with entity ids). */
export function revealerKey(team: number, id: number): number {
  return -(id * 64 + team) - 1;
}

/** Temporary sources: plain discs that ignore LOS and Disciple shroud (flares/sweeps, §15.2). */
export function updateRevealers(world: World, st: VisionState): void {
  for (let t = 0; t < world.vision.length; t++) {
    const list = world.vision[t].revealers;
    if (!list || list.length === 0) continue;
    for (let k = 0; k < list.length; k++) {
      const rv = list[k];
      if (rv.untilTick <= world.tick) {
        list.splice(k--, 1); // its record is swept as stale
        continue;
      }
      const r = clampRadius(rv.r);
      syncSource(world, st, revealerKey(t, rv.id), t, tileAt(st, rv.x, rv.y), r, rv.detect ? r : 0, true, true);
    }
  }
}
