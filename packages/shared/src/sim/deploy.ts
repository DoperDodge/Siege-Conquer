// Deploying (§11.6): units that set themselves up where they stand, as a wall (Rampart Walker) or as a fortress (Bastion
// Colossus). `u.deployed` keeps such a unit in its place from the moment it begins until it is packed up again. What it is
// good for there (data: `UnitDef.deploy`) it has only while it stands ready, not while it unfolds or folds.

import { unitDef } from '../data/registry';
import { HALF_TILE, secToTicks, SUB_PER_TILE } from '../math/fixed';
import { ANGLE_UNITS, angleDiff } from '../math/trig';
import type { Unit, World } from './types';
import { emit } from './world';

/** Unfolding (`up`) or folding, done at this tick (plain data in `Unit.fx.deploying`). */
interface Change {
  up: boolean;
  at: number;
}

const changeOf = (u: Unit) => u.fx.deploying as Change | undefined;

/** Does it stand there with all it has to offer? */
export function isSetUp(u: Unit): boolean {
  return u.deployed && !u.fx.deploying;
}

/** Is it just unfolding or just folding? */
export function changing(u: Unit): 'up' | 'down' | null {
  const c = changeOf(u);
  return c ? (c.up ? 'up' : 'down') : null;
}

/** Is it set up or about to be? (One that is packing up can be told already where to go.) */
export function staysPut(u: Unit): boolean {
  return u.deployed && changeOf(u)?.up !== false;
}

/** Begin to set it up or to pack it up. Half way it turns round: what has been done takes its share of the time to undo. */
export function deploy(world: World, u: Unit, up: boolean): void {
  const d = unitDef(u.def).deploy;
  if (!d || staysPut(u) === up) return;
  const ticks = (way: boolean) => secToTicks(way ? d.setupSec : d.packSec);
  const c = changeOf(u);
  const left = c ? Math.ceil((ticks(up) * (ticks(!up) - (c.at - world.tick))) / ticks(!up)) : ticks(up);
  u.deployed = true;
  u.fx.deploying = { up, at: world.tick + left } satisfies Change;
  emit(world, { t: 'fx', id: up ? 'deploy' : 'undeploy', x: u.x, y: u.y, owner: u.owner });
}

export function deployTick(world: World, u: Unit): void {
  const c = changeOf(u);
  if (!c) return;
  if (c.up && unitDef(u.def).deploy?.wall) lineUp(u, c.at - world.tick + 1);
  if (world.tick < c.at) return;
  delete u.fx.deploying;
  u.deployed = c.up;
  if (c.up) emit(world, { t: 'fx', id: 'set_up', x: u.x, y: u.y, owner: u.owner });
}

const QUARTER = ANGLE_UNITS / 4;

/** A wall stands on whole tiles: it settles onto the middle of its own and turns to the nearest side, all of it in `ticks`. */
function lineUp(u: Unit, ticks: number): void {
  const middle = (v: number) => Math.floor(v / SUB_PER_TILE) * SUB_PER_TILE + HALF_TILE;
  u.x += Math.trunc((middle(u.x) - u.x) / ticks);
  u.y += Math.trunc((middle(u.y) - u.y) / ticks);
  const off = angleDiff(u.facing, Math.round(u.facing / QUARTER) * QUARTER);
  u.facing = (u.facing + Math.trunc(off / ticks) + ANGLE_UNITS) % ANGLE_UNITS;
}
