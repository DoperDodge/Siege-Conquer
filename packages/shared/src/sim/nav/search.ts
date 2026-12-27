// Low-level grid searches (§21.6): bounded A* (refinement, short paths, partial fallbacks), bounded Dijkstra
// (cluster intra costs, flow fields) and a straight-line walkability test for path smoothing.
// Moves are 8-connected without corner cutting: a diagonal step needs both orthogonal tiles open.
// Step cost = cost of the entered tile (×√2 diagonally). All integer math; deterministic.
import { SUB_PER_TILE } from '../../math/fixed';
import type { World } from '../types';
import { DIAG_DEN, DIAG_NUM, H_SCALE, INF } from './consts';
import { parkedOn, PK_DUG, teamBlocked } from './grid';
import type { NavLayer, NavWorld } from './types';
// Imported constants snapshotted into module locals (hot loops; avoids live-binding getters).
const L_SUB_PER_TILE = SUB_PER_TILE;
const L_DIAG_NUM = DIAG_NUM;
const L_DIAG_DEN = DIAG_DEN;
const L_H_SCALE = H_SCALE;
const L_INF = INF;
const L_PK_DUG = PK_DUG;

const DX = [1, 0, -1, 0, 1, -1, -1, 1];
const DY = [0, 1, 0, -1, 1, 1, -1, -1];
const KEY_SHIFT = 262144; // 2^18 > max heuristic, so key = f·2^18 + h breaks ties toward the goal

/** What it costs to enter a tile that is closed (a wall to crush, §11.1, or to break); 0 = it stays closed. */
export type CrushFn = (i: number) => number;

/** What parked vehicles in the way cost on top. */
export interface ParkedCost {
  /** A tile taken up by one that can be shoved aside, or the gap between two that stand corner to corner. */
  shove: number;
  /** A tile taken up by one that has dug in. */
  dug: number;
  /** The gap between two of those. */
  gap: number;
}

/** Search bounds + options. Bounds are tile rect [x0, x1) × [y0, y1). */
export interface SearchOpts {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Team key for gates/veils (−1 = ignore team-conditional blockers). */
  tk: number;
  /** Max node expansions. */
  cap: number;
  /** On failure, return a path to the expanded node closest to the goal. */
  partial?: boolean;
  crush?: CrushFn | null;
  /** Null = never mind parked vehicles. */
  parked: ParkedCost | null;
}

export interface SearchResult {
  /** 0 = found, 1 = partial path to the closest node, −1 = nothing. */
  status: number;
  expansions: number;
  /** Tile the returned path ends at. */
  end: number;
}

const result: SearchResult = { status: -1, expansions: 0, end: -1 };

/**
 * Running count of search work (tile expansions; abstract expansions are weighted). The pathing system
 * measures it before/after each request to time-slice without a wall clock (§21.6).
 */
export const WORK = { n: 0 };

function octile(dx: number, dy: number): number {
  if (dx < 0) dx = -dx;
  if (dy < 0) dy = -dy;
  const mn = dx < dy ? dx : dy;
  const mx = dx < dy ? dy : dx;
  return (mx - mn) * L_H_SCALE + Math.floor((mn * L_H_SCALE * L_DIAG_NUM) / L_DIAG_DEN);
}

export function octileTiles(nav: NavWorld, a: number, b: number): number {
  const ax = a % nav.w;
  const bx = b % nav.w;
  return octile(ax - bx, (a - ax) / nav.w - (b - bx) / nav.w);
}

/** Step cost into tile i for this search (0 = not enterable). */
function enterCost(world: World, nav: NavWorld, layer: NavLayer, i: number, tk: number, crush: CrushFn | null | undefined): number {
  const c = layer.cost[i];
  if (c !== 0 && (tk < 0 || nav.tflags[i] === 0 || !teamBlocked(world, nav, i, tk))) return c;
  return crush ? crush(i) : 0;
}

/**
 * A* from `start` to `goal` inside the bounds. Writes the path (excluding start, including the end tile)
 * into nav.out. Returns a shared result object (copy fields before the next search).
 */
export function astar(world: World, nav: NavWorld, layer: NavLayer, start: number, goal: number, o: SearchOpts): SearchResult {
  const W = nav.w;
  const sid = ++nav.sid;
  const { g, parent, seen, closed, heap } = nav;
  const gx = goal % W;
  const gy = (goal - gx) / W;
  heap.clear();
  g[start] = 0;
  seen[start] = sid;
  parent[start] = -1;
  const sx = start % W;
  const h0 = octile(sx - gx, (start - sx) / W - gy);
  heap.push(h0 * KEY_SHIFT + h0, start);
  let best = start;
  let bestH = h0;
  let exp = 0;
  let found = false;
  const crush = o.crush;
  const tk = o.tk;
  const cost = layer.cost;
  const tflags = nav.tflags;
  const parked = o.parked;
  const marks = nav.parked;
  const now = world.tick * 4;
  // Fast path: plain cost lookup; team flags / crushing only where they apply.
  const open = (i: number): number => {
    const c = cost[i];
    if (c !== 0 && (tk < 0 || tflags[i] === 0)) return c;
    return enterCost(world, nav, layer, i, tk, crush);
  };
  const shut = (i: number): boolean => cost[i] === 0 || (tk >= 0 && tflags[i] !== 0 && teamBlocked(world, nav, i, tk));
  const x0 = o.x0;
  const y0 = o.y0;
  const x1 = o.x1;
  const y1 = o.y1;
  while (heap.size > 0) {
    const cur = heap.pop();
    if (closed[cur] === sid) continue;
    closed[cur] = sid;
    if (cur === goal) {
      found = true;
      break;
    }
    if (++exp > o.cap) break;
    const cx = cur % W;
    const cy = (cur - cx) / W;
    const gc = g[cur];
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX[d];
      const ny = cy + DY[d];
      if (nx < x0 || ny < y0 || nx >= x1 || ny >= y1) continue;
      const ni = ny * W + nx;
      if (closed[ni] === sid) continue;
      let c = open(ni);
      if (c === 0) continue;
      if (d >= 4) {
        if (shut(cy * W + nx) || shut(ny * W + cx)) continue;
        c = Math.floor((c * L_DIAG_NUM) / L_DIAG_DEN);
        if (parked) {
          const a = marks[cy * W + nx] - now;
          const b = marks[ny * W + cx] - now;
          if (a > 0 && b > 0) c += a === L_PK_DUG && b === L_PK_DUG ? parked.gap : parked.shove;
        }
      }
      if (parked && ni !== goal && marks[ni] > now) c += marks[ni] - now === L_PK_DUG ? parked.dug : parked.shove;
      const ng = gc + c;
      if (seen[ni] === sid && ng >= g[ni]) continue;
      seen[ni] = sid;
      g[ni] = ng;
      parent[ni] = cur;
      const h = octile(nx - gx, ny - gy);
      if (h < bestH) {
        bestH = h;
        best = ni;
      }
      heap.push((ng + h) * KEY_SHIFT + h, ni);
    }
  }
  result.expansions = exp;
  WORK.n += exp;
  let end = -1;
  if (found) {
    end = goal;
    result.status = 0;
  } else if (o.partial && best !== start) {
    end = best;
    result.status = 1;
  } else {
    result.status = -1;
  }
  result.end = end;
  const out = nav.out;
  out.length = 0;
  if (end >= 0) {
    for (let t = end; t !== start && t >= 0; t = parent[t]) out.push(t);
    out.reverse();
  }
  return result;
}

/**
 * Bounded Dijkstra seeded with (tile, dist) pairs. Forward: g = cost from the seeds; reverse: g = cost to
 * reach the seeds (step into the popped tile). Distances stay readable via distAt() until the next search.
 * Stops early once `stopTiles` (if given) have all been settled. Returns expansions.
 */
export function dijkstra(
  world: World,
  nav: NavWorld,
  layer: NavLayer,
  seeds: ArrayLike<number>,
  seedDist: ArrayLike<number>,
  nSeeds: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tk: number,
  reverse: boolean,
  stopTiles: ArrayLike<number> | null,
  nStop: number,
): number {
  const W = nav.w;
  const sid = ++nav.sid;
  const { g, seen, closed, heap } = nav;
  heap.clear();
  for (let s = 0; s < nSeeds; s++) {
    const t = seeds[s];
    const d = seedDist[s];
    if (seen[t] === sid && g[t] <= d) continue;
    seen[t] = sid;
    g[t] = d;
    heap.push(d, t);
  }
  let remaining = nStop;
  let exp = 0;
  while (heap.size > 0) {
    const cur = heap.pop();
    if (closed[cur] === sid) continue;
    closed[cur] = sid;
    exp++;
    if (stopTiles && remaining > 0) {
      for (let k = 0; k < nStop; k++) {
        if (stopTiles[k] === cur) {
          remaining--;
          break;
        }
      }
      if (remaining === 0) break;
    }
    const cx = cur % W;
    const cy = (cur - cx) / W;
    const gc = g[cur];
    const curCost = reverse ? enterCost(world, nav, layer, cur, tk, null) : 0;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX[d];
      const ny = cy + DY[d];
      if (nx < x0 || ny < y0 || nx >= x1 || ny >= y1) continue;
      const ni = ny * W + nx;
      if (closed[ni] === sid) continue;
      const nCost = enterCost(world, nav, layer, ni, tk, null);
      if (nCost === 0) continue;
      let c = reverse ? curCost : nCost;
      if (c === 0) continue;
      if (d >= 4) {
        if (enterCost(world, nav, layer, cy * W + nx, tk, null) === 0) continue;
        if (enterCost(world, nav, layer, ny * W + cx, tk, null) === 0) continue;
        c = Math.floor((c * L_DIAG_NUM) / L_DIAG_DEN);
      }
      const ng = gc + c;
      if (seen[ni] === sid && ng >= g[ni]) continue;
      seen[ni] = sid;
      g[ni] = ng;
      heap.push(ng, ni);
    }
  }
  WORK.n += exp;
  return exp;
}

/** Distance from the last dijkstra()/astar() (L_INF if not reached). */
export function distAt(nav: NavWorld, i: number): number {
  return nav.seen[i] === nav.sid ? nav.g[i] : L_INF;
}

/**
 * Can a ground unit walk the straight segment (ax,ay)→(bx,by) (sub-units)?
 * Tiles costlier than maxCost fail (keeps smoothing from cutting through mud a path avoided), and so do tiles taken
 * up by a parked vehicle.
 */
export function lineClear(world: World, nav: NavWorld, layer: NavLayer, tk: number, ax: number, ay: number, bx: number, by: number, maxCost: number): boolean {
  return closedOnLine(world, nav, layer, tk, ax, ay, bx, by, maxCost, true) < 0;
}

/**
 * The first tile on that segment that a unit can't walk on, or −1. Walks every tile the segment touches (grid traversal
 * with exact integer comparisons); exact corner crossings need both side tiles. Its first tile doesn't count.
 */
export function closedOnLine(world: World, nav: NavWorld, layer: NavLayer, tk: number, ax: number, ay: number, bx: number, by: number, maxCost: number, parked: boolean): number {
  let tx = Math.floor(ax / L_SUB_PER_TILE);
  let ty = Math.floor(ay / L_SUB_PER_TILE);
  const ex = Math.floor(bx / L_SUB_PER_TILE);
  const ey = Math.floor(by / L_SUB_PER_TILE);
  const dx = bx - ax;
  const dy = by - ay;
  const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const sy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const adx = dx < 0 ? -dx : dx;
  const ady = dy < 0 ? -dy : dy;
  let guard = Math.abs(ex - tx) + Math.abs(ey - ty) + 2;
  while ((tx !== ex || ty !== ey) && guard-- > 0) {
    // Distance (scaled) to the next vertical/horizontal grid line along the segment.
    const nextX = sx > 0 ? (tx + 1) * L_SUB_PER_TILE : tx * L_SUB_PER_TILE;
    const nextY = sy > 0 ? (ty + 1) * L_SUB_PER_TILE : ty * L_SUB_PER_TILE;
    const xNum = sx === 0 ? L_INF : Math.abs(nextX - ax);
    const yNum = sy === 0 ? L_INF : Math.abs(nextY - ay);
    // Compare xNum/adx vs yNum/ady without division.
    const lhs = sx === 0 ? L_INF : xNum * ady;
    const rhs = sy === 0 ? L_INF : yNum * adx;
    if (sx !== 0 && (sy === 0 || lhs < rhs)) {
      tx += sx;
    } else if (sy !== 0 && (sx === 0 || rhs < lhs)) {
      ty += sy;
    } else {
      // Exact corner: both side tiles must be open (no corner cutting).
      if (!lineTileOk(world, nav, layer, tk, maxCost, parked, tx + sx, ty)) return ty * nav.w + tx + sx;
      if (!lineTileOk(world, nav, layer, tk, maxCost, parked, tx, ty + sy)) return (ty + sy) * nav.w + tx;
      tx += sx;
      ty += sy;
    }
    if (!lineTileOk(world, nav, layer, tk, maxCost, parked, tx, ty)) return ty * nav.w + tx;
  }
  return -1;
}

function lineTileOk(world: World, nav: NavWorld, layer: NavLayer, tk: number, maxCost: number, parked: boolean, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= nav.w || y >= nav.h) return false;
  const i = y * nav.w + x;
  let c = layer.cost[i];
  if (c !== 0 && tk >= 0 && nav.tflags[i] !== 0 && teamBlocked(world, nav, i, tk)) c = 0;
  return c !== 0 && c <= maxCost && !(parked && parkedOn(nav, i, world.tick) > 0);
}
