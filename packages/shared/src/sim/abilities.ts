// Unit & commander abilities (§7.2 Flare/Signature, §11.3 Scout Bike Flare, §10.3 Warden Taunt, §15 faction
// abilities). Abilities are data (AbilityDef) + a handler registered by id. Faction modules (M4) register
// their own handlers with defineAbility; an ability without a handler can't be cast (no cooldown spent).
import { entityIs } from '../data/classes';
import type { AbilityDef } from '../data/types';
import { secToTicks, SUB_PER_TILE } from '../math/fixed';
import { canAfford, spend, toMilli } from './resources';
import { canAct } from './status';
import { forUnitsInRadius } from './spatial';
import { dist2ToTarget, isValidTarget } from './targeting';
import type { Entity, Unit, World } from './types';
import { addRevealer } from './visibility';
import { areEnemies, emit, getEntity, teamOf, weaponsHot } from './world';

export interface AbilityCast {
  world: World;
  caster: Unit;
  ability: AbilityDef;
  /** Target point (sub-units), already range-checked. */
  x: number;
  y: number;
  /** Target entity id (0 = none). */
  target: number;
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

/** Ticks until the unit can use this ability again (0 = ready). */
export function abilityCooldownLeft(world: World, u: Unit, id: string): number {
  return Math.max(0, (u.abilityReady[id] ?? 0) - world.tick);
}

/** Is this a unit or building the ability is for (whether or not anyone sees it)? What does harm is for enemies' only. */
export function abilitySuits(world: World, pid: number, a: AbilityDef, e: Entity): boolean {
  if (e.hp <= 0 || (e.kind === 'structure' && e.state !== 'active')) return false;
  if (a.targeting !== 'point' && a.targeting !== e.kind) return false;
  if (a.hostile && (e.owner < 0 || !areEnemies(world, pid, e.owner))) return false;
  return !a.on || a.on.some((cls) => entityIs(e, cls));
}

/**
 * Cast an ability: checks the unit can act, the cooldown, the target, range (to a building's edge) and cost, runs the
 * handler, then starts the cooldown and emits an `fx` event named after the ability.
 */
export function castAbility(world: World, u: Unit, a: AbilityDef, x?: number, y?: number, target = 0): boolean {
  if (u.hp <= 0 || u.inside || !canAct(u)) return false;
  if (a.hostile && !weaponsHot(world)) return false;
  if (abilityCooldownLeft(world, u, a.id) > 0) return false;
  const h = handlers.get(a.id);
  if (!h) return false;
  let px = u.x;
  let py = u.y;
  let away2 = 0;
  if (a.targeting === 'unit' || a.targeting === 'structure') {
    const e = getEntity(world, target);
    if (!e || !abilitySuits(world, u.owner, a, e) || (a.hostile && !isValidTarget(world, u.owner, e))) return false;
    px = e.x;
    py = e.y;
    away2 = dist2ToTarget(u.x, u.y, e);
  } else if (a.targeting === 'point') {
    px = x ?? u.x;
    py = y ?? u.y;
    away2 = (px - u.x) ** 2 + (py - u.y) ** 2;
  }
  if (a.range && away2 > (a.range * SUB_PER_TILE) ** 2) return false;
  const cost = a.cost && u.owner >= 0 ? toMilli(a.cost) : null;
  if (cost && !canAfford(world.players[u.owner], cost)) return false;
  if (!h({ world, caster: u, ability: a, x: px, y: py, target })) return false;
  if (cost) spend(world.players[u.owner], cost);
  u.abilityReady[a.id] = world.tick + secToTicks(a.cooldownSec);
  emit(world, { t: 'fx', id: a.id, x: px, y: py, owner: u.owner });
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
