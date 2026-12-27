// Unit & commander abilities (§7.2 Flare/Signature, §11.3 Scout Bike Flare, §10.3 Warden Taunt, §15 faction
// abilities). Abilities are data (AbilityDef) + a handler registered by id. Faction modules (M4) register
// their own handlers with defineAbility; an ability without a handler can't be cast (no cooldown spent).
import { entityIs } from '../data/classes';
import type { AbilityDef } from '../data/types';
import { isqrt, secToTicks, SUB_PER_TILE } from '../math/fixed';
import { canAfford, spend, toMilli } from './resources';
import { canAct } from './status';
import { forUnitsInRadius } from './spatial';
import { dist2ToTarget, isValidTarget } from './targeting';
import type { Entity, Unit, World } from './types';
import { addRevealer } from './visibility';
import { areEnemies, emit, getEntity, inBounds, teamOf, vox, weaponsHot } from './world';

export interface AbilityCast {
  world: World;
  caster: Unit;
  ability: AbilityDef;
  /** Target point (sub-units), already range-checked. */
  x: number;
  y: number;
  /** Target entity id (0 = none). */
  target: number;
  /** Where the caster was when it was told to: it may have walked into range since. */
  from: { x: number; y: number };
}

/** Returns true if the ability was used (its cooldown then starts). */
export type AbilityHandler = (c: AbilityCast) => boolean;

const handlers = new Map<string, AbilityHandler>();

export function defineAbility(id: string, h: AbilityHandler): void {
  handlers.set(id, h);
}

export function hasAbilityHandler(id: string): boolean {
  return handlers.has(id);
}

/** How often an ability can be used right now and, if it can't, in how many ticks, going by the tick when it is all there. */
export function abilityStock(a: AbilityDef, full: number, tick: number): { uses: number; wait: number } {
  const n = a.charges ?? 1;
  const left = Math.max(0, full - tick);
  const each = secToTicks(a.cooldownSec);
  const uses = left ? Math.max(0, n - Math.ceil(left / each)) : n;
  return { uses, wait: uses ? 0 : left - (n - 1) * each };
}

/** Ticks until the unit can use this ability again (0 = ready). */
export function abilityCooldownLeft(world: World, u: Unit, a: AbilityDef): number {
  return abilityStock(a, u.abilityReady[a.id] ?? 0, world.tick).wait;
}

/** Where something comes down that your ship throws at a spot: there or, out of its reach, as far as it goes in that direction. */
export function withinReach(from: { x: number; y: number }, a: Pick<AbilityDef, 'range'>, x: number, y: number): { x: number; y: number } {
  const r = (a.range ?? 0) * SUB_PER_TILE;
  const [dx, dy] = [x - from.x, y - from.y];
  const far2 = dx * dx + dy * dy;
  if (!r || far2 <= r * r) return { x, y };
  const far = isqrt(far2 - 1) + 1; // rounded up: never a hair too far
  return { x: from.x + Math.trunc((dx * r) / far), y: from.y + Math.trunc((dy * r) / far) };
}

/** Is this a unit or building the ability is for (whether or not anyone sees it)? What does harm is for enemies' only, the rest for friends'. */
export function abilitySuits(world: World, pid: number, a: AbilityDef, e: Entity): boolean {
  if (e.hp <= 0 || (e.kind === 'structure' && e.state !== 'active')) return false;
  if ((a.targeting === 'unit' || a.targeting === 'structure') && a.targeting !== e.kind) return false;
  if (e.owner < 0 || areEnemies(world, pid, e.owner) !== !!a.hostile) return false;
  return !a.on || a.on.some((cls) => entityIs(e, cls));
}

/** Can `u` use it on this right now: something it is for, in sight if it does harm, in range (to a building's edge)? */
function reaches(world: World, u: Unit, a: AbilityDef, e: Entity): boolean {
  if (a.range && dist2ToTarget(u.x, u.y, e) > (a.range * SUB_PER_TILE) ** 2) return false;
  return abilitySuits(world, u.owner, a, e) && (!a.hostile || isValidTarget(world, u.owner, e));
}

/** The nearest thing it can be used on from here. */
function nearest(world: World, u: Unit, a: AbilityDef): Entity | undefined {
  let best: Entity | undefined;
  let bestD = Infinity;
  const look = (e: Entity) => {
    const d = dist2ToTarget(u.x, u.y, e);
    if (d >= bestD || !reaches(world, u, a, e)) return;
    best = e;
    bestD = d;
  };
  for (const s of world.structures.values()) look(s);
  forUnitsInRadius(world, u.x, u.y, a.range! * SUB_PER_TILE, look);
  return best;
}

/** An ability that takes its time (`channelSec`), and what for. */
interface Channel {
  id: number;
  start: number;
}

/**
 * Cast an ability: checks the unit can act, the cooldown, the target, range and cost, runs the handler, then starts the
 * cooldown and emits an `fx` event named after the ability (with its radius). One that takes its time only begins here
 * (`channelTick`).
 */
export function castAbility(world: World, u: Unit, a: AbilityDef, x?: number, y?: number, target = 0, from: { x: number; y: number } = u): boolean {
  if (u.hp <= 0 || u.inside || !canAct(u)) return false;
  if (a.hostile && !weaponsHot(world)) return false;
  if (abilityCooldownLeft(world, u, a) > 0) return false;
  let px = u.x;
  let py = u.y;
  if (a.targeting === 'near') {
    const e = nearest(world, u, a);
    if (!e) {
      vox(world, u.owner, 'Invalid target.', 2);
      return false;
    }
    px = e.x;
    py = e.y;
    target = e.id;
  } else if (a.targeting === 'unit' || a.targeting === 'structure' || a.targeting === 'entity') {
    const e = getEntity(world, target);
    if (!e || !reaches(world, u, a, e)) return false;
    px = e.x;
    py = e.y;
  } else if (a.targeting === 'point') {
    px = x ?? u.x;
    py = y ?? u.y;
    if (!inBounds(world, Math.floor(px / SUB_PER_TILE), Math.floor(py / SUB_PER_TILE))) return false;
    if (a.range && (px - u.x) ** 2 + (py - u.y) ** 2 > (a.range * SUB_PER_TILE) ** 2) return false;
  }
  if (a.channelSec) {
    if (u.fx.channel) return false; // at it already
    u.fx.channel = { id: target, start: world.tick } satisfies Channel;
    return true;
  }
  return goOff(world, u, a, px, py, target, from);
}

/** Per tick: an ability that takes its time goes off once the caster has been in reach for that long. */
export function channelTick(world: World, u: Unit, a: AbilityDef): void {
  const c = u.fx.channel as Channel | undefined;
  if (!c) return;
  const e = getEntity(world, c.id);
  const there = !!e && canAct(u) && reaches(world, u, a, e);
  if (there && world.tick - c.start < secToTicks(a.channelSec!)) return;
  delete u.fx.channel;
  if (there) goOff(world, u, a, e.x, e.y, e.id);
}

/** What it is after and how far it is (0..1000), for the view. */
export function channelProgress(world: World, u: Unit, a: AbilityDef): { ability: string; id: number; progress: number } | null {
  const c = u.fx.channel as Channel | undefined;
  return c ? { ability: a.id, id: c.id, progress: Math.floor(((world.tick - c.start) * 1000) / secToTicks(a.channelSec!)) } : null;
}

function goOff(world: World, u: Unit, a: AbilityDef, px: number, py: number, target: number, from: { x: number; y: number } = u): boolean {
  const h = handlers.get(a.id);
  if (!h) return false;
  const cost = a.cost && u.owner >= 0 ? toMilli(a.cost) : null;
  if (cost && !canAfford(world.players[u.owner], cost)) return false;
  if (!h({ world, caster: u, ability: a, x: px, y: py, target, from })) return false;
  if (cost) spend(world.players[u.owner], cost);
  u.abilityReady[a.id] = Math.max(u.abilityReady[a.id] ?? 0, world.tick) + secToTicks(a.cooldownSec);
  const r = num(a, 'radius', 0);
  emit(world, { t: 'fx', id: a.id, x: px, y: py, owner: u.owner, ...(r ? { r } : {}), ...(a.quiet ? { own: true } : {}) });
  return true;
}

function num(a: AbilityDef, key: string, dflt: number): number {
  const v = a.params[key];
  return typeof v === 'number' ? v : dflt;
}

// ------------------------------------------------------------------------------------------ built-ins
/** Flare (§7.2, §11.3): reveal radius 8 for 6 s at a point, detecting stealthed and burrowed units. */
defineAbility('flare', ({ world, caster, ability, x, y }) => {
  if (caster.owner < 0) return false;
  addRevealer(world, teamOf(world, caster.owner), x, y, num(ability, 'radius', 8), secToTicks(num(ability, 'durationSec', 6)), true);
  return true;
});

/** Warden Taunt (§10.3): enemies within 4 tiles target the Warden for 3 s. */
defineAbility('taunt', ({ world, caster, ability }) => {
  const r = num(ability, 'radius', 4) * SUB_PER_TILE;
  const until = world.tick + secToTicks(num(ability, 'durationSec', 3));
  forUnitsInRadius(world, caster.x, caster.y, r, (u) => {
    if (u.hp <= 0 || u.isCommander || !areEnemies(world, caster.owner, u.owner)) return;
    u.fx.taunt = { by: caster.id, until };
    u.targetId = caster.id;
  });
  return true;
});
