// System 2b (§21.3): construction. Plans & build beam (§7.4): builders in range progress plans, cost is
// deducted progressively, broke → stall + VOX "Insufficient funds." (20 s), HP ∝ progress (min 10%), stacking
// speed capped at 3.0×; selling (§8.9, 2 s deconstruct, 50% cash + 75% materials); Core upgrades (§9.3);
// Comms/Locator upgrades (§9.2, §6.4); Rebuild Ghosts (§10.4); Core Tower link/sever (§9.1) via buildarea.ts;
// structure toggles (§18.7) and manual node links (§8.5).
// Command handlers: plan_add, plan_remove, plan_shift, sell, rebuild_all, upgrade, config, link.

import { BUILD, COMMANDER_TIERS, CORE_TIERS, ECON } from '../../data/constants';
import { factionUnitId, hasStructureDef, structureDef, structureRole, unitDef } from '../../data/registry';
import { UPGRADES, type UpgradeId } from '../../data/structures';
import type { MaterialId, StructureDef } from '../../data/types';
import { SUB_PER_TILE } from '../../math/fixed';
import { footprintInArea, updateBuildAreas, validatePlacement } from '../buildarea';
import { issueMove, isMoving, moveClassOf, nearestPassable, stopMoving } from '../nav';
import { linkLimit, nodeRange, nodeTakes, onMainGrid, spareLinksOf } from '../grid';
import { conducts, needsGrid, nodeReaches, rectsTouch } from '../placerules';
import { ramparts } from '../ramparts';
import { healBase, repairPct } from '../repair';
import { addMaterial, addCash, canAfford, costFor, hasAll, LACK_VOX, payProgress, refund, spend, toMilli, type MilliCost } from '../resources';
import { workPct } from '../status';
import { modifyStat } from '../traits';
import type { Player, RebuildGhost, Structure, Unit, World } from '../types';
import { structureStealthed } from '../vision/query';
import { addStructure, areEnemies, emit, indexPlan, markStructuresChanged, removeStructure, setStructureState, spawnUnit, structureMaxHp, teamOf, unitMaxHp, unitSpeed, vox } from '../world';
import { defineCommand } from './apply';
import { structureExit } from './production';

export const PPM = 1_000_000;
/** Max plans one player may have outstanding (anti-abuse; a big base rarely queues more than ~150). */
export const MAX_PLANS_PER_PLAYER = 400;
/** Max plans in one plan_add command (a dragged wall line or a pasted layout). */
export const MAX_PLANS_PER_COMMAND = 200;
/** Max shift distance (tiles) for one plan_shift. */
export const MAX_PLAN_SHIFT = 64;
/** Constructor / Repair Drone build range (tiles from the footprint edge). */
export const DRONE_BUILD_RANGE = 2;
/** How far from a plan a Repair Drone converts Rebuild Ghosts into plans (its tether, §10.3). */
export const REPAIR_DRONE_GHOST_RANGE = 10;
/** Structure self-repair (§18.3 Repair mode): 2% max HP/s, 25% of the cost per full repair (§7.2). */
export const REPAIR_EVERY = 10; // ticks: 1% per half second
const ACTIVE_STATES = new Set(['plan', 'building']);

// ------------------------------------------------------------------------------------------ builders
/** Build speed of a builder unit in percent (100 = 1.0×), 0 if it can't build. */
export function builderSpeedPct(world: World, u: Unit): number {
  if (u.owner < 0) return 0;
  const p = world.players[u.owner];
  if (u.isCommander) {
    const base = Math.round((COMMANDER_TIERS[p.coreTier]?.buildSpeed ?? 1) * 100);
    return Math.max(0, Math.round(modifyStat(world, p, 'unit', unitDef(u.def), 'buildSpeedPct', base)));
  }
  const d = unitDef(u.def);
  if (d.buildSpeed) return Math.round(d.buildSpeed * workPct(u));
  if (d.flags?.includes('repairer')) return Math.round(BUILD.droneSpeed * workPct(u));
  return 0;
}

/** Beam range of a builder in sub-units (commander 10/12/14 tiles, drones 2), measured to the footprint edge. */
export function builderRangeSub(world: World, u: Unit): number {
  if (u.isCommander && u.owner >= 0) return (COMMANDER_TIERS[world.players[u.owner].coreTier]?.buildRange ?? 10) * SUB_PER_TILE;
  return DRONE_BUILD_RANGE * SUB_PER_TILE;
}

/** Distance² from a point to a structure's footprint rectangle (0 inside). */
export function distToFootprint2(x: number, y: number, s: Structure): number {
  const minX = s.tx * SUB_PER_TILE;
  const minY = s.ty * SUB_PER_TILE;
  const maxX = (s.tx + s.w) * SUB_PER_TILE;
  const maxY = (s.ty + s.h) * SUB_PER_TILE;
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0;
  return dx * dx + dy * dy;
}

/** A plan or structure under construction that builders can work on. */
export function isBuildable(s: Structure | undefined): boolean {
  return !!s && ACTIVE_STATES.has(s.state) && s.progress < PPM;
}

/** Can this builder work on that structure right now (ownership, Build Area, beam range)? */
export function canBuild(world: World, u: Unit, s: Structure | undefined, rangeSub = builderRangeSub(world, u)): s is Structure {
  if (!s || !isBuildable(s) || s.owner !== u.owner) return false;
  if (!footprintInArea(world, s)) return false;
  return distToFootprint2(u.x, u.y, s) <= rangeSub * rangeSub;
}

/** Nearest buildable plan of the builder's owner within range (keeps the current target while valid). */
export function pickBuildTarget(world: World, u: Unit, rangeSub = builderRangeSub(world, u), candidates?: Iterable<Structure>): Structure | undefined {
  const cur = world.structures.get(u.buildTarget);
  if (canBuild(world, u, cur, rangeSub)) return cur;
  let best: Structure | undefined;
  let bestD = Infinity;
  for (const s of candidates ?? world.structures.values()) {
    if (s.owner !== u.owner || !isBuildable(s)) continue;
    const d2 = distToFootprint2(u.x, u.y, s);
    if (d2 > rangeSub * rangeSub || d2 >= bestD) continue;
    if (!footprintInArea(world, s)) continue;
    best = s;
    bestD = d2;
  }
  return best;
}

// ------------------------------------------------------------------------------------------ progress
/** Base build time in ticks for a player (faction hooks: Plunder towers ×2 speed, ...). */
export function buildTicks(world: World, p: Player, d: StructureDef): number {
  return Math.max(1, Math.round(modifyStat(world, p, 'structure', d, 'buildTimeSec', d.buildTimeSec) * 20));
}

/** HP of a structure under construction at a progress (10% at 0 → 100% at done). */
export function hpAtProgress(maxHp: number, progress: number): number {
  return Math.floor((maxHp * (100_000 + Math.floor((progress * 9) / 10))) / PPM);
}

function stall(world: World, s: Structure, why: string | null): void {
  s.fx.stallTick = world.tick;
  if (why) vox(world, s.owner, why, BUILD.brokeVoxCooldownSec);
}

/**
 * The ground units of its own side that have to make room for a building of `owner`'s on these tiles. Null = nothing can go
 * up there now: an enemy stands there or is a wall there (§15.6), or somebody has set up there (§11.6).
 */
export function inTheWay(world: World, owner: number, tx: number, ty: number, w: number, h: number): Unit[] | null {
  const minX = tx * SUB_PER_TILE;
  const minY = ty * SUB_PER_TILE;
  const maxX = (tx + w) * SUB_PER_TILE;
  const maxY = (ty + h) * SUB_PER_TILE;
  const W = world.map.width;
  const on = (t: number) => t % W >= tx && t % W < tx + w && Math.floor(t / W) >= ty && Math.floor(t / W) < ty + h;
  if (ramparts(world).some((r) => r.team !== teamOf(world, owner) && r.tiles.some(on))) return null;
  const inside: Unit[] = [];
  for (const u of world.units.values()) {
    if (u.inside || u.x < minX || u.x >= maxX || u.y < minY || u.y >= maxY) continue;
    const mc = moveClassOf(u);
    if (mc === 'air' || mc === 'burrowed') continue;
    if (areEnemies(world, u.owner, owner) || u.deployed) return null;
    inside.push(u);
  }
  return inside;
}

/** Off to the nearest free spot: something has gone up where it stood. It carries on from there with whatever it was doing. */
export function stepAside(world: World, u: Unit): void {
  const spot = nearestPassable(world, u.x, u.y, moveClassOf(u), u.owner, 8);
  if (!spot) return;
  u.x = spot.x;
  u.y = spot.y;
}

/**
 * Advance a plan / structure under construction by one tick at `speedPct` (sum of builders, capped 300%).
 * Returns true if it progressed.
 */
export function progressStructure(world: World, s: Structure, speedPct: number): boolean {
  const p = world.players[s.owner];
  if (!p || speedPct <= 0) return false;
  if (!footprintInArea(world, s)) {
    stall(world, s, null); // Severed / outside: plans pause (§9.1)
    return false;
  }
  const d = structureDef(s.def);
  let men: Unit[] | null = [];
  if (s.state === 'plan') {
    for (let y = s.ty; y < s.ty + s.h; y++) {
      for (let x = s.tx; x < s.tx + s.w; x++) {
        if (world.occ[y * world.map.width + x]) {
          // Someone built there first (§9.1 "contested ground belongs to whoever builds on it first").
          cancelPlan(world, s);
          return false;
        }
      }
    }
    men = inTheWay(world, s.owner, s.tx, s.ty, s.w, s.h);
    if (!men) {
      stall(world, s, null);
      return false;
    }
  }
  const cost = costFor(world, p, 'structure', d);
  const next = Math.min(PPM, s.progress + Math.max(1, Math.floor((speedPct * 10_000) / buildTicks(world, p, d))));
  const pay = payProgress(p, cost, s.spentCash, s.spentMat, next, PPM);
  if (pay.lack) {
    stall(world, s, LACK_VOX[pay.lack]);
    return false;
  }
  if (s.state === 'plan') {
    setStructureState(world, s, 'building');
    s.hp = Math.max(1, hpAtProgress(s.maxHp, 0));
    for (const u of men) stepAside(world, u);
    noteWork(world, s, 'sound', 'build_start');
  }
  s.spentCash += pay.cash;
  for (const [k, v] of Object.entries(pay.mats)) s.spentMat[k as MaterialId] = (s.spentMat[k as MaterialId] ?? 0) + (v as number);
  const gain = hpAtProgress(s.maxHp, next) - hpAtProgress(s.maxHp, s.progress);
  s.hp = Math.max(1, Math.min(s.maxHp, s.hp + gain));
  s.progress = next;
  delete s.fx.stallTick;
  if (next >= PPM) completeStructure(world, s);
  return true;
}

/** Work on a building can be seen or heard where it stands; on a hidden one (a mine, §10.1) only its own side notices it. */
export function noteWork(world: World, s: Structure, t: 'fx' | 'sound', id: string): void {
  const e = { id, x: s.x, y: s.y, owner: s.owner, ...(structureStealthed(s) ? { own: true } : {}) };
  emit(world, t === 'fx' ? { t, ...e, r: Math.max(s.w, s.h) } : { t, ...e });
}

/** Finish a structure: it becomes active, VOX, Refinery's free Harvester, node auto-links (§7.4, §8.3, §8.5). */
function completeStructure(world: World, s: Structure): void {
  setStructureState(world, s, 'active');
  s.progress = PPM;
  s.hp = Math.max(1, Math.min(s.hp, s.maxHp));
  const d = structureDef(s.def);
  if (s.owner < 0) return;
  const p = world.players[s.owner];
  vox(world, s.owner, 'Construction complete.', 2);
  noteWork(world, s, 'fx', 'build_done');
  noteWork(world, s, 'sound', 'build_done');
  if (d.buildArea) vox(world, s.owner, 'Core Tower online.', 2);
  if (structureRole(s.def) === 'refinery' && p.harvesters < ECON.harvesterCap && !s.fx.freeHarvester) {
    s.fx.freeHarvester = 1;
    const hid = factionUnitId(p.faction, 'harvester');
    const at = structureExit(world, s, unitDef(hid).move);
    const h = spawnUnit(world, hid, s.owner, at.x, at.y, at.facing);
    h.order = { k: 'harvest', tile: -1 };
  }
  autoLink(world, s);
}

// ------------------------------------------------------------------------------------------ node links (§8.5)
function linkable(s: Structure): boolean {
  return s.state === 'active' || s.state === 'building';
}

/** Can node `n` link to `o` (range, limits, not already linked)? */
export function canLink(world: World, n: Structure, o: Structure): boolean {
  if (n.id === o.id || n.owner !== o.owner || n.owner < 0) return false;
  if (!linkable(n) || !linkable(o)) return false;
  if (n.links.includes(o.id)) return false;
  const lim = linkLimit(world, n);
  if (!lim || n.links.length >= lim) return false;
  const oLim = linkLimit(world, o);
  if (oLim && o.links.length >= oLim) return false;
  const od = structureDef(o.def);
  if (!oLim && !needsGrid(od)) return false; // walls, mines, towers don't take power
  return nodeReaches(n.tx, n.ty, n.w, n.h, nodeRange(world, n), o.tx, o.ty, o.w, o.h);
}

export function link(world: World, a: Structure, b: Structure): void {
  a.links.push(b.id);
  b.links.push(a.id);
  world.cache.gridsDirty = true;
}

export function unlink(world: World, a: Structure, b: Structure): void {
  a.links = a.links.filter((id) => id !== b.id);
  b.links = b.links.filter((id) => id !== a.id);
  world.cache.gridsDirty = true;
}

const dist2 = (a: Structure, b: Structure) => (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y);

/** Links `s` to `o`; a node with all its links in use gives up one nothing depends on: buildings before nodes, the farthest first. */
function linkInstead(world: World, o: Structure, s: Structure): void {
  const limit = linkLimit(world, o);
  if (limit && o.links.length >= limit) {
    const spare: Structure[] = [];
    for (const id of spareLinksOf(world, o)) spare.push(world.structures.get(id)!);
    if (!spare.length) return;
    spare.sort((a, b) => linkLimit(world, a) - linkLimit(world, b) || dist2(o, b) - dist2(o, a) || a.id - b.id);
    unlink(world, o, spare[0]);
  }
  link(world, o, s);
}

/**
 * Auto-links when a structure finishes (§8.5 "nodes auto-link to everything in range when placed, up to their link
 * limit", D-BUILD-12). What isn't on the Main Grid by standing next to it is linked to it by the nearest node in reach;
 * a node with all its links in use gives up one that nothing depends on. A new node then links the other nodes, the
 * buildings that have no power yet and the rest, nearest first, as far as its links go.
 */
export function autoLink(world: World, s: Structure): void {
  if (s.owner < 0) return;
  const d = structureDef(s.def);
  if (!d.node && !needsGrid(d)) return;
  if (d.node && s.links.length >= linkLimit(world, s)) return;
  const own: Structure[] = [];
  for (const o of world.structures.values()) if (o.owner === s.owner && o.id !== s.id && linkable(o)) own.push(o);
  // Where the Core is, is the Main Grid: it wants a link itself unless it stands against something.
  const isCore = s.id === world.players[s.owner].coreId;
  const joined = isCore ? own.some((o) => conducts(structureDef(o.def)) && rectsTouch(o.tx, o.ty, o.w, o.h, s.tx, s.ty, s.w, s.h)) : onMainGrid(world, s);
  if (!joined) {
    let best: Structure | undefined;
    let bestRank = 0;
    for (const o of own) {
      const node = linkLimit(world, o) > 0;
      if (!node && !(d.node && needsGrid(structureDef(o.def)))) continue;
      if ((s.gridId && o.gridId === s.gridId) || !linkReaches(world, s, o) || (node && !nodeTakes(world, o))) continue;
      const rank = (onMainGrid(world, o) ? 0 : 4) + (node ? 0 : 2) + (node && o.links.length >= linkLimit(world, o) ? 1 : 0);
      if (!best || rank < bestRank || (rank === bestRank && dist2(s, o) < dist2(s, best))) {
        best = o;
        bestRank = rank;
      }
    }
    if (best) linkInstead(world, best, s);
  }
  if (!d.node) return;
  const fits = (o: Structure) => canLink(world, s, o) || canLink(world, o, s);
  const rank = (o: Structure) => (linkLimit(world, o) ? 0 : onMainGrid(world, o) ? 2 : 1);
  const cand = own.filter(fits).map((o) => ({ o, rank: rank(o), d2: dist2(s, o) }));
  cand.sort((a, b) => a.rank - b.rank || a.d2 - b.d2 || a.o.id - b.o.id);
  for (const c of cand) if (fits(c.o)) link(world, s, c.o);
}

/** Is either of the two a node that reaches the other from where they stand now? */
function linkReaches(world: World, a: Structure, b: Structure): boolean {
  return nodeReaches(a.tx, a.ty, a.w, a.h, nodeRange(world, a), b.tx, b.ty, b.w, b.h) || nodeReaches(b.tx, b.ty, b.w, b.h, nodeRange(world, b), a.tx, a.ty, a.w, a.h);
}

/**
 * A structure that moved (Core Relaunch, §13.8) is wired from its new position (§9.1): links now out of node range
 * are cut, and with none left it links like a structure that just finished.
 */
export function relink(world: World, s: Structure): void {
  for (const id of [...s.links]) {
    const o = world.structures.get(id);
    if (o && !linkReaches(world, s, o)) unlink(world, s, o);
  }
  if (!s.links.length) autoLink(world, s);
}

// ------------------------------------------------------------------------------------------ cancel / sell
/** Cancel a plan or structure under construction: refunds 100% of what was spent (§7.4). */
export function cancelPlan(world: World, s: Structure): void {
  if (s.owner >= 0 && (s.spentCash > 0 || Object.keys(s.spentMat).length)) refund(world, world.players[s.owner], s.spentCash, s.spentMat);
  s.spentCash = 0;
  s.spentMat = {};
  removeStructure(world, s);
}

/** Start selling (§8.9): deconstructs over 2 s, then refunds 50% cash + 75% materials of what it cost. */
export function startSell(world: World, s: Structure): boolean {
  if (s.state === 'plan' || s.state === 'building') {
    cancelPlan(world, s);
    return true;
  }
  if (s.state !== 'active' || s.def === 'core' || s.derelict || s.capture) return false;
  setStructureState(world, s, 'selling');
  s.fx.sellTick = world.tick + Math.round(BUILD.sellSec * 20);
  s.repairing = false;
  noteWork(world, s, 'sound', 'sell');
  return true;
}

function finishSell(world: World, s: Structure): void {
  if (s.owner >= 0) {
    const p = world.players[s.owner];
    addCash(world, p, Math.floor(s.spentCash * BUILD.sellCashRefund), 'sell');
    for (const [k, v] of Object.entries(s.spentMat)) addMaterial(world, p, k as MaterialId, Math.floor((v as number) * BUILD.sellMaterialRefund), 'sell');
  }
  noteWork(world, s, 'fx', 'sold');
  removeStructure(world, s);
}

// ------------------------------------------------------------------------------------------ rebuild ghosts (§10.4)
/** Remember a destroyed structure as a Rebuild Ghost for its owner (3 min). Called by the deaths system. */
export function addRebuildGhost(world: World, s: Structure): void {
  if (s.owner < 0 || s.def === 'core' || s.state === 'plan') return;
  if (s.fx.fieldWork && !footprintInArea(world, s)) return; // put up by an ability where no plan can be
  const d = structureDef(s.def);
  if (d.hidden) return;
  const p = world.players[s.owner];
  if (!p.alive) return;
  p.rebuildGhosts = p.rebuildGhosts.filter((g) => !(g.tx === s.tx && g.ty === s.ty));
  p.rebuildGhosts.push({ def: s.def, tx: s.tx, ty: s.ty, rot: s.rot, untilTick: world.tick + ECON.rebuildGhostSec * 20 });
  if (p.rebuildGhosts.length > 200) p.rebuildGhosts.shift();
}

/** Turn a ghost back into a plan if it is still a valid placement. */
export function rebuildGhost(world: World, pid: number, g: RebuildGhost): Structure | null {
  const p = world.players[pid];
  if (planCount(world, pid) >= MAX_PLANS_PER_PLAYER) return null;
  const r = validatePlacement(world, pid, g.def, g.tx, g.ty, g.rot);
  if (!r.ok) return null;
  p.rebuildGhosts = p.rebuildGhosts.filter((x) => x !== g);
  return addStructure(world, g.def, pid, g.tx, g.ty, r.rot ?? 0, 'plan');
}

function planCount(world: World, pid: number): number {
  let n = 0;
  for (const s of world.structures.values()) if (s.owner === pid && s.state === 'plan') n++;
  return n;
}

// ------------------------------------------------------------------------------------------ core upgrades (§9.3)
export function coreUpgradeCost(toTier: 2 | 3): MilliCost {
  return toMilli(CORE_TIERS[toTier]!.upgradeCost!);
}

/** Reason the Core can't start upgrading, or null. */
export function coreUpgradeBlocked(world: World, p: Player): string | null {
  if (p.coreUpgrade) return 'Already upgrading';
  if (p.coreTier >= 3) return 'Max tier';
  const core = world.structures.get(p.coreId);
  if (!core || core.state !== 'active') return 'No Core';
  const next = CORE_TIERS[(p.coreTier + 1) as 2 | 3]!;
  if (next.requires && !p.tech.has(next.requires)) return next.requires === 'tech_lab' ? 'Requires Tech Lab' : 'Requires Advanced Lab';
  return null;
}

export function startCoreUpgrade(world: World, p: Player): boolean {
  if (coreUpgradeBlocked(world, p)) return false;
  const toTier = (p.coreTier + 1) as 2 | 3;
  const total = CORE_TIERS[toTier]!.upgradeSec! * 20 * 1000;
  p.coreUpgrade = { toTier, progress: 0, total, paidCash: 0, paidMat: {} };
  return true;
}

export function cancelCoreUpgrade(world: World, p: Player): void {
  const u = p.coreUpgrade;
  if (!u) return;
  refund(world, p, u.paidCash, u.paidMat);
  p.coreUpgrade = null;
}

function tickCoreUpgrade(world: World, p: Player): void {
  const up = p.coreUpgrade!;
  const core = world.structures.get(p.coreId);
  if (!core || core.state !== 'active' || p.relaunch) return; // held during a Core Relaunch (§13.8)
  const cost = coreUpgradeCost(up.toTier);
  const next = Math.min(up.total, up.progress + 1000);
  const pay = payProgress(p, cost, up.paidCash, up.paidMat, next, up.total);
  if (pay.lack) {
    vox(world, p.id, LACK_VOX[pay.lack], BUILD.brokeVoxCooldownSec);
    return;
  }
  up.paidCash += pay.cash;
  for (const [k, v] of Object.entries(pay.mats)) up.paidMat[k as MaterialId] = (up.paidMat[k as MaterialId] ?? 0) + (v as number);
  up.progress = next;
  if (next >= up.total) finishCoreUpgrade(world, p, up.toTier);
}

/** Apply a new Core tier: Core HP, commander tier swap, radius, caps (§9.3). */
export function finishCoreUpgrade(world: World, p: Player, toTier: 2 | 3): void {
  p.coreTier = toTier;
  p.coreUpgrade = null;
  const core = world.structures.get(p.coreId);
  if (core) {
    const oldMax = core.maxHp;
    core.maxHp = structureMaxHp(world, core.def, p.id);
    core.hp = Math.max(1, Math.min(core.maxHp, Math.floor((core.hp * core.maxHp) / Math.max(1, oldMax))));
    emit(world, { t: 'fx', id: 'core_upgrade', x: core.x, y: core.y, owner: p.id, r: 4 });
  }
  const cmd = world.units.get(p.commanderId);
  if (cmd) swapCommanderTier(world, cmd, toTier);
  p.buildAreaDirty = true;
  world.cache.techDirty = true;
  vox(world, p.id, 'Upgrade complete.');
}

/** Turn a living commander into the def of another tier, keeping its HP fraction (§7.1). */
export function swapCommanderTier(world: World, u: Unit, tier: number): void {
  const id = u.def.replace(/_t\d$/, `_t${tier}`);
  if (id === u.def) return;
  try {
    unitDef(id);
  } catch {
    return;
  }
  const oldMax = u.maxHp;
  u.def = id;
  u.maxHp = unitMaxHp(world, id, u.owner);
  u.hp = Math.max(1, Math.min(u.maxHp, Math.floor((u.hp * u.maxHp) / Math.max(1, oldMax))));
  u.speed = unitSpeed(id, u.owner, world);
  u.cooldowns = unitDef(id).weapons.map((_, i) => u.cooldowns[i] ?? 0);
}

// ------------------------------------------------------------------------------------------ instant upgrades (§9.2, §6.4)
export function upgradeBlocked(world: World, p: Player, id: UpgradeId, at?: Structure): string | null {
  const up = UPGRADES[id];
  if (p.upgrades.has(id)) return 'Already researched';
  if (up.tier >= 2 && !p.tech.has('tech_lab')) return 'Requires Tech Lab';
  if (up.tier >= 3 && !p.tech.has('advanced_lab')) return 'Requires Advanced Lab';
  const host = at ?? [...world.structures.values()].find((s) => s.owner === p.id && s.state === 'active' && structureRole(s.def) === up.on);
  if (!host || host.owner !== p.id || host.state !== 'active' || structureRole(host.def) !== up.on) return `Requires ${structureDef(up.on).name}`;
  if (!canAfford(p, toMilli(up.cost))) return 'Insufficient funds';
  return null;
}

// ------------------------------------------------------------------------------------------ repair mode
function tickRepair(world: World, s: Structure): void {
  repairStep(world, s);
}

/**
 * Heal 1% of max HP (`healBase`: at most a War Factory's), paying pro rata 25% of the structure's cost per full repair (repair mode every 0.5 s,
 * the commander's auto-repair, §7.2). Returns false when nothing was healed (full, not active, broke).
 */
export function repairStep(world: World, s: Structure): boolean {
  // hp ≤ 0: it died this tick (deaths resolves it after construction/commander); no healing it back.
  if (s.state !== 'active' || s.hp >= s.maxHp || s.hp <= 0 || s.owner < 0) {
    if (s.hp >= s.maxHp) s.repairing = false;
    return false;
  }
  const p = world.players[s.owner];
  const heal = Math.max(1, Math.min(s.maxHp - s.hp, Math.ceil((healBase(s) * repairPct(world, s.owner, s)) / 10_000)));
  const full = costFor(world, p, 'structure', structureDef(s.def));
  // 25% of the structure's cost per full repair, pro rata.
  const cash = Math.floor((full.cash * heal) / (s.maxHp * 4));
  const mats: Partial<Record<MaterialId, number>> = {};
  for (const [k, v] of Object.entries(full.mats)) {
    const m = Math.floor(((v as number) * heal) / (s.maxHp * 4));
    if (m > 0) mats[k as MaterialId] = m;
  }
  const c = { cash, mats };
  if (!hasAll(p, c)) {
    vox(world, p.id, cash > p.cash ? LACK_VOX.funds : LACK_VOX.materials, BUILD.brokeVoxCooldownSec);
    return false;
  }
  spend(p, c);
  s.hp += heal;
  if (s.hp >= s.maxHp) {
    s.hp = s.maxHp;
    s.repairing = false;
  }
  return true;
}

// ------------------------------------------------------------------------------------------ drones
/** Constructor Drones: fly to the nearest unattended plan of their owner and build it; otherwise idle at the Core. */
function droneAI(world: World, u: Unit, load: Map<number, number>, speed: number, plans: readonly Structure[]): void {
  if (u.order && u.order.k !== 'build') return; // the player gave it something else to do
  const p = world.players[u.owner];
  let target = u.order?.k === 'build' ? world.structures.get(u.order.target) : undefined;
  if (!target || !isBuildable(target) || target.owner !== u.owner || !footprintInArea(world, target)) target = undefined;
  // Re-pick every second (staggered) or when the current target is gone.
  if (!target || (world.tick + u.id) % 20 === 0) {
    let best = target;
    let bestD = best ? distToFootprint2(u.x, u.y, best) : Infinity;
    for (const s of plans) {
      if (s === target) continue;
      if ((load.get(s.id) ?? 0) + speed > BUILD.maxStackSpeed * 100) continue;
      const d2 = distToFootprint2(u.x, u.y, s);
      // Prefer a closer plan by a margin (avoid flip-flopping between two plans).
      if (d2 * 2 >= bestD) continue;
      if (!footprintInArea(world, s)) continue;
      best = s;
      bestD = d2;
    }
    target = best;
  }
  if (target) {
    if (u.order?.k !== 'build' || u.order.target !== target.id) u.order = { k: 'build', target: target.id };
    load.set(target.id, (load.get(target.id) ?? 0) + speed);
    const r = DRONE_BUILD_RANGE * SUB_PER_TILE;
    if (distToFootprint2(u.x, u.y, target) > r * r) issueMove(world, u, target.x, target.y, { arriveRange: Math.max(target.w, target.h) * (SUB_PER_TILE / 2) + SUB_PER_TILE });
    else if (isMoving(u)) stopMoving(world, u);
    return;
  }
  if (u.order?.k === 'build') u.order = null;
  // Idle: hover around the Core.
  const core = world.structures.get(p.coreId);
  if (core && !u.order && !isMoving(u)) {
    const ox = (((u.id * 7) % 5) - 2) * SUB_PER_TILE;
    const oy = (((u.id * 3) % 5) - 2) * SUB_PER_TILE + 4 * SUB_PER_TILE;
    const dx = u.x - (core.x + ox);
    const dy = u.y - (core.y + oy);
    if (dx * dx + dy * dy > 16 * SUB_PER_TILE * SUB_PER_TILE) issueMove(world, u, core.x + ox, core.y + oy, { arriveRange: SUB_PER_TILE });
  }
}

/** Repair Drones re-plan Rebuild Ghosts near them when the owner can afford the full cost (§10.4). */
function repairDroneGhosts(world: World): void {
  const byOwner = new Map<number, Unit[]>();
  for (const u of world.units.values()) {
    if (u.owner < 0 || u.inside || !unitDef(u.def).flags?.includes('repairer')) continue;
    let l = byOwner.get(u.owner);
    if (!l) byOwner.set(u.owner, (l = []));
    l.push(u);
  }
  for (const [pid, drones] of byOwner) {
    const p = world.players[pid];
    for (const g of [...p.rebuildGhosts]) {
      const gx = (g.tx + 1) * SUB_PER_TILE;
      const gy = (g.ty + 1) * SUB_PER_TILE;
      const r = REPAIR_DRONE_GHOST_RANGE * SUB_PER_TILE;
      if (!drones.some((u) => (u.x - gx) ** 2 + (u.y - gy) ** 2 <= r * r)) continue;
      if (!hasStructureDef(g.def) || !canAfford(p, costFor(world, p, 'structure', structureDef(g.def)))) continue;
      rebuildGhost(world, pid, g);
    }
  }
}

// ------------------------------------------------------------------------------------------ system
export function construction(world: World): void {
  updateBuildAreas(world);

  // Outstanding plans per owner, and selling / repair bookkeeping, in one pass.
  const plansBy = new Map<number, Structure[]>();
  const sold: Structure[] = [];
  const repairTick = world.tick % REPAIR_EVERY === 0;
  for (const s of world.structures.values()) {
    if (isBuildable(s)) {
      let l = plansBy.get(s.owner);
      if (!l) plansBy.set(s.owner, (l = []));
      l.push(s);
    } else if (s.state === 'selling') {
      if (world.tick >= (s.fx.sellTick ?? 0)) sold.push(s);
    } else if (repairTick && s.repairing) {
      tickRepair(world, s);
    }
  }

  // Builders → per-structure stacked speed (iteration in unit id order keeps this deterministic).
  const speeds = new Map<number, number>();
  const load = new Map<number, number>();
  for (const u of world.units.values()) {
    if (u.owner < 0 || u.hp <= 0) continue;
    const sp = builderSpeedPct(world, u);
    if (!sp) {
      if (u.buildTarget) u.buildTarget = 0;
      continue;
    }
    if (u.inside || !world.players[u.owner].alive) {
      u.buildTarget = 0;
      continue;
    }
    const plans = plansBy.get(u.owner);
    if (!u.isCommander && unitDef(u.def).buildSpeed) droneAI(world, u, load, sp, plans ?? []);
    if (!plans) {
      u.buildTarget = 0;
      continue;
    }
    const target = u.order?.k === 'build' ? world.structures.get(u.order.target) : undefined;
    const s = canBuild(world, u, target) ? target : pickBuildTarget(world, u, builderRangeSub(world, u), plans);
    if (!s) {
      u.buildTarget = 0;
      continue;
    }
    u.buildTarget = s.id;
    speeds.set(s.id, (speeds.get(s.id) ?? 0) + sp);
  }
  const cap = Math.round(BUILD.maxStackSpeed * 100);
  for (const [id, sp] of speeds) {
    const s = world.structures.get(id);
    if (s && isBuildable(s)) progressStructure(world, s, Math.min(cap, sp));
  }
  // Builders whose target vanished this tick (completed / cancelled) stop beaming.
  for (const u of world.units.values()) if (u.buildTarget && !isBuildable(world.structures.get(u.buildTarget))) u.buildTarget = 0;

  for (const s of sold) finishSell(world, s);

  // Core upgrades, ghost expiry.
  for (const p of world.players) {
    if (!p.alive) continue;
    if (p.coreUpgrade) tickCoreUpgrade(world, p);
    if (p.rebuildGhosts.length && world.tick % 20 === 0) p.rebuildGhosts = p.rebuildGhosts.filter((g) => g.untilTick > world.tick);
  }
  if (world.tick % 40 === 0) repairDroneGhosts(world);
}

// ------------------------------------------------------------------------------------------ commands
function ownStructures(world: World, pid: number, ids: number[]): Structure[] {
  const out: Structure[] = [];
  const seen = new Set<number>();
  for (const id of ids ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    const s = world.structures.get(id);
    if (s && s.owner === pid) out.push(s);
  }
  return out.sort((a, b) => a.id - b.id);
}

defineCommand('plan_add', (world, pid, cmd) => {
  const plans = (cmd.plans ?? []).slice(0, MAX_PLANS_PER_COMMAND);
  let count = planCount(world, pid);
  let rejected: string | undefined;
  for (const pl of plans) {
    if (count >= MAX_PLANS_PER_PLAYER) {
      rejected = 'Too many plans';
      break;
    }
    if (!pl || typeof pl.def !== 'string' || !Number.isInteger(pl.tx) || !Number.isInteger(pl.ty)) continue;
    const r = validatePlacement(world, pid, pl.def, pl.tx, pl.ty, (pl.rot | 0) & 3);
    if (!r.ok) {
      rejected ??= r.reason;
      continue;
    }
    addStructure(world, pl.def, pid, pl.tx, pl.ty, r.rot ?? 0, 'plan');
    count++;
  }
  if (rejected) emit(world, { t: 'alert', to: pid, kind: `placement:${rejected}`, x: 0, y: 0 });
});

defineCommand('plan_remove', (world, pid, cmd) => {
  for (const s of ownStructures(world, pid, cmd.ids)) if (s.state === 'plan' || s.state === 'building') cancelPlan(world, s);
});

defineCommand('plan_shift', (world, pid, cmd) => {
  const dx = cmd.dx | 0;
  const dy = cmd.dy | 0;
  if ((dx === 0 && dy === 0) || Math.abs(dx) > MAX_PLAN_SHIFT || Math.abs(dy) > MAX_PLAN_SHIFT) return;
  const group = ownStructures(world, pid, cmd.ids).filter((s) => s.state === 'plan');
  if (!group.length) return;
  const ignore = new Set(group.map((s) => s.id));
  for (const s of group) if (!validatePlacement(world, pid, s.def, s.tx + dx, s.ty + dy, s.rot, ignore).ok) return; // all or nothing
  for (const s of group) indexPlan(world, s, false);
  for (const s of group) {
    s.tx += dx;
    s.ty += dy;
    s.x += dx * SUB_PER_TILE;
    s.y += dy * SUB_PER_TILE;
    s.rallyX += dx * SUB_PER_TILE;
    s.rallyY += dy * SUB_PER_TILE;
  }
  for (const s of group) indexPlan(world, s, true);
  markStructuresChanged(world, pid);
});

defineCommand('sell', (world, pid, cmd) => {
  for (const s of ownStructures(world, pid, cmd.ids)) startSell(world, s);
});

defineCommand('rebuild_all', (world, pid) => {
  const p = world.players[pid];
  for (const g of [...p.rebuildGhosts]) if (hasStructureDef(g.def)) rebuildGhost(world, pid, g);
});

defineCommand('upgrade', (world, pid, cmd) => {
  const p = world.players[pid];
  if (cmd.upgrade === 'core') {
    startCoreUpgrade(world, p);
    return;
  }
  if (cmd.upgrade === 'core_cancel') {
    cancelCoreUpgrade(world, p);
    return;
  }
  if (!(cmd.upgrade in UPGRADES)) return;
  const id = cmd.upgrade as UpgradeId;
  const at = cmd.id ? world.structures.get(cmd.id) : undefined;
  if (cmd.id && (!at || at.owner !== pid)) return;
  if (upgradeBlocked(world, p, id, at)) return;
  spend(p, toMilli(UPGRADES[id].cost));
  p.upgrades.add(id);
  world.cache.techDirty = true;
  vox(world, pid, 'Upgrade complete.');
});

const TARGETING = new Set(['nearest', 'strongest', 'weakest', 'infantry', 'vehicles', 'air']);

defineCommand('config', (world, pid, cmd) => {
  for (const s of ownStructures(world, pid, cmd.ids)) {
    const d = structureDef(s.def);
    switch (cmd.key) {
      case 'on':
        if (s.on !== !!cmd.value) {
          s.on = !!cmd.value;
          world.cache.gridsDirty = true;
        }
        break;
      case 'priority':
        if (cmd.value === 0 || cmd.value === 1 || cmd.value === 2) s.priority = cmd.value;
        break;
      case 'coolant':
        if (d.turret) s.coolant = !!cmd.value;
        break;
      case 'waterBoost':
        if (d.extractor && !d.placeOn && !d.extractor.outputs.includes('water')) s.waterBoost = !!cmd.value;
        break;
      case 'targeting':
        if ((d.turret || d.flags?.includes('pointDefense')) && TARGETING.has(cmd.value)) s.targeting = cmd.value;
        break;
      case 'repairing':
        if (s.state === 'active') s.repairing = !!cmd.value && s.hp < s.maxHp;
        break;
    }
  }
});

defineCommand('link', (world, pid, cmd) => {
  const a = world.structures.get(cmd.a);
  const b = world.structures.get(cmd.b);
  if (!a || !b || a.owner !== pid || b.owner !== pid) return;
  if (cmd.unlink) {
    if (a.links.includes(b.id)) unlink(world, a, b);
    return;
  }
  if (canLink(world, a, b)) link(world, a, b);
  else if (canLink(world, b, a)) link(world, b, a);
});

/** Puts up a finished building (field works, tests). It counts as paid for: whoever calls this sees to that. */
export function placeBuilt(world: World, defId: string, pid: number, tx: number, ty: number, rot = 0): Structure {
  const s = addStructure(world, defId, pid, tx, ty, rot, 'active');
  s.spentCash = costFor(world, world.players[pid], 'structure', structureDef(defId)).cash;
  s.spentMat = { ...costFor(world, world.players[pid], 'structure', structureDef(defId)).mats };
  autoLink(world, s);
  return s;
}
