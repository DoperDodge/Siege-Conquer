// Hierarchical flow fields for group orders (§21.6: "one field serves 100 tanks"). A field leads into one
// (goal cluster, local region) for one movement class and team:
//  - abs: reverse Dijkstra over the HPA* abstract graph from the goal region's entrance nodes (bounded
//    by the group's extent);
//  - local: per-cluster tile distance fields seeded with the cluster's node distances, built lazily the
//    first time a unit stands in (or looks into) that cluster.
// A unit descends the field (strictly decreasing values → no loops) until it enters the goal region,
// then switches to an individual final-approach path. Fields are LRU-cached per (target cluster region,
// movement class, team).
import type { World } from '../types';
import { ABS_EXPANSION_COST, CLUSTER, FLOW_CACHE, FLOW_REFRESH_TICKS, INF, NODE_MASK, NODE_SHIFT } from './consts';
import { clusterOfTile, openFor, teamBlocked } from './grid';
import { ensureCluster, intraFor, openClusterCost, openCost } from './hpa';
import { WORK, dijkstra, distAt } from './search';
import type { FlowField, HpaGraph, NavLayer, NavWorld } from './types';
// Imported constants snapshotted into module locals (hot loops; avoids live-binding getters).
const L_NODE_SHIFT = NODE_SHIFT;
const L_NODE_MASK = NODE_MASK;
const L_INF = INF;
const L_CLUSTER = CLUSTER;

/** Flow/group key: (goal cluster, goal region, team key, layer). */
export function flowKeyOf(layerIdx: number, tk: number, gc: number, gr: number): number {
  return ((gc * 256 + gr) * 32 + tk) * 8 + layerIdx;
}

/** Usable cached field for this key (fresh, or stale but younger than FLOW_REFRESH_TICKS), else null. */
export function cachedFlow(world: World, nav: NavWorld, g: HpaGraph, key: number): FlowField | null {
  const ff = nav.flows.get(key);
  if (!ff) return null;
  const fresh = ff.graphVersion === g.version && ff.epoch === nav.veilEpoch;
  if (!fresh && world.tick - ff.built >= FLOW_REFRESH_TICKS) return null;
  ff.lastUsed = world.tick;
  return ff;
}

/**
 * Build (or rebuild) the field for `key`. `boundCost` limits the abstract Dijkstra (cost units): nodes
 * farther than that from the goal stay L_INF and units there fall back to individual paths.
 */
export function buildFlow(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, tk: number, key: number, gc: number, gr: number, boundCost: number): FlowField {
  ensureCluster(world, nav, layer, g, gc);
  const abs = new Int32Array(g.nc << L_NODE_SHIFT).fill(L_INF);
  const { aclosed, aheap } = nav;
  const asid = ++nav.asid;
  aheap.clear();
  const G = g.clusters[gc];
  for (let k = 0; k < G.n; k++) {
    const tile = G.tiles[k];
    if (g.region[tile] !== gr) continue;
    if (tk >= 0 && nav.tflags[tile] !== 0 && teamBlocked(world, nav, tile, tk)) continue;
    const v = (gc << L_NODE_SHIFT) | k;
    abs[v] = 0;
    aheap.push(0, v);
  }
  let exp = 0;
  while (aheap.size > 0) {
    const v = aheap.pop();
    if (aclosed[v] === asid) continue;
    aclosed[v] = asid;
    const d = abs[v];
    if (d > boundCost) break;
    exp++;
    const c = v >> L_NODE_SHIFT;
    const j = v & L_NODE_MASK;
    const cl = g.clusters[c];
    const n = cl.n;
    // Predecessors inside the cluster: k → j.
    const m = intraFor(world, nav, layer, g, c, tk);
    for (let k = 0; k < n; k++) {
      if (k === j) continue;
      const w = m[k * n + j];
      if (w < 0) continue;
      const u = (c << L_NODE_SHIFT) | k;
      const nd = d + w;
      if (aclosed[u] !== asid && nd < abs[u]) {
        abs[u] = nd;
        aheap.push(nd, u);
      }
    }
    // Predecessors across borders: the node on the other side steps into tile j.
    const stepCost = layer.cost[cl.tiles[j]];
    for (let e = 0; e < 2; e++) {
      const b = cl.inter[j * 2 + e];
      if (b < 0) continue;
      if (tk >= 0 && nav.tflags[b] !== 0 && teamBlocked(world, nav, b, tk)) continue;
      const c2 = clusterOfTile(nav, b);
      ensureCluster(world, nav, layer, g, c2);
      const k2 = g.nodeOf[b];
      if (k2 < 0) continue;
      const u = (c2 << L_NODE_SHIFT) | k2;
      const nd = d + stepCost;
      if (aclosed[u] !== asid && nd < abs[u]) {
        abs[u] = nd;
        aheap.push(nd, u);
      }
    }
  }
  WORK.n += exp * ABS_EXPANSION_COST;
  const ff: FlowField = {
    key,
    layer: layer.idx,
    tk,
    gc,
    gr,
    graphVersion: g.version,
    seq: g.buildSeq,
    epoch: nav.veilEpoch,
    built: world.tick,
    lastUsed: world.tick,
    abs,
    local: new Array(g.nc).fill(null),
  };
  nav.flows.delete(key);
  nav.flows.set(key, ff);
  evictFlows(nav);
  nav.stats.flowsBuilt++;
  return ff;
}

/** LRU eviction (ties → oldest insertion, Map order is deterministic). */
function evictFlows(nav: NavWorld): void {
  while (nav.flows.size > FLOW_CACHE) {
    let victim = -1;
    let oldest = Infinity;
    for (const [k, f] of nav.flows) {
      if (f.lastUsed < oldest) {
        oldest = f.lastUsed;
        victim = k;
      }
    }
    nav.flows.delete(victim);
  }
}

const seeds: number[] = [];
const seedDist: number[] = [];

function buildLocal(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, ff: FlowField, c: number): Int32Array {
  ensureCluster(world, nav, layer, g, c);
  const cl = g.clusters[c];
  const loc = new Int32Array(L_CLUSTER * L_CLUSTER).fill(L_INF);
  seeds.length = 0;
  seedDist.length = 0;
  // A cluster rebuilt after the field was built has new node ids: unknown here (followers repath).
  const valid = cl.version <= ff.seq;
  for (let k = 0; valid && k < cl.n; k++) {
    const d = ff.abs[(c << L_NODE_SHIFT) | k];
    if (d >= L_INF) continue;
    seeds.push(cl.tiles[k]);
    seedDist.push(d);
  }
  const uc = openClusterCost(nav, g, c, ff.tk);
  if (seeds.length > 0 && uc > 0) {
    // Open uniform cluster: min over seeds of the closed-form cost (no search).
    const W = nav.w;
    for (let y = cl.y0; y < cl.y1; y++) {
      for (let x = cl.x0; x < cl.x1; x++) {
        const i = y * W + x;
        let best = L_INF;
        for (let k = 0; k < seeds.length; k++) {
          const v = seedDist[k] + openCost(nav, i, seeds[k], uc);
          if (v < best) best = v;
        }
        loc[(y - cl.y0) * L_CLUSTER + (x - cl.x0)] = best;
      }
    }
  } else if (seeds.length > 0) {
    dijkstra(world, nav, layer, seeds, seedDist, seeds.length, cl.x0, cl.y0, cl.x1, cl.y1, ff.tk, true, null, 0);
    const W = nav.w;
    for (let y = cl.y0; y < cl.y1; y++) {
      for (let x = cl.x0; x < cl.x1; x++) loc[(y - cl.y0) * L_CLUSTER + (x - cl.x0)] = distAt(nav, y * W + x);
    }
  }
  ff.local[c] = loc;
  return loc;
}

/** Field value (cost to the goal region) at a tile; L_INF = unknown/unreachable. */
export function flowValue(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, ff: FlowField, tile: number): number {
  const c = clusterOfTile(nav, tile);
  const loc = ff.local[c] ?? buildLocal(world, nav, layer, g, ff, c);
  const cl = g.clusters[c];
  const x = tile % nav.w;
  const y = (tile - x) / nav.w;
  return loc[(y - cl.y0) * L_CLUSTER + (x - cl.x0)];
}

const DX = [1, 0, -1, 0, 1, -1, -1, 1];
const DY = [0, 1, 0, -1, 1, 1, -1, -1];

/** Steepest-descent neighbor of `tile` (8-connected, no corner cutting), or −1 at a minimum. */
export function flowStep(world: World, nav: NavWorld, layer: NavLayer, g: HpaGraph, ff: FlowField, tile: number): number {
  const W = nav.w;
  const x = tile % W;
  const y = (tile - x) / W;
  let best = -1;
  let bestV = flowValue(world, nav, layer, g, ff, tile);
  for (let d = 0; d < 8; d++) {
    const nx = x + DX[d];
    const ny = y + DY[d];
    if (nx < 0 || ny < 0 || nx >= W || ny >= nav.h) continue;
    const ni = ny * W + nx;
    if (!openFor(world, nav, layer, ni, ff.tk)) continue;
    if (d >= 4 && (!openFor(world, nav, layer, y * W + nx, ff.tk) || !openFor(world, nav, layer, ny * W + x, ff.tk))) continue;
    const v = flowValue(world, nav, layer, g, ff, ni);
    if (v < bestV) {
      bestV = v;
      best = ni;
    }
  }
  return best;
}

/** True if the tile is inside the field's goal region. */
export function inFlowGoal(nav: NavWorld, g: HpaGraph, ff: FlowField, tile: number): boolean {
  return clusterOfTile(nav, tile) === ff.gc && g.region[tile] === ff.gr;
}
