// Client-side placement preview (§9.1 "Placement preview", §18.3 placement, §17.4 phone plans).
//
// Answers "what colour is each footprint tile?" from data the client already holds (MatchInfo +
// a *materialized* ViewSnapshot, i.e. GameClient.view whose fog / you.buildable / you.severed are the
// latest known copies). It never needs hidden information; the server's validatePlacement
// (sim/buildarea.ts) stays authoritative and may still reject a white ghost.
//
// Colours: 0 = OK (white) · 1 = blocked / outside the Build Area (red) · 2 = valid but not connected
// to a Grid (yellow, it will be unpowered/isolated, §8.5).

import { CORE_RADIUS_TIER_MULT, DEFENSES, NO_BUILD_NEAR_ENEMY_CORE } from '../data/constants';
import { hasStructureDef, structureDef, unitDef } from '../data/registry';
import type { StructureDef } from '../data/types';
import { SUB_PER_TILE } from '../math/fixed';
import { isEmitter } from '../sim/beams';
import type { PlanSpec } from '../sim/commands';
import { dataStat } from '../sim/traits';
import {
  TILE_BLOCKED,
  TILE_SPECIAL,
  adjacentRubberTrees,
  conducts,
  footprintOf,
  isFieldWork,
  needsGrid,
  needsRubberTree,
  spareLinks,
  specialRequirement,
  tileRule,
  wallTiles,
  wiredTo,
} from '../sim/placerules';
import { SF, UF, type MatchInfo, type StructureView, type UnitView, type ViewSnapshot } from './view';

export { footprintOf, isFieldWork, needsGrid };

export const PLACE_OK = 0;
export const PLACE_BLOCKED = 1;
export const PLACE_NO_GRID = 2;

export interface PlacementPreview {
  def: string;
  /** Top-left tile and rotated footprint. */
  tx: number;
  ty: number;
  w: number;
  h: number;
  rot: number;
  /** PLACE_* per footprint tile, row-major (w × h). */
  tiles: Uint8Array;
  /** No red tile: the client would send the plan. */
  ok: boolean;
  /** Connected to one of the viewer's Grids (false → yellow tiles). */
  grid: boolean;
  /** First blocking reason (tooltip), or null. */
  reason: string | null;
}

export interface PreviewOptions {
  /** Put up in the field by an ability (sim/fieldworks.ts): it needn't be in the Build Area. */
  field?: boolean;
  /** Phone plans not yet confirmed (§17.4): they block like real plans. */
  pending?: readonly PlanSpec[];
  /** Reuse this object (and its tiles buffer when large enough) to avoid per-frame allocations. */
  out?: PlacementPreview;
}

/**
 * Per-tile placement preview for `def` at top-left (tx, ty) with rotation `rot`.
 * `view` must be materialized (GameClient.view): fog/buildable/severed hold the latest known copies.
 */
export function previewPlacement(info: MatchInfo, view: ViewSnapshot, def: string, tx: number, ty: number, rot: number, opts: PreviewOptions = {}): PlacementPreview {
  const d = structureDef(def);
  const [w, h] = footprintOf(d, rot);
  const n = w * h;
  const out = opts.out ?? ({ tiles: new Uint8Array(n) } as PlacementPreview);
  if (out.tiles.length < n) out.tiles = new Uint8Array(n);
  else out.tiles.fill(0, 0, n);
  out.def = def;
  out.tx = tx;
  out.ty = ty;
  out.w = w;
  out.h = h;
  out.rot = rot;
  out.reason = null;
  const tiles = out.tiles;
  const block = (k: number, why: string) => {
    tiles[k] = PLACE_BLOCKED;
    if (out.reason === null) out.reason = why;
  };

  const W = info.mapW;
  const H = info.mapH;
  const me = info.you;
  const myTeam = info.team;
  const you = view.you;
  const field = opts.field || isFieldWork(d);

  // Fallback Build Area while the server hasn't sent a bitset: the Core's circle (§9.1).
  const core = you.coreId ? findStructure(view, you.coreId) : null;
  const fallbackR = info.coreRadius * (CORE_RADIUS_TIER_MULT[you.coreTier] ?? 1);

  // ---- per-tile terrain / Build Area rules -------------------------------------------------------
  let onSpecial = false; // placeOn / drill requirement met by at least one tile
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
      if (view.fog && view.fog[i] === 0) {
        block(k, 'Unexplored');
        continue;
      }
      const rule = tileRule(d, w, h, info.terrain[i], info.ore[i], info.oreAmount[i] > 0);
      if (rule === TILE_BLOCKED) block(k, d.placeOn === 'water' ? 'Must be placed on water' : 'Blocked terrain');
      else if (rule === TILE_SPECIAL) onSpecial = true;
      if (tiles[k] !== PLACE_OK || field) continue;
      // Build Area (§9.1): inside the linked area and not Severed.
      if (you.severed && you.severed[i]) block(k, 'Territory severed');
      else if (you.buildable) {
        if (!you.buildable[i]) block(k, 'Outside your Build Area');
      } else if (core) {
        const cx = core.tx + core.w / 2;
        const cy = core.ty + core.h / 2;
        const dx = gx + 0.5 - cx;
        const dy = gy + 0.5 - cy;
        if (dx * dx + dy * dy > fallbackR * fallbackR) block(k, 'Outside your Build Area');
      }
    }
  }
  const needSpecial = specialRequirement(d);
  if (needSpecial && !onSpecial) for (let k = 0; k < n; k++) block(k, needSpecial);
  if (needsRubberTree(d) && adjacentRubberTrees(info.terrain, W, H, tx, ty, w, h) === 0) {
    for (let k = 0; k < n; k++) block(k, 'Must touch a rubber tree');
  }

  // ---- overlap with known structures, plans and ghosts ----------------------------------------
  for (const s of view.structures) {
    if (s.state === 'packed') continue; // off the ground
    const plan = s.state === 'plan';
    if (plan && info.players[s.owner]?.team !== myTeam) continue; // whoever builds first has the place (D-BUILD-1)
    overlapRect(out, s.tx, s.ty, s.w, s.h, plan ? 'Overlaps a plan' : 'Blocked by a structure');
  }
  for (const g of view.ghosts) overlapRect(out, g.tx, g.ty, g.w, g.h, 'Blocked by a structure');
  if (opts.pending) {
    for (const p of opts.pending) {
      if (!hasStructureDef(p.def)) continue;
      const [pw, ph] = footprintOf(structureDef(p.def), p.rot);
      overlapRect(out, p.tx, p.ty, pw, ph, 'Overlaps a plan');
    }
  }

  // ---- enemy cores: 12-tile exclusion, Grace Veils (§9.1, §5.1) ------------------------------
  const grace = view.phase === 'grace' || view.phase === 'landing' || view.phase === 'drop';
  const enemyCore = (owner: number, def2: string, ctx: number, cty: number) => {
    if (def2 !== 'core' || owner < 0 || owner === me) return;
    const op = info.players[owner];
    if (op && op.team === myTeam) return;
    const r = grace ? Math.max(NO_BUILD_NEAR_ENEMY_CORE, info.coreRadius) : NO_BUILD_NEAR_ENEMY_CORE;
    const why = grace && r > NO_BUILD_NEAR_ENEMY_CORE ? 'Inside an enemy Grace Veil' : 'Too close to an enemy Core';
    radiusBlock(out, ctx, cty, r, why);
  };
  for (const s of view.structures) enemyCore(s.owner, s.def, s.tx + s.w / 2, s.ty + s.h / 2);
  for (const g of view.ghosts) enemyCore(g.owner, g.def, g.tx + g.w / 2, g.ty + g.h / 2);

  // ---- Core Tower spacing (§9.1: ≥ 6 tiles from your other Core Towers) ----------------------
  if (d.buildArea?.minSpacing) {
    const sp = d.buildArea.minSpacing;
    const cx = tx + w / 2;
    const cy = ty + h / 2;
    let close = false;
    for (const s of view.structures) {
      if (s.owner !== me || !structureDef(s.def).buildArea) continue;
      const dx = s.tx + s.w / 2 - cx;
      const dy = s.ty + s.h / 2 - cy;
      if (dx * dx + dy * dy < sp * sp) close = true;
    }
    for (const p of opts.pending ?? []) {
      if (!hasStructureDef(p.def) || !structureDef(p.def).buildArea) continue;
      const [pw, ph] = footprintOf(structureDef(p.def), p.rot);
      const dx = p.tx + pw / 2 - cx;
      const dy = p.ty + ph / 2 - cy;
      if (dx * dx + dy * dy < sp * sp) close = true;
    }
    if (close) for (let k = 0; k < n; k++) block(k, 'Too close to another Core Tower');
  }

  // ---- Grid connection (yellow) ----------------------------------------------------------------
  out.grid = !needsGrid(d) || connectedToGrid(info, view, d, tx, ty, w, h, opts.pending);
  let ok = true;
  for (let k = 0; k < n; k++) {
    if (tiles[k] === PLACE_BLOCKED) ok = false;
    else if (!out.grid) tiles[k] = PLACE_NO_GRID;
  }
  out.ok = ok;
  return out;
}

const NO_TILES: readonly (readonly [number, number])[] = [];

/** The tiles that a unit closes as a wall (§15.6 Rampart Walker, sim/ramparts.ts): none unless it stands there set up. */
export function rampartOf(u: UnitView): readonly (readonly [number, number])[] {
  if ((u.flags & (UF.DEPLOYED | UF.DEPLOYING)) !== UF.DEPLOYED) return NO_TILES;
  return wallTiles(Math.floor(u.x / SUB_PER_TILE), Math.floor(u.y / SUB_PER_TILE), u.facing % 8 !== 0, unitDef(u.def).deploy?.wall ?? 0);
}

/**
 * Does somebody on this tile not make room for a building of yours (sim/systems/construction.ts `inTheWay`): an enemy, or one
 * that has set up there? An enemy's Rampart Walker holds every tile of its wall.
 */
export function tileHeld(info: MatchInfo, view: ViewSnapshot, tx: number, ty: number): boolean {
  return view.units.some((u) => {
    if (u.flags & (UF.AIR | UF.BURROWED)) return false;
    const [ux, uy] = [Math.floor(u.x / SUB_PER_TILE), Math.floor(u.y / SUB_PER_TILE)];
    const enemy = info.players[u.owner]?.team !== info.team;
    if (ux === tx && uy === ty) return enemy || !!(u.flags & (UF.DEPLOYED | UF.DEPLOYING));
    return enemy && rampartOf(u).some(([x, y]) => x === tx && y === ty);
  });
}

/** What an Energy Barrier emitter at some spot would do in one direction (§10.1). */
export interface BarrierLine {
  dx: number;
  dy: number;
  /** It would hold a beam with an emitter of yours, `n` tiles away. */
  link: boolean;
  /** Without a link: the tiles in front of it that are free, up to where a second emitter could stand. */
  n: number;
}

/**
 * The lines to the east, south, west and north of an emitter at (tx, ty): the same rule as `partner` in
 * sim/systems/barriers.ts, but emitters and buildings that are only planned count as if they stood there.
 */
export function barrierLines(info: MatchInfo, view: ViewSnapshot, tx: number, ty: number, pending?: readonly PlanSpec[]): BarrierLine[] {
  const reach = DEFENSES.energyBarrierMaxGap + 1;
  const near = [Infinity, Infinity, Infinity, Infinity];
  const mine = [false, false, false, false];
  const look = (def: string, x: number, y: number, w: number, h: number, own: boolean) => {
    if (!hasStructureDef(def) || structureDef(def).flags?.includes('landmine')) return;
    const row = ty >= y && ty < y + h;
    const col = tx >= x && tx < x + w;
    if (row === col) return; // nowhere in line, or under the emitter itself
    const k = row ? (x > tx ? 0 : 2) : y > ty ? 1 : 3;
    const d = [x - tx, y - ty, tx - x - w + 1, ty - y - h + 1][k];
    if (d >= near[k]) return;
    near[k] = d;
    mine[k] = own && isEmitter(def);
  };
  for (const s of view.structures) if (s.state !== 'packed') look(s.def, s.tx, s.ty, s.w, s.h, s.owner === info.you && s.state !== 'selling');
  for (const g of view.ghosts) look(g.def, g.tx, g.ty, g.w, g.h, false);
  for (const p of pending ?? []) if (hasStructureDef(p.def)) look(p.def, p.tx, p.ty, ...footprintOf(structureDef(p.def), p.rot), true);
  const room = [info.mapW - 1 - tx, info.mapH - 1 - ty, tx, ty];
  return near.map((d, k) => {
    const link = mine[k] && d > 1 && d <= reach;
    return { dx: [1, 0, -1, 0][k], dy: [0, 1, 0, -1][k], link, n: link ? d : Math.max(0, Math.min(reach, room[k], d - 1)) };
  });
}

function findStructure(view: ViewSnapshot, id: number) {
  for (const s of view.structures) if (s.id === id) return s;
  return null;
}

/** Mark footprint tiles covered by the rectangle (sx, sy, sw, sh) as blocked. */
function overlapRect(out: PlacementPreview, sx: number, sy: number, sw: number, sh: number, why: string): void {
  const x0 = Math.max(out.tx, sx);
  const y0 = Math.max(out.ty, sy);
  const x1 = Math.min(out.tx + out.w, sx + sw);
  const y1 = Math.min(out.ty + out.h, sy + sh);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const k = (y - out.ty) * out.w + (x - out.tx);
      out.tiles[k] = PLACE_BLOCKED;
      if (out.reason === null) out.reason = why;
    }
  }
}

/** Mark footprint tiles whose centers lie within r tiles of (cx, cy) as blocked. */
function radiusBlock(out: PlacementPreview, cx: number, cy: number, r: number, why: string): void {
  for (let y = 0; y < out.h; y++) {
    for (let x = 0; x < out.w; x++) {
      const dx = out.tx + x + 0.5 - cx;
      const dy = out.ty + y + 0.5 - cy;
      if (dx * dx + dy * dy <= r * r) {
        out.tiles[y * out.w + x] = PLACE_BLOCKED;
        if (out.reason === null) out.reason = why;
      }
    }
  }
}

const isMine = (s: StructureView, me: number) => s.owner === me && hasStructureDef(s.def);

/** The viewer's spare node links (see `spareLinks`), kept for as long as the view stays the same. */
let spareMemo: { of: readonly StructureView[]; tick: number; links: Map<number, number[]> } | null = null;
function spareIn(view: ViewSnapshot, me: number): Map<number, number[]> {
  if (spareMemo?.of !== view.structures || spareMemo.tick !== view.tick) {
    const list = view.structures.filter((s) => isMine(s, me) && s.state === 'active' && conducts(structureDef(s.def)));
    spareMemo = { of: view.structures, tick: view.tick, links: spareLinks(list) };
  }
  return spareMemo.links;
}

interface Footprint {
  tx: number;
  ty: number;
  w: number;
  h: number;
}

/** Can this structure of yours take one more link, as far as you know (§8.5)? */
const takesLink = (view: ViewSnapshot, me: number) => (s: StructureView) => s.links.length < (structureDef(s.def).node?.links ?? 0) || spareIn(view, me).has(s.id);
/** How far your nodes reach, by type (tiles). */
const nodeReach = (info: MatchInfo) => (d: StructureDef) => (d.node ? dataStat(info.players[info.you].faction, 'structure', d, 'nodeRange', d.node.range) : 0);
const standsOrWill = (s: StructureView) => s.state === 'active' || s.state === 'building' || s.state === 'plan';

function planRect(p: PlanSpec): Footprint {
  const [w, h] = footprintOf(structureDef(p.def), p.rot);
  return { tx: p.tx, ty: p.ty, w, h };
}

/**
 * Grid connectivity (§8.5) from what the client knows, the same rule as the server's `touchesGrid`: the footprint shares
 * an edge with one of your structures (standing, building or planned, not isolated), or a Power Node reaches from one to
 * the other and can take one more link.
 */
function connectedToGrid(info: MatchInfo, view: ViewSnapshot, d: StructureDef, tx: number, ty: number, w: number, h: number, pending?: readonly PlanSpec[]): boolean {
  const me = info.you;
  const at = { tx, ty, w, h };
  const reach = nodeReach(info);
  const takes = takesLink(view, me);
  for (const s of view.structures) {
    if (!isMine(s, me) || s.flags & SF.ISOLATED || !standsOrWill(s)) continue;
    const sd = structureDef(s.def);
    if (wiredTo(d, at, sd, s, reach, takes)) return true;
  }
  for (const p of pending ?? []) {
    if (!hasStructureDef(p.def)) continue;
    const pd = structureDef(p.def);
    if (wiredTo(d, at, pd, planRect(p), reach, () => true)) return true;
  }
  return false;
}

/** The id of your Main Grid (§8.5), 0 without a Core on the ground. */
export function mainGridId(view: ViewSnapshot): number {
  return (view.you.coreId && findStructure(view, view.you.coreId)?.gridId) || 0;
}

/**
 * The Grid a building at (tx, ty) would be part of once all you have planned stands: your Main Grid if it gets there,
 * else an isolated one (its id), else 0.
 */
export function plannedGrid(info: MatchInfo, view: ViewSnapshot, def: string, tx: number, ty: number, pending: readonly PlanSpec[] = [], rot = 0): number {
  const me = info.you;
  const main = mainGridId(view);
  const takes = takesLink(view, me);
  const reach = nodeReach(info);
  const mine = view.structures.filter((s) => isMine(s, me) && standsOrWill(s));
  const plans = pending.filter((p) => hasStructureDef(p.def));
  const met = new Set<StructureView | PlanSpec>();
  const todo = [{ def, at: planRect({ def, tx, ty, rot }) }];
  let grid = 0;
  for (let next = todo.pop(); next; next = todo.pop()) {
    const { at } = next;
    const d = structureDef(next.def);
    for (const s of mine) {
      if (met.has(s)) continue;
      const sd = structureDef(s.def);
      if (!wiredTo(d, at, sd, s, reach, takes)) continue;
      met.add(s);
      if (!s.gridId) todo.push({ def: s.def, at: s });
      else if (s.gridId === main) return main;
      else grid ||= s.gridId;
    }
    for (const p of plans) {
      if (met.has(p)) continue;
      const pd = structureDef(p.def);
      if (!wiredTo(d, at, pd, planRect(p), reach, () => true)) continue;
      met.add(p);
      todo.push({ def: p.def, at: planRect(p) });
    }
  }
  return grid;
}
