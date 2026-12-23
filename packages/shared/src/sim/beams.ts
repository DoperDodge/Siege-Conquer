// The beams of Energy Barriers that stand right now (§10.1, D-BUILD-15), and what crosses them.
//
// A beam runs between two emitters in one row or column. The west (or north) one of the pair keeps the link in
// `fx.beamE` (or `fx.beamS`), so snapshots carry it; this list is derived from the links and lives in world.cache.
// systems/barriers.ts raises and drops them, sim/nav turns their tiles into walls for other teams, targeting and
// combat stop the shots of other teams at their line.

import { structureDef } from '../data/registry';
import { SUB_PER_TILE } from '../math/fixed';
import type { Structure, World } from './types';
import { teamOf } from './world';

/** Link from the west or north emitter of a pair to the other one (plain data in `Structure.fx`). */
export interface BeamLink {
  to: number;
  /** From this tick on the beam rises as soon as nobody is in its way; once it is up, the tick it rose. */
  at: number;
  up: boolean;
}

export type BeamKey = 'beamE' | 'beamS';

export interface Beam {
  owner: number;
  team: number;
  /** The emitters: west or north end, east or south end. */
  a: number;
  b: number;
  south: boolean;
  /** Its line in sub-units, from the middle of one emitter to the middle of the other. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The tiles between the emitters. */
  tiles: number[];
  /** The tick it rose. */
  since: number;
}

const emitterDefs = new Map<string, boolean>();

export function isEmitter(def: string): boolean {
  let e = emitterDefs.get(def);
  if (e === undefined) {
    e = !!structureDef(def).flags?.includes('barrier');
    emitterDefs.set(def, e);
  }
  return e;
}

/** All standing beams, in the order of their west / north emitters' ids. */
export function beams(world: World): readonly Beam[] {
  let list = world.cache.beams as Beam[] | undefined;
  if (!list) {
    list = [];
    for (const s of world.structures.values()) {
      if (!isEmitter(s.def)) continue;
      add(world, list, s, 'beamE');
      add(world, list, s, 'beamS');
    }
    world.cache.beams = list;
  }
  return list;
}

/** Grows with every change of `beams` (nav compares it to know when to look again). */
export function beamsRev(world: World): number {
  return (world.cache.beamsRev as number | undefined) ?? 0;
}

export function beamsChanged(world: World): void {
  world.cache.beams = undefined;
  world.cache.beamsRev = beamsRev(world) + 1;
}

function add(world: World, list: Beam[], a: Structure, key: BeamKey): void {
  const l = a.fx[key] as BeamLink | undefined;
  const b = l?.up ? world.structures.get(l.to) : undefined;
  if (!b) return;
  const south = key === 'beamS';
  const tiles: number[] = [];
  const W = world.map.width;
  if (south) for (let y = a.ty + a.h; y < b.ty; y++) tiles.push(y * W + a.tx);
  else for (let x = a.tx + a.w; x < b.tx; x++) tiles.push(a.ty * W + x);
  list.push({ owner: a.owner, team: teamOf(world, a.owner), a: a.id, b: b.id, south, x0: a.x, y0: a.y, x1: b.x, y1: b.y, tiles, since: l!.at });
}

/**
 * Where a shot from (ax, ay) to (bx, by) first meets a beam of another team than `owner`'s, or null. A line that
 * ends on a beam doesn't cross it (that is how an emitter is hit), unless `touch` asks for that too: a projectile
 * on its way is swallowed as soon as it gets there. A shot along the beam is stopped by the emitter's far side.
 */
export function beamCrossing(world: World, owner: number, ax: number, ay: number, bx: number, by: number, touch = false): { x: number; y: number; beam: Beam } | null {
  const list = beams(world);
  if (!list.length) return null;
  const team = teamOf(world, owner);
  let hit: { x: number; y: number; beam: Beam } | null = null;
  let hitD = 0;
  for (const b of list) {
    if (b.team === team) continue;
    // u runs across the beam, v along it.
    const ua = b.south ? ax - b.x0 : ay - b.y0;
    const ub = b.south ? bx - b.x0 : by - b.y0;
    const va = b.south ? ay : ax;
    const vb = b.south ? by : bx;
    const v0 = b.south ? b.y0 : b.x0;
    const v1 = b.south ? b.y1 : b.x1;
    let v: number;
    if (ua === 0 && ub === 0) {
      if (va <= v0 && vb > v0) v = v0;
      else if (va >= v1 && vb < v1) v = v1;
      else continue;
    } else {
      if (ua === 0 || (ub === 0 ? !touch : ua < 0 === ub < 0)) continue;
      const n = Math.abs(ua);
      v = va + Math.trunc(((vb - va) * n) / (n + Math.abs(ub)));
      if (v < v0 || v > v1) continue;
    }
    const x = b.south ? b.x0 : v;
    const y = b.south ? v : b.y0;
    const d = (x - ax) * (x - ax) + (y - ay) * (y - ay);
    if (hit && d >= hitD) continue;
    hit = { x, y, beam: b };
    hitD = d;
  }
  return hit;
}

/** Tile under a point (sub-units), clamped to the map. */
export function beamTileAt(world: World, x: number, y: number): number {
  const W = world.map.width;
  const tx = Math.min(W - 1, Math.max(0, Math.floor(x / SUB_PER_TILE)));
  const ty = Math.min(world.map.height - 1, Math.max(0, Math.floor(y / SUB_PER_TILE)));
  return ty * W + tx;
}
