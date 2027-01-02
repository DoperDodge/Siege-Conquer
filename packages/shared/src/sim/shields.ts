// Shield bubbles (§10.2 Shield Projector, §10.3 Aegis Drone): which there are, which of them are up, what each covers, and
// where a shot strikes one. What they take off the damage, how they break and mend: systems/combat.ts (D-COMBAT-8).
import { COMBAT } from '../data/constants';
import { structureDef, unitDef } from '../data/registry';
import { SUB_PER_TILE } from '../math/fixed';
import { satisfactionOf } from './grid';
import { canAct } from './status';
import { dist2ToRect } from './targeting';
import type { Entity, Unit, World } from './types';
import { areEnemies, teamOf } from './world';

export interface Bubble {
  /** What makes it: it stands or hovers in the middle. */
  e: Entity;
  team: number;
  /** Radius in tiles. */
  r: number;
}

export function isAegis(u: Unit): boolean {
  return !!unitDef(u.def).flags?.includes('aegis');
}

/** Everything that can put up a bubble, in the order in which overlapping ones drain. */
export function bubbles(world: World): Bubble[] {
  const list: Bubble[] = [];
  for (const s of world.structures.values()) {
    const d = structureDef(s.def);
    if (d.shield) list.push({ e: s, team: teamOf(world, s.owner), r: d.shield.radius });
  }
  for (const u of world.units.values()) if (isAegis(u)) list.push({ e: u, team: teamOf(world, u.owner), r: COMBAT.aegisRadius });
  return list;
}

/** The same, listed once per tick, for the fights. (Not for views: what somebody is shown must leave no trace in the world.) */
function listed(world: World): readonly Bubble[] {
  let c = world.cache.shields as { tick: number; list: Bubble[] } | undefined;
  if (c?.tick !== world.tick) world.cache.shields = c = { tick: world.tick, list: bubbles(world) };
  return c.list;
}

/** Does this projector's or Aegis Drone's bubble stand? (One that has broken has no HP until it is back.) */
export function bubbleUp(world: World, e: Entity): boolean {
  if (e.kind === 'unit') return canAct(e) && !e.inside && (e.fx.aegisHp ?? 0) > 0;
  return e.shieldHp > 0 && satisfactionOf(world, e) > 0;
}

/** How much of it is left: percent in steps of 5, rounded up. */
export function bubbleLeft({ e }: Bubble): number {
  const [hp, max] = e.kind === 'unit' ? [e.fx.aegisHp ?? 0, COMBAT.aegisHp] : [e.shieldHp, structureDef(e.def).shield!.hp];
  return Math.min(100, Math.ceil((hp * 20) / max) * 5);
}

function inside(b: Bubble, x: number, y: number): boolean {
  const dx = x - b.e.x;
  const dy = y - b.e.y;
  const r = b.r * SUB_PER_TILE;
  return dx * dx + dy * dy <= r * r;
}

/** A unit whose middle is in it, a building that reaches into it. */
function covers(b: Bubble, target: Entity): boolean {
  if (target.kind === 'unit') return inside(b, target.x, target.y);
  const r = b.r * SUB_PER_TILE;
  return dist2ToRect(b.e.x, b.e.y, target) <= r * r;
}

/**
 * The bubbles that take what `attacker` (an owner) does to `target`, in the order in which they drain: all of the
 * target's side that are up and cover it. None for friendly fire.
 */
export function shieldsOver(world: World, attacker: number, target: Entity): Bubble[] {
  if (attacker >= 0 && !areEnemies(world, attacker, target.owner)) return [];
  const team = teamOf(world, target.owner);
  return listed(world).filter((b) => b.team === team && covers(b, target) && bubbleUp(world, b.e));
}

/** Halvings of a shot's way until it is known where it meets a bubble: 1/4096 of 20 tiles is less than a tenth of a pixel. */
const HALVINGS = 12;

/** Where a shot of `attacker` straight from there to the middle of `target` strikes the shield over it. Null: there is none in its way. */
export function strikeAt(world: World, attacker: number, from: { x: number; y: number }, target: Entity): { x: number; y: number } | null {
  const [b] = shieldsOver(world, attacker, target);
  if (!b || inside(b, from.x, from.y) || !inside(b, target.x, target.y)) return null;
  const at = (k: number) => ({ x: from.x + Math.trunc(((target.x - from.x) * k) / (1 << HALVINGS)), y: from.y + Math.trunc(((target.y - from.y) * k) / (1 << HALVINGS)) });
  let out = 0;
  let into = 1 << HALVINGS;
  while (into - out > 1) {
    const k = (out + into) >> 1;
    const p = at(k);
    if (inside(b, p.x, p.y)) into = k;
    else out = k;
  }
  return at(into);
}
