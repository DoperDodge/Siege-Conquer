// The single damage pipeline (§11.4). Every source of damage (weapons, splash, hazards, abilities,
// superweapons, lava, compactor...) goes through damageEntity / damageArea so that grace rules,
// the damage matrix, veterancy logs, shields, statuses, stats and Battle Smoke stay consistent.
// Deaths are processed later in the tick by systems/deaths.ts (hp ≤ 0).

import { CORE_UPGRADING_DAMAGE_MULT, COMBAT } from '../data/constants';
import { applyMatrix } from '../data/damage';
import { structureDef, unitDef } from '../data/registry';
import type { ArmorClass, DamageType } from '../data/types';
import { dist2, HALF_TILE, SUB_PER_TILE } from '../math/fixed';
import { ANGLE_UNITS, angleDiff, atan2Int } from '../math/trig';
import { isSetUp } from './deploy';
import { holderOf } from './garrison';
import { forUnitsInRadius } from './spatial';
import { damageDealt, modifyDamage } from './traits';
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
  /** Where it comes from: a front shield covers one side only. Without it, from nowhere a shield would be in the way. */
  from?: { x: number; y: number };
  /** Where a shield that takes it is struck (default: at the target). */
  at?: { x: number; y: number };
}

export type DamageHook = (world: World, target: Entity, amount: number, o: DamageOpts) => number;
const preHooks: DamageHook[] = [];
const postHooks: ((world: World, target: Entity, dealt: number, o: DamageOpts) => void)[] = [];

/** Register a hook that can modify damage before it is applied (shields, Aegis, Entrench, factions). */
export function onBeforeDamage(h: DamageHook): void {
  preHooks.push(h);
}
/** Register a hook called after damage was dealt (Brood biomass, Most Wanted...). */
export function onAfterDamage(h: (world: World, target: Entity, dealt: number, o: DamageOpts) => void): void {
  postHooks.push(h);
}

export function armorOf(e: Entity): ArmorClass {
  if (e.kind === 'unit') return isSetUp(e) && unitDef(e.def).deploy?.wall ? 'wall' : unitDef(e.def).armor;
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
  // Grace Veil: enemies can't hurt anything during grace — handled by pvpAllowed.
  if (!o.environment && !pvpAllowed(world, o.attackerOwner, holderOf(world, target))) return 0;
  const dealt = deal(world, target, amount, o);
  if (dealt > 0 && target.kind === 'structure' && target.garrison.length) hitGarrison(world, target, amount, o);
  return dealt;
}

/**
 * A weapon has hit a manned building (§11.9): the first unit in it is hit as well, half as hard as it would be outside,
 * twice as hard as that by fire. (Whoever is left when the building falls is the deaths system's business.)
 */
function hitGarrison(world: World, s: Structure, amount: number, o: DamageOpts): void {
  if (o.trueDamage || o.environment || s.hp <= 0) return;
  for (const id of s.garrison) {
    const u = world.units.get(id);
    if (!u || u.hp <= 0) continue;
    if (!areEnemies(world, o.attackerOwner, u.owner)) return;
    const share = COMBAT.garrisonDamageTaken * (o.type === 'fire' ? COMBAT.fireVsGarrisonMult : 1);
    deal(world, u, amount, { ...o, multPct: Math.floor((o.multPct ?? 100) * share), from: undefined });
    return;
  }
}

/** What a unit's front shield (§15.6) lets through of a hit from there. */
function pastShield(u: Unit, from: { x: number; y: number }, dmg: number): number {
  const shield = unitDef(u.def).frontShield;
  if (!shield) return dmg;
  const off = Math.abs(angleDiff(u.facing, atan2Int(from.y - u.y, from.x - u.x)));
  return off * 720 > shield.arcDeg * ANGLE_UNITS ? dmg : Math.max(1, Math.floor((dmg * (100 - shield.pct)) / 100));
}

function deal(world: World, target: Entity, amount: number, o: DamageOpts): number {
  let dmg = o.trueDamage ? amount : applyMatrix(amount, o.type, armorOf(target));
  if (dmg <= 0) return 0;
  if (o.multPct !== undefined && o.multPct !== 100) dmg = Math.max(1, Math.floor((dmg * o.multPct) / 100));
  const by = o.attackerOwner >= 0 && areEnemies(world, o.attackerOwner, target.owner) ? world.players[o.attackerOwner] : undefined;
  if (by) dmg = modifyDamage(world, by, target, dmg);
  if (o.from && !o.trueDamage && target.kind === 'unit') dmg = pastShield(target, o.from, dmg);

  // Statuses on the target, and what it has gained by setting itself up.
  let armor = target.kind === 'unit' && isSetUp(target) ? (unitDef(target.def).deploy?.armorPct ?? 0) : 0;
  for (const st of target.statuses) {
    if (st.id === 'corroded') dmg = Math.floor((dmg * (100 + COMBAT.corrodePctPerStack * st.stacks)) / 100);
    if (st.id === 'entrenched') armor += COMBAT.entrenchArmorPct;
  }
  if (armor) dmg = Math.floor((dmg * 100) / (100 + armor));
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
  // Overkill (damage past 0 HP) is remembered for transports: passengers take 50% of it (§11.9).
  if (dmg > target.hp) target.fx.overkill = dmg - target.hp;
  dmg = Math.min(dmg, target.hp);
  target.hp -= dmg;
  target.lastDamagedTick = world.tick;
  // Veterancy damage log (§11.5: XP split by damage share over the victim's last 10 s).
  if (o.attackerId && by) {
    target.damageLog.push({ attacker: o.attackerId, owner: by.id, amount: dmg, tick: world.tick });
    if (target.damageLog.length > 32) target.damageLog.shift();
    by.stats.damageDealt += dmg;
  }
  if (target.owner >= 0) world.players[target.owner].stats.damageTaken += dmg;
  world.damageSamples.push({ x: target.x, y: target.y, amount: dmg, tick: world.tick });
  if (by) damageDealt(world, by, target, dmg);
  for (const h of postHooks) h(world, target, dmg, o);
  return dmg;
}

export interface AreaOpts extends DamageOpts {
  /** Also hit aircraft (default: ground only). */
  includeAir?: boolean;
  /** Hit only aircraft (Flak). */
  airOnly?: boolean;
  /** Damage at the edge of the radius in percent of the center (100 = flat). */
  edgePct?: number;
  /** Entity id to skip (e.g. the primary target already hit directly). */
  excludeId?: number;
  /** Also hit the attacker's own and allied things. */
  friendly?: boolean;
  /** Skip structures entirely. */
  unitsOnly?: boolean;
  /** Called for each entity that took damage (statuses, kill credit). */
  onHit?: (e: Entity, dealt: number) => void;
}

/**
 * Damage everything in a radius (sub-units). Falloff: damage at the edge = edgePct% of center damage
 * (100 = flat). Hits ground units/structures; air only if includeAir (or only air if airOnly). Uses the spatial
 * hash for units and the occupancy grid for structures, so cost scales with the radius, not the world.
 * Unless `from` says otherwise it hits from its center outwards; what it falls on has nothing in between.
 */
export function damageArea(world: World, x: number, y: number, radius: number, amount: number, o: AreaOpts): number {
  let total = 0;
  const r2 = radius * radius;
  const edge = o.edgePct ?? 100;
  const opts: DamageOpts = { type: o.type, attackerId: o.attackerId, attackerOwner: o.attackerOwner, multPct: o.multPct, splash: true, trueDamage: o.trueDamage, environment: o.environment, at: o.at };
  const center = { x, y };
  const hit = (e: Entity, d2: number) => {
    if (e.id === o.excludeId || e.hp <= 0) return;
    if (!o.friendly && !o.environment && o.attackerOwner >= 0 && e.owner >= 0 && !areEnemies(world, o.attackerOwner, e.owner)) return;
    let dmg = amount;
    if (edge !== 100 && r2 > 0) {
      // Linear falloff on the squared-distance ratio, in integers.
      const frac = Math.floor((d2 * 1000) / r2); // 0..1000
      const pctNow = 100 - Math.floor(((100 - edge) * frac) / 1000);
      dmg = Math.floor((amount * pctNow) / 100);
    }
    if (dmg <= 0) return;
    opts.from = o.from ?? (d2 > HALF_TILE * HALF_TILE ? center : undefined);
    const dealt = damageEntity(world, e, dmg, opts);
    total += dealt;
    if (dealt > 0 && o.onHit) o.onHit(e, dealt);
  };
  const units: [Unit, number][] = [];
  forUnitsInRadius(world, x, y, radius, (u, d2) => {
    if (u.inside || u.burrowed) return;
    const air = unitDef(u.def).move === 'air';
    if (o.airOnly ? !air : air && !o.includeAir) return;
    units.push([u, d2]);
  });
  for (const [u, d2] of units) hit(u, d2);
  if (o.airOnly || o.unitsOnly) return total;
  const W = world.map.width;
  const tx0 = Math.max(0, Math.floor((x - radius) / SUB_PER_TILE));
  const ty0 = Math.max(0, Math.floor((y - radius) / SUB_PER_TILE));
  const tx1 = Math.min(W - 1, Math.floor((x + radius) / SUB_PER_TILE));
  const ty1 = Math.min(world.map.height - 1, Math.floor((y + radius) / SUB_PER_TILE));
  const occ = world.occ;
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const i = ty * W + tx;
      const id = occ[i];
      // Footprints are rectangles: visit each structure once, at the top-left tile of its clipped footprint.
      if (!id || (tx > tx0 && occ[i - 1] === id) || (ty > ty0 && occ[i - W] === id)) continue;
      const s = world.structures.get(id);
      if (!s || s.state === 'plan' || s.state === 'packed') continue;
      // Closest point of the footprint.
      const minX = s.tx * SUB_PER_TILE, minY = s.ty * SUB_PER_TILE, maxX = (s.tx + s.w) * SUB_PER_TILE, maxY = (s.ty + s.h) * SUB_PER_TILE;
      const cx = x < minX ? minX : x > maxX ? maxX : x;
      const cy = y < minY ? minY : y > maxY ? maxY : y;
      const d2 = dist2(cx, cy, x, y);
      if (d2 <= r2) hit(s, d2);
    }
  }
  return total;
}

export function isUnit(e: Entity): e is Unit {
  return e.kind === 'unit';
}
export function isStructure(e: Entity): e is Structure {
  return e.kind === 'structure';
}
