// What the tests about the factions' units have in common, PLUNDER's (§15.1) first: a raid on a faction without traits,
// in an open field.
import { expect } from 'vitest';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE, dist } from '../../math/fixed';
import type { Sim } from '../sim';
import type { Entity, SimEvent, Unit, World } from '../types';
import { spawnUnit } from '../world';
import { PLAIN, benchCommander, commander, player, run, see, testSim, weaponsFree } from './helpers';

export const PLUNDER: FactionId = 'plunder';
export const HOARD = 1.75;
export const TILE = SUB_PER_TILE;
/** An open field far from both cores (P0's at 60,60; P1's at 190,190). */
export const FX = 120;
export const FY = 120;

/** Plunder (P0) against a faction without traits (P1), the weapons free, the commanders at home. */
export function raid(live = true): { sim: Sim; w: World } {
  const { sim, w } = sortie(live);
  benchCommander(w, 0);
  return { sim, w };
}
/** The same with P0's ship in the middle of the field. It holds its fire and does nothing by itself. */
export function sortie(live = true, o: { factions?: FactionId[]; seed?: number } = {}): { sim: Sim; w: World; ship: Unit } {
  const sim = testSim({ factions: [PLUNDER, PLAIN], ...o });
  const w = sim.world;
  if (live) weaponsFree(w);
  for (const p of w.players) if (p.id > 0) benchCommander(w, p.id);
  const ship = commander(sim);
  ship.x = FX * TILE;
  ship.y = FY * TILE;
  ship.cooldowns.fill(1_000_000);
  player(sim).cmdr.assist = false;
  return { sim, w, ship };
}
/** Two factions without traits, so that the units are what they are in anybody's hands, and no ship about. */
export function openField(factions: FactionId[] = [PLAIN, PLAIN]): { sim: Sim; w: World } {
  const { sim, w, ship } = sortie(true, { factions });
  ship.y = 10 * TILE;
  return { sim, w };
}
/** A unit this many tiles from the middle of the field. */
export const unit = (w: World, def: string, pid: number, dx = 0, dy = 0): Unit => spawnUnit(w, def, pid, Math.round((FX + dx) * TILE), Math.round((FY + dy) * TILE));
/** One that stands where it is, does nothing by itself and survives all of this. */
export function dummy(w: World, def: string, dx: number, dy = 0, pid = 1): Unit {
  const u = unit(w, def, pid, dx, dy);
  u.fx.scripted = true;
  u.hp = u.maxHp = 50_000;
  return u;
}
/** Where a unit is, in tiles from the middle of the field. */
export const at = (u: Unit): [number, number] => [u.x / TILE - FX, u.y / TILE - FY];
export const apart = (a: Unit, b: { x: number; y: number }) => dist(a.x, a.y, b.x, b.y) / TILE;
/** Steps until `done`; how many ticks that took (−1: it never was). */
export function until(sim: Sim, done: () => boolean, max: number): number {
  for (let i = 1; i <= max; i++) {
    sim.step();
    if (done()) return i;
  }
  return -1;
}
/** What the next shot `u` fires at `t` takes off it (both stand still, whatever else is near). */
export function shot(sim: Sim, u: Unit, t: Entity): number {
  u.fx.scripted = true;
  u.cooldowns.fill(0);
  see(sim.world);
  u.targetId = t.id;
  const hp = t.hp;
  expect(until(sim, () => t.hp < hp, 30)).toBeGreaterThan(0);
  u.targetId = 0;
  run(sim, 20); // whatever is still in the air
  return hp - t.hp;
}
/** What `n` ticks after this bring P0 beyond the stipend, in milli-$. */
export function gain(sim: Sim, n: number, act: () => void): number {
  const p = player(sim);
  const was = p.cash;
  sim.step();
  const stipend = p.cash - was;
  const from = p.cash;
  act();
  run(sim, n);
  return p.cash - from - n * stipend;
}
/** Has this unit been moved from where it stood? */
export const moved = (u: Unit, dx: number, dy = 0) => apart(u, { x: (FX + dx) * TILE, y: (FY + dy) * TILE }) > 0.3;
export const said = (events: SimEvent[], line: string, to = 0) => events.some((e) => e.t === 'vox' && e.to === to && e.line === line);
