// Visibility queries (§12.1, §12.4, §11.8): tile visibility per team, stealth & detection rules and
// "can this team see this entity". Read-only over world.vision + the vision cache; no allocation.

import { COMBAT, VISION } from '../../data/constants';
import { structureDef, unitDef } from '../../data/registry';
import { secToTicks, SUB_PER_TILE, tilesToSub } from '../../math/fixed';
import { BUCKET_TILES, getSpatial } from '../spatial';
import type { Structure, Unit, World } from '../types';
import { LOS_TALL } from './los';
import { veiledFor } from './masks';
import { visionState } from './state';

const FIRE_REVEAL_TICKS = secToTicks(COMBAT.stealthRevealAfterFireSec);
const STATIONARY_TICKS = secToTicks(VISION.stationaryStealthSec);
const PROXIMITY_SUB = tilesToSub(COMBAT.stealthProximityTiles);
const TALL_GRASS_SUB = tilesToSub(VISION.tallGrassStealthBeyond);
const BUCKET_SUB = BUCKET_TILES * SUB_PER_TILE;

// ------------------------------------------------------------------------------------------ tiles
/** Is the tile currently visible to the team (fog setting and Grace Veils included)? */
export function teamSeesTile(world: World, team: number, tile: number): boolean {
  if (team < 0) return true;
  if (world.settings.fog === 'off') return !veiledFor(visionState(world), team, tile);
  const tv = world.vision[team];
  return tv !== undefined && tv.visCount[tile] > 0;
}

/**
 * Is any tile of the rect visible to the team (and, with `detect`, also covered by its detection)?
 * Hot path for ghosts/interest management: reads the team arrays directly.
 */
function anyFootprintTile(world: World, team: number, tx: number, ty: number, w: number, h: number, detect: boolean): boolean {
  const tv = world.vision[team];
  if (tv === undefined) return false;
  const W = world.map.width;
  const x0 = Math.max(0, tx);
  const x1 = Math.min(W, tx + w);
  const y0 = Math.max(0, ty);
  const y1 = Math.min(world.map.height, ty + h);
  const off = world.settings.fog === 'off';
  const st = off ? visionState(world) : undefined;
  const vc = tv.visCount;
  const det = tv.detect;
  for (let y = y0; y < y1; y++) {
    for (let i = y * W + x0, end = y * W + x1; i < end; i++) {
      if (detect && det[i] === 0) continue;
      if (off ? !veiledFor(st, team, i) : vc[i] > 0) return true;
    }
  }
  return false;
}

/** Is this structure its owner's Core (faction cores may use other def ids)? */
export function isPlayerCore(world: World, s: Structure): boolean {
  return s.owner >= 0 && world.players[s.owner].coreId === s.id;
}

// ------------------------------------------------------------------------------------------ stealth (§11.8)
function hasStatusId(statuses: { id: string }[], id: string): boolean {
  for (let k = 0; k < statuses.length; k++) if (statuses[k].id === id) return true;
  return false;
}

/**
 * Intrinsic stealth of a unit, independent of who looks (§11.8):
 * 'permanent' always; 'stationary' once it hasn't moved for 1 s nor fired for 2 s; burrowed units;
 * faction hooks set `u.fx.stealth` (Mistcloak, Shrouded Harvest...). Tall grass is viewer-dependent
 * and handled in canSee.
 */
export function isStealthed(world: World, u: Unit): boolean {
  if (u.burrowed || u.fx.stealth) return true;
  const s = unitDef(u.def).stealth;
  if (s === 'permanent') return true;
  if (s === 'stationary') return world.tick - u.lastMovedTick >= STATIONARY_TICKS && world.tick - u.lastFiredTick >= FIRE_REVEAL_TICKS;
  return false;
}

/** Infantry in tall grass is stealthed against viewers with no unit within 2 tiles (§12.3). */
function inTallGrass(world: World, u: Unit): boolean {
  const d = unitDef(u.def);
  if (d.armor !== 'infantry' || d.move === 'air') return false;
  const st = visionState(world);
  if (!st) return false;
  const tx = Math.floor(u.x / SUB_PER_TILE);
  const ty = Math.floor(u.y / SUB_PER_TILE);
  if (tx < 0 || ty < 0 || tx >= st.W || ty >= st.H) return false;
  return (st.cls[ty * st.W + tx] & LOS_TALL) !== 0;
}

/** Any unit of `team` (not inside a transport) within r sub-units of (x, y)? Spatial-hash walk. */
export function teamUnitWithin(world: World, team: number, x: number, y: number, r: number): boolean {
  const sh = getSpatial(world);
  const r2 = r * r;
  const bx0 = Math.max(0, Math.floor((x - r) / BUCKET_SUB));
  const by0 = Math.max(0, Math.floor((y - r) / BUCKET_SUB));
  const bx1 = Math.min(sh.cols - 1, Math.floor((x + r) / BUCKET_SUB));
  const by1 = Math.min(sh.rows - 1, Math.floor((y + r) / BUCKET_SUB));
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const bucket = sh.buckets[by * sh.cols + bx];
      for (let k = 0; k < bucket.length; k++) {
        const v = bucket[k];
        if (v.owner < 0 || v.inside || world.players[v.owner].team !== team) continue;
        const dx = v.x - x;
        const dy = v.y - y;
        if (dx * dx + dy * dy <= r2) return true;
      }
    }
  }
  return false;
}

/**
 * Stealth reveal for a unit already on a visible tile (§11.8): detection on its tile, an enemy unit
 * within 1.5 tiles (2 in tall grass; never for burrowed units or 'noProximityReveal' units like the
 * Mistwalker), having fired in the last 2 s.
 */
function stealthRevealed(world: World, team: number, u: Unit, tile: number, proximitySub: number): boolean {
  if (world.vision[team].detect[tile] > 0) return true;
  if (world.tick - u.lastFiredTick < FIRE_REVEAL_TICKS) return true;
  if (proximitySub > 0 && !u.burrowed && !unitDef(u.def).flags?.includes('noProximityReveal')) {
    if (teamUnitWithin(world, team, u.x, u.y, proximitySub)) return true;
  }
  return false;
}

// ------------------------------------------------------------------------------------------ entities
/** Can an enemy team see this unit right now? (Allied checks are done by the caller.) */
export function teamSeesUnit(world: World, team: number, u: Unit, viewerFaction?: string): boolean {
  if (u.inside) return false; // inside transports, garrisons and tunnels units are invisible (§11.9)
  if (u.statuses.length) {
    if (hasStatusId(u.statuses, 'revealed')) return true; // visible through fog and stealth (§11.7)
    if (viewerFaction === 'fog_disciples' && hasStatusId(u.statuses, 'haunted')) return true;
  }
  const W = world.map.width;
  let tx = Math.floor(u.x / SUB_PER_TILE);
  let ty = Math.floor(u.y / SUB_PER_TILE);
  tx = tx < 0 ? 0 : tx >= W ? W - 1 : tx;
  ty = ty < 0 ? 0 : ty >= world.map.height ? world.map.height - 1 : ty;
  const tile = ty * W + tx;
  if (!teamSeesTile(world, team, tile)) {
    // One that has made a wall of itself (§15.6) is seen wherever that is seen: from its end the first tile hides the unit.
    const wall = u.fx.rampart as number[] | undefined;
    if (!wall?.some((t) => teamSeesTile(world, team, t))) return false;
  }
  if (isStealthed(world, u)) return stealthRevealed(world, team, u, tile, PROXIMITY_SUB);
  if (inTallGrass(world, u)) return stealthRevealed(world, team, u, tile, TALL_GRASS_SUB);
  return true;
}

/** Landmines (and faction-hidden structures via fx.stealth) need detection (§10.1). */
export function structureStealthed(s: Structure): boolean {
  if (s.fx.stealth) return true;
  return !!structureDef(s.def).flags?.includes('landmine');
}

/** Hidden from every other team: a Core in flight (§13.8) or under a Cloak Field (§13.3). */
export function structureHidden(world: World, s: Structure): boolean {
  return !!s.fx.flying || (s.fx.cloakUntil !== undefined && s.fx.cloakUntil > world.tick);
}

/**
 * Can an enemy team see this structure (any footprint tile visible; plans only while in vision)? A Core in flight
 * is seen by nobody; Exposure and Most Wanted reveal Cores to everyone (§13.1, §13.6), even cloaked ones; a Cloak
 * Field (§13.3) beats every other kind of sight, Reveal included.
 */
export function teamSeesStructure(world: World, team: number, s: Structure): boolean {
  if (s.fx.flying) return false;
  if (isPlayerCore(world, s) && (world.exposure || world.players[s.owner].coreRevealUntil > world.tick)) return true;
  if (s.fx.cloakUntil !== undefined && s.fx.cloakUntil > world.tick) return false;
  if (s.statuses.length && hasStatusId(s.statuses, 'revealed')) return true;
  if (!anyFootprintTile(world, team, s.tx, s.ty, s.w, s.h, false)) return false;
  if (structureStealthed(s)) return anyFootprintTile(world, team, s.tx, s.ty, s.w, s.h, true);
  return true;
}

/** Is any tile of a (ghost) footprint visible to the team? */
export function teamSeesRect(world: World, team: number, tx: number, ty: number, w: number, h: number): boolean {
  return anyFootprintTile(world, team, tx, ty, w, h, false);
}
