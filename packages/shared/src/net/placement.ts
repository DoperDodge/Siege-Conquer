// Client-side placement preview (§9.1 "Placement preview", §18.3 placement, §17.4 phone plans).
//
// Answers "what colour is each footprint tile?" from data the client already holds (MatchInfo +
// a *materialized* ViewSnapshot, i.e. GameClient.view whose fog / you.buildable / you.severed are the
// latest known copies). It never needs hidden information; the server's validatePlacement
// (sim/buildarea.ts) stays authoritative and may still reject a white ghost.
//
// Colours: 0 = OK (white) · 1 = blocked / outside the Build Area (red) · 2 = valid but not connected
// to a Grid (yellow, it will be unpowered/isolated, §8.5).

import { CORE_RADIUS_TIER_MULT, NO_BUILD_NEAR_ENEMY_CORE } from '../data/constants';
import { hasStructureDef, structureDef } from '../data/registry';
import { ORE_MATERIAL, Ore, TERRAIN } from '../data/terrain';
import type { StructureDef } from '../data/types';
import type { PlanSpec } from '../sim/commands';
import { SF, type MatchInfo, type ViewSnapshot } from './view';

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
  /** Phone plans not yet confirmed (§17.4): they block like real plans. */
  pending?: readonly PlanSpec[];
  /** Reuse this object (and its tiles buffer when large enough) to avoid per-frame allocations. */
  out?: PlacementPreview;
}

/** Rotated footprint (rot 1/3 swap w and h), same rule as sim/world.ts footprint(). */
export function footprintOf(def: StructureDef, rot: number): [number, number] {
  const [w, h] = def.size;
  return rot % 2 === 1 ? [h, w] : [w, h];
}

/** Does this structure need a Grid connection to work (power, extraction, crafting, storage)? */
export function needsGrid(d: StructureDef): boolean {
  return !!(d.powerUse || d.extractor || d.crafter || d.storage || d.powerGen || d.batteryPU || d.waterStorage || d.produces);
}

/** Field works ignore the Build Area (§9.1 "Other placement rules"). */
export function isFieldWork(d: StructureDef): boolean {
  return !!d.flags?.includes('fieldWork');
}

const ORE_BY_MATERIAL: Record<string, number> = {};
for (let o = 1; o < ORE_MATERIAL.length; o++) ORE_BY_MATERIAL[ORE_MATERIAL[o]] = o;

/** Can an extractor with these outputs work on this tile (ore overlay, or sandy terrain for sand)? */
function extractorTile(info: MatchInfo, d: StructureDef, i: number): boolean {
  const outs = d.extractor!.outputs;
  const ore = info.ore[i];
  if (ore !== Ore.None && info.oreAmount[i] > 0) {
    for (const o of outs) if (ORE_BY_MATERIAL[o] === ore) return true;
  }
  if (outs.includes('sand') && TERRAIN[info.terrain[i]]?.sandy) return true;
  return false;
}

/** Extractors that must sit on ore (drills); pumps/water extractors/latex tappers are excluded. */
function isOreDrill(d: StructureDef): boolean {
  if (!d.extractor || d.placeOn) return false;
  for (const o of d.extractor.outputs) if (ORE_BY_MATERIAL[o] !== undefined || o === 'sand') return true;
  return false;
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
  const field = isFieldWork(d);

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
      const ter = TERRAIN[info.terrain[i]];
      if (view.fog && view.fog[i] === 0) {
        block(k, 'Unexplored');
        continue;
      }
      switch (d.placeOn) {
        case 'water':
          if (!ter?.water) block(k, 'Must be placed on water');
          else onSpecial = true;
          break;
        case 'vent':
          if (ter?.vent) onSpecial = true;
          else if (!ter?.buildable) block(k, 'Blocked terrain');
          break;
        case 'aetherite':
          if (info.ore[i] === Ore.Aetherite) onSpecial = true;
          if (!ter?.buildable && info.ore[i] !== Ore.Aetherite) block(k, 'Blocked terrain');
          break;
        default:
          if (!ter?.buildable) block(k, 'Blocked terrain');
          else if (isOreDrill(d) && extractorTile(info, d, i)) onSpecial = true;
      }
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
  if ((d.placeOn === 'vent' || d.placeOn === 'aetherite' || isOreDrill(d)) && !onSpecial) {
    const why = d.placeOn === 'vent' ? 'Must be placed on a vent' : d.placeOn === 'aetherite' ? 'Must be placed on Aetherite' : 'No ore here';
    for (let k = 0; k < n; k++) block(k, why);
  }

  // ---- overlap with known structures, plans and ghosts ----------------------------------------
  for (const s of view.structures) overlapRect(out, s.tx, s.ty, s.w, s.h, 'Blocked by a structure');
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
  out.grid = !needsGrid(d) || connectedToGrid(view, me, d, tx, ty, w, h, opts.pending);
  let ok = true;
  for (let k = 0; k < n; k++) {
    if (tiles[k] === PLACE_BLOCKED) ok = false;
    else if (!out.grid) tiles[k] = PLACE_NO_GRID;
  }
  out.ok = ok;
  return out;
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

/**
 * Approximate Grid connectivity (§8.5): the footprint shares an edge with one of your structures
 * (active, building or planned, not isolated), or lies within range of one of your Power Nodes, or
 * the structure itself is a node that reaches one. The server's economy system decides for real.
 */
function connectedToGrid(view: ViewSnapshot, me: number, d: StructureDef, tx: number, ty: number, w: number, h: number, pending?: readonly PlanSpec[]): boolean {
  const selfRange = d.node?.range ?? 0;
  const touches = (sx: number, sy: number, sw: number, sh: number) => {
    // Edge-adjacent or overlapping (corner contact doesn't count): strict overlap on one axis,
    // touching-or-overlapping on the other.
    const ox = sx < tx + w && tx < sx + sw;
    const oy = sy < ty + h && ty < sy + sh;
    const oxc = sx <= tx + w && tx <= sx + sw;
    const oyc = sy <= ty + h && ty <= sy + sh;
    return (ox && oyc) || (oy && oxc);
  };
  const inRange = (sx: number, sy: number, sw: number, sh: number, range: number) => {
    const dx = sx + sw / 2 - (tx + w / 2);
    const dy = sy + sh / 2 - (ty + h / 2);
    return dx * dx + dy * dy <= range * range;
  };
  for (const s of view.structures) {
    if (s.owner !== me) continue;
    if (s.flags & SF.ISOLATED) continue;
    if (touches(s.tx, s.ty, s.w, s.h)) return true;
    const sd = hasStructureDef(s.def) ? structureDef(s.def) : null;
    if (sd?.node && inRange(s.tx, s.ty, s.w, s.h, sd.node.range)) return true;
    if (selfRange && inRange(s.tx, s.ty, s.w, s.h, selfRange)) return true;
  }
  for (const p of pending ?? []) {
    if (!hasStructureDef(p.def)) continue;
    const pd = structureDef(p.def);
    const [pw, ph] = footprintOf(pd, p.rot);
    if (touches(p.tx, p.ty, pw, ph)) return true;
    if (pd.node && inRange(p.tx, p.ty, pw, ph, pd.node.range)) return true;
  }
  return false;
}
