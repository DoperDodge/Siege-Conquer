// Line of sight (§12.3, §21.6). Pure tile-grid geometry, no world state:
//  - per-tile LOS class bits (trees, hard blockers, cliff rims, high ground, smoke, tall grass, Bastion Walls),
//  - high-ground "depth" (Chebyshev distance to the nearest low-ground tile),
//  - symmetric recursive shadowcasting with integer (rational) slopes, elevation and blockers,
//  - plain circles (air units, revealers, detection) as precomputed row spans.
// Everything is integer math so footprints are bit-identical on every engine (§21.3).

import { VISION } from '../../data/constants';
import { T, TERRAIN } from '../../data/terrain';
import { isqrt } from '../../math/fixed';

// ------------------------------------------------------------------------------------------ LOS classes
/** Forest / rubber tree: blocks LOS unless the viewer stands in trees itself (§12.3). */
export const LOS_TREE = 1;
/** Hard blocker for every ground viewer (ruins, low-ground cliffs). */
export const LOS_BLOCK = 2;
/** Cliff rim on high ground: the edge high-ground viewers look over. */
export const LOS_RIM = 4;
/** High ground (elevation 1). Opaque for low-ground viewers (§12.3). */
export const LOS_HIGH = 8;
/** Smoke cloud (abilities): blocks ground LOS while it lasts (§12.3). */
export const LOS_SMOKE = 16;
/** Tall grass: infantry stealth (§12.6), not a LOS blocker. */
export const LOS_TALL = 32;
/** Bastion Wall (§15.6): blocks LOS for every ground viewer but its own side's. */
export const LOS_BASTION = 64;

/** Bits that can change what a footprint looks like (tall grass doesn't). */
export const LOS_SHAPE_BITS = LOS_TREE | LOS_BLOCK | LOS_RIM | LOS_HIGH | LOS_SMOKE | LOS_BASTION;

/** Largest radius a footprint may have (the local mark grid is 128×128). */
export const MAX_RADIUS = 63;

/** LOS class of one tile (smoke bit added separately). */
export function losClassOf(terrain: number, elevation: number): number {
  const t = TERRAIN[terrain];
  let c = elevation ? LOS_HIGH : 0;
  if (t?.blocksLOS) {
    if (terrain === T.Forest || terrain === T.RubberTree) c |= LOS_TREE;
    else if (t.cliff && elevation) c |= LOS_RIM;
    else c |= LOS_BLOCK;
  }
  if (t?.tallGrass) c |= LOS_TALL;
  return c;
}

/**
 * High-ground depth: for elevation-1 tiles, the Chebyshev distance to the nearest low-ground tile
 * (cliff rims are 1); 0 on low ground. Two-pass chamfer transform, capped at 255.
 */
export function computeHighDepth(elevation: Uint8Array, W: number, H: number, out: Uint8Array): void {
  for (let i = 0; i < W * H; i++) out[i] = elevation[i] ? 255 : 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let d = out[i];
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, out[i - 1] + 1);
      if (y > 0) {
        d = Math.min(d, out[i - W] + 1);
        if (x > 0) d = Math.min(d, out[i - W - 1] + 1);
        if (x < W - 1) d = Math.min(d, out[i - W + 1] + 1);
      }
      out[i] = d;
    }
  }
  for (let y = H - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      let d = out[i];
      if (d === 0) continue;
      if (x < W - 1) d = Math.min(d, out[i + 1] + 1);
      if (y < H - 1) {
        d = Math.min(d, out[i + W] + 1);
        if (x < W - 1) d = Math.min(d, out[i + W + 1] + 1);
        if (x > 0) d = Math.min(d, out[i + W - 1] + 1);
      }
      out[i] = d;
    }
  }
}

/** Opaque-bit mask for a viewer standing on a tile with LOS class `srcCls` (§12.3). */
export function opaqueMaskFor(srcCls: number): number {
  const high = (srcCls & LOS_HIGH) !== 0;
  const inTrees = (srcCls & LOS_TREE) !== 0;
  // Low ground: high ground is a wall (only its edge is seen). High ground: looks over its rims.
  let mask = LOS_BLOCK | LOS_SMOKE | LOS_BASTION | (high ? 0 : LOS_HIGH);
  // Units inside a forest see out of it (radius is capped to 2 instead, §12.3).
  if (!inTrees) mask |= LOS_TREE;
  return mask;
}

// ------------------------------------------------------------------------------------------ circles
const spanCache: Int16Array[] = [];

/** Half-widths of a radius-r disc: hw[dy + r] = max |dx| with dx² + dy² ≤ r² + r (rounder than r²). */
export function circleSpans(r: number): Int16Array {
  let s = spanCache[r];
  if (!s) {
    s = new Int16Array(2 * r + 1);
    const lim = r * r + r;
    for (let dy = -r; dy <= r; dy++) s[dy + r] = isqrt(lim - dy * dy);
    spanCache[r] = s;
  }
  return s;
}

/** Is (dx, dy) inside the radius-r disc used everywhere in vision? */
export function inDisc(dx: number, dy: number, r: number): boolean {
  return dx * dx + dy * dy <= r * r + r;
}

// ------------------------------------------------------------------------------------------ shadowcasting
// Module-level scan context (no closures / per-call allocation in the hot recursion). JS is
// single-threaded and computeLos is synchronous, so sharing it across worlds is safe.
const MARK_STRIDE = 128;
const MARK_OFF = 64;
let mark = new Uint32Array(MARK_STRIDE * MARK_STRIDE);
let markStamp = 0;
let out = new Int32Array(4096);
let outLen = 0;

let cCls: Uint8Array = new Uint8Array(0);
let cDepth: Uint8Array = new Uint8Array(0);
let cBastion: Int16Array | null = null;
let cSide = 0;
let cW = 0;
let cH = 0;
let cOx = 0;
let cOy = 0;
let cR = 0;
let cLim = 0;
let cMask = 0;
let cLow = false;
let cMaxDepth = 1;
// Quadrant transform: x = ox + col*qcx + row*qrx, y = oy + col*qcy + row*qry.
let qcx = 0;
let qrx = 0;
let qcy = 0;
let qry = 0;

const QUADRANTS: [number, number, number, number][] = [
  [1, 0, 0, -1], // north
  [1, 0, 0, 1], // south
  [0, 1, 1, 0], // east
  [0, -1, 1, 0], // west
];

function pushTile(i: number, dx: number, dy: number): void {
  const m = (dy + MARK_OFF) * MARK_STRIDE + dx + MARK_OFF;
  if (mark[m] === markStamp) return;
  mark[m] = markStamp;
  if (outLen === out.length) {
    const bigger = new Int32Array(out.length * 2);
    bigger.set(out);
    out = bigger;
  }
  out[outLen++] = i;
}

function reveal(dx: number, dy: number): void {
  if (dx * dx + dy * dy > cLim) return;
  const x = cOx + dx;
  const y = cOy + dy;
  if (x < 0 || y < 0 || x >= cW || y >= cH) return;
  const i = y * cW + x;
  // Low-ground viewers only see the cliff edge itself during the scan; the strip beyond is added after.
  if (cLow && (cCls[i] & LOS_HIGH) !== 0 && cDepth[i] > 1) return;
  pushTile(i, dx, dy);
}

function isWall(dx: number, dy: number): boolean {
  const x = cOx + dx;
  const y = cOy + dy;
  if (x < 0 || y < 0 || x >= cW || y >= cH) return true;
  const i = y * cW + x;
  const c = cCls[i] & cMask;
  // The viewer's own Bastion Walls are in nobody's way.
  return c !== 0 && (c !== LOS_BASTION || cBastion === null || cBastion[i] !== cSide);
}

/**
 * One row of symmetric shadowcasting (Albert Ford's algorithm) with slopes kept as integer fractions
 * start = sn/sd, end = en/ed (denominators > 0). Tiles are (depth d, column c) in quadrant space.
 */
function scan(d: number, sn: number, sd: number, en: number, ed: number): void {
  if (d > cR) return;
  const minC = Math.floor((2 * d * sn + sd) / (2 * sd)); // round_ties_up(d * start)
  const maxC = Math.ceil((2 * d * en - ed) / (2 * ed)); // round_ties_down(d * end)
  let prev = -1; // -1 none, 0 floor, 1 wall
  for (let c = minC; c <= maxC; c++) {
    const dx = c * qcx + d * qrx;
    const dy = c * qcy + d * qry;
    const wall = isWall(dx, dy);
    if (wall || (c * sd >= d * sn && c * ed <= d * en)) reveal(dx, dy);
    if (prev === 1 && !wall) {
      sn = 2 * c - 1;
      sd = 2 * d;
    }
    if (prev === 0 && wall) scan(d + 1, sn, sd, 2 * c - 1, 2 * d);
    prev = wall ? 1 : 0;
  }
  if (prev === 0) scan(d + 1, sn, sd, en, ed);
}

/** Low-ground viewers see `lowGroundSeeIntoHighTiles` tiles past the cliff edge (§12.3). */
function extendOntoHighGround(): void {
  for (let k = 1; k <= cMaxDepth - 1; k++) {
    const end = outLen;
    for (let j = 0; j < end; j++) {
      const i = out[j];
      if ((cCls[i] & LOS_HIGH) === 0 || cDepth[i] !== k) continue;
      const x = i % cW;
      const y = (i - x) / cW;
      for (let ny = y - 1; ny <= y + 1; ny++) {
        if (ny < 0 || ny >= cH) continue;
        for (let nx = x - 1; nx <= x + 1; nx++) {
          if (nx < 0 || nx >= cW) continue;
          const n = ny * cW + nx;
          if ((cCls[n] & LOS_HIGH) === 0 || cDepth[n] !== k + 1) continue;
          const dx = nx - cOx;
          const dy = ny - cOy;
          if (dx * dx + dy * dy > cLim) continue;
          pushTile(n, dx, dy);
        }
      }
    }
  }
}

/**
 * Exact tile LOS footprint of a ground viewer at tile `origin` with radius `r` (tiles):
 * shadowcasting over the LOS classes, then the low→high-ground edge strip. Returns a fresh,
 * exact-size array of tile indices (each once), in a deterministic order. The Bastion Walls of `side` (a team + 1, by
 * `bastion`: whose wall is on a tile) are no obstacle.
 */
export function computeLos(cls: Uint8Array, depth: Uint8Array, W: number, H: number, origin: number, r: number, bastion: Int16Array | null = null, side = 0): Int32Array {
  cCls = cls;
  cDepth = depth;
  cBastion = bastion;
  cSide = side;
  cW = W;
  cH = H;
  cOx = origin % W;
  cOy = (origin - cOx) / W;
  cR = Math.min(r, MAX_RADIUS);
  cLim = cR * cR + cR;
  const srcCls = cls[origin];
  cMask = opaqueMaskFor(srcCls);
  cLow = (srcCls & LOS_HIGH) === 0;
  cMaxDepth = 1 + VISION.lowGroundSeeIntoHighTiles;
  markStamp++;
  if (markStamp === 0xffffffff) {
    mark = new Uint32Array(MARK_STRIDE * MARK_STRIDE);
    markStamp = 1;
  }
  outLen = 0;
  pushTile(origin, 0, 0);
  for (const q of QUADRANTS) {
    qcx = q[0];
    qrx = q[1];
    qcy = q[2];
    qry = q[3];
    scan(1, -1, 1, 1, 1);
  }
  if (cLow) extendOntoHighGround();
  return out.slice(0, outLen);
}
