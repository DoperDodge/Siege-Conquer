// Grid & power model (§8.5, §8.7). Grids are connected components (union-find) of a player's ACTIVE,
// conductive structures: two structures connect when they share an edge or a Power Node links them.
// The Grid containing the Core is the Main Grid. Walls and landmines don't conduct; plans and structures
// under construction don't conduct either. Components are recomputed lazily when world.cache.gridsDirty.
//
// gridId = smallest member structure id (deterministic). Per-grid power numbers live in world.cache (derived
// every tick from world state); per-structure satisfaction and battery charge live on the structures.

import { structureDef } from '../data/registry';
import type { StructureDef } from '../data/types';
import { SUB_PER_TILE } from '../math/fixed';
import { conducts, missesGrid, spareLinks } from './placerules';
import { modifyStat } from './traits';
import type { Structure, World } from './types';
import { vox, emit } from './world';

export interface GridInfo {
  id: number;
  owner: number;
  /** Members in id order. */
  members: Structure[];
  /** Contains the owner's Core. */
  main: boolean;
  /** Power this tick (milli-PU/s): generation, demand, battery discharge. */
  gen: number;
  demand: number;
  discharge: number;
  /** Battery charge / capacity (milli-PU). */
  stored: number;
  cap: number;
  /** Satisfaction (ppm). */
  satisfaction: number;
  /** Storage members (Depots) and water tanks, for isolated-grid local storage. */
  depots: Structure[];
  tanks: Structure[];
}

interface GridCache {
  grids: Map<number, GridInfo>;
  /** Owner → Main Grid id (0 = none). */
  main: Map<number, number>;
  /** Owner → `spareLinks` of everything they have on a Grid, worked out when asked for. */
  spare: Map<number, Map<number, number[]>>;
}

function cache(world: World): GridCache {
  let c = world.cache.grid as GridCache | undefined;
  if (!c) {
    c = { grids: new Map(), main: new Map(), spare: new Map() };
    world.cache.grid = c;
    world.cache.gridsDirty = true;
  }
  return c;
}

/** Recompute components if anything changed (structures, links, ownership, on/off). */
export function ensureGrids(world: World): GridCache {
  const c = cache(world);
  if (world.cache.gridsDirty) recomputeGrids(world, c);
  return c;
}

function find(parent: Int32Array, i: number): number {
  while (parent[i] !== i) {
    parent[i] = parent[parent[i]];
    i = parent[i];
  }
  return i;
}

function recomputeGrids(world: World, c: GridCache): void {
  world.cache.gridsDirty = false;
  // Snapshot "was on the Main Grid" for Outpost isolated / Grid restored announcements.
  const wasMain = new Map<number, boolean>();
  for (const g of c.grids.values()) for (const s of g.members) wasMain.set(s.id, g.main);

  const list: Structure[] = [];
  const index = new Map<number, number>();
  for (const s of world.structures.values()) {
    if (s.owner < 0 || s.state !== 'active' || !conducts(structureDef(s.def))) {
      s.gridId = 0;
      continue;
    }
    index.set(s.id, list.length);
    list.push(s);
  }
  const n = list.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const union = (a: number, b: number) => {
    const ra = find(parent, a);
    const rb = find(parent, b);
    if (ra === rb) return;
    // Keep the smaller index as root (index order = id order).
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };
  const W = world.map.width;
  const H = world.map.height;
  const occ = world.occ;
  for (let i = 0; i < n; i++) {
    const s = list[i];
    // Edge neighbours: scan the tiles just outside each side.
    const touch = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      const id = occ[y * W + x];
      if (!id || id === s.id) return;
      const j = index.get(id);
      if (j !== undefined && list[j].owner === s.owner) union(i, j);
    };
    for (let x = s.tx; x < s.tx + s.w; x++) {
      touch(x, s.ty - 1);
      touch(x, s.ty + s.h);
    }
    for (let y = s.ty; y < s.ty + s.h; y++) {
      touch(s.tx - 1, y);
      touch(s.tx + s.w, y);
    }
    for (const l of s.links) {
      const j = index.get(l);
      if (j !== undefined && list[j].owner === s.owner) union(i, j);
    }
  }
  c.grids = new Map();
  c.main = new Map();
  c.spare = new Map();
  const rootGrid = new Map<number, GridInfo>();
  for (let i = 0; i < n; i++) {
    const s = list[i];
    const r = find(parent, i);
    let g = rootGrid.get(r);
    if (!g) {
      g = { id: list[r].id, owner: s.owner, members: [], main: false, gen: 0, demand: 0, discharge: 0, stored: 0, cap: 0, satisfaction: 1_000_000, depots: [], tanks: [] };
      rootGrid.set(r, g);
      c.grids.set(g.id, g);
    }
    s.gridId = g.id;
    g.members.push(s);
    const d = structureDef(s.def);
    if (d.storage && s.def !== 'core') g.depots.push(s);
    if (d.waterStorage) g.tanks.push(s);
    if (s.id === world.players[s.owner].coreId) {
      g.main = true;
      c.main.set(s.owner, g.id);
    }
  }
  // Announcements: a working structure that is worse off without the Main Grid left / rejoined it.
  const isolated = new Map<number, Structure>();
  const restored = new Set<number>();
  for (const g of c.grids.values()) {
    for (const s of g.members) {
      const was = wasMain.get(s.id);
      if (was === undefined || was === g.main || !missesGrid(structureDef(s.def))) continue;
      if (g.main) restored.add(s.owner);
      else if (!isolated.has(s.owner)) isolated.set(s.owner, s);
    }
  }
  for (const [pid, s] of isolated) {
    // A Core in flight (§13.8) takes the Main Grid with it: no alarm until it lands.
    if (!world.players[pid].alive || !world.players[pid].coreId || world.players[pid].relaunch) continue;
    vox(world, pid, 'Outpost isolated.', 5);
    emit(world, { t: 'alert', to: pid, kind: 'isolated', x: s.x, y: s.y });
  }
  for (const pid of restored) if (!isolated.has(pid) && world.players[pid].alive && !world.players[pid].relaunch) vox(world, pid, 'Grid restored.', 5);
}

/** All grids (after ensureGrids). */
export function allGrids(world: World): Map<number, GridInfo> {
  return ensureGrids(world).grids;
}

export function gridOf(world: World, s: Structure): GridInfo | undefined {
  if (!s.gridId) return undefined;
  return ensureGrids(world).grids.get(s.gridId);
}

/** The player's Main Grid, if the Core stands. */
export function mainGrid(world: World, pid: number): GridInfo | undefined {
  const c = ensureGrids(world);
  const id = c.main.get(pid);
  return id ? c.grids.get(id) : undefined;
}

// ------------------------------------------------------------------------------------------ node links (§8.5)
/** Max links of a node structure (0 = not a node). */
export function linkLimit(world: World, s: Structure): number {
  const d = structureDef(s.def);
  if (!d.node) return 0;
  return Math.round(modifyStat(world, s.owner >= 0 ? world.players[s.owner] : undefined, 'structure', d, 'nodeLinks', d.node.links));
}

export function nodeRange(world: World, s: Structure): number {
  const d = structureDef(s.def);
  if (!d.node) return 0;
  return modifyStat(world, s.owner >= 0 ? world.players[s.owner] : undefined, 'structure', d, 'nodeRange', d.node.range);
}

const NO_LINKS: readonly number[] = [];

/** The far ends of this structure's links that could go without cutting anything off. */
export function spareLinksOf(world: World, s: Structure): readonly number[] {
  if (s.owner < 0 || !s.links.length) return NO_LINKS;
  const c = ensureGrids(world);
  let of = c.spare.get(s.owner);
  if (!of) {
    const list: Structure[] = [];
    for (const o of world.structures.values()) if (o.owner === s.owner && o.gridId) list.push(o);
    of = spareLinks(list);
    c.spare.set(s.owner, of);
  }
  return of.get(s.id) ?? NO_LINKS;
}

/** Can this node take one more (§8.5)? It has a free slot, or a link it can do without. */
export function nodeTakes(world: World, n: Structure): boolean {
  return n.links.length < linkLimit(world, n) || spareLinksOf(world, n).length > 0;
}

/** Does this structure draw power (consumers, turrets, powered extractors and crafters)? */
export function drawsPower(d: StructureDef): boolean {
  return !!d.powerUse;
}

/** Satisfaction of the structure's Grid in ppm (0..1_000_000). Unpowered consumers → 0; no demand → 1e6. */
export function satisfactionOf(world: World, s: Structure): number {
  const d = structureDef(s.def);
  if (!drawsPower(d)) return 1_000_000;
  if (!s.on || s.state !== 'active') return 0;
  ensureGrids(world);
  return s.gridId ? s.satisfaction : 0;
}

/** Main Grid satisfaction (ppm) for a player (1e6 when there is no Main Grid demand). */
export function mainSatisfaction(world: World, pid: number): number {
  const g = mainGrid(world, pid);
  return g ? g.satisfaction : 1_000_000;
}

/** Is the structure connected to its owner's Main Grid (the Grid containing the Core)? */
export function onMainGrid(world: World, s: Structure): boolean {
  if (s.owner < 0) return false;
  const c = ensureGrids(world);
  const id = c.main.get(s.owner);
  return !!id && s.gridId === id;
}

/** Main Grid power numbers for the HUD (milli-PU/s and milli-PU). */
export function mainGridPower(world: World, pid: number): { gen: number; demand: number; stored: number; cap: number; satisfaction: number } {
  const g = mainGrid(world, pid);
  if (!g) return { gen: 0, demand: 0, stored: 0, cap: 0, satisfaction: 1_000_000 };
  return { gen: g.gen, demand: g.demand, stored: g.stored, cap: g.cap, satisfaction: g.satisfaction };
}

/** Is a structure "powered" (on a Grid that has power) — Guardian tether anchors (§10.3)? */
export function isPowered(world: World, s: Structure): boolean {
  if (s.state !== 'active' || !s.gridId) return false;
  const g = ensureGrids(world).grids.get(s.gridId);
  return !!g && g.satisfaction > 0 && (g.gen > 0 || g.stored > 0);
}

/** Is a point within tether range of a powered structure of the player (Guardians, §10.3)? */
export function inPowerTether(world: World, pid: number, x: number, y: number, rangeTiles: number): boolean {
  const r = rangeTiles * SUB_PER_TILE;
  const r2 = r * r;
  for (const g of ensureGrids(world).grids.values()) {
    if (g.owner !== pid || g.satisfaction <= 0 || (g.gen <= 0 && g.stored <= 0)) continue;
    for (const s of g.members) {
      const minX = s.tx * SUB_PER_TILE;
      const minY = s.ty * SUB_PER_TILE;
      const maxX = (s.tx + s.w) * SUB_PER_TILE;
      const maxY = (s.ty + s.h) * SUB_PER_TILE;
      const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
      const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0;
      if (dx * dx + dy * dy <= r2) return true;
    }
  }
  return false;
}
