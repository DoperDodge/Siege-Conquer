// HPA* (§21.6): 16×16-tile clusters with entrance nodes. Per cluster we keep
//  - 4-connected local regions (eager, cheap) → global connected components (union-find over borders),
//    so "unreachable" checks are O(1) (diagonal steps need both orthogonal tiles open, so 8-connected
//    reachability equals 4-connected reachability);
//  - entrance nodes + intra-cluster costs (lazy: built on first use, rebuilt only when the cluster or a
//    neighbor changed). Team-conditional blockers (enemy gates, enemy Grace Veils) use per-team intra
//    matrices for the few clusters that contain them.
// All integer math, fixed iteration orders → deterministic.
import type { World } from '../types';
import { ABS_CAP, ABS_EXPANSION_COST, CLUSTER, DIAG_DEN, DIAG_NUM, ENTRANCE_SPLIT, INF, MAX_NODES, NODE_MASK, NODE_SHIFT } from './consts';
import { TF_BEAM, TF_GATE, clusterOfTile, clusterSensitive, teamBlocked } from './grid';
import { WORK, dijkstra, distAt, octileTiles } from './search';
import type { Cluster, HpaGraph, NavLayer, NavWorld } from './types';
// Imported constants snapshotted into module locals (hot loops; avoids live-binding getters).
const L_NODE_SHIFT = NODE_SHIFT;
const L_NODE_MASK = NODE_MASK;
const L_INF = INF;
const L_DIAG_NUM = DIAG_NUM;
const L_DIAG_DEN = DIAG_DEN;
const L_CLUSTER = CLUSTER;
const L_ABS_CAP = ABS_CAP;
const L_ABS_EXPANSION_COST = ABS_EXPANSION_COST;

// ------------------------------------------------------------------------------------------ creation
/** The layer's hierarchical graph, refreshed (dirty clusters → regions, components) before returning. */
export function getGraph(nav: NavWorld, layer: NavLayer): HpaGraph {
  let g = layer.graph;
  if (!g) {
    g = createGraph(nav, layer);
    layer.graph = g;
  }
  if (g.dirtyList.length > 0) refreshGraph(nav, layer, g);
  if (g.compDirty) rebuildComponents(nav, g);
  return g;
}

function createGraph(nav: NavWorld, layer: NavLayer): HpaGraph {
  const { cw, ch } = nav;
  const nc = cw * ch;
  const clusters: Cluster[] = [];
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      const x0 = cx * L_CLUSTER;
      const y0 = cy * L_CLUSTER;
      clusters.push({
        id: cy * cw + cx,
        cx,
        cy,
        x0,
        y0,
        x1: Math.min(nav.w, x0 + L_CLUSTER),
        y1: Math.min(nav.h, y0 + L_CLUSTER),
        n: 0,
        tiles: new Int32Array(MAX_NODES),
        intra: new Int32Array(0),
        inter: new Int32Array(MAX_NODES * 2).fill(-1),
        interCost: new Int32Array(MAX_NODES * 2),
        version: 0,
        uniform: 0,
        regionCount: 0,
        regionComp: new Int32Array(0),
      });
    }
  }
  const g: HpaGraph = {
    cw,
    ch,
    nc,
    clusters,
    nodeOf: new Int8Array(nav.n).fill(-1),
    region: new Uint8Array(nav.n).fill(255),
    dirty: new Uint8Array(nc),
    dirtyList: [],
    absDirty: new Uint8Array(nc).fill(1),
    compDirty: true,
    compCount: 0,
    version: 1,
    buildSeq: 0,
    teamIntra: new Map(),
    teamEpoch: nav.veilEpoch,
    warmCursor: 0,
    warmDone: false,
  };
  for (let c = 0; c < nc; c++) computeRegions(nav, layer, g, c);
  return g;
}

/** Apply tile-cost changes: recompute regions of changed clusters, mark them + neighbors for rebuild. */
function refreshGraph(nav: NavWorld, layer: NavLayer, g: HpaGraph): void {
  for (let i = 0; i < g.dirtyList.length; i++) {
    const c = g.dirtyList[i];
    g.dirty[c] = 0;
    computeRegions(nav, layer, g, c);
    const cl = g.clusters[c];
    g.absDirty[c] = 1;
    if (cl.cx > 0) g.absDirty[c - 1] = 1;
    if (cl.cx < g.cw - 1) g.absDirty[c + 1] = 1;
    if (cl.cy > 0) g.absDirty[c - g.cw] = 1;
    if (cl.cy < g.ch - 1) g.absDirty[c + g.cw] = 1;
  }
  g.dirtyList.length = 0;
  g.compDirty = true;
  g.version++;
  g.warmDone = false;
}

/**
 * Background warm-up: build dirty clusters in index order while `more()` allows (leftover path budget),
 * so later requests rarely pay for lazy builds. Returns true when every cluster is built.
 */
export function warmGraph(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, more: () => boolean): boolean {
  if (g.warmDone) return true;
  let scanned = 0;
  while (scanned < g.nc) {
    if (!more()) return false;
    const c = g.warmCursor;
    g.warmCursor = c + 1 === g.nc ? 0 : c + 1;
    scanned++;
    if (g.absDirty[c]) {
      ensureCluster(world, nav, layer, g, c);
      scanned = 0;
    }
  }
  g.warmDone = true;
  return true;
}

// ------------------------------------------------------------------------------------------ regions & components
/** 4-connected flood fill of the cluster's passable tiles (team blockers ignored). */
function computeRegions(nav: NavWorld, layer: NavLayer, g: HpaGraph, c: number): void {
  const W = nav.w;
  const cl = g.clusters[c];
  const reg = g.region;
  const cost = layer.cost;
  const stack = nav.stack;
  for (let y = cl.y0; y < cl.y1; y++) for (let x = cl.x0; x < cl.x1; x++) reg[y * W + x] = 255;
  let r = 0;
  for (let y = cl.y0; y < cl.y1; y++) {
    for (let x = cl.x0; x < cl.x1; x++) {
      const i0 = y * W + x;
      if (cost[i0] === 0 || reg[i0] !== 255) continue;
      reg[i0] = r;
      let sp = 0;
      stack[sp++] = i0;
      while (sp > 0) {
        const t = stack[--sp];
        const tx = t % W;
        const ty = (t - tx) / W;
        if (tx > cl.x0 && cost[t - 1] !== 0 && reg[t - 1] === 255) {
          reg[t - 1] = r;
          stack[sp++] = t - 1;
        }
        if (tx < cl.x1 - 1 && cost[t + 1] !== 0 && reg[t + 1] === 255) {
          reg[t + 1] = r;
          stack[sp++] = t + 1;
        }
        if (ty > cl.y0 && cost[t - W] !== 0 && reg[t - W] === 255) {
          reg[t - W] = r;
          stack[sp++] = t - W;
        }
        if (ty < cl.y1 - 1 && cost[t + W] !== 0 && reg[t + W] === 255) {
          reg[t + W] = r;
          stack[sp++] = t + W;
        }
      }
      r++;
    }
  }
  cl.regionCount = r;
}

function find(parent: Int32Array, a: number): number {
  while (parent[a] !== a) {
    parent[a] = parent[parent[a]];
    a = parent[a];
  }
  return a;
}

function union(parent: Int32Array, a: number, b: number): void {
  const ra = find(parent, a);
  const rb = find(parent, b);
  if (ra === rb) return;
  if (ra < rb) parent[rb] = ra;
  else parent[ra] = rb;
}

/** Global components = union-find over (cluster, region) pairs joined across cluster borders. */
function rebuildComponents(nav: NavWorld, g: HpaGraph): void {
  const W = nav.w;
  const base = new Int32Array(g.nc);
  let total = 0;
  for (let c = 0; c < g.nc; c++) {
    base[c] = total;
    total += g.clusters[c].regionCount;
  }
  const parent = new Int32Array(total);
  for (let i = 0; i < total; i++) parent[i] = i;
  const reg = g.region;
  for (let c = 0; c < g.nc; c++) {
    const cl = g.clusters[c];
    if (cl.cx < g.cw - 1) {
      const x = cl.x1 - 1;
      for (let y = cl.y0; y < cl.y1; y++) {
        const a = y * W + x;
        if (reg[a] !== 255 && reg[a + 1] !== 255) union(parent, base[c] + reg[a], base[c + 1] + reg[a + 1]);
      }
    }
    if (cl.cy < g.ch - 1) {
      const y = cl.y1 - 1;
      for (let x = cl.x0; x < cl.x1; x++) {
        const a = y * W + x;
        if (reg[a] !== 255 && reg[a + W] !== 255) union(parent, base[c] + reg[a], base[c + g.cw] + reg[a + W]);
      }
    }
  }
  const compOfRoot = new Int32Array(total).fill(-1);
  let next = 0;
  for (let c = 0; c < g.nc; c++) {
    const cl = g.clusters[c];
    const rc = new Int32Array(cl.regionCount);
    for (let r = 0; r < cl.regionCount; r++) {
      const root = find(parent, base[c] + r);
      if (compOfRoot[root] < 0) compOfRoot[root] = next++;
      rc[r] = compOfRoot[root];
    }
    cl.regionComp = rc;
  }
  g.compCount = next;
  g.compDirty = false;
}

/** Connected component of a tile for this layer (−1 = blocked). Graph must be fresh (getGraph). */
export function compOf(nav: NavWorld, g: HpaGraph, tile: number): number {
  const r = g.region[tile];
  if (r === 255) return -1;
  return g.clusters[clusterOfTile(nav, tile)].regionComp[r];
}

// ------------------------------------------------------------------------------------------ entrances & intra costs
const pairs: number[] = [];
/** Transitions per border: each cluster has room for MAX_NODES. */
const MAX_PAIRS = MAX_NODES / 4;

/**
 * Border transitions between cluster A and its east (south = false) or south (south = true) neighbor,
 * as flattened [tileInA, tileInB] pairs. Open runs shorter than ENTRANCE_SPLIT get one transition in
 * the middle, longer runs two (at the quarter points). A gate or an Energy Barrier beam is a run of its own: other
 * teams need the transitions beside it. Pure function of the tiles on both sides, so both clusters derive the same
 * transitions.
 */
function borderPairs(nav: NavWorld, layer: NavLayer, A: Cluster, south: boolean, out: number[]): void {
  out.length = 0;
  const W = nav.w;
  const cost = layer.cost;
  const len = south ? A.x1 - A.x0 : A.y1 - A.y0;
  let runStart = -1;
  let runKind = 0;
  for (let p = 0; p <= len; p++) {
    let kind = 0; // 0 closed, 1 open, 2 open for some teams only
    if (p < len) {
      const a = south ? (A.y1 - 1) * W + A.x0 + p : (A.y0 + p) * W + A.x1 - 1;
      const b = south ? a + W : a + 1;
      if (cost[a] !== 0 && cost[b] !== 0) kind = ((nav.tflags[a] | nav.tflags[b]) & (TF_GATE | TF_BEAM)) === 0 ? 1 : 2;
    }
    if (kind === runKind) continue;
    const r0 = runStart;
    const r1 = p - 1;
    const open = runKind !== 0;
    runStart = p;
    runKind = kind;
    if (!open) continue;
    const rl = r1 - r0 + 1;
    if (rl < ENTRANCE_SPLIT) pushPair(nav, A, south, r0 + (rl >> 1), out);
    else {
      pushPair(nav, A, south, r0 + (rl >> 2), out);
      pushPair(nav, A, south, r1 - (rl >> 2), out);
    }
  }
}

function pushPair(nav: NavWorld, A: Cluster, south: boolean, p: number, out: number[]): void {
  if (out.length >= MAX_PAIRS * 2) return; // (only a border chopped up into more openings than that)
  const W = nav.w;
  const a = south ? (A.y1 - 1) * W + A.x0 + p : (A.y0 + p) * W + A.x1 - 1;
  out.push(a, south ? a + W : a + 1);
}

function addNode(g: HpaGraph, layer: NavLayer, cl: Cluster, tile: number, across: number): void {
  let k = g.nodeOf[tile];
  if (k < 0) {
    k = cl.n++;
    cl.tiles[k] = tile;
    g.nodeOf[tile] = k;
  }
  const e = cl.inter[k * 2] < 0 ? 0 : 1;
  cl.inter[k * 2 + e] = across;
  cl.interCost[k * 2 + e] = layer.cost[across];
}

const seedT = new Int32Array(1);
const seedD = new Int32Array(1);

/** Build entrances + intra costs of a cluster if it is dirty (lazy, §21.6 "only affected clusters rebuild"). */
export function ensureCluster(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, c: number): void {
  if (!g.absDirty[c]) return;
  g.absDirty[c] = 0;
  const cl = g.clusters[c];
  for (let k = 0; k < cl.n; k++) g.nodeOf[cl.tiles[k]] = -1;
  cl.n = 0;
  cl.inter.fill(-1);
  // Fixed border order: N, W, E, S.
  if (cl.cy > 0) {
    borderPairs(nav, layer, g.clusters[c - g.cw], true, pairs);
    for (let i = 0; i < pairs.length; i += 2) addNode(g, layer, cl, pairs[i + 1], pairs[i]);
  }
  if (cl.cx > 0) {
    borderPairs(nav, layer, g.clusters[c - 1], false, pairs);
    for (let i = 0; i < pairs.length; i += 2) addNode(g, layer, cl, pairs[i + 1], pairs[i]);
  }
  if (cl.cx < g.cw - 1) {
    borderPairs(nav, layer, cl, false, pairs);
    for (let i = 0; i < pairs.length; i += 2) addNode(g, layer, cl, pairs[i], pairs[i + 1]);
  }
  if (cl.cy < g.ch - 1) {
    borderPairs(nav, layer, cl, true, pairs);
    for (let i = 0; i < pairs.length; i += 2) addNode(g, layer, cl, pairs[i], pairs[i + 1]);
  }
  cl.uniform = uniformCost(nav, layer, cl);
  cl.intra = intraMatrix(world, nav, layer, cl, -1);
  cl.version = ++g.buildSeq;
  nav.stats.rebuilt++;
}

/** Pairwise node costs inside the cluster for team key tk (−1 = ignore gates/veils). */
function intraMatrix(world: World, nav: NavWorld, layer: NavLayer, cl: Cluster, tk: number): Int32Array {
  const n = cl.n;
  const m = new Int32Array(n * n).fill(-1);
  const uc = tk < 0 ? cl.uniform : 0;
  if (uc > 0) {
    // Open cluster with one step cost everywhere: the optimal 8-connected cost is closed-form.
    for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) m[k * n + j] = openCost(nav, cl.tiles[k], cl.tiles[j], uc);
    return m;
  }
  for (let k = 0; k < n; k++) {
    const tile = cl.tiles[k];
    if (tk >= 0 && nav.tflags[tile] !== 0 && teamBlocked(world, nav, tile, tk)) continue;
    m[k * n + k] = 0;
    if (n === 1) continue;
    seedT[0] = tile;
    seedD[0] = 0;
    dijkstra(world, nav, layer, seedT, seedD, 1, cl.x0, cl.y0, cl.x1, cl.y1, tk, false, cl.tiles, n);
    for (let j = 0; j < n; j++) {
      if (j === k) continue;
      const d = distAt(nav, cl.tiles[j]);
      if (d < L_INF) m[k * n + j] = d;
    }
  }
  return m;
}

/**
 * Exact optimal cost between two tiles of an open uniform area (step cost uc, diagonal ⌊uc·√2⌋): what the
 * grid searches would find, without searching.
 */
export function openCost(nav: NavWorld, a: number, b: number, uc: number): number {
  const W = nav.w;
  let dx = (a % W) - (b % W);
  let dy = Math.floor(a / W) - Math.floor(b / W);
  if (dx < 0) dx = -dx;
  if (dy < 0) dy = -dy;
  const diag = dx < dy ? dx : dy;
  return (dx + dy - 2 * diag) * uc + diag * Math.floor((uc * L_DIAG_NUM) / L_DIAG_DEN);
}

/** Uniform step cost usable for team key tk in cluster c (0 = must search). */
export function openClusterCost(nav: NavWorld, g: HpaGraph, c: number, tk: number): number {
  const cl = g.clusters[c];
  if (cl.uniform === 0) return 0;
  return tk >= 0 && clusterSensitive(nav, c) ? 0 : cl.uniform;
}

/** The single step cost of a fully passable, uniform cluster, or 0. */
function uniformCost(nav: NavWorld, layer: NavLayer, cl: Cluster): number {
  const W = nav.w;
  const cost = layer.cost;
  const c0 = cost[cl.y0 * W + cl.x0];
  if (c0 === 0) return 0;
  for (let y = cl.y0; y < cl.y1; y++) {
    const row = y * W;
    for (let x = cl.x0; x < cl.x1; x++) if (cost[row + x] !== c0) return 0;
  }
  return c0;
}

/** Intra costs for team tk: the shared matrix unless the cluster holds gates or (during grace) veils. */
export function intraFor(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, c: number, tk: number): Int32Array {
  const cl = g.clusters[c];
  if (tk < 0 || !clusterSensitive(nav, c)) return cl.intra;
  if (g.teamEpoch !== nav.veilEpoch) {
    g.teamIntra.clear();
    g.teamEpoch = nav.veilEpoch;
  }
  const key = c * 64 + tk;
  const e = g.teamIntra.get(key);
  if (e && e.ver === cl.version && e.epoch === nav.veilEpoch) return e.m;
  const m = intraMatrix(world, nav, layer, cl, tk);
  g.teamIntra.set(key, { ver: cl.version, epoch: nav.veilEpoch, m });
  return m;
}

/** Tile of an abstract node id. */
export function nodeTile(g: HpaGraph, v: number): number {
  return g.clusters[v >> L_NODE_SHIFT].tiles[v & L_NODE_MASK];
}

// ------------------------------------------------------------------------------------------ abstract search
const startCost = new Int32Array(MAX_NODES);
const goalCost = new Int32Array(MAX_NODES);
const stopBuf = new Int32Array(MAX_NODES + 1);
const KEY = 262144; // 2^18 > max heuristic (cost units), so key = f·2^18 + h breaks ties toward the goal

/**
 * HPA* from tile s to tile t for team key tk. Writes abstract waypoints (node tiles, then t) into `out`
 * (excluding s). Each consecutive pair is either orthogonally adjacent (border crossing) or inside one
 * cluster (refined later with a bounded A*). Returns 0 = found, 1 = partial (closest node), −1 = none.
 */
export function hpaSearch(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, tk: number, s: number, t: number, out: number[]): number {
  out.length = 0;
  const cs = clusterOfTile(nav, s);
  const ct = clusterOfTile(nav, t);
  ensureCluster(world, nav, layer, g, cs);
  ensureCluster(world, nav, layer, g, ct);
  const A = g.clusters[cs];
  const B = g.clusters[ct];
  // Connect the start to its cluster's nodes (and directly to the goal if they share a cluster).
  let direct = L_INF;
  const ua = openClusterCost(nav, g, cs, tk);
  if (ua > 0) {
    for (let k = 0; k < A.n; k++) startCost[k] = openCost(nav, s, A.tiles[k], ua);
    if (cs === ct) direct = openCost(nav, s, t, ua);
  } else {
    for (let k = 0; k < A.n; k++) stopBuf[k] = A.tiles[k];
    let nStop = A.n;
    if (cs === ct) stopBuf[nStop++] = t;
    seedT[0] = s;
    seedD[0] = 0;
    dijkstra(world, nav, layer, seedT, seedD, 1, A.x0, A.y0, A.x1, A.y1, tk, false, stopBuf, nStop);
    for (let k = 0; k < A.n; k++) startCost[k] = distAt(nav, A.tiles[k]);
    if (cs === ct) direct = distAt(nav, t);
  }
  // Connect the goal cluster's nodes to the goal.
  const ub = openClusterCost(nav, g, ct, tk);
  if (ub > 0) {
    for (let k = 0; k < B.n; k++) goalCost[k] = openCost(nav, B.tiles[k], t, ub);
  } else {
    seedT[0] = t;
    seedD[0] = 0;
    dijkstra(world, nav, layer, seedT, seedD, 1, B.x0, B.y0, B.x1, B.y1, tk, true, B.tiles, B.n);
    for (let k = 0; k < B.n; k++) goalCost[k] = distAt(nav, B.tiles[k]);
  }

  const SN = g.nc << L_NODE_SHIFT;
  const GN = SN + 1;
  const asid = ++nav.asid;
  const { ag, apar, aseen, aclosed, aheap } = nav;
  aheap.clear();
  const h0 = octileTiles(nav, s, t);
  ag[SN] = 0;
  aseen[SN] = asid;
  apar[SN] = -1;
  aheap.push(h0 * KEY + h0, SN);
  let best = SN;
  let bestH = h0;
  let exp = 0;
  let found = false;
  const relax = (from: number, v: number, ng: number): void => {
    if (aclosed[v] === asid) return;
    if (aseen[v] === asid && ng >= ag[v]) return;
    aseen[v] = asid;
    ag[v] = ng;
    apar[v] = from;
    const h = v === GN ? 0 : octileTiles(nav, nodeTile(g, v), t);
    if (h < bestH) {
      bestH = h;
      best = v;
    }
    aheap.push((ng + h) * KEY + h, v);
  };
  while (aheap.size > 0) {
    const cur = aheap.pop();
    if (aclosed[cur] === asid) continue;
    aclosed[cur] = asid;
    if (cur === GN) {
      found = true;
      break;
    }
    if (++exp > L_ABS_CAP) break;
    const gc = ag[cur];
    if (cur === SN) {
      for (let k = 0; k < A.n; k++) if (startCost[k] < L_INF) relax(SN, (cs << L_NODE_SHIFT) | k, startCost[k]);
      if (direct < L_INF) relax(SN, GN, direct);
      continue;
    }
    const c = cur >> L_NODE_SHIFT;
    const k = cur & L_NODE_MASK;
    const cl = g.clusters[c];
    const n = cl.n;
    const m = intraFor(world, nav, layer, g, c, tk);
    for (let j = 0; j < n; j++) {
      if (j === k) continue;
      const w = m[k * n + j];
      if (w >= 0) relax(cur, (c << L_NODE_SHIFT) | j, gc + w);
    }
    for (let e = 0; e < 2; e++) {
      const b = cl.inter[k * 2 + e];
      if (b < 0) continue;
      if (tk >= 0 && nav.tflags[b] !== 0 && teamBlocked(world, nav, b, tk)) continue;
      const c2 = clusterOfTile(nav, b);
      ensureCluster(world, nav, layer, g, c2);
      const k2 = g.nodeOf[b];
      if (k2 < 0) continue;
      relax(cur, (c2 << L_NODE_SHIFT) | k2, gc + cl.interCost[k * 2 + e]);
    }
    if (c === ct && goalCost[k] < L_INF) relax(cur, GN, gc + goalCost[k]);
  }
  WORK.n += exp * L_ABS_EXPANSION_COST;
  const end = found ? GN : best;
  if (end === SN) return -1;
  for (let v = end; v !== SN && v >= 0; v = apar[v]) out.push(v === GN ? t : nodeTile(g, v));
  out.reverse();
  return found ? 0 : 1;
}
