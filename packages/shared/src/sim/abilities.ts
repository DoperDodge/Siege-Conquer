// Unit & commander abilities (§7.2 Flare/Signature, §11.3 Scout Bike Flare, §10.3 Warden Taunt, §15 faction
// abilities). Abilities are data (AbilityDef) + a handler registered by id. Faction modules (M4) register
// their own handlers with defineAbility; an ability without a handler can't be cast (no cooldown spent).
import type { AbilityDef } from '../data/types';
import { secToTicks, SUB_PER_TILE } from '../math/fixed';
import { canAfford, spend, toMilli } from './resources';
import { canAct } from './status';
import { forUnitsInRadius } from './spatial';
import type { Unit, World } from './types';
import { addRevealer } from './visibility';
import { areEnemies, emit, teamOf, weaponsHot } from './world';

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

/**
 * Cast an ability: checks the unit can act, the cooldown, range (point / entity targets) and cost, runs the
 * handler, then starts the cooldown and emits an `fx` event named after the ability.
 */
export function castAbility(world: World, u: Unit, a: AbilityDef, x?: number, y?: number, target = 0): boolean {
  if (u.hp <= 0 || u.inside || !canAct(u)) return false;
  if (a.hostile && !weaponsHot(world)) return false;
  if (abilityCooldownLeft(world, u, a.id) > 0) return false;
  const h = handlers.get(a.id);
  if (!h) return false;
  let px = x ?? u.x;
  let py = y ?? u.y;
  if (a.targeting === 'unit' || a.targeting === 'structure') {
    const e = world.units.get(target) ?? world.structures.get(target);
    if (!e) return false;
    px = e.x;
    py = e.y;
  }
  if (a.targeting === 'none' || a.targeting === 'self') {
    px = u.x;
    py = u.y;
  } else if (a.range) {
    const r = a.range * SUB_PER_TILE;
    const dx = px - u.x;
    const dy = py - u.y;
    if (dx * dx + dy * dy > r * r) return false;
  }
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
