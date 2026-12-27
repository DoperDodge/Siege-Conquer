// Harvesters (§8.3): auto-loop gold vein → nearest Refinery (+15%) or the Core (×1.00). Part of the economy
// system (System 3). State lives in u.fx.hv; the unit's order is { k: 'harvest', tile } (tile −1 = auto).
//   seek → to_ore → mine → (full or vein dry) → return → unload → seek ...
// Idle Harvesters (no order, not on Hold) resume harvesting after a few seconds (D-ECON-6).
// Command handler: harvest.

import { ECON } from '../../data/constants';
import type { MoveClass } from '../../data/types';
import { structureRole, unitDef } from '../../data/registry';
import { Ore } from '../../data/terrain';
import { HALF_TILE, MILLI, SUB_PER_TILE } from '../../math/fixed';
import { arrived, goalWasUnreachable, isMoving, issueMove, moveClassOf, passable, reachable, stopMoving } from '../nav';
import { addCash } from '../resources';
import { workPct } from '../status';
import type { Structure, Unit, World } from '../types';
import { tileExplored } from '../visibility';
import { defineCommand } from './apply';

type HvState = 'seek' | 'to_ore' | 'mine' | 'return' | 'unload';
interface Hv {
  s: HvState;
  /** Gold tile being approached / mined (−1 none). */
  tile: number;
  /** Dock structure id (0 none). */
  dock: number;
  /** Next tick to retry a failed search. */
  retry: number;
  /** Tiles that proved unreachable: tile → until tick. */
  bad: Record<number, number>;
}

/** Mining per tick (milli-gold): 30 gold/s. */
const MINE_PER_TICK = Math.round((ECON.harvesterRatePerSec * MILLI) / 20);
/** Unloading per tick (milli-gold): a full 600 load empties in 3 s. */
const UNLOAD_PER_TICK = 10_000;
/** Harvesters stand within this of a gold tile's center to mine it. */
const MINE_RANGE = (SUB_PER_TILE * 3) / 4;
/** …and within this of a dock's footprint to unload. */
const DOCK_RANGE = SUB_PER_TILE + HALF_TILE;
/** Auto-resume after this long idle (D-ECON-6). */
const IDLE_RESUME_TICKS = 100;
const RETRY_TICKS = 40;
const BAD_TILE_TICKS = 600;

export function isHarvesterUnit(u: Unit): boolean {
  return !!unitDef(u.def).flags?.includes('harvester');
}

/** Every gold ore tile on the map (cached until the map changes; amounts are not checked). */
export function goldTiles(world: World): number[] {
  const c = world.cache;
  if (!c.goldTiles || c.goldTilesVersion !== world.map.version) {
    const out: number[] = [];
    const n = world.map.width * world.map.height;
    for (let i = 0; i < n; i++) if (world.map.ore[i] === Ore.Gold) out.push(i);
    c.goldTiles = out;
    c.goldTilesVersion = world.map.version;
  }
  return c.goldTiles as number[];
}

const tileX = (world: World, t: number) => (t % world.map.width) * SUB_PER_TILE + HALF_TILE;
const tileY = (world: World, t: number) => ((t / world.map.width) | 0) * SUB_PER_TILE + HALF_TILE;

function minable(world: World, t: number): boolean {
  return t >= 0 && world.map.ore[t] === Ore.Gold && world.map.oreAmount[t] > 0 && world.occ[t] === 0;
}

/** Nearest minable gold tile the team has explored (prefer tiles no other own Harvester is working). */
function findGold(world: World, u: Unit, hv: Hv, nearX: number, nearY: number): number {
  const team = world.players[u.owner]?.team ?? -1;
  const move = moveClassOf(u);
  const taken = new Set<number>();
  for (const o of world.units.values()) {
    if (o.id !== u.id && o.owner === u.owner && o.fx.hv && (o.fx.hv as Hv).tile >= 0) taken.add((o.fx.hv as Hv).tile);
  }
  let best = -1;
  let bestD = Infinity;
  let bestTaken = -1;
  let bestTakenD = Infinity;
  for (const t of goldTiles(world)) {
    if (!minable(world, t) || !tileExplored(world, team, t)) continue;
    if ((hv.bad[t] ?? 0) > world.tick) continue;
    const dx = tileX(world, t) - nearX;
    const dy = tileY(world, t) - nearY;
    const d = dx * dx + dy * dy;
    if (taken.has(t)) {
      if (d < bestTakenD) {
        bestTakenD = d;
        bestTaken = t;
      }
    } else if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  const pick = best >= 0 ? best : bestTaken;
  if (pick >= 0 && !reachable(world, move, u.x, u.y, tileX(world, pick), tileY(world, pick))) {
    hv.bad[pick] = world.tick + BAD_TILE_TICKS;
    return -1;
  }
  return pick;
}

/** Can the unit reach a tile next to the structure (any side's midpoint)? */
function dockReachable(world: World, u: Unit, move: MoveClass, s: Structure): boolean {
  const ex = (s.w * SUB_PER_TILE) / 2 + HALF_TILE;
  const ey = (s.h * SUB_PER_TILE) / 2 + HALF_TILE;
  return (
    reachable(world, move, u.x, u.y, s.x, s.y + ey) ||
    reachable(world, move, u.x, u.y, s.x, s.y - ey) ||
    reachable(world, move, u.x, u.y, s.x + ex, s.y) ||
    reachable(world, move, u.x, u.y, s.x - ex, s.y)
  );
}

/** Nearest own dock: active Refinery (×1.15), else the Core (×1.00). */
function findDock(world: World, u: Unit): Structure | null {
  const move = moveClassOf(u);
  let best: Structure | null = null;
  let bestD = Infinity;
  for (const s of world.structures.values()) {
    if (s.owner !== u.owner || s.state !== 'active' || structureRole(s.def) !== 'refinery') continue;
    const dx = s.x - u.x;
    const dy = s.y - u.y;
    const d = dx * dx + dy * dy;
    if (d < bestD && dockReachable(world, u, move, s)) {
      bestD = d;
      best = s;
    }
  }
  if (best) return best;
  const core = world.structures.get(world.players[u.owner]?.coreId ?? 0);
  return core && core.owner === u.owner ? core : null;
}

function distToFootprint(s: Structure, x: number, y: number): number {
  const minX = s.tx * SUB_PER_TILE;
  const minY = s.ty * SUB_PER_TILE;
  const maxX = (s.tx + s.w) * SUB_PER_TILE;
  const maxY = (s.ty + s.h) * SUB_PER_TILE;
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0;
  return Math.max(dx, dy);
}

function capacityOf(u: Unit): number {
  return (unitDef(u.def).harvest?.capacity ?? ECON.harvesterCapacity) * MILLI;
}

function hvOf(u: Unit): Hv {
  let hv = u.fx.hv as Hv | undefined;
  if (!hv) {
    hv = { s: 'seek', tile: -1, dock: 0, retry: 0, bad: {} };
    u.fx.hv = hv;
  }
  return hv;
}

/** The open tile next to the dock's footprint closest to the unit (−1 if it is walled in). */
function dockTile(world: World, u: Unit, dock: Structure): number {
  const W = world.map.width;
  const H = world.map.height;
  const move = moveClassOf(u);
  let best = -1;
  let bestD = Infinity;
  const consider = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const t = y * W + x;
    if (!passable(world, t, move, u.owner)) return;
    const dx = tileX(world, t) - u.x;
    const dy = tileY(world, t) - u.y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  };
  for (let x = dock.tx - 1; x <= dock.tx + dock.w; x++) {
    consider(x, dock.ty - 1);
    consider(x, dock.ty + dock.h);
  }
  for (let y = dock.ty; y < dock.ty + dock.h; y++) {
    consider(dock.tx - 1, y);
    consider(dock.tx + dock.w, y);
  }
  return best;
}

function goReturn(world: World, u: Unit, hv: Hv): void {
  const dock = findDock(world, u);
  hv.s = 'return';
  if (!dock) {
    hv.dock = 0;
    hv.retry = world.tick + RETRY_TICKS;
    return;
  }
  hv.dock = dock.id;
  const t = dockTile(world, u, dock);
  if (t >= 0) issueMove(world, u, tileX(world, t), tileY(world, t), { arriveRange: HALF_TILE });
  else issueMove(world, u, dock.x, dock.y);
}

function step(world: World, u: Unit, hv: Hv, order: { k: 'harvest'; tile: number }): void {
  const cap = capacityOf(u);
  // Retreat when damaged (optional toggle): head home with whatever is aboard.
  if (u.fx.hvRetreat && (hv.s === 'to_ore' || hv.s === 'mine') && world.tick - u.lastDamagedTick < 20) {
    goReturn(world, u, hv);
    return;
  }
  switch (hv.s) {
    case 'seek': {
      if (u.gold >= cap) return goReturn(world, u, hv);
      if (world.tick < hv.retry) return;
      // Ordered tile first; otherwise near the last tile worked (stay on the vein), else near the unit.
      const near = order.tile >= 0 ? order.tile : hv.tile;
      const t =
        order.tile >= 0 && minable(world, order.tile) && (hv.bad[order.tile] ?? 0) <= world.tick
          ? order.tile
          : findGold(world, u, hv, near >= 0 ? tileX(world, near) : u.x, near >= 0 ? tileY(world, near) : u.y);
      if (t < 0) {
        // Nothing to mine: drop off what we have, otherwise wait.
        if (u.gold > 0) return goReturn(world, u, hv);
        hv.retry = world.tick + RETRY_TICKS;
        return;
      }
      if (order.tile >= 0 && t !== order.tile && !minable(world, order.tile)) order.tile = -1;
      hv.tile = t;
      hv.s = 'to_ore';
      issueMove(world, u, tileX(world, t), tileY(world, t), { arriveRange: MINE_RANGE >> 1 });
      return;
    }
    case 'to_ore': {
      if (!minable(world, hv.tile)) {
        hv.s = 'seek';
        return;
      }
      const tx = tileX(world, hv.tile);
      const ty = tileY(world, hv.tile);
      if (arrived(u, tx, ty, MINE_RANGE)) {
        stopMoving(world, u);
        hv.s = 'mine';
        return;
      }
      if (!isMoving(u)) {
        if (goalWasUnreachable(u) || !arrived(u, tx, ty, MINE_RANGE)) {
          hv.bad[hv.tile] = world.tick + BAD_TILE_TICKS;
          hv.s = 'seek';
        }
      }
      return;
    }
    case 'mine': {
      if (!minable(world, hv.tile)) {
        hv.s = u.gold >= cap ? 'return' : 'seek';
        if (hv.s === 'return') goReturn(world, u, hv);
        return;
      }
      if (!arrived(u, tileX(world, hv.tile), tileY(world, hv.tile), MINE_RANGE + HALF_TILE)) {
        hv.s = 'to_ore';
        issueMove(world, u, tileX(world, hv.tile), tileY(world, hv.tile), { arriveRange: MINE_RANGE >> 1 });
        return;
      }
      const k = Math.min((MINE_PER_TICK * workPct(u)) / 100, world.map.oreAmount[hv.tile], cap - u.gold);
      world.map.oreAmount[hv.tile] -= k;
      u.gold += k;
      if (u.gold >= cap) goReturn(world, u, hv);
      return;
    }
    case 'return': {
      const dock = world.structures.get(hv.dock);
      if (!dock || dock.owner !== u.owner || dock.state !== 'active') {
        if (world.tick >= hv.retry) goReturn(world, u, hv);
        return;
      }
      if (distToFootprint(dock, u.x, u.y) <= DOCK_RANGE) {
        stopMoving(world, u);
        hv.s = 'unload';
        return;
      }
      if (!isMoving(u)) {
        // Stuck short of the dock: try again (another dock may be closer now).
        if (world.tick >= hv.retry) {
          hv.retry = world.tick + RETRY_TICKS;
          goReturn(world, u, hv);
        }
      }
      return;
    }
    case 'unload': {
      const dock = world.structures.get(hv.dock);
      if (!dock || dock.owner !== u.owner || dock.state !== 'active' || distToFootprint(dock, u.x, u.y) > DOCK_RANGE) {
        goReturn(world, u, hv);
        return;
      }
      const k = Math.min(UNLOAD_PER_TICK, u.gold);
      if (k > 0) {
        u.gold -= k;
        const value = structureRole(dock.def) === 'refinery' ? ECON.refineryGoldValue : ECON.coreGoldValue;
        addCash(world, world.players[u.owner], Math.floor(k * value), 'gold');
      }
      if (u.gold <= 0) {
        u.gold = 0;
        hv.s = 'seek';
      }
      return;
    }
  }
}

/** Run every Harvester (id order). Called from economy(). */
export function harvesters(world: World): void {
  for (const u of world.units.values()) {
    if (u.inside || u.hp <= 0 || u.owner < 0 || !isHarvesterUnit(u)) continue;
    const order = u.order;
    if (!order) {
      // Auto-resume (D-ECON-6) unless parked on Hold.
      if (u.stance === 'hold' || isMoving(u)) {
        u.fx.hvIdle = 0;
        continue;
      }
      u.fx.hvIdle = (u.fx.hvIdle ?? 0) + 1;
      if (u.fx.hvIdle >= IDLE_RESUME_TICKS) {
        u.order = { k: 'harvest', tile: -1 };
        u.fx.hvIdle = 0;
      }
      continue;
    }
    u.fx.hvIdle = 0;
    if (order.k !== 'harvest') {
      // Player took control: forget the loop (cargo is kept).
      if (u.fx.hv) (u.fx.hv as Hv).s = 'seek';
      continue;
    }
    step(world, u, hvOf(u), order);
  }
}

/** Visible state for the HUD / client (cargo fraction ppm and phase). */
export function harvesterStatus(u: Unit): { cargoPpm: number; phase: HvState | 'idle' } {
  const hv = u.fx.hv as Hv | undefined;
  const cap = capacityOf(u);
  return { cargoPpm: Math.min(1_000_000, Math.floor((u.gold * 1_000_000) / cap)), phase: u.order?.k === 'harvest' && hv ? hv.s : 'idle' };
}

// ------------------------------------------------------------------------------------------ command
defineCommand('harvest', (world, pid, cmd) => {
  const tile = cmd.tile >= 0 && cmd.tile < world.map.width * world.map.height ? cmd.tile : -1;
  for (const id of cmd.units) {
    const u = world.units.get(id);
    if (!u || u.owner !== pid || !isHarvesterUnit(u)) continue;
    u.order = { k: 'harvest', tile };
    u.queue = [];
    const hv = hvOf(u);
    hv.s = 'seek';
    hv.retry = 0;
    if (tile >= 0) delete hv.bad[tile];
  }
});
