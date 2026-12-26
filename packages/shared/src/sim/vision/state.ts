// Incremental vision state (§21.6). Lives in world.cache.vision (not checksummed): it can always be
// rebuilt from the entities, so a missing/stale cache just triggers a full rebuild.
//
// Every vision source (unit, structure, revealer) has a record holding exactly what it last added
// to its team's visCount/detect. A source is re-painted only when its tile, radius, detection, team
// or LOS changed: the NEW footprint is added first and the OLD one subtracted after, so tiles in
// both never flicker to 0 (cheap fog deltas, no spurious explored writes).

import { SUB_PER_TILE } from '../../math/fixed';
import type { TeamVision, World } from '../types';
import { circleSpans, computeHighDepth, computeLos, losClassOf, LOS_BASTION, LOS_BLOCK, LOS_HIGH, LOS_SHAPE_BITS, LOS_SMOKE, LOS_TREE, MAX_RADIUS } from './los';

/** Dirty-region granularity for LOS changes (tiles = 1 << CELL_SHIFT). */
const CELL_SHIFT = 4;
/** Extra tiles around a source's box when testing LOS changes (high-ground depth reach). */
const DIRTY_MARGIN = 3;
/** Footprint cache size (entries); FIFO eviction. Sources keep their own footprint references. */
const FP_CACHE_MAX = 4096;
/** Open-area summary granularity (tiles = 1 << OPEN_SHIFT): counts of LOS-relevant tiles per cell. */
const OPEN_SHIFT = 3;
/** Bits that are walls for every ground viewer (high ground is handled separately). */
const HARD_BITS = LOS_TREE | LOS_BLOCK | LOS_SMOKE;

export interface SrcRec {
  /** Team whose visCount/detect currently hold this source (valid when applied). */
  team: number;
  tile: number;
  /** Vision radius in tiles (0 = none). */
  r: number;
  /** Detection radius in tiles (0 = none). */
  dr: number;
  /** LOS-free source (air units, revealers): only repainted on tile/radius changes, never on LOS dirt. */
  circle: boolean;
  /** LOS footprint (tile indices); null = painted as a plain disc (LOS-free or open ground). */
  fp: Int32Array | null;
  /** Source stands inside its team's shroud mask (sees masked tiles, radius capped; §15.2). */
  inside: boolean;
  /** Ignores shroud masks (flares/sweeps dispel Disciple mist, §15.2). */
  noShroud: boolean;
  applied: boolean;
  stamp: number;
}

/** A building that hides what is behind it, as it was painted (§15.6). `side`: a team + 1, −1 = nobody's. */
export interface Bastion {
  tx: number;
  ty: number;
  w: number;
  h: number;
  side: number;
}

export interface VeilInfo {
  coreId: number;
  owner: number;
  team: number;
  x: number;
  y: number;
}

export interface VisionState {
  W: number;
  H: number;
  teams: number;
  /** map.version the LOS classes were built from. */
  mapVersion: number;
  cls: Uint8Array;
  depth: Uint8Array;
  /** Smoke coverage count per tile. */
  smoke: Uint16Array;
  /** Smoke cloud id → applied disc (tile, r). */
  smokeApplied: Map<number, { tile: number; r: number }>;
  /** Bastion Walls: whose stands on a tile (0 = none), and by structure id what was painted. */
  bastion: Int16Array;
  bastions: Map<number, Bastion>;
  /** Tiles with one, per side: [nobody's, team 0, team 1, ...]. */
  bastionTiles: number[];
  /** The same per OPEN cell: all of them, and each team's own (index: team × cells + cell). */
  bastionCount: Uint16Array;
  ownBastionCount: Uint16Array;
  fpCache: Map<number, Int32Array>;
  cellsW: number;
  dirtyCells: Uint8Array;
  anyDirty: boolean;
  /** Per OPEN cell: tiles with tree/blocker/smoke bits, and high-ground tiles (open-ground fast path). */
  openW: number;
  hardCount: Uint16Array;
  highCount: Uint16Array;

  srcs: Map<number, SrcRec>;
  stamp: number;

  // Grace Veils (§5.1): tile → 1-based index into veils (0 = none).
  veilSig: number[];
  veilIdx: Uint8Array | null;
  veils: VeilInfo[];
  /** veilTeam[k] = team of veil k (1-based). */
  veilTeam: Int16Array;
  /** Per team: bitmask of veils its sources touched (since the veil list was built). */
  veilSeenBits: number[];

  // Shroud masks (§15.2 hook): per team, 1 = shrouded for that team.
  shroud: (Uint8Array | null)[];
  shroudCap: number[];
  shroudSig: number[][];
  shroudBuf: (Uint8Array | null)[];

  /** Teams whose counts must be rebuilt from scratch this update. */
  rebuild: boolean[];
  /** Per team: tiles whose visible state flipped during the last vision() call (may repeat). */
  changed: number[][];
  /** Per team: last update was a full rebuild (consumers should diff everything). */
  full: boolean[];

  // Ghost bookkeeping (§12.4).
  known: Map<number, { tx: number; ty: number; stamp: number }>;
  orphans: Set<number>[];
  coreFound: Set<number>[];
}

export function visionState(world: World): VisionState | undefined {
  return world.cache.vision as VisionState | undefined;
}

/** Get (or create) the vision state; a fresh state schedules a full rebuild of every team. */
export function ensureState(world: World): VisionState {
  const W = world.map.width;
  const H = world.map.height;
  let st = world.cache.vision as VisionState | undefined;
  if (st && st.W === W && st.H === H && st.teams === world.vision.length) return st;
  const n = W * H;
  const T = world.vision.length;
  const cellsW = (W >> CELL_SHIFT) + 1;
  const openW = (W >> OPEN_SHIFT) + 1;
  const openCells = openW * ((H >> OPEN_SHIFT) + 1);
  st = {
    W,
    H,
    teams: T,
    mapVersion: world.map.version,
    cls: new Uint8Array(n),
    depth: new Uint8Array(n),
    smoke: new Uint16Array(n),
    smokeApplied: new Map(),
    bastion: new Int16Array(n),
    bastions: new Map(),
    bastionTiles: new Array(T + 1).fill(0),
    bastionCount: new Uint16Array(openCells),
    ownBastionCount: new Uint16Array(openCells * T),
    fpCache: new Map(),
    cellsW,
    dirtyCells: new Uint8Array(cellsW * ((H >> CELL_SHIFT) + 1)),
    anyDirty: false,
    openW,
    hardCount: new Uint16Array(openCells),
    highCount: new Uint16Array(openCells),
    srcs: new Map(),
    stamp: 0,
    veilSig: [],
    veilIdx: null,
    veils: [],
    veilTeam: new Int16Array(1),
    veilSeenBits: new Array(T).fill(0),
    shroud: new Array(T).fill(null),
    shroudCap: new Array(T).fill(0),
    shroudSig: Array.from({ length: T }, () => []),
    shroudBuf: new Array(T).fill(null),
    rebuild: new Array(T).fill(true),
    changed: Array.from({ length: T }, () => []),
    full: new Array(T).fill(true),
    known: new Map(),
    orphans: Array.from({ length: T }, () => new Set<number>()),
    coreFound: Array.from({ length: T }, () => new Set<number>()),
  };
  for (let i = 0; i < n; i++) {
    const c = losClassOf(world.map.terrain[i], world.map.elevation[i]);
    st.cls[i] = c;
    countOpen(st, i, c, 1);
  }
  computeHighDepth(world.map.elevation, W, H, st.depth);
  world.cache.vision = st;
  return st;
}

// ------------------------------------------------------------------------------------------ LOS dirt
export function markDirtyTile(st: VisionState, tile: number): void {
  const x = tile % st.W;
  const y = (tile - x) / st.W;
  st.dirtyCells[(y >> CELL_SHIFT) * st.cellsW + (x >> CELL_SHIFT)] = 1;
  st.anyDirty = true;
}

/** Does a LOS footprint around `tile` with radius r overlap a region whose LOS changed? */
export function touchesDirty(st: VisionState, tile: number, r: number): boolean {
  const x = tile % st.W;
  const y = (tile - x) / st.W;
  const m = r + DIRTY_MARGIN;
  const cx0 = Math.max(0, x - m) >> CELL_SHIFT;
  const cx1 = Math.min(st.W - 1, x + m) >> CELL_SHIFT;
  const cy0 = Math.max(0, y - m) >> CELL_SHIFT;
  const cy1 = Math.min(st.H - 1, y + m) >> CELL_SHIFT;
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) if (st.dirtyCells[cy * st.cellsW + cx]) return true;
  }
  return false;
}

export function clearDirty(st: VisionState): void {
  if (!st.anyDirty) return;
  st.dirtyCells.fill(0);
  st.anyDirty = false;
}

/**
 * Terrain changed (map.version bumped: craters, burned forest, ice...): recompute LOS classes and
 * mark only the regions whose LOS shape actually changed (§21.6 "invalidated by a terrain version").
 */
export function syncTerrain(world: World, st: VisionState): void {
  if (world.map.version === st.mapVersion) return;
  st.mapVersion = world.map.version;
  const { terrain, elevation } = world.map;
  let highChanged = false;
  let changed = false;
  for (let i = 0; i < st.cls.length; i++) {
    const c = losClassOf(terrain[i], elevation[i]) | (st.smoke[i] ? LOS_SMOKE : 0) | (st.bastion[i] ? LOS_BASTION : 0);
    const old = st.cls[i];
    if (c === old) continue;
    if (((c ^ old) & LOS_HIGH) !== 0) highChanged = true;
    if (setLosClass(st, i, c)) changed = true;
  }
  if (highChanged) computeHighDepth(elevation, st.W, st.H, st.depth);
  if (changed) st.fpCache.clear();
}

/**
 * Set a tile's LOS class, keeping the open-area counts and LOS dirt in sync. Returns true when the
 * change can alter footprints (callers then clear the footprint cache).
 */
export function setLosClass(st: VisionState, i: number, c: number): boolean {
  const old = st.cls[i];
  if (c === old) return false;
  countOpen(st, i, old, -1);
  countOpen(st, i, c, 1);
  st.cls[i] = c;
  if (((c ^ old) & LOS_SHAPE_BITS) === 0) return false;
  markDirtyTile(st, i);
  return true;
}

/** Put `side`'s Bastion Wall on a tile (0 = take it away). Returns true when footprints may change, like setLosClass. */
export function setBastion(st: VisionState, i: number, side: number): boolean {
  const old = st.bastion[i];
  if (old === side) return false;
  countBastion(st, i, old, -1);
  countBastion(st, i, side, 1);
  st.bastion[i] = side;
  return setLosClass(st, i, side ? st.cls[i] | LOS_BASTION : st.cls[i] & ~LOS_BASTION);
}

function countBastion(st: VisionState, i: number, side: number, sign: number): void {
  if (side === 0) return;
  const cell = openCell(st, i);
  st.bastionCount[cell] += sign;
  if (side > 0) st.ownBastionCount[(side - 1) * st.bastionCount.length + cell] += sign;
  st.bastionTiles[Math.max(0, side)] += sign;
}

function openCell(st: VisionState, i: number): number {
  const x = i % st.W;
  const y = (i - x) / st.W;
  return (y >> OPEN_SHIFT) * st.openW + (x >> OPEN_SHIFT);
}

function countOpen(st: VisionState, i: number, c: number, sign: number): void {
  if ((c & (HARD_BITS | LOS_HIGH)) === 0) return;
  const cell = openCell(st, i);
  if ((c & HARD_BITS) !== 0) st.hardCount[cell] += sign;
  if ((c & LOS_HIGH) !== 0) st.highCount[cell] += sign;
}

/**
 * Open ground: no tree/blocker/smoke and no other side's Bastion Wall within the source's box, and (for low-ground
 * viewers) no high ground either. Shadowcasting then reveals exactly the radius disc, so the source is painted as a
 * disc without computing or caching a footprint (the common case; §21.4 budget).
 */
export function openArea(st: VisionState, tile: number, r: number, team: number): boolean {
  const x = tile % st.W;
  const y = (tile - x) / st.W;
  const high = (st.cls[tile] & LOS_HIGH) !== 0;
  const cx0 = Math.max(0, x - r) >> OPEN_SHIFT;
  const cx1 = Math.min(st.W - 1, x + r) >> OPEN_SHIFT;
  const cy0 = Math.max(0, y - r) >> OPEN_SHIFT;
  const cy1 = Math.min(st.H - 1, y + r) >> OPEN_SHIFT;
  const own = team * st.bastionCount.length;
  for (let cy = cy0; cy <= cy1; cy++) {
    const row = cy * st.openW;
    for (let cx = cx0; cx <= cx1; cx++) {
      if (st.hardCount[row + cx] !== 0) return false;
      if (!high && st.highCount[row + cx] !== 0) return false;
      if (st.bastionCount[row + cx] !== st.ownBastionCount[own + row + cx]) return false;
    }
  }
  return true;
}

// ------------------------------------------------------------------------------------------ footprints
/** Cached LOS footprint for a ground viewer (key: tile × radius × side; mode derives from the tile). */
export function getFootprint(st: VisionState, tile: number, r: number, team: number): Int32Array {
  // Only a side with Bastion Walls of its own sees anything the others don't.
  const side = st.bastionTiles[team + 1] ? team + 1 : 0;
  const key = (tile * 64 + r) * 64 + side;
  let fp = st.fpCache.get(key);
  if (fp) return fp;
  fp = computeLos(st.cls, st.depth, st.W, st.H, tile, r, st.bastion, side);
  if (st.fpCache.size >= FP_CACHE_MAX) {
    const oldest = st.fpCache.keys().next().value as number;
    st.fpCache.delete(oldest);
  }
  st.fpCache.set(key, fp);
  return fp;
}

/**
 * Add (sign > 0) or remove (sign < 0) a vision footprint to a team: the LOS footprint `fp`, or the
 * radius-r disc when `fp` is null. Honors the Grace Veil mask and the team's shroud mask exactly the
 * same way both times (masks only change through full rebuilds).
 */
export function paintVision(
  st: VisionState,
  tv: TeamVision,
  team: number,
  tile: number,
  r: number,
  fp: Int32Array | null,
  inside: boolean,
  noShroud: boolean,
  sign: number,
): void {
  if (r <= 0 || tile < 0) return;
  const changed = st.full[team] ? null : st.changed[team];
  if (st.veilIdx === null && st.shroud[team] === null) {
    if (fp !== null) paintListFast(tv, fp, changed, sign);
    else paintDiscFast(st, tv, tile, r, changed, sign);
    return;
  }
  const vc = tv.visCount;
  const ex = tv.explored;
  const veil = st.veilIdx;
  const veilTeam = st.veilTeam;
  const sm = st.shroud[team];
  // Masked tiles are seen only by sources inside the mask (or mist-dispelling revealers).
  const passMask = inside || noShroud;
  let seen = 0;
  const W = st.W;
  if (fp === null) {
    const ox = tile % W;
    const oy = (tile - ox) / W;
    const rr = Math.min(r, MAX_RADIUS);
    const hw = circleSpans(rr);
    for (let dy = -rr; dy <= rr; dy++) {
      const y = oy + dy;
      if (y < 0 || y >= st.H) continue;
      const h = hw[dy + rr];
      const x0 = Math.max(0, ox - h);
      const x1 = Math.min(W - 1, ox + h);
      const base = y * W;
      for (let x = x0; x <= x1; x++) seen |= touch(vc, ex, veil, veilTeam, sm, passMask, changed, team, base + x, sign);
    }
  } else {
    for (let j = 0; j < fp.length; j++) seen |= touch(vc, ex, veil, veilTeam, sm, passMask, changed, team, fp[j], sign);
  }
  if (seen !== 0 && sign > 0) st.veilSeenBits[team] |= seen;
}

/** Unmasked fast path (no veils, no shroud: the whole match after weapons free, usually). */
function paintListFast(tv: TeamVision, fp: Int32Array, changed: number[] | null, sign: number): void {
  const vc = tv.visCount;
  const ex = tv.explored;
  if (sign > 0) {
    for (let j = 0; j < fp.length; j++) {
      const i = fp[j];
      if (vc[i]++ === 0) {
        ex[i] = 1;
        if (changed !== null) changed.push(i);
      }
    }
  } else {
    for (let j = 0; j < fp.length; j++) {
      const i = fp[j];
      if (--vc[i] === 0 && changed !== null) changed.push(i);
    }
  }
}

function paintDiscFast(st: VisionState, tv: TeamVision, tile: number, r: number, changed: number[] | null, sign: number): void {
  const vc = tv.visCount;
  const ex = tv.explored;
  const W = st.W;
  const ox = tile % W;
  const oy = (tile - ox) / W;
  const rr = Math.min(r, MAX_RADIUS);
  const hw = circleSpans(rr);
  for (let dy = -rr; dy <= rr; dy++) {
    const y = oy + dy;
    if (y < 0 || y >= st.H) continue;
    const h = hw[dy + rr];
    const i0 = y * W + Math.max(0, ox - h);
    const i1 = y * W + Math.min(W - 1, ox + h);
    if (sign > 0) {
      for (let i = i0; i <= i1; i++) {
        if (vc[i]++ === 0) {
          ex[i] = 1;
          if (changed !== null) changed.push(i);
        }
      }
    } else {
      for (let i = i0; i <= i1; i++) if (--vc[i] === 0 && changed !== null) changed.push(i);
    }
  }
}

/** One tile of paintVision. Returns the veil bit when the tile belongs to another team's veil. */
function touch(
  vc: Uint16Array,
  ex: Uint8Array,
  veil: Uint8Array | null,
  veilTeam: Int16Array,
  sm: Uint8Array | null,
  passMask: boolean,
  changed: number[] | null,
  team: number,
  i: number,
  sign: number,
): number {
  if (veil !== null) {
    const v = veil[i];
    if (v !== 0 && veilTeam[v] !== team) return 1 << (v - 1);
  }
  let masked = false;
  if (sm !== null && sm[i] !== 0) {
    if (!passMask) return 0;
    masked = true;
  }
  if (sign > 0) {
    if (vc[i]++ === 0) {
      if (!masked) ex[i] = 1; // shrouded tiles keep no terrain memory (§15.2)
      if (changed !== null) changed.push(i);
    }
  } else if (--vc[i] === 0 && changed !== null) changed.push(i);
  return 0;
}

/** Add/remove a detection disc (plain circle, no LOS: detection still needs the tile visible, §11.8). */
export function paintDetect(st: VisionState, tv: TeamVision, tile: number, dr: number, sign: number): void {
  if (dr <= 0 || tile < 0) return;
  const det = tv.detect;
  const W = st.W;
  const ox = tile % W;
  const oy = (tile - ox) / W;
  const rr = Math.min(dr, MAX_RADIUS);
  const hw = circleSpans(rr);
  for (let dy = -rr; dy <= rr; dy++) {
    const y = oy + dy;
    if (y < 0 || y >= st.H) continue;
    const h = hw[dy + rr];
    const x1 = Math.min(W - 1, ox + h);
    const base = y * W;
    if (sign > 0) for (let x = Math.max(0, ox - h); x <= x1; x++) det[base + x]++;
    else for (let x = Math.max(0, ox - h); x <= x1; x++) det[base + x]--;
  }
}

// ------------------------------------------------------------------------------------------ sources
function newRec(): SrcRec {
  return { team: -1, tile: -1, r: 0, dr: 0, circle: false, fp: null, inside: false, noShroud: false, applied: false, stamp: 0 };
}

/**
 * Bring one source up to date. `team < 0` (or no radius) means "contributes nothing now".
 * Unchanged sources cost a Map lookup and a few compares.
 */
export function syncSource(
  world: World,
  st: VisionState,
  key: number,
  team: number,
  tile: number,
  r: number,
  dr: number,
  circle: boolean,
  noShroud: boolean,
): void {
  const live = team >= 0 && tile >= 0 && (r > 0 || dr > 0);
  let rec = st.srcs.get(key);
  if (!rec) {
    if (!live) return;
    rec = newRec();
    st.srcs.set(key, rec);
  }
  rec.stamp = st.stamp;
  if (!live && !rec.applied) return;
  if (
    live &&
    rec.applied &&
    rec.team === team &&
    rec.tile === tile &&
    rec.r === r &&
    rec.dr === dr &&
    rec.circle === circle &&
    !(st.anyDirty && !circle && r > 0 && touchesDirty(st, tile, r))
  ) {
    return;
  }
  let fp: Int32Array | null = null;
  let inside = false;
  if (live) {
    const sm = st.shroud[team];
    inside = sm !== null && sm[tile] !== 0;
    if (r > 0 && !circle && !openArea(st, tile, r, team)) fp = getFootprint(st, tile, r, team);
    const tv = world.vision[team];
    paintVision(st, tv, team, tile, r, fp, inside, noShroud, 1);
    paintDetect(st, tv, tile, dr, 1);
  }
  if (rec.applied) {
    const old = world.vision[rec.team];
    paintVision(st, old, rec.team, rec.tile, rec.r, rec.fp, rec.inside, rec.noShroud, -1);
    paintDetect(st, old, rec.tile, rec.dr, -1);
  }
  rec.team = team;
  rec.tile = tile;
  rec.r = r;
  rec.dr = dr;
  rec.circle = circle;
  rec.fp = fp;
  rec.inside = inside;
  rec.noShroud = noShroud;
  rec.applied = live;
}

/** Remove sources whose entity disappeared (not stamped this update). */
export function sweepStale(world: World, st: VisionState): void {
  for (const [key, rec] of st.srcs) {
    if (rec.stamp === st.stamp) continue;
    if (rec.applied) {
      const tv = world.vision[rec.team];
      paintVision(st, tv, rec.team, rec.tile, rec.r, rec.fp, rec.inside, rec.noShroud, -1);
      paintDetect(st, tv, rec.tile, rec.dr, -1);
    }
    st.srcs.delete(key);
  }
}

/** Zero a team's counts; every record of that team is re-added on this update (§21.6 full rebuild). */
export function rebuildTeam(world: World, st: VisionState, team: number): void {
  const tv = world.vision[team];
  tv.visCount.fill(0);
  tv.detect.fill(0);
  for (const rec of st.srcs.values()) if (rec.team === team) rec.applied = false;
  st.full[team] = true;
  st.changed[team].length = 0;
  const sm = st.shroud[team];
  if (sm) {
    // Disciple mist: no terrain memory and no ghosts inside it (§15.2).
    const ex = tv.explored;
    for (let i = 0; i < sm.length; i++) if (sm[i]) ex[i] = 0;
    for (const [id, g] of tv.ghosts) if (sm[g.ty * st.W + g.tx]) tv.ghosts.delete(id);
  }
}

/** Tile index of a sub-unit position, clamped to the map. */
export function tileAt(st: VisionState, x: number, y: number): number {
  let tx = Math.floor(x / SUB_PER_TILE);
  let ty = Math.floor(y / SUB_PER_TILE);
  if (tx < 0) tx = 0;
  else if (tx >= st.W) tx = st.W - 1;
  if (ty < 0) ty = 0;
  else if (ty >= st.H) ty = st.H - 1;
  return ty * st.W + tx;
}
