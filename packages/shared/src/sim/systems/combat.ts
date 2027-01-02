// System 7 (§21.3): combat. Unit weapons & turrets fire at targets (range, min range, air/ground flags,
// cooldowns, charge, power satisfaction × fire rate, coolant), projectiles (travel, arcs, interception by
// Point Defense), splash, chains, pierce, status effects tick, shields (Shield Projector, Aegis Drone), Menders
// and landmines. Every hit goes through sim/damage.ts; deaths are handled later by systems/deaths.ts.
//
// Contract (docs/M1-CONTRACT.md): combat only FIRES. Behavior/commander choose unit targets (`u.targetId`,
// `u.fx.groundTarget`, `u.fx.forceTarget`); combat clears `targetId` when it becomes invalid. Turrets acquire
// their own targets (`s.targetId`). Structure `cooldown` / `chargeTicks` are in milli-ticks so power
// satisfaction and coolant scale fire rate smoothly (D-COMBAT-4).
import { defenseRole, type DefenseRole } from '../../data/classes';
import { COMBAT, DEFENSES } from '../../data/constants';
import { structureDef, unitDef } from '../../data/registry';
import type { DamageType, StatusApplication, StructureDef, WeaponDef } from '../../data/types';
import { HALF_TILE, MILLI, clamp, dist2, isqrt, SUB_PER_TILE } from '../../math/fixed';
import { ANGLE_UNITS, angleDiff, atan2Int, polar } from '../../math/trig';
import { beamCrossing } from '../beams';
import { armorOf, damageArea, damageEntity, isDamageable, onBeforeDamage } from '../damage';
import { isSetUp } from '../deploy';
import { stickyMineTick } from '../factions/contraband';
import { postOf } from '../garrison';
import { mainGridPower, mainSatisfaction, satisfactionOf, workRate } from '../grid';
import { healBase, mendTick, repairPct } from '../repair';
import { isAegis, shieldsOver, strikeAt } from '../shields';
import { forUnitsInRadius } from '../spatial';
import { applyStatus, canAct, firePct, hasStatus, statusTick, workPct } from '../status';
import { storeOf } from '../store';
import { dist2ToRect, findTarget, firePos, fromEdge, inWeaponRange, isAirborne, isValidTarget, overBarriers, pointInWeaponRange, weaponCanHit, weaponRangeSub, weaponsOf } from '../targeting';
import { modifyStat } from '../traits';
import type { Entity, Projectile, Structure, Unit, World } from '../types';
import { rankDamagePct } from '../veterancy';
import { areEnemies, emit, getEntity, newId, pvpAllowed, removeStructure, vox } from '../world';
import { bundleDown, landBundle } from './massdriver';

const PPM = 1_000_000;
const MT = 1000; // milli-ticks per tick

// ------------------------------------------------------------------------------------------ weapon keys
/** Projectile weapon lookup key: 'u:<unitDef>:<index>' or 's:<structureDef>:0' (snapshot-safe, D-COMBAT-5). */
export function weaponKey(e: Entity, i: number): string {
  return `${e.kind === 'unit' ? 'u' : 's'}:${e.def}:${i}`;
}

const keyCache = new Map<string, WeaponDef | null>();
/** Resolve a weapon key (undefined for unknown keys, e.g. ability projectiles that carry their own numbers). */
export function weaponByKey(key: string): WeaponDef | undefined {
  let w = keyCache.get(key);
  if (w === undefined) {
    w = null;
    const a = key.indexOf(':');
    const b = key.lastIndexOf(':');
    if (a > 0 && b > a) {
      const def = key.slice(a + 1, b);
      const i = Number(key.slice(b + 1));
      try {
        w = (key[0] === 'u' ? unitDef(def).weapons[i] : structureDef(def).turret) ?? null;
      } catch {
        w = null;
      }
    }
    keyCache.set(key, w);
  }
  return w ?? undefined;
}

// ------------------------------------------------------------------------------------------ hits
/** Everything an impact needs, from a weapon (hitscan) or a projectile. */
interface Hit {
  src: number;
  owner: number;
  damage: number;
  type: DamageType;
  /** Splash radius in sub-units (0 = single target). */
  splash: number;
  multPct: number;
  /** Force-fired: splash also hits allies; a ground shot hits the structure under it. */
  forced: boolean;
  air: boolean;
  ground: boolean;
  chain?: WeaponDef['chain'];
  onHit?: StatusApplication[];
  fx: string;
  /** Where the shot was fired; a shell that falls from above has no such place, it hits from where it bursts. */
  from?: { x: number; y: number };
  /** Where it strikes the shield over its target, if that isn't at the target itself: it is seen to burst there. */
  at?: { x: number; y: number };
}

function hitOf(src: number, owner: number, w: WeaponDef, multPct: number, forced: boolean, from: { x: number; y: number }): Hit {
  return {
    src,
    owner,
    from,
    damage: w.damage,
    type: w.damageType,
    splash: w.splashRadius ? Math.round(w.splashRadius * SUB_PER_TILE) : 0,
    multPct,
    forced,
    air: w.targetsAir,
    ground: w.targetsGround,
    chain: w.chain,
    onHit: w.onHit,
    fx: w.id,
  };
}

function hitOfProjectile(pr: Projectile): Hit {
  const w = pr.wkey ? weaponByKey(pr.wkey) : undefined;
  return {
    src: pr.src,
    owner: pr.owner,
    damage: pr.damage,
    type: pr.damageType as DamageType,
    splash: pr.splash,
    multPct: pr.mult,
    forced: !!pr.forced,
    air: w ? w.targetsAir : false,
    ground: w ? w.targetsGround : true,
    chain: w?.chain,
    onHit: w?.onHit,
    fx: pr.weapon,
    from: pr.arc ? undefined : { x: pr.sx, y: pr.sy },
  };
}

function applyOnHit(world: World, h: Hit, e: Entity): void {
  if (!h.onHit || e.hp <= 0) return;
  for (const st of h.onHit) applyStatus(world, e, st.status, st.stacks ?? 1, st.durationTicks, st.magnitude ?? 0, h.src);
}

function structureAt(world: World, x: number, y: number): Structure | undefined {
  const tx = Math.floor(x / SUB_PER_TILE);
  const ty = Math.floor(y / SUB_PER_TILE);
  if (tx < 0 || ty < 0 || tx >= world.map.width || ty >= world.map.height) return undefined;
  const id = world.occ[ty * world.map.width + tx];
  return id ? world.structures.get(id) : undefined;
}

/** Resolve a hit at (x, y): splash (area) or the single target, plus chains and on-hit statuses. */
function impact(world: World, h: Hit, target: Entity | null, x: number, y: number): void {
  if (h.splash > 0) {
    damageArea(world, x, y, h.splash, h.damage, {
      type: h.type,
      attackerId: h.src,
      attackerOwner: h.owner,
      multPct: h.multPct,
      edgePct: COMBAT.splashEdgePct,
      includeAir: h.air,
      airOnly: h.air && !h.ground,
      friendly: h.forced,
      from: h.from,
      at: h.at,
      onHit: h.onHit ? (e) => applyOnHit(world, h, e) : undefined,
    });
    // What only hits aircraft bursts up there among them.
    emit(world, { t: 'fx', id: h.ground ? 'boom' : 'air_burst', x: h.at?.x ?? x, y: h.at?.y ?? y, r: h.splash, owner: h.owner });
    return;
  }
  let t = target;
  if (!t && h.forced) t = structureAt(world, x, y) ?? null;
  if (!t || t.hp <= 0) return;
  const dealt = damageEntity(world, t, h.damage, { type: h.type, attackerId: h.src, attackerOwner: h.owner, multPct: h.multPct, from: h.from, at: h.at });
  if (dealt > 0) applyOnHit(world, h, t);
  if (h.chain && t.kind === 'unit') chainFrom(world, h, t);
}

/**
 * Arc Coil style chains: each bounce jumps to the nearest new enemy within chainRangeTiles, with falloff. Under a shield
 * that has just stopped it, it isn't seen to jump on.
 */
function chainFrom(world: World, h: Hit, first: Unit): void {
  const c = h.chain!;
  const hit: number[] = [first.id];
  let cur: Unit = first;
  let dmg = h.damage;
  const r = COMBAT.chainRangeTiles * SUB_PER_TILE;
  for (let b = 0; b < c.bounces; b++) {
    dmg = Math.floor((dmg * (100 - c.falloffPct)) / 100);
    if (dmg <= 0) return;
    const best: { u: Unit | null; d2: number } = { u: null, d2: 0 };
    forUnitsInRadius(world, cur.x, cur.y, r, (u, d2) => {
      if (u.hp <= 0 || u.inside || hit.includes(u.id)) return;
      if (isAirborne(u) ? !h.air : !h.ground) return;
      if (!areEnemies(world, h.owner, u.owner) || !pvpAllowed(world, h.owner, u.owner)) return;
      if (!isAirborne(u) && !isAirborne(cur) && beamCrossing(world, h.owner, cur.x, cur.y, u.x, u.y)) return;
      if (!best.u || d2 < best.d2 || (d2 === best.d2 && u.id < best.u.id)) {
        best.u = u;
        best.d2 = d2;
      }
    });
    const next = best.u;
    if (!next) return;
    const [shield] = shieldsOver(world, h.owner, next);
    const at = strikeAt(world, h.owner, cur, next);
    const end = at ?? next;
    if (!shield || shield !== shieldsOver(world, h.owner, cur)[0]) emit(world, { t: 'fx', id: 'chain', x: cur.x, y: cur.y, x2: end.x, y2: end.y, owner: h.owner });
    const dealt = damageEntity(world, next, dmg, { type: h.type, attackerId: h.src, attackerOwner: h.owner, multPct: h.multPct, from: { x: cur.x, y: cur.y }, at: end });
    if (dealt > 0) applyOnHit(world, h, next);
    hit.push(next.id);
    cur = next;
  }
}

/** A shot that ends in the beam of an Energy Barrier (§10.1): nothing gets through. */
function swallowed(world: World, at: { x: number; y: number; beam: { owner: number } }): void {
  emit(world, { t: 'fx', id: 'shield_hit', x: at.x, y: at.y, owner: at.beam.owner });
}

/** Railgun pierce: every enemy (ground) entity within pierceHalfWidth of the beam, out to full range or an enemy's Energy Barrier. */
function pierceBeam(world: World, h: Hit, x0: number, y0: number, tx: number, ty: number, rangeSub: number): void {
  const dx = tx - x0;
  const dy = ty - y0;
  const len = isqrt(dx * dx + dy * dy) || 1;
  let ex = x0 + Math.trunc((dx * rangeSub) / len);
  let ey = y0 + Math.trunc((dy * rangeSub) / len);
  const stop = beamCrossing(world, h.owner, x0, y0, ex, ey);
  if (stop) {
    ex = stop.x;
    ey = stop.y;
    swallowed(world, stop);
  }
  const steps = Math.max(1, Math.ceil(isqrt((ex - x0) * (ex - x0) + (ey - y0) * (ey - y0)) / HALF_TILE));
  const hw = Math.round(COMBAT.pierceHalfWidthTiles * SUB_PER_TILE);
  const ids: number[] = [];
  const victims: Entity[] = [];
  const add = (e: Entity) => {
    if (ids.includes(e.id)) return;
    ids.push(e.id);
    victims.push(e);
  };
  for (let i = 1; i <= steps; i++) {
    const px = x0 + Math.trunc(((ex - x0) * i) / steps);
    const py = y0 + Math.trunc(((ey - y0) * i) / steps);
    forUnitsInRadius(world, px, py, hw, (u) => {
      if (!u.inside && !u.burrowed && (isAirborne(u) ? h.air : h.ground)) add(u);
    });
    if (h.ground) {
      const s = structureAt(world, px, py);
      if (s) add(s);
    }
  }
  for (const e of victims) {
    if (e.hp <= 0 || !isDamageable(e)) continue;
    if (!areEnemies(world, h.owner, e.owner)) continue;
    const dealt = damageEntity(world, e, h.damage, { type: h.type, attackerId: h.src, attackerOwner: h.owner, multPct: h.multPct, from: h.from });
    if (dealt > 0) applyOnHit(world, h, e);
  }
  emit(world, { t: 'fx', id: 'beam', x: x0, y: y0, x2: ex, y2: ey, owner: h.owner });
}

// ------------------------------------------------------------------------------------------ firing
/** Fire one weapon of `shooter` at a target (or a ground point when target is null). */
function fire(world: World, shooter: Entity, w: WeaponDef, key: string, target: Entity | null, px: number, py: number, multPct: number, forced: boolean, from = firePos(world, shooter)): void {
  const h = hitOf(shooter.id, shooter.owner, w, multPct, forced, from);
  if (w.everybody) {
    const hit: Unit[] = [];
    forUnitsInRadius(world, from.x, from.y, weaponRangeSub(world, shooter, w), (u) => {
      if (u.hp > 0 && weaponCanHit(w, u) && areEnemies(world, shooter.owner, u.owner) && pvpAllowed(world, shooter.owner, u.owner)) hit.push(u);
    });
    for (const u of hit) {
      const at = strikeAt(world, shooter.owner, from, u) ?? u;
      emit(world, { t: 'fx', id: w.id, x: from.x, y: from.y, x2: at.x, y2: at.y, owner: shooter.owner });
      impact(world, { ...h, at }, u, u.x, u.y);
    }
    return;
  }
  const over = overBarriers(shooter, w, target);
  // (An aimed shot has a clear line: inWeaponRange. One at the ground may end in a beam.)
  const stop = w.pierce || w.projectile || over ? null : beamCrossing(world, shooter.owner, from.x, from.y, px, py);
  // What hits at once ends at the shield over its target.
  const at = stop || w.pierce || w.projectile || !target ? null : strikeAt(world, shooter.owner, from, target);
  const end = stop ?? at ?? { x: px, y: py };
  emit(world, { t: 'fx', id: w.id, x: from.x, y: from.y, x2: end.x, y2: end.y, owner: shooter.owner });
  if (w.pierce) {
    pierceBeam(world, h, from.x, from.y, px, py, weaponRangeSub(world, shooter, w));
    return;
  }
  if (w.projectile) {
    spawnProjectile(world, h, w, key, from.x, from.y, target, px, py, over);
    return;
  }
  if (stop) swallowed(world, stop);
  else impact(world, at ? { ...h, at } : h, target, px, py);
}

function spawnProjectile(world: World, h: Hit, w: WeaponDef, key: string, x: number, y: number, target: Entity | null, tx: number, ty: number, high: boolean): void {
  const p = w.projectile!;
  const speed = Math.max(1, Math.round((p.speedTilesPerSec * SUB_PER_TILE) / 20));
  const dx = tx - x;
  const dy = ty - y;
  const flight = Math.max(1, Math.ceil(isqrt(dx * dx + dy * dy) / speed));
  const arc = !!p.arc;
  // Homing projectiles track moving targets; give them slack before they expire (D-COMBAT-5).
  const ttl = arc ? flight : flight * 2 + 20;
  world.projectiles.push({
    id: newId(world),
    owner: h.owner,
    src: h.src,
    weapon: w.id,
    wkey: key,
    x,
    y,
    sx: x,
    sy: y,
    tx,
    ty,
    target: target ? target.id : 0,
    speed,
    damage: h.damage,
    damageType: h.type,
    splash: h.splash,
    arc,
    interceptable: !!p.interceptable,
    hp: 1,
    ttl,
    totalTicks: ttl,
    mult: h.multPct,
    forced: h.forced || undefined,
    high: high || undefined,
  });
}

/** How much stronger others of its owner's make a unit that stands among them (the Arclight, D-FAC-43), in percent. */
function fedPct(world: World, u: Unit): number {
  const f = unitDef(u.def).fedBy!;
  let n = 0;
  forUnitsInRadius(world, u.x, u.y, f.radius * SUB_PER_TILE, (v) => {
    if (v.owner !== u.owner || v.def === u.def || !canAct(v) || hasStatus(v, 'drained')) return;
    if (unitDef(v.def).weapons.some((w) => w.damageType === f.type)) n++;
  });
  return Math.min(f.maxPct, n * f.pct);
}

/** Unit damage multiplier (percent): veterancy × faction stat hooks × Guardian power satisfaction. */
export function unitDamagePct(world: World, u: Unit): number {
  let pct = rankDamagePct(u);
  if (u.owner < 0) return pct;
  const d = unitDef(u.def);
  pct = modifyStat(world, world.players[u.owner], 'unit', d, 'damagePct', pct);
  if (d.surplusBoost) {
    const g = mainGridPower(world, u.owner);
    const { perPU, maxPct } = d.surplusBoost;
    pct = Math.floor((pct * (100 + clamp(Math.floor((g.gen - g.demand) / (perPU * MILLI)), 0, maxPct))) / 100);
  }
  if (d.fedBy) pct = Math.floor((pct * (100 + fedPct(world, u))) / 100);
  // Guardians fight at × Main Grid satisfaction (§10.3).
  if (d.flags?.includes('guardian')) pct = Math.floor((pct * mainSatisfaction(world, u.owner)) / PPM);
  return pct;
}

const BOW = Math.round((COMBAT.bowDeg * ANGLE_UNITS) / 360);

/** What a weapon's own bonuses make of its damage to this target, or to whatever is at that point (percent). */
function bonusPct(u: Unit, w: WeaponDef, target: Entity | null, x: number, y: number): number {
  const off = Math.abs(angleDiff(u.facing, atan2Int(y - u.y, x - u.x)));
  const side = off <= BOW ? 'ahead' : off < ANGLE_UNITS / 2 - BOW ? 'flank' : 'astern';
  let pct = 100;
  for (const b of w.bonus!) {
    if (b.side && b.side !== side) continue;
    if (b.vs && (!target || armorOf(target) !== b.vs)) continue;
    if (b.within !== undefined && (x - u.x) ** 2 + (y - u.y) ** 2 > (b.within * SUB_PER_TILE) ** 2) continue;
    pct += b.pct;
  }
  return pct;
}

function structureDamagePct(world: World, s: Structure, d: StructureDef): number {
  if (s.owner < 0) return 100;
  return modifyStat(world, world.players[s.owner], 'structure', d, 'damagePct', 100);
}

function aimPoint(t: Entity): { x: number; y: number } {
  return { x: t.x, y: t.y };
}

/** Can this unit use its weapons where it is (garrisons yes, transports/tunnels no)? */
function canFireFrom(world: World, u: Unit): boolean {
  return !u.inside || !!postOf(world, u);
}

function unitFire(world: World, u: Unit): void {
  const weapons = weaponsOf(u);
  if (!weapons.length) return;
  const cds = u.cooldowns;
  const step = firePct(u) / 100;
  for (let i = 0; i < weapons.length; i++) {
    const c = cds[i];
    if (c === undefined) cds[i] = 0;
    else if (c > 0) cds[i] = c - step;
  }
  if (!canFireFrom(world, u) || !canAct(u)) {
    u.chargeTicks = 0;
    return;
  }
  const forced = !!u.fx.forceTarget;
  let target: Entity | null = null;
  if (u.targetId) {
    const t = getEntity(world, u.targetId);
    if (t && isValidTarget(world, u.owner, t, forced)) target = t;
    else {
      u.targetId = 0;
      delete u.fx.forceTarget;
    }
  }
  const gt = target ? undefined : (u.fx.groundTarget as { x: number; y: number } | undefined);
  if (!target && !gt) {
    u.chargeTicks = 0;
    return;
  }
  const pt = target ? aimPoint(target) : gt!;
  let multPct = -1;
  let inRange = false;
  for (let i = 0; i < weapons.length; i++) {
    const w = weapons[i];
    if (target) {
      if (!weaponCanHit(w, target) || !inWeaponRange(world, u, w, target)) continue;
    } else if (!w.targetsGround || !pointInWeaponRange(world, u, w, pt.x, pt.y)) continue;
    inRange = true;
    if (w.chargeTicks && u.chargeTicks < w.chargeTicks) continue;
    if (cds[i] > 0) continue;
    if (multPct < 0) multPct = unitDamagePct(world, u);
    if (multPct <= 0) break; // unpowered Guardians can't fight
    const pct = w.bonus ? Math.floor((multPct * bonusPct(u, w, target, pt.x, pt.y)) / 100) : multPct;
    fire(world, u, w, weaponKey(u, i), target, pt.x, pt.y, pct, forced || !target);
    cds[i] += w.cooldownTicks; // (what is left of this tick counts for the next shot)
    if (w.chargeTicks) u.chargeTicks = 0;
    u.lastFiredTick = world.tick;
  }
  if (inRange) {
    u.turretFacing = atan2Int(pt.y - u.y, pt.x - u.x);
    for (const w of weapons) {
      if (w.chargeTicks) {
        if (u.chargeTicks < w.chargeTicks) u.chargeTicks++;
        break;
      }
    }
  } else u.chargeTicks = 0;
}

/** One of the guns a unit has while it is set up (plain data in `Unit.fx.guns`): its target and its cooldown. */
interface Gun {
  target: number;
  cooldown: number;
}

/** They fire by themselves, each at what is nearest to it (§15.6 Bastion Colossus). */
function gunsTick(world: World, u: Unit): void {
  const d = isSetUp(u) ? unitDef(u.def).deploy?.guns : undefined;
  if (!d) return;
  const guns = (u.fx.guns ??= d.at.map(() => ({ target: 0, cooldown: 0 }) satisfies Gun)) as Gun[];
  const w = d.weapon;
  const may = canAct(u) && u.stance !== 'hold_fire';
  const reach = weaponRangeSub(world, u, w) + (COMBAT.highGroundRangeBonus + 1) * SUB_PER_TILE;
  const hits = (e: Entity) => weaponCanHit(w, e) && inWeaponRange(world, u, w, e);
  guns.forEach((g, i) => {
    if (g.cooldown > 0) g.cooldown -= firePct(u) / 100;
    let t = may ? getEntity(world, g.target) : undefined;
    if (t && !(isValidTarget(world, u.owner, t) && hits(t))) t = undefined;
    const at = gunPos(u, d.at[i]);
    if (!t && may && (world.tick + u.id + i) % COMBAT.turretScanTicks === 0) t = findTarget(world, u, at.x, at.y, reach, 'nearest', hits, [w]) ?? undefined;
    g.target = t ? t.id : 0;
    if (!t || g.cooldown > 0) return;
    fire(world, u, w, '', t, t.x, t.y, unitDamagePct(world, u), false, at);
    g.cooldown += w.cooldownTicks;
    u.lastFiredTick = world.tick;
  });
}

function gunPos(u: Unit, [ahead, right]: readonly [number, number]): { x: number; y: number } {
  const a = polar(u.facing, ahead * SUB_PER_TILE);
  const b = polar(u.facing + ANGLE_UNITS / 4, right * SUB_PER_TILE);
  return { x: u.x + a.x + b.x, y: u.y + a.y + b.y };
}

// ------------------------------------------------------------------------------------------ structures
type Role = DefenseRole | 'repair' | 'mine' | null;
const roles = new Map<string, Role>();
function roleOf(def: string): Role {
  let r = roles.get(def);
  if (r === undefined) {
    const d = structureDef(def);
    r = defenseRole(d) ?? (d.flags?.includes('landmine') ? 'mine' : d.repair ? 'repair' : null);
    roles.set(def, r);
  }
  return r;
}

/** Fire-rate in milli-ticks per tick from power satisfaction (ppm). */
function rateOf(sat: number): number {
  return Math.floor(sat / MT);
}

/** The nearest enemy Mass Driver bundle (§8.5.7) that `reach` says is close enough. */
function nearestBundle(world: World, s: Structure, reach: (pr: Projectile) => boolean): Projectile | null {
  let best: Projectile | null = null;
  let bd = 0;
  for (const pr of world.projectiles) {
    if (!pr.cargo || pr.hp <= 0 || !areEnemies(world, s.owner, pr.owner) || !pvpAllowed(world, s.owner, pr.owner)) continue;
    const d2 = (pr.x - s.x) ** 2 + (pr.y - s.y) ** 2;
    if ((best && d2 >= bd) || !reach(pr)) continue;
    best = pr;
    bd = d2;
  }
  return best;
}

function turretTick(world: World, s: Structure, d: StructureDef): void {
  const w = d.turret!;
  const sat = s.owner >= 0 && !s.derelict ? workRate(world, s) : 0;
  if (sat <= 0 || !canAct(s)) {
    s.targetId = 0;
    s.chargeTicks = 0;
    return;
  }
  let t: Entity | null = null;
  if (s.targetId) {
    const cur = getEntity(world, s.targetId);
    if (cur && isValidTarget(world, s.owner, cur) && weaponCanHit(w, cur) && inWeaponRange(world, s, w, cur)) t = cur;
    else {
      s.targetId = 0;
      s.chargeTicks = 0;
    }
  }
  if (!t && (world.tick + s.id) % COMBAT.turretScanTicks === 0) {
    const r = fromEdge(s, weaponRangeSub(world, s, w) + COMBAT.highGroundRangeBonus * SUB_PER_TILE);
    t = findTarget(world, s, s.x, s.y, r, s.targeting, (e) => weaponCanHit(w, e) && inWeaponRange(world, s, w, e));
    s.targetId = t ? t.id : 0;
  }
  // Flak with nothing else to do shoots Mass Driver bundles down (§8.5.7).
  const bundle = !t && w.damageType === 'flak' ? nearestBundle(world, s, (pr) => pointInWeaponRange(world, s, w, pr.x, pr.y)) : null;
  if (bundle) s.targetId = bundle.id;
  const at = t ?? bundle;
  let rate = rateOf(sat);
  // Coolant: 0.5 water/s from the Grid while engaged → +30% fire rate (§10.2).
  if (at && s.coolant) {
    const st = storeOf(world, s);
    if (st && st.take('water', DEFENSES.coolantWaterPerTick)) rate = Math.floor((rate * DEFENSES.coolantFireRatePct) / 100);
  }
  // Cooldowns carry fractional remainders across shots but never bank credit while idle (D-COMBAT-4).
  if (s.cooldown > 0) s.cooldown -= rate;
  if (!at) {
    if (s.cooldown < 0) s.cooldown = 0;
    s.chargeTicks = 0;
    return;
  }
  s.fx.aim = atan2Int(at.y - s.y, at.x - s.x);
  if (w.chargeTicks) {
    const need = w.chargeTicks * MT;
    if (s.chargeTicks < need) s.chargeTicks = Math.min(need, s.chargeTicks + rate);
    if (s.chargeTicks < need) return;
  }
  if (s.cooldown > 0) return;
  const multPct = structureDamagePct(world, s, d);
  if (t) {
    const p = aimPoint(t);
    fire(world, s, w, weaponKey(s, 0), t, p.x, p.y, multPct, false);
  } else if (bundle) {
    // (At once, where aircraft get a shell to dodge: a bundle can't.)
    emit(world, { t: 'fx', id: w.id, x: s.x, y: s.y, x2: bundle.x, y2: bundle.y, owner: s.owner });
    emit(world, { t: 'fx', id: 'flak_burst', x: bundle.x, y: bundle.y, owner: s.owner });
    bundle.hp -= Math.floor((w.damage * multPct) / 100);
    if (bundle.hp <= 0) bundleDown(world, bundle, s.owner);
  }
  s.cooldown += w.cooldownTicks * MT;
  s.chargeTicks = 0;
  s.fx.lastFired = world.tick;
}

/** Point Defense: shoot down the nearest interceptable enemy projectile in range (§10.2), Mass Driver bundles last. */
function pointDefenseTick(world: World, s: Structure): void {
  const sat = s.owner >= 0 && !s.derelict ? workRate(world, s) : 0;
  if (sat <= 0 || !canAct(s)) {
    s.targetId = 0;
    return;
  }
  if (s.cooldown > 0) s.cooldown -= rateOf(sat);
  const r = DEFENSES.pointDefenseRange * SUB_PER_TILE;
  const r2 = r * r;
  let best: Projectile | null = null;
  let bd = 0;
  for (const pr of world.projectiles) {
    if (!pr.interceptable || pr.cargo || pr.hp <= 0 || !areEnemies(world, s.owner, pr.owner)) continue;
    const dx = pr.x - s.x;
    const dy = pr.y - s.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > r2 || (best && d2 >= bd)) continue;
    best = pr;
    bd = d2;
  }
  best ??= nearestBundle(world, s, (pr) => (pr.x - s.x) ** 2 + (pr.y - s.y) ** 2 <= r2);
  s.targetId = best ? best.id : 0;
  if (!best && s.cooldown < 0) s.cooldown = 0;
  if (!best || s.cooldown > 0) return;
  best.hp = 0;
  if (best.cargo) bundleDown(world, best, s.owner);
  s.cooldown += DEFENSES.pointDefenseCooldownTicks * MT;
  s.fx.aim = atan2Int(best.y - s.y, best.x - s.x);
  emit(world, { t: 'fx', id: 'intercept', x: s.x, y: s.y, x2: best.x, y2: best.y, owner: s.owner });
}

/**
 * Drop pod interception (§10.2): every enemy Point Defense covering (x, y) rolls 25% to destroy the pod.
 * Used by the drop phase / Reinforcement pods (matchflow, M3).
 */
export function pointDefenseInterceptsPod(world: World, x: number, y: number, podOwner: number): boolean {
  const r = DEFENSES.pointDefenseRange * SUB_PER_TILE;
  for (const s of world.structures.values()) {
    if (roleOf(s.def) !== 'pd' || s.state !== 'active' || s.owner < 0 || !areEnemies(world, s.owner, podOwner)) continue;
    if (satisfactionOf(world, s) <= 0 || !canAct(s) || dist2ToRect(x, y, s) > r * r) continue;
    if (world.rng.combat.chance(DEFENSES.pointDefenseDropPodPct)) {
      emit(world, { t: 'fx', id: 'intercept', x: s.x, y: s.y, x2: x, y2: y, owner: s.owner });
      return true;
    }
  }
  return false;
}

/** Shield Projector regeneration (absorption happens in the damage hook below). */
function shieldTick(world: World, s: Structure, d: StructureDef): void {
  const sh = d.shield!;
  if (s.owner < 0 || s.derelict || world.tick < s.shieldRebootTick || s.shieldHp >= sh.hp) return;
  const sat = workRate(world, s);
  if (sat <= 0 || !canAct(s)) return;
  s.shieldHp = Math.min(sh.hp, s.shieldHp + regen(s.fx, 'shAcc', sh.regenPerSec, sat));
}

/** Per-tick regeneration (HP) of `perSec` × satisfaction, exact via a milli accumulator in fx[key]. */
function regen(fx: Record<string, any>, key: string, perSec: number, sat: number): number {
  const acc = (fx[key] ?? 0) + Math.floor(((perSec * 50) * sat) / PPM); // perSec × 1000 / 20 milli-HP per tick
  const add = Math.floor(acc / MT);
  fx[key] = acc - add * MT;
  return add;
}

/**
 * Mender: heals own structures within radius 6 by 8% max HP every 3 s (× power satisfaction). A structure takes one
 * pulse every 3 s, however many Menders are around it, so that an overcharged one's pulses do more instead of coming sooner.
 */
function menderTick(world: World, s: Structure): void {
  if (s.owner < 0 || s.derelict) return;
  const sat = satisfactionOf(world, s);
  if (sat <= 0 || !canAct(s)) return;
  if (s.cooldown > 0) s.cooldown -= rateOf(sat);
  if (s.cooldown > 0) return;
  s.cooldown += DEFENSES.menderIntervalSec * 20 * MT;
  const r = DEFENSES.menderRadius * SUB_PER_TILE;
  const W = world.map.width;
  const tx0 = Math.max(0, Math.floor((s.x - r) / SUB_PER_TILE));
  const ty0 = Math.max(0, Math.floor((s.y - r) / SUB_PER_TILE));
  const tx1 = Math.min(W - 1, Math.floor((s.x + r) / SUB_PER_TILE));
  const ty1 = Math.min(world.map.height - 1, Math.floor((s.y + r) / SUB_PER_TILE));
  const occ = world.occ;
  let healed = false;
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const i = ty * W + tx;
      const id = occ[i];
      if (!id || (tx > tx0 && occ[i - 1] === id) || (ty > ty0 && occ[i - W] === id)) continue;
      const o = world.structures.get(id);
      if (!o || o.owner !== s.owner || o.state !== 'active' || o.hp <= 0 || o.hp >= o.maxHp) continue;
      if (dist2ToRect(s.x, s.y, o) > r * r) continue;
      if (o.fx.mendedAt !== undefined && world.tick - o.fx.mendedAt < DEFENSES.menderIntervalSec * 20) continue;
      o.fx.mendedAt = world.tick;
      o.hp = Math.min(o.maxHp, o.hp + Math.max(1, Math.floor((healBase(o) * DEFENSES.menderHealPct * repairPct(world, s.owner, o) * workPct(s)) / 1_000_000)));
      healed = true;
    }
  }
  if (healed) emit(world, { t: 'fx', id: 'heal', x: s.x, y: s.y, r, owner: s.owner });
}

/** Landmine: hostile ground units within 0.75 tiles detonate it (300 explosive, 1-tile splash), consuming it. */
function mineTick(world: World, s: Structure): void {
  if (s.owner < 0 || s.derelict || world.tick < (s.fx.liveTick ?? 0)) return;
  const found: Unit[] = [];
  forUnitsInRadius(world, s.x, s.y, Math.round(COMBAT.landmineTriggerTiles * SUB_PER_TILE), (u) => {
    if (u.hp <= 0 || u.inside || u.burrowed || isAirborne(u)) return;
    if (areEnemies(world, s.owner, u.owner) && pvpAllowed(world, s.owner, u.owner)) found.push(u);
  });
  if (!found.length) return;
  // An Engineer takes it up, whoever else steps on it (§11.3).
  const engineer = found.find((u) => unitDef(u.def).flags?.includes('defusesMines'));
  if (engineer) {
    emit(world, { t: 'fx', id: 'defuse', x: s.x, y: s.y, owner: engineer.owner });
    removeStructure(world, s);
    return;
  }
  const r = Math.round(COMBAT.landmineSplashTiles * SUB_PER_TILE);
  damageArea(world, s.x, s.y, r, DEFENSES.landmineDamage, { type: 'explosive', attackerId: s.id, attackerOwner: s.owner, excludeId: s.id });
  s.fx.detonated = true;
  s.hp = 0;
  emit(world, { t: 'fx', id: 'boom', x: s.x, y: s.y, r, owner: s.owner });
}

// ------------------------------------------------------------------------------------------ shields (absorb hook)
onBeforeDamage((world, target, dmg, o) => {
  if (o.environment) return dmg;
  for (const { e, r } of shieldsOver(world, o.attackerOwner, target)) {
    if (e.kind === 'structure') {
      const take = Math.min(e.shieldHp, dmg);
      e.shieldHp -= take;
      dmg -= take;
      e.fx.absorbUntil = world.tick + DEFENSES.shieldAbsorbHoldTicks;
      if (e.shieldHp <= 0) {
        e.shieldRebootTick = world.tick + DEFENSES.shieldRebootSec * 20;
        e.fx.shAcc = 0;
        vox(world, e.owner, 'Shield down.', 5);
        emit(world, { t: 'fx', id: 'shield_break', x: e.x, y: e.y, r: r * SUB_PER_TILE, owner: e.owner });
      }
    } else {
      const take = Math.min(e.fx.aegisHp as number, dmg);
      e.fx.aegisHp -= take;
      dmg -= take;
      if (e.fx.aegisHp <= 0) {
        e.fx.aegisReboot = world.tick + COMBAT.aegisRebootSec * 20;
        e.fx.aegisAcc = 0;
        emit(world, { t: 'fx', id: 'shield_break', x: e.x, y: e.y, r: r * SUB_PER_TILE, owner: e.owner });
      }
    }
    if ((e.fx.shieldFxTick ?? -1) !== world.tick) {
      e.fx.shieldFxTick = world.tick;
      const at = o.at ?? target;
      emit(world, { t: 'fx', id: 'shield_hit', x: at.x, y: at.y, owner: e.owner });
    }
    if (dmg <= 0) return 0;
  }
  return dmg;
});

function aegisTick(world: World, u: Unit): void {
  if (u.fx.aegisHp === undefined) u.fx.aegisHp = COMBAT.aegisHp;
  if (u.fx.aegisHp >= COMBAT.aegisHp || world.tick < (u.fx.aegisReboot ?? 0) || !canAct(u) || u.owner < 0) return;
  const sat = (mainSatisfaction(world, u.owner) * workPct(u)) / 100;
  if (sat <= 0) return;
  u.fx.aegisHp = Math.min(COMBAT.aegisHp, u.fx.aegisHp + regen(u.fx, 'aegisAcc', COMBAT.aegisRegenPerSec, sat));
}

// ------------------------------------------------------------------------------------------ projectiles
function stepProjectiles(world: World): void {
  const old = world.projectiles;
  if (!old.length) return;
  world.projectiles = [];
  for (const pr of old) {
    if (pr.hp <= 0) continue; // intercepted
    if (!advance(world, pr)) world.projectiles.push(pr);
  }
}

/** Move one projectile; returns true when it impacted (and is gone). */
function advance(world: World, pr: Projectile): boolean {
  pr.ttl--;
  if (pr.arc) {
    if (pr.ttl <= 0) {
      pr.x = pr.tx;
      pr.y = pr.ty;
      if (pr.cargo) landBundle(world, pr);
      else land(world, pr);
      return true;
    }
    const done = pr.totalTicks - pr.ttl;
    pr.x = pr.sx + Math.trunc(((pr.tx - pr.sx) * done) / pr.totalTicks);
    pr.y = pr.sy + Math.trunc(((pr.ty - pr.sy) * done) / pr.totalTicks);
    return false;
  }
  let after: Entity | null = null;
  if (pr.target) {
    const t = getEntity(world, pr.target);
    if (t && t.hp > 0 && isDamageable(t)) {
      after = t;
      if (t.kind === 'unit') {
        pr.tx = t.x;
        pr.ty = t.y;
      }
    } else pr.target = 0;
  }
  const dx = pr.tx - pr.x;
  const dy = pr.ty - pr.y;
  const d = isqrt(dx * dx + dy * dy);
  // The shield over what it is after is in its way.
  const glass = after && strikeAt(world, pr.owner, pr, after);
  const at = glass && dist2(pr.x, pr.y, glass.x, glass.y) <= pr.speed * pr.speed ? glass : null;
  const lands = !!at || d <= pr.speed || pr.ttl <= 0;
  const nx = at ? at.x : lands ? pr.tx : pr.x + Math.trunc((dx * pr.speed) / d);
  const ny = at ? at.y : lands ? pr.ty : pr.y + Math.trunc((dy * pr.speed) / d);
  const stop = pr.high ? null : beamCrossing(world, pr.owner, pr.x, pr.y, nx, ny, !lands);
  if (stop) {
    swallowed(world, stop);
    return true;
  }
  pr.x = nx;
  pr.y = ny;
  if (lands) land(world, pr, at);
  return lands;
}

/** It bursts: at the point it was aimed at, or `at` a shield on the way there. */
function land(world: World, pr: Projectile, at: { x: number; y: number } | null = null): void {
  const h = hitOfProjectile(pr);
  if (at) h.at = at;
  let target: Entity | null = null;
  if (pr.target) {
    const t = getEntity(world, pr.target);
    if (t && t.hp > 0) target = t;
    // Arcing single-target shells only hit a unit still near the landing point.
    if (target && pr.arc && target.kind === 'unit') {
      const dx = target.x - pr.tx;
      const dy = target.y - pr.ty;
      if (dx * dx + dy * dy > HALF_TILE * HALF_TILE) target = null;
    }
  }
  impact(world, h, target, pr.tx, pr.ty);
  if (!h.splash) emit(world, { t: 'fx', id: 'impact', x: at?.x ?? pr.tx, y: at?.y ?? pr.ty, owner: pr.owner });
}

// ------------------------------------------------------------------------------------------ system
export function combat(world: World): void {
  statusTick(world);
  for (const s of world.structures.values()) {
    if (s.state !== 'active' || s.hp <= 0) continue;
    switch (roleOf(s.def)) {
      case 'turret':
        turretTick(world, s, structureDef(s.def));
        break;
      case 'shield':
        shieldTick(world, s, structureDef(s.def));
        break;
      case 'pd':
        pointDefenseTick(world, s);
        break;
      case 'mender':
        menderTick(world, s);
        break;
      case 'repair':
        mendTick(world, s);
        break;
      case 'mine':
        mineTick(world, s);
        break;
      default:
        break;
    }
  }
  for (const u of world.units.values()) {
    if (u.hp <= 0) continue;
    if (isAegis(u)) aegisTick(world, u);
    stickyMineTick(world, u);
    unitFire(world, u);
    if (u.deployed) gunsTick(world, u);
  }
  stepProjectiles(world);
}
