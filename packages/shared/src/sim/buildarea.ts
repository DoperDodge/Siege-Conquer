// Build Area & placement (§9.1). The Core projects a build radius (S 18 · M 24 · L 30 · XL 36, Worldscar
// 40; ×1.1 at T2, ×1.2 at T3). Core Towers project 0.8× of it, but only while LINKED: their center lies
// inside the Core's circle or inside another linked tower's circle. Ground covered only by unlinked
// towers is SEVERED: existing structures keep working, but nothing new can be planned there and plans
// already there pause. Faction twists (mist, creep, tunnels...) add area through registerBuildAreaSource.
//
// Areas are rebuilt only when player.buildAreaDirty (world.ts marks it on every structure change).
// Per-tile terrain rules live in placerules.ts and are shared with the client preview (net/placement.ts).

import { CORE_RADIUS_TIER_MULT, NO_BUILD_NEAR_ENEMY_CORE } from '../data/constants';
import { hasStructureDef, structureDef, structuresFor } from '../data/registry';
import type { StructureDef } from '../data/types';
import { HALF_TILE, SUB_PER_TILE, isqrt } from '../math/fixed';
import { nodeRangeOf, nodeTakes, onMainGrid } from './grid';
import {
  TILE_BLOCKED,
  TILE_SPECIAL,
  adjacentRubberTrees,
  footprintOf,
  isFieldWork,
  needsGrid,
  needsRubberTree,
  normalizeRot,
  specialRequirement,
  tileRule,
  wiredTo,
} from './placerules';
import { coreRadius } from './systems/matchflow';
import { missingRequirement } from './tech';
import { modifyStat } from './traits';
import type { Structure, World } from './types';
import { tileExplored } from './visibility';
import { areEnemies, teamPlanTiles, vox } from './world';

export interface PlacementResult {
  ok: boolean;
  reason?: string;
  /** Per-footprint-tile status for the placement preview: 0 = ok (white), 1 = blocked (red), 2 = valid but not on a Grid (yellow). */
  tiles?: number[];
  /** Normalized rotation actually used. */
  rot?: number;
}

export const PLACE_OK = 0;
export const PLACE_BLOCKED = 1;
export const PLACE_NO_GRID = 2;

// ------------------------------------------------------------------------------------------ radii
const TIER_PCT = CORE_RADIUS_TIER_MULT.map((m) => Math.round(m * 100));

/** Core build radius in sub-units (§9.1), including the tier multiplier and faction stat hooks. */
export function coreRadiusSub(world: World, pid: number): number {
  const p = world.players[pid];
  const base = coreRadius(world) * SUB_PER_TILE;
  const pctTier = TIER_PCT[p.coreTier] ?? 100;
  const pct = modifyStat(world, p, 'structure', structureDef('core'), 'buildRadiusPct', 100);
  return Math.floor((base * pctTier * pct) / 10000);
}

/** Build radius (tiles, may be fractional — display only) of the player's Core right now. */
export function coreBuildRadius(world: World, pid: number): number {
  return coreRadiusSub(world, pid) / SUB_PER_TILE;
}

/** Build radius (sub-units) projected by a Core Tower-like structure (def.buildArea), 0 if none. */
export function towerRadiusSub(world: World, s: Structure): number {
  const d = structureDef(s.def);
  if (!d.buildArea || s.owner < 0) return 0;
  const p = world.players[s.owner];
  const mult = Math.round(d.buildArea.radiusMult * 100);
  const pct = modifyStat(world, p, 'structure', d, 'buildRadiusPct', 100);
  return Math.floor((coreRadiusSub(world, s.owner) * mult * pct) / 10000);
}

// ------------------------------------------------------------------------------------------ area sources
/** Extra Build Area providers (Disciple mist, Brood creep, Deepcore tunnels...): paint 1s into `area`. */
export type BuildAreaSource = (world: World, pid: number, area: Uint8Array) => void;
const extraSources: BuildAreaSource[] = [];

export function registerBuildAreaSource(fn: BuildAreaSource): void {
  extraSources.push(fn);
}

/** Paint a disc (tile centers within r sub-units of (cx, cy)) with `value` into a W×H byte grid. */
export function paintDisc(grid: Uint8Array, W: number, H: number, cx: number, cy: number, r: number, value: number): void {
  if (r <= 0) return;
  const r2 = r * r;
  const ty0 = Math.max(0, Math.ceil((cy - r - HALF_TILE) / SUB_PER_TILE));
  const ty1 = Math.min(H - 1, Math.floor((cy + r - HALF_TILE) / SUB_PER_TILE));
  for (let ty = ty0; ty <= ty1; ty++) {
    const dy = ty * SUB_PER_TILE + HALF_TILE - cy;
    const rem = r2 - dy * dy;
    if (rem < 0) continue;
    const hw = isqrt(rem);
    const tx0 = Math.max(0, Math.ceil((cx - hw - HALF_TILE) / SUB_PER_TILE));
    const tx1 = Math.min(W - 1, Math.floor((cx + hw - HALF_TILE) / SUB_PER_TILE));
    if (tx1 < tx0) continue;
    grid.fill(value, ty * W + tx0, ty * W + tx1 + 1);
  }
}

/** Is a structure def a Build Area projector (Core Tower or faction equivalent)? */
export function isAreaProjector(defId: string): boolean {
  return !!structureDef(defId).buildArea;
}

/**
 * Recompute a player's Build Area and Severed ground (§9.1 Linking & Severing). Linked set = flood fill
 * from the Core over ACTIVE towers whose centers fall inside an already-linked circle.
 */
export function updateBuildArea(world: World, pid: number): void {
  const p = world.players[pid];
  const { width: W, height: H } = world.map;
  const n = W * H;
  if (!p.buildable || p.buildable.length !== n) p.buildable = new Uint8Array(n);
  else p.buildable.fill(0);
  if (!p.severed || p.severed.length !== n) p.severed = new Uint8Array(n);
  else p.severed.fill(0);
  p.buildAreaDirty = false;
  const area = p.buildable;
  const severed = p.severed;

  const towers: Structure[] = [];
  for (const s of world.structures.values()) {
    if (s.owner !== pid || !isAreaProjector(s.def)) continue;
    if (s.state === 'active') towers.push(s);
    else s.linked = true; // planned / under construction / packed: neither linked nor severing anything
  }
  const core = p.coreId ? world.structures.get(p.coreId) : undefined;
  const circles: { x: number; y: number; r: number }[] = [];
  if (core && core.owner === pid && p.alive) {
    const r = coreRadiusSub(world, pid);
    circles.push({ x: core.x, y: core.y, r });
    paintDisc(area, W, H, core.x, core.y, r, 1);
  }
  // Flood fill: a tower links when its center is inside any linked circle. O(T²) with T small.
  const linked = new Uint8Array(towers.length);
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < towers.length; i++) {
      if (linked[i]) continue;
      const t = towers[i];
      for (const c of circles) {
        const dx = t.x - c.x;
        const dy = t.y - c.y;
        if (dx * dx + dy * dy <= c.r * c.r) {
          linked[i] = 1;
          changed = true;
          const r = towerRadiusSub(world, t);
          circles.push({ x: t.x, y: t.y, r });
          paintDisc(area, W, H, t.x, t.y, r, 1);
          break;
        }
      }
    }
  }
  let lostLink = false;
  for (let i = 0; i < towers.length; i++) {
    const t = towers[i];
    const now = linked[i] === 1;
    if (t.linked && !now) lostLink = true;
    t.linked = now;
    if (!now) paintDisc(severed, W, H, t.x, t.y, towerRadiusSub(world, t), 1);
  }
  for (const fn of extraSources) fn(world, pid, area);
  for (let i = 0; i < n; i++) if (area[i]) severed[i] = 0;
  if (lostLink && p.alive) vox(world, pid, 'Territory severed.', 5);
  world.cache.buildAreaVersion = (world.cache.buildAreaVersion ?? 0) + 1;
}

/** Rebuild every dirty Build Area (called by the construction system each tick). */
export function updateBuildAreas(world: World): void {
  for (const p of world.players) if (p.buildAreaDirty) updateBuildArea(world, p.id);
}

/** The player's Build Area mask (1 byte per tile), rebuilt first if stale. */
export function buildAreaMask(world: World, pid: number): Uint8Array {
  return ensureArea(world, pid);
}

function ensureArea(world: World, pid: number): Uint8Array {
  const p = world.players[pid];
  if (p.buildAreaDirty || !p.buildable) updateBuildArea(world, pid);
  return p.buildable!;
}

/** Is a tile inside the player's linked Build Area (and not Severed)? */
export function inBuildArea(world: World, pid: number, tx: number, ty: number): boolean {
  if (pid < 0 || !world.players[pid] || tx < 0 || ty < 0 || tx >= world.map.width || ty >= world.map.height) return false;
  return ensureArea(world, pid)[ty * world.map.width + tx] === 1;
}

/** Is a tile Severed ground for the player? */
export function isSevered(world: World, pid: number, tile: number): boolean {
  ensureArea(world, pid);
  return world.players[pid].severed?.[tile] === 1;
}

/** Number of buildable tiles (territory size, for stats and the conquest timelapse). */
export function territorySize(world: World, pid: number): number {
  const a = ensureArea(world, pid);
  let c = 0;
  for (let i = 0; i < a.length; i++) c += a[i];
  return c;
}

/** Is a structure's footprint fully inside its owner's Build Area right now? (Plans pause otherwise.) */
export function footprintInArea(world: World, s: Structure): boolean {
  if (s.owner < 0) return true;
  if (isFieldWork(structureDef(s.def))) return true;
  const area = ensureArea(world, s.owner);
  const { width: W, height: H } = world.map;
  for (let y = s.ty; y < s.ty + s.h; y++) {
    for (let x = s.tx; x < s.tx + s.w; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H || !area[y * W + x]) return false;
    }
  }
  return true;
}

// ------------------------------------------------------------------------------------------ placement
/** Count a player's structures of a def (plans included) for unique / maxCount limits. */
export function countOwned(world: World, pid: number, defId: string): number {
  let n = 0;
  for (const s of world.structures.values()) if (s.owner === pid && s.def === defId) n++;
  return n;
}

/** Would the footprint join the player's Main Grid (§8.5)? Mirrors net/placement.ts connectedToGrid. */
export function touchesGrid(world: World, pid: number, d: StructureDef, tx: number, ty: number, w: number, h: number, ignore?: ReadonlySet<number>): boolean {
  const at = { tx, ty, w, h };
  const takes = (s: Structure) => nodeTakes(world, s);
  const reach = (nd: StructureDef) => nodeRangeOf(world, pid, nd);
  for (const s of world.structures.values()) {
    if (s.owner !== pid || ignore?.has(s.id)) continue;
    if (s.state === 'active' ? !onMainGrid(world, s) : s.state !== 'plan' && s.state !== 'building') continue;
    if (wiredTo(d, at, structureDef(s.def), s, reach, takes)) return true;
  }
  return false;
}

function inGracePhase(world: World): boolean {
  return world.phase === 'grace' || world.phase === 'landing' || world.phase === 'drop';
}

/**
 * Validate placing a structure plan for `pid` (§9.1 rules; costs are paid during construction, §7.4).
 * Returns per-tile preview statuses (0 white, 1 red, 2 yellow) and the first blocking reason.
 * `ignore` lists structure ids to treat as absent (plan_shift moves a group of plans together). `fieldWork`: put up in the
 * field by an ability (sim/fieldworks.ts), so it needn't be in the Build Area.
 */
export function validatePlacement(world: World, pid: number, defId: string, tx: number, ty: number, rot: number, ignore?: ReadonlySet<number>, fieldWork = false): PlacementResult {
  const p = world.players[pid];
  if (!p) return { ok: false, reason: 'No player' };
  if (!hasStructureDef(defId)) return { ok: false, reason: 'Unknown structure' };
  const d = structureDef(defId);
  rot = normalizeRot(d, rot);
  const [w, h] = footprintOf(d, rot);
  const n = w * h;
  const tiles = new Array<number>(n).fill(PLACE_OK);
  let reason: string | undefined;
  const block = (k: number, why: string) => {
    tiles[k] = PLACE_BLOCKED;
    reason ??= why;
  };
  const blockAll = (why: string) => {
    for (let k = 0; k < n; k++) block(k, why);
  };

  if (!p.alive && !p.exile) blockAll('Eliminated');
  if (d.hidden || !structuresFor(p.faction).includes(defId)) blockAll('Not available');
  const req = missingRequirement(world, p, d, 'structure');
  if (req) blockAll(req);
  if (d.unique && countOwned(world, pid, defId) >= 1) blockAll('Only one allowed');
  if (d.maxCount !== undefined && countOwned(world, pid, defId) >= d.maxCount) blockAll(`Limit ${d.maxCount}`);

  const { width: W, height: H } = world.map;
  const area = ensureArea(world, pid);
  const severed = p.severed;
  const field = fieldWork || isFieldWork(d);
  const plans = teamPlanTiles(world, p.team);
  let special = false;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      const gx = tx + x;
      const gy = ty + y;
      if (gx < 0 || gy < 0 || gx >= W || gy >= H) {
        block(k, 'Out of bounds');
        continue;
      }
      const i = gy * W + gx;
      // Nothing can be placed on ground you've never seen (shroud), field works included.
      if (!tileExplored(world, p.team, i)) {
        block(k, 'Unexplored');
        continue;
      }
      const rule = tileRule(d, w, h, world.map.terrain[i], world.map.ore[i], world.map.oreAmount[i] !== 0);
      if (rule === TILE_BLOCKED) block(k, d.placeOn === 'water' ? 'Must be placed on water' : 'Blocked terrain');
      else if (rule === TILE_SPECIAL) special = true;
      // Footprints can't overlap: real structures of anyone, and your team's plans.
      const occ = world.occ[i];
      if (occ && !ignore?.has(occ)) block(k, 'Blocked by a structure');
      const plan = plans.get(i);
      if (plan !== undefined && !ignore?.has(plan)) block(k, 'Overlaps a plan');
      if (!field && !area[i]) block(k, severed && severed[i] ? 'Territory severed' : 'Outside your Build Area');
    }
  }
  const needSpecial = specialRequirement(d);
  if (needSpecial && !special) blockAll(needSpecial);
  if (needsRubberTree(d) && adjacentRubberTrees(world.map.terrain, W, H, tx, ty, w, h) === 0) blockAll('Must touch a rubber tree');

  // Enemy Cores: nothing within 12 tiles; nothing inside an enemy Grace Veil during grace (§9.1, §5.1).
  const grace = inGracePhase(world);
  const veilR = coreRadius(world);
  const exR = (grace ? Math.max(NO_BUILD_NEAR_ENEMY_CORE, veilR) : NO_BUILD_NEAR_ENEMY_CORE) * SUB_PER_TILE;
  const exWhy = grace && veilR > NO_BUILD_NEAR_ENEMY_CORE ? 'Inside an enemy Grace Veil' : 'Too close to an enemy Core';
  for (const q of world.players) {
    if (!q.alive || !q.coreId || !areEnemies(world, pid, q.id)) continue;
    const c = world.structures.get(q.coreId);
    if (!c) continue;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (tx + x) * SUB_PER_TILE + HALF_TILE - c.x;
        const dy = (ty + y) * SUB_PER_TILE + HALF_TILE - c.y;
        if (dx * dx + dy * dy <= exR * exR) block(y * w + x, exWhy);
      }
    }
  }

  // Core Tower spacing: ≥ minSpacing tiles (center to center) from your other towers, plans included.
  if (d.buildArea?.minSpacing) {
    const sp = d.buildArea.minSpacing * SUB_PER_TILE;
    const cx = tx * SUB_PER_TILE + (w * SUB_PER_TILE) / 2;
    const cy = ty * SUB_PER_TILE + (h * SUB_PER_TILE) / 2;
    for (const s of world.structures.values()) {
      if (s.owner !== pid || ignore?.has(s.id) || !isAreaProjector(s.def)) continue;
      const dx = s.x - cx;
      const dy = s.y - cy;
      if (dx * dx + dy * dy < sp * sp) {
        blockAll('Too close to another Core Tower');
        break;
      }
    }
  }

  let ok = true;
  for (let k = 0; k < n; k++) if (tiles[k] === PLACE_BLOCKED) ok = false;
  if (ok && needsGrid(d) && !touchesGrid(world, pid, d, tx, ty, w, h, ignore)) tiles.fill(PLACE_NO_GRID);
  return ok ? { ok: true, tiles, rot } : { ok: false, reason, tiles, rot };
}
