// System 2a (§21.3): production queues (§9.6). One shared queue per category (max 15). Extra factories
// speed it up: speed × (1 + 0.5 × (n − 1)), max 2.5×. Cost paid progressively; broke → paused; low power →
// speed × satisfaction. Units exit the primary factory toward its rally point. Guardian Bay "Maintain N".
// Constructor Drones from the Core (cap 4/6/8). Supply cap (§11.10). Harvester cap 8.
// Command handlers: produce, produce_cancel, maintain, queue_pause, rally, primary.

import { BUILD, CORE_TIERS, ECON, PRODUCTION } from '../../data/constants';
import { ownRoster, rosterFor, structureDef, unitDef } from '../../data/registry';
import type { FactionId, MaterialId, MoveClass, UnitDef } from '../../data/types';
import { HALF_TILE, SUB_PER_TILE } from '../../math/fixed';
import { satisfactionOf } from '../grid';
import { issueMove, nearestPassable } from '../nav';
import { costFor, LACK_VOX, payProgress, refund } from '../resources';
import { workPct } from '../status';
import { missingRequirement } from '../tech';
import { modifyStat } from '../traits';
import type { Player, QueueCategory, QueueItem, Structure, Unit, World } from '../types';
import { QUEUE_CATEGORIES } from '../types';
import { emit, queueCategoryFor, spawnUnit, supplyCost, vox } from '../world';
import { defineCommand } from './apply';

/** Which queues a producer structure serves (from def.produces; the Core makes drones). */
export function producerCategories(defId: string): QueueCategory[] {
  const out: QueueCategory[] = [];
  for (const c of structureDef(defId).produces ?? []) if ((QUEUE_CATEGORIES as string[]).includes(c)) out.push(c as QueueCategory);
  return out;
}

/** Active, switched-on producers of a category for a player, in id order. */
export function producersOf(world: World, pid: number, cat: QueueCategory): Structure[] {
  const out: Structure[] = [];
  for (const s of world.structures.values()) {
    if (s.owner !== pid || s.state !== 'active' || !s.on) continue;
    if (producerCategories(s.def).includes(cat)) out.push(s);
  }
  return out;
}

/** The factory units come out of: the player's primary for the category, else the oldest producer. */
export function primaryProducer(world: World, p: Player, cat: QueueCategory, producers: Structure[]): Structure | undefined {
  const id = p.primary[cat];
  if (id) for (const s of producers) if (s.id === id) return s;
  return producers[0];
}

/**
 * What a captured factory still makes for its new owner (§11.3 "C&C tech stealing"): the T1 troops of the faction it was
 * taken from. Only that building makes them, and only as long as it stands.
 */
export function capturedUnits(s: Structure, own: FactionId): string[] {
  if (!s.origin || s.origin === own || s.state !== 'active') return [];
  const cats = producerCategories(s.def);
  return ownRoster(s.origin).filter((id) => unitDef(id).tier === 1 && cats.includes(queueCategoryFor(id)));
}

/** The units a player can build only because of captured factories, beyond their own roster. */
export function foreignUnits(world: World, p: Player): string[] {
  const out: string[] = [];
  for (const s of world.structures.values()) {
    if (s.owner !== p.id || !s.origin || s.origin === p.faction) continue;
    for (const id of capturedUnits(s, p.faction)) if (!out.includes(id)) out.push(id);
  }
  if (!out.length) return out;
  const own = rosterFor(p.faction);
  return out.filter((id) => !own.includes(id));
}

/** Speed multiplier in percent from the number of producers (§9.6): 1 + 0.5(n−1), max 2.5×. */
export function multiFactoryPct(n: number): number {
  if (n <= 0) return 0;
  return Math.min(Math.round(PRODUCTION.maxSpeedMult * 100), 100 + Math.round(PRODUCTION.extraFactoryBonus * 100) * (n - 1));
}

/** Production time of a unit in ticks for a player (faction hooks may change it). */
export function unitBuildTicks(world: World, p: Player, d: UnitDef): number {
  return Math.max(1, Math.round(modifyStat(world, p, 'unit', d, 'buildTimeSec', d.buildTimeSec) * 20));
}

/** Exit point of a producer (§9.4: factories exit on their rotated side; aircraft lift off the pad). */
export function structureExit(world: World, s: Structure, move: MoveClass): { x: number; y: number; facing: number } {
  if (move === 'air') return { x: s.x, y: s.y, facing: 256 };
  let x: number;
  let y: number;
  let facing: number;
  switch (s.rot & 3) {
    case 1: // west
      x = s.tx * SUB_PER_TILE - HALF_TILE;
      y = s.y;
      facing = 512;
      break;
    case 2: // north
      x = s.x;
      y = s.ty * SUB_PER_TILE - HALF_TILE;
      facing = 768;
      break;
    case 3: // east
      x = (s.tx + s.w) * SUB_PER_TILE + HALF_TILE;
      y = s.y;
      facing = 0;
      break;
    default: // south
      x = s.x;
      y = (s.ty + s.h) * SUB_PER_TILE + HALF_TILE;
      facing = 256;
  }
  const spot = nearestPassable(world, x, y, move, s.owner, 12);
  if (spot) {
    x = spot.x;
    y = spot.y;
  }
  return { x, y, facing };
}

// ------------------------------------------------------------------------------------------ caps
function countUnits(world: World, pid: number, pred: (d: UnitDef) => boolean): number {
  let n = 0;
  for (const u of world.units.values()) if (u.owner === pid && pred(unitDef(u.def))) n++;
  return n;
}

function countQueued(p: Player, pred: (d: UnitDef) => boolean): number {
  let n = 0;
  for (const c of QUEUE_CATEGORIES) for (const it of p.queues[c].items) if (pred(unitDef(it.def))) n++;
  return n;
}

const isHarvester = (d: UnitDef) => !!d.flags?.includes('harvester');
const isGuardian = (d: UnitDef) => !!d.flags?.includes('guardian');
const isDrone = (d: UnitDef) => !!d.buildSpeed && !d.flags?.includes('commander');

/** Reason a unit can't be queued (one more), or null. */
export function produceBlocked(world: World, p: Player, defId: string): string | null {
  if (!rosterFor(p.faction).includes(defId) && !foreignUnits(world, p).includes(defId)) return 'Not available';
  const d = unitDef(defId);
  const req = missingRequirement(world, p, d, 'unit');
  if (req) return req;
  const cat = queueCategoryFor(defId);
  if (p.queues[cat].items.length >= PRODUCTION.maxQueue) return 'Queue full';
  const per = d.count ?? 1;
  if (isHarvester(d) && p.harvesters + countQueued(p, isHarvester) * per >= ECON.harvesterCap) return `Max ${ECON.harvesterCap} Harvesters`;
  if (isDrone(d)) {
    const cap = CORE_TIERS[p.coreTier]!.droneCap;
    if (countUnits(world, p.id, isDrone) + countQueued(p, isDrone) * per >= cap) return `Max ${cap} drones`;
  }
  if (isGuardian(d)) {
    const cap = Math.round(modifyStat(world, p, 'unit', d, 'guardianCap', CORE_TIERS[p.coreTier]!.guardianCap));
    if (countUnits(world, p.id, isGuardian) + countQueued(p, isGuardian) * per >= cap) return `Max ${cap} Guardians`;
  }
  return null;
}

/** Queue one unit (no cost up front: paid progressively). */
export function enqueue(world: World, p: Player, defId: string): boolean {
  if (produceBlocked(world, p, defId)) return false;
  const d = unitDef(defId);
  const item: QueueItem = { def: defId, progress: 0, total: unitBuildTicks(world, p, d) * 1000, paidCash: 0, paidMat: {} };
  if (!rosterFor(p.faction).includes(defId)) item.foreign = true;
  p.queues[queueCategoryFor(defId)].items.push(item);
  return true;
}

/** Remove a queued item, refunding everything paid so far (100%). */
export function dequeue(world: World, p: Player, cat: QueueCategory, index: number): void {
  const q = p.queues[cat];
  const it = q.items[index];
  if (!it) return;
  refund(world, p, it.paidCash, it.paidMat);
  q.items.splice(index, 1);
}

// ------------------------------------------------------------------------------------------ spawn
/** Send a fresh unit to its factory's rally point (or follow the rally unit). */
export function applyRally(world: World, u: Unit, s: Structure): void {
  const d = unitDef(u.def);
  if (isHarvester(d)) {
    u.order = { k: 'harvest', tile: -1 };
    return;
  }
  if (isDrone(d)) return; // drone AI takes over
  const tgt = s.rallyTarget ? world.units.get(s.rallyTarget) : undefined;
  if (tgt && tgt.owner >= 0 && world.players[tgt.owner].team === world.players[u.owner].team) {
    u.order = { k: 'guard', target: tgt.id };
    return;
  }
  const dx = s.rallyX - u.x;
  const dy = s.rallyY - u.y;
  if (dx * dx + dy * dy <= SUB_PER_TILE * SUB_PER_TILE) return;
  u.order = { k: 'move', x: s.rallyX, y: s.rallyY };
  issueMove(world, u, s.rallyX, s.rallyY);
}

function finishItem(world: World, p: Player, cat: QueueCategory, primary: Structure): boolean {
  const q = p.queues[cat];
  const it = q.items[0];
  const d = unitDef(it.def);
  const per = d.count ?? 1;
  if (d.supply && p.supplyUsed + supplyCost(world, p.id, it.def) * per > p.supplyCap) return false; // hold at 100%
  q.items.shift();
  const at = structureExit(world, primary, d.move);
  for (let i = 0; i < per; i++) {
    const u = spawnUnit(world, it.def, p.id, at.x + i * 512, at.y, at.facing);
    applyRally(world, u, primary);
  }
  vox(world, p.id, 'Unit ready.', 2);
  emit(world, { t: 'sound', id: 'unit_ready', x: at.x, y: at.y });
  return true;
}

// ------------------------------------------------------------------------------------------ system
export function production(world: World): void {
  for (const p of world.players) {
    // A Core Relaunch halts production from the prep to the landing (§13.8).
    if (!p.alive || p.relaunch) continue;
    // Guardian Bay "Maintain N" (once a second).
    if (world.tick % 20 === 0) maintainGuardians(world, p);
    for (const cat of QUEUE_CATEGORIES) {
      const q = p.queues[cat];
      if (q.items.some((i) => i.foreign)) dropForeign(world, p, cat);
      if (!q.items.length || q.paused) continue;
      const producers = producersOf(world, p.id, cat);
      const it = q.items[0];
      const able = it.foreign ? producers.filter((s) => capturedUnits(s, p.faction).includes(it.def)) : producers;
      if (!able.length) continue;
      const primary = primaryProducer(world, p, cat, able)!;
      const d = unitDef(it.def);
      if (it.progress === 0 && d.supply && p.supplyUsed + supplyCost(world, p.id, it.def) * (d.count ?? 1) > p.supplyCap) {
        if (world.tick % 100 === 0) emit(world, { t: 'alert', to: p.id, kind: 'supply', x: primary.x, y: primary.y });
        continue;
      }
      if (it.progress >= it.total) {
        finishItem(world, p, cat, primary);
        continue;
      }
      const speed = Math.round(modifyStat(world, p, 'unit', d, 'productionSpeedPct', multiFactoryPct(producers.length)));
      // (Whichever of them is overcharged, the queue is what goes on faster.)
      const sat = satisfactionOf(world, primary) * Math.max(...able.map(workPct));
      const inc = Math.floor((speed * sat) / 10_000_000);
      if (inc <= 0) continue;
      const next = Math.min(it.total, it.progress + inc);
      const cost = costFor(world, p, 'unit', d);
      const pay = payProgress(p, cost, it.paidCash, it.paidMat, next, it.total);
      if (pay.lack) {
        vox(world, p.id, LACK_VOX[pay.lack], BUILD.brokeVoxCooldownSec);
        continue;
      }
      it.paidCash += pay.cash;
      for (const [k, v] of Object.entries(pay.mats)) it.paidMat[k as MaterialId] = (it.paidMat[k as MaterialId] ?? 0) + (v as number);
      it.progress = next;
      if (next >= it.total) finishItem(world, p, cat, primary);
    }
  }
}

/** Units of another faction whose captured factory is gone leave the queue; what was paid comes back. */
function dropForeign(world: World, p: Player, cat: QueueCategory): void {
  const still = foreignUnits(world, p);
  const { items } = p.queues[cat];
  for (let i = items.length - 1; i >= 0; i--) if (items[i].foreign && !still.includes(items[i].def)) dequeue(world, p, cat, i);
}

function maintainGuardians(world: World, p: Player): void {
  const m = p.queues.guardians.maintain;
  if (!m) return;
  for (const [defId, want] of Object.entries(m)) {
    if (!want) continue;
    let have = 0;
    for (const u of world.units.values()) if (u.owner === p.id && u.def === defId) have++;
    for (const it of p.queues.guardians.items) if (it.def === defId) have++;
    if (have < want) enqueue(world, p, defId);
  }
}

// ------------------------------------------------------------------------------------------ commands
defineCommand('produce', (world, pid, cmd) => {
  const p = world.players[pid];
  if (typeof cmd.def !== 'string') return;
  const n = Math.max(1, Math.min(PRODUCTION.maxQueue, cmd.count | 0 || 1));
  for (let i = 0; i < n; i++) if (!enqueue(world, p, cmd.def)) break;
});

defineCommand('produce_cancel', (world, pid, cmd) => {
  const p = world.players[pid];
  if (typeof cmd.def !== 'string') return;
  let n = Math.max(1, Math.min(PRODUCTION.maxQueue, cmd.count | 0 || 1));
  for (const cat of QUEUE_CATEGORIES) {
    const items = p.queues[cat].items;
    for (let i = items.length - 1; i >= 0 && n > 0; i--) {
      if (items[i].def !== cmd.def) continue;
      dequeue(world, p, cat, i);
      n--;
    }
  }
});

defineCommand('maintain', (world, pid, cmd) => {
  const p = world.players[pid];
  if (typeof cmd.def !== 'string' || !rosterFor(p.faction).includes(cmd.def)) return;
  if (!isGuardian(unitDef(cmd.def))) return;
  const q = p.queues.guardians;
  const n = Math.max(0, Math.min(CORE_TIERS[3]!.guardianCap, cmd.count | 0));
  q.maintain ??= {};
  if (n === 0) delete q.maintain[cmd.def];
  else q.maintain[cmd.def] = n;
});

defineCommand('queue_pause', (world, pid, cmd) => {
  const q = world.players[pid].queues[cmd.cat];
  if (q) q.paused = !!cmd.paused;
});

defineCommand('rally', (world, pid, cmd) => {
  const maxX = world.map.width * SUB_PER_TILE - 1;
  const maxY = world.map.height * SUB_PER_TILE - 1;
  const x = Math.max(0, Math.min(maxX, cmd.x | 0));
  const y = Math.max(0, Math.min(maxY, cmd.y | 0));
  for (const id of cmd.ids ?? []) {
    const s = world.structures.get(id);
    if (!s || s.owner !== pid) continue;
    s.rallyX = x;
    s.rallyY = y;
    const t = cmd.target ? world.units.get(cmd.target) : undefined;
    s.rallyTarget = t && t.owner >= 0 && world.players[t.owner].team === world.players[pid].team ? t.id : 0;
  }
});

defineCommand('primary', (world, pid, cmd) => {
  const s = world.structures.get(cmd.id);
  if (!s || s.owner !== pid || s.state !== 'active') return;
  const p = world.players[pid];
  for (const c of producerCategories(s.def)) p.primary[c] = s.id;
});
