// Breaking through (§10.1): what to shoot at to get somewhere when there is no way, be it an enemy's wall, a gate, an
// Energy Barrier, a unit that has made a wall of itself or any other building in between. The orders that ask are in
// systems/behavior.ts.

import { BEHAVIOR } from '../data/constants';
import { SUB_PER_TILE } from '../math/fixed';
import { beams, beamsRev, isEmitter } from './beams';
import { firstClosedTile, isMoving, pathEnd } from './nav';
import { ramparts } from './ramparts';
import { forUnitsInRadius } from './spatial';
import { dist2ToRect, dist2ToTarget, maxWeaponRangeSub, mayAttack, overBarriers, weaponsOf } from './targeting';
import type { Entity, Structure, Unit, World } from './types';
import { hidesView } from './vision/bastions';
import { areEnemies, getEntity } from './world';

/** What a unit is breaking (plain data in `Unit.fx.breach`). */
interface Breach {
  /** The target it is after, 0 = the place it was sent to. */
  to: number;
  /** Did it have the target in sight when it looked? */
  seen: boolean;
  /** What it breaks to get there; 0 = there was nothing to break. */
  at: number;
  /** The tile where its path ended, and how far things had changed that may have opened a way since. */
  end: number;
  rev: number;
}

export function breachOf(u: Unit): Readonly<Breach> | undefined {
  return u.fx.breach as Breach | undefined;
}

/**
 * What a unit has to break to get at the target `to` (0 = to the place it was sent to) at (x, y), once its path has
 * turned out to end somewhere else. It stays with that until it is gone or somebody else may have made a way; then it
 * takes a new path first. Undefined = nothing (yet), null = ask again next tick.
 */
export function breach(world: World, u: Unit, to: number, x: number, y: number, seen = false): Entity | undefined | null {
  const was = breachOf(u);
  const end = pathEnd(u);
  if (was) {
    const known = was.to === to && was.seen === seen && (was.rev === revOf(world, was.at) || (world.tick + u.id) % BEHAVIOR.breachRetryTicks !== 0);
    const s = known ? standing(world, u, was.at) : undefined;
    if (s) return s;
    if (known && !was.at && (!end || tileAt(world, end.x, end.y) === was.end)) return undefined;
    delete u.fx.breach;
    delete u.fx.chasing;
    delete u.fx.approach;
    u.fx.resume = true;
    return undefined;
  }
  const look = BEHAVIOR.breachLookTiles * SUB_PER_TILE;
  if (!end || (isMoving(u) && apart2(u.x, u.y, x, y) > look * look)) return undefined;
  const goal = to ? world.structures.get(to) : buildingAt(world, tileAt(world, x, y));
  const off = goal ? dist2ToRect(end.x, end.y, goal) : apart2(end.x, end.y, x, y);
  if (off <= SUB_PER_TILE * SUB_PER_TILE) return undefined; // right next to it: nobody walks into a building
  let s = joined(world, u);
  if (!s) {
    if (world.cache.breachTick === world.tick) return null; // one search per tick
    world.cache.breachTick = world.tick;
    s = obstacle(world, u, goal, x, y);
  }
  // A target within range of where the path ends can be shot at from there, unless something is in between.
  const r = to ? maxWeaponRangeSub(world, u) : 0;
  if (s && off <= r * r && !screens(u, s, seen)) s = undefined;
  const at = s?.id ?? 0;
  u.fx.breach = { to, seen, at, end: tileAt(world, end.x, end.y), rev: revOf(world, at) } satisfies Breach;
  return s;
}

/** Whoever breaks something looks for a way again once a building or a beam has come or gone; else only new ground can help. */
function revOf(world: World, at: number): number {
  return at ? ((world.cache.navVersion as number | undefined) ?? 0) + beamsRev(world) : world.map.version;
}

function apart2(ax: number, ay: number, bx: number, by: number): number {
  return (ax - bx) * (ax - bx) + (ay - by) * (ay - by);
}

function tileAt(world: World, x: number, y: number): number {
  return Math.floor(y / SUB_PER_TILE) * world.map.width + Math.floor(x / SUB_PER_TILE);
}

function buildingAt(world: World, tile: number): Structure | undefined {
  return world.structures.get(world.occ[tile]);
}

/** `id` as long as it is worth shooting at to get on: it stands, an emitter holds a beam, a unit is a wall. */
function standing(world: World, u: Unit, id: number): Entity | undefined {
  const s = getEntity(world, id);
  if (!s || !mayAttack(world, u.owner, s)) return undefined;
  if (s.kind === 'unit') return ramparts(world).some((r) => r.unit === id) ? s : undefined;
  return !isEmitter(s.def) || beams(world).some((b) => b.a === id || b.b === id) ? s : undefined;
}

/** One gap will do for all: what somebody of the unit's side near by has begun to break. */
function joined(world: World, u: Unit): Entity | undefined {
  let best: Entity | undefined;
  forUnitsInRadius(world, u.x, u.y, BEHAVIOR.breachJoinTiles * SUB_PER_TILE, (v) => {
    const at = areEnemies(world, u.owner, v.owner) ? 0 : (breachOf(v)?.at ?? 0);
    const s = at ? standing(world, u, at) : undefined;
    if (s && (!best || s.hp < best.hp || (s.hp === best.hp && s.id < best.id))) best = s;
  });
  return best;
}

/** The first thing on the cheapest way to `goal` (or the place itself), where each costs more the more it can take. */
function obstacle(world: World, u: Unit, goal: Structure | undefined, x: number, y: number): Entity | undefined {
  const tile = firstClosedTile(world, u, x, y, (i) => {
    const s = closedBy(world, u, i);
    if (!s) return 0;
    if (s === goal) return 1;
    const deep = s.kind === 'unit' ? 1 : Math.min(s.w, s.h);
    return mayAttack(world, u.owner, s) ? 1 + Math.ceil((s.hp * BEHAVIOR.breachTilesPer100Hp) / (100 * deep)) : 0;
  });
  const s = tile < 0 ? undefined : closedBy(world, u, tile);
  return s === goal ? undefined : s;
}

/** What keeps a tile closed: the building on it, the unit that is a wall there, or the nearer emitter of the beam across it. */
function closedBy(world: World, u: Unit, tile: number): Entity | undefined {
  const s = buildingAt(world, tile);
  if (s) return s;
  const wall = ramparts(world).find((r) => r.tiles.includes(tile));
  if (wall) return world.units.get(wall.unit);
  const beam = beams(world).find((b) => b.tiles.includes(tile));
  const a = beam && world.structures.get(beam.a);
  const b = beam && world.structures.get(beam.b);
  return a && b && dist2ToTarget(u.x, u.y, b) < dist2ToTarget(u.x, u.y, a) ? b : a;
}

/** Does this keep the unit from shooting at what is within range behind it (`seen` = in sight all the same)? */
function screens(u: Unit, s: Entity, seen: boolean): boolean {
  if (s.kind === 'unit') return !seen;
  if (isEmitter(s.def)) return weaponsOf(u).some((w) => !overBarriers(u, w, null));
  return !seen && hidesView(s.def);
}
