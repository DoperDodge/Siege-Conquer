// Status effects (§11.7). Used by movement (speed, canAct), vision (revealed, clouded — read directly from
// `statuses`), combat, behavior and deaths. statusTick runs inside combat() once per tick.
//
// Rules (D-COMBAT-3): re-applying refreshes the duration (max of old and new end). Slow keeps the strongest
// magnitude. Chill stacks; at COMBAT.chillStacksToFreeze it becomes Frozen (chill removed). Corroded stacks up to
// COMBAT.corrodeMaxStacks. EMP doesn't affect infantry. Burning deals COMBAT.burningPctPerSec of max HP per second
// (exact over the duration via an accumulator) credited to its source, and shallow/deep water puts it out.
import { COMBAT, GUARDIAN } from '../data/constants';
import { unitDef } from '../data/registry';
import { TERRAIN } from '../data/terrain';
import type { StatusId } from '../data/types';
import { SUB_PER_TILE } from '../math/fixed';
import { damageEntity } from './damage';
import { modifyStat, modifyStatusTicks } from './traits';
import type { Entity, StatusInstance, Unit, World } from './types';

/** Apply (or refresh/stack) a status effect. Chill at 3 stacks becomes Frozen; EMP ignores infantry. */
export function applyStatus(world: World, e: Entity, id: StatusId, stacks: number, durationTicks: number, magnitude = 0, source = 0): void {
  if (e.hp <= 0 || durationTicks <= 0) return;
  if (id === 'emp' && e.kind === 'unit' && unitDef(e.def).armor === 'infantry') return;
  if (id === 'chill' && hasStatus(e, 'frozen')) return;
  const until = world.tick + modifyStatusTicks(world, e, id, durationTicks);
  const n = Math.max(1, stacks | 0);
  let st: StatusInstance | undefined;
  for (const s of e.statuses) if (s.id === id) st = s;
  if (!st) {
    st = { id, stacks: 0, untilTick: until, magnitude, source };
    e.statuses.push(st);
  }
  st.untilTick = Math.max(st.untilTick, until);
  if (source) st.source = source;
  switch (id) {
    case 'chill':
      st.stacks += n;
      if (st.stacks >= COMBAT.chillStacksToFreeze) {
        removeStatus(e, 'chill');
        applyStatus(world, e, 'frozen', 1, Math.round(COMBAT.frozenSec * 20), 0, source);
      }
      return;
    case 'corroded':
      st.stacks = Math.min(COMBAT.corrodeMaxStacks, st.stacks + n);
      return;
    case 'slow':
      st.stacks = 1;
      st.magnitude = Math.max(st.magnitude, magnitude || COMBAT.slowDefaultPct);
      return;
    default:
      st.stacks = Math.max(st.stacks, n);
      st.magnitude = Math.max(st.magnitude, magnitude);
  }
}

export function hasStatus(e: Entity, id: StatusId): boolean {
  const list = e.statuses;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return true;
  return false;
}

/** Remove a status entirely. */
export function removeStatus(e: Entity, id: StatusId): void {
  if (e.statuses.length) e.statuses = e.statuses.filter((s) => s.id !== id);
}

/** Stack count of a status (0 if absent). */
export function statusStacks(e: Entity, id: StatusId): number {
  for (const s of e.statuses) if (s.id === id) return s.stacks;
  return 0;
}

/** Speed multiplier percent from statuses (slow, chill, tether_lost, drained; stun/frozen/EMP → 0). */
export function statusSpeedPct(e: Entity): number {
  const list = e.statuses;
  if (!list.length) return 100;
  let pct = 100;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    switch (s.id) {
      case 'stun':
      case 'frozen':
      case 'emp':
        return 0;
      case 'slow':
        pct = Math.floor((pct * (100 - Math.min(100, s.magnitude || COMBAT.slowDefaultPct))) / 100);
        break;
      case 'chill':
        pct = Math.floor((pct * Math.max(0, 100 - COMBAT.chillSlowPctPerStack * s.stacks)) / 100);
        break;
      case 'tether_lost':
        pct = Math.floor(pct * GUARDIAN.tetherLostSpeedMult);
        break;
      case 'drained':
        pct = Math.floor((pct * (100 - s.magnitude)) / 100);
        break;
    }
  }
  return pct;
}

/** How fast a unit goes at the moment, in percent of its speed: what its statuses leave of it, and its faction's traits. */
export function pacePct(world: World, u: Unit): number {
  const pct = statusSpeedPct(u);
  return pct && u.owner >= 0 ? modifyStat(world, world.players[u.owner], 'unit', unitDef(u.def), 'pacePct', pct) : pct;
}

/** How much a unit or building gets done in the same time, in percent of the usual (§15.5 Overcharge). */
export function workPct(e: Entity): number {
  let pct = 100;
  for (const s of e.statuses) if (s.id === 'overcharged') pct += s.magnitude;
  return pct;
}

/** How fast a unit's guns are ready again, in percent of the usual. */
export function firePct(u: Unit): number {
  let pct = workPct(u);
  for (const s of u.statuses) if (s.id === 'drained') pct = (pct * (100 - s.magnitude)) / 100;
  return pct;
}

/** Can act (move / fire / use abilities)? False while stunned, frozen or EMP'd. */
export function canAct(e: Entity): boolean {
  const list = e.statuses;
  for (let i = 0; i < list.length; i++) {
    const id = list[i].id;
    if (id === 'stun' || id === 'frozen' || id === 'emp') return false;
  }
  return true;
}

function onWater(world: World, e: Entity): boolean {
  const W = world.map.width;
  const tx = Math.min(W - 1, Math.max(0, Math.floor(e.x / SUB_PER_TILE)));
  const ty = Math.min(world.map.height - 1, Math.max(0, Math.floor(e.y / SUB_PER_TILE)));
  return !!TERRAIN[world.map.terrain[ty * W + tx]]?.water;
}

/** Owner of a status source entity (−1 if it no longer exists). */
function sourceOwner(world: World, id: number): number {
  if (!id) return -1;
  const u = world.units.get(id);
  if (u) return u.owner;
  const s = world.structures.get(id);
  return s ? s.owner : -1;
}

/** Damage over time: `pctPerSec` % of max HP per second, exact via an accumulator in e.fx. */
function dot(world: World, e: Entity, key: string, pctPerSec: number, src: number): void {
  const acc = (e.fx[key] ?? 0) + e.maxHp * pctPerSec;
  const dmg = Math.floor(acc / 2000); // 100 (percent) × 20 (ticks per second)
  e.fx[key] = acc - dmg * 2000;
  if (dmg <= 0) return;
  const owner = sourceOwner(world, src);
  damageEntity(world, e, dmg, { type: 'fire', trueDamage: true, attackerId: owner >= 0 || src ? src : 0, attackerOwner: owner, environment: owner < 0 });
}

function tickEntity(world: World, e: Entity): void {
  const now = world.tick;
  let expired = false;
  for (const s of e.statuses) {
    // A status applied for d ticks at tick t is active on ticks t+1 … t+d.
    if (s.untilTick < now) {
      expired = true;
      continue;
    }
    if (s.id === 'burning') {
      if (e.kind === 'unit' && onWater(world, e)) {
        s.untilTick = now - 1;
        expired = true;
        continue;
      }
      dot(world, e, 'burnAcc', COMBAT.burningPctPerSec, s.source);
    } else if (s.id === 'tether_lost') dot(world, e, 'tetherAcc', GUARDIAN.tetherLostHpPctPerSec, 0);
    if (e.hp <= 0) break;
  }
  if (expired) {
    e.statuses = e.statuses.filter((s) => s.untilTick >= now);
    if (!hasStatus(e, 'burning')) delete e.fx.burnAcc;
    if (!hasStatus(e, 'tether_lost')) delete e.fx.tetherAcc;
  }
}

/** Per-tick status upkeep: expiry, burning and tether damage. Called by combat() once per tick. */
export function statusTick(world: World): void {
  for (const u of world.units.values()) if (u.statuses.length && u.hp > 0) tickEntity(world, u);
  for (const s of world.structures.values()) if (s.statuses.length && s.hp > 0) tickEntity(world, s);
}
