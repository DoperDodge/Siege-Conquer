// The single damage pipeline (§11.4). Every source of damage (weapons, splash, hazards, abilities,
// superweapons, lava, compactor...) goes through damageEntity / damageArea so that grace rules,
// the damage matrix, veterancy logs, shields, statuses, stats and Battle Smoke stay consistent.
// Deaths are processed later in the tick by systems/deaths.ts (hp ≤ 0).

import { CORE_UPGRADING_DAMAGE_MULT, COMBAT } from '../data/constants';
import { applyMatrix } from '../data/damage';
import { structureDef, unitDef } from '../data/registry';
import type { ArmorClass, DamageType } from '../data/types';
import { dist2 } from '../math/fixed';
import type { Entity, Structure, Unit, World } from './types';
import { pvpAllowed, areEnemies } from './world';

export interface DamageOpts {
  type: DamageType;
  /** Attacking entity id (0 = environment). */
  attackerId?: number;
  /** Owner of the attacker (−1 = neutral/environment). */
  attackerOwner: number;
  /** Extra multiplier in percent (veterancy, faction bonuses). Default 100. */
  multPct?: number;
  /** Damage came from splash (Rubber Bumpers resist). */
  splash?: boolean;
  /** Bypass the damage matrix (e.g. % HP damage, superweapon true damage). */
  trueDamage?: boolean;
  /** Ignore grace protection (environment hazards). */
  environment?: boolean;
}

export type DamageHook = (world: World, target: Entity, amount: number, o: DamageOpts) => number;
const preHooks: DamageHook[] = [];
const postHooks: ((world: World, target: Entity, dealt: number, o: DamageOpts) => void)[] = [];

/** Register a hook that can modify damage before it is applied (shields, Aegis, Entrench, factions). */
export function onBeforeDamage(h: DamageHook): void {
  preHooks.push(h);
}
/** Register a hook called after damage was dealt (Plunder theft, Brood biomass, Most Wanted...). */
export function onAfterDamage(h: (world: World, target: Entity, dealt: number, o: DamageOpts) => void): void {
  postHooks.push(h);
}

export function armorOf(e: Entity): ArmorClass {
  if (e.kind === 'unit') return unitDef(e.def).armor;
  const d = structureDef(e.def);
  return d.armor ?? 'structure';
}

/** Is the entity currently damageable at all (plans, invulnerable neutral sites)? */
export function isDamageable(e: Entity): boolean {
  if (e.kind === 'structure') {
    if (e.state === 'plan' || e.state === 'packed') return false;
    if (e.hp >= 99999) return false; // invulnerable neutral sites
  }
  if (e.kind === 'unit' && e.inside) return false;
  return e.hp > 0;
}

/**
 * Apply damage to one entity. Returns damage actually dealt (after matrix/modifiers).
 * `amount` is raw weapon damage before the matrix.
 */
export function damageEntity(world: World, target: Entity, amount: number, o: DamageOpts): number {
  if (!isDamageable(target)) return 0;
  if (!o.environment && !pvpAllowed(world, o.attackerOwner, target.owner)) return 0;
  // Grace Veil: enemies can't hurt anything during grace — handled by pvpAllowed.
  let dmg = o.trueDamage ? amount : applyMatrix(amount, o.type, armorOf(target));
  if (dmg <= 0) return 0;
  if (o.multPct !== undefined && o.multPct !== 100) dmg = Math.max(1, Math.floor((dmg * o.multPct) / 100));

  // Statuses on the target.
  for (const st of target.statuses) {
    if (st.id === 'corroded') dmg = Math.floor((dmg * (100 + COMBAT.corrodePctPerStack * st.stacks)) / 100);
    if (st.id === 'entrenched') dmg = Math.floor((dmg * 100) / (100 + COMBAT.entrenchArmorPct));
  }
  if (target.kind === 'structure') {
    if (o.splash && structureDef(target.def).flags?.includes('splashResist60')) dmg = Math.floor((dmg * 40) / 100);
    if (target.def === 'core' && target.owner >= 0 && world.players[target.owner].coreUpgrade) {
      dmg = Math.floor(dmg * CORE_UPGRADING_DAMAGE_MULT);
    }
  }
  for (const h of preHooks) {
    dmg = h(world, target, dmg, o);
    if (dmg <= 0) return 0;
  }
  dmg = Math.min(dmg, target.hp);
  target.hp -= dmg;
  target.lastDamagedTick = world.tick;
  // Veterancy damage log (§11.5: XP split by damage share over the victim's last 10 s).
  if (o.attackerId && o.attackerOwner >= 0 && areEnemies(world, o.attackerOwner, target.owner)) {
    target.damageLog.push({ attacker: o.attackerId, owner: o.attackerOwner, amount: dmg, tick: world.tick });
    if (target.damageLog.length > 32) target.damageLog.shift();
    world.players[o.attackerOwner].stats.damageDealt += dmg;
  }
  if (target.owner >= 0) world.players[target.owner].stats.damageTaken += dmg;
  world.damageSamples.push({ x: target.x, y: target.y, amount: dmg, tick: world.tick });
  for (const h of postHooks) h(world, target, dmg, o);
  return dmg;
}

/**
 * Damage everything in a radius (sub-units). Falloff: damage at the edge = edgePct% of center damage
 * (100 = flat). Hits ground units/structures; air only if includeAir.
 */
export function damageArea(world: World, x: number, y: number, radius: number, amount: number, o: DamageOpts & { includeAir?: boolean; edgePct?: number; excludeId?: number; friendly?: boolean }): number {
  let total = 0;
  const r2 = radius * radius;
  const edge = o.edgePct ?? 100;
  const hit = (e: Entity, d2: number) => {
    if (e.id === o.excludeId) return;
    if (!o.friendly && o.attackerOwner >= 0 && e.owner >= 0 && !areEnemies(world, o.attackerOwner, e.owner) && !o.environment) return;
    let dmg = amount;
    if (edge !== 100 && r2 > 0) {
      // Linear falloff on squared distance ratio approximated in integers.
      const frac = Math.floor((d2 * 1000) / r2); // 0..1000
      const pctNow = 100 - Math.floor(((100 - edge) * frac) / 1000);
      dmg = Math.floor((amount * pctNow) / 100);
    }
    total += damageEntity(world, e, dmg, { ...o, splash: true });
  };
  for (const u of world.units.values()) {
    if (u.inside || u.burrowed) continue;
    if (!o.includeAir && unitDef(u.def).move === 'air') continue;
    const d2 = dist2(u.x, u.y, x, y);
    if (d2 <= r2) hit(u, d2);
  }
  for (const s of world.structures.values()) {
    if (s.state === 'plan' || s.state === 'packed') continue;
    // Closest point of the footprint.
    const minX = s.tx * 4096, minY = s.ty * 4096, maxX = (s.tx + s.w) * 4096, maxY = (s.ty + s.h) * 4096;
    const cx = x < minX ? minX : x > maxX ? maxX : x;
    const cy = y < minY ? minY : y > maxY ? maxY : y;
    const d2 = dist2(cx, cy, x, y);
    if (d2 <= r2) hit(s, d2);
  }
  return total;
}

export function isUnit(e: Entity): e is Unit {
  return e.kind === 'unit';
}
export function isStructure(e: Entity): e is Structure {
  return e.kind === 'structure';
}
