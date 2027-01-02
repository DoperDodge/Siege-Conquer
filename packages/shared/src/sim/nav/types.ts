// Nav engine data model (§21.6). Everything here lives in world.cache.nav (derived, rebuildable data),
// except NavState, which is per-unit sim state stored in u.fx.nav (plain numbers/arrays → serializable).
import type { MoveClass } from '../../data/types';
import type { MinHeap } from './heap';

export type GroundMove = Exclude<MoveClass, 'air'>;

/** HPA* cluster (16×16 tiles): local regions (eager) + entrance nodes and intra costs (lazy). */
export interface Cluster {
  id: number;
  cx: number;
  cy: number;
  /** Tile bounds [x0, x1) × [y0, y1). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Entrance node count and node tiles. */
  n: number;
  tiles: Int32Array;
  /** intra[k * n + j] = cost k → j inside the cluster (−1 = not connected inside the cluster). */
  intra: Int32Array;
  /** Up to 2 inter-cluster edges per node (corner tiles sit on two borders): tile across (−1 = none). */
  inter: Int32Array;
  interCost: Int32Array;
  /** Unique build stamp (team-masked intra caches compare it). */
  version: number;
  /** Step cost if every tile is passable with the same cost (closed-form costs inside), else 0. */
  uniform: number;
  /** 4-connected passable regions inside the cluster → global component id. */
  regionCount: number;
  regionComp: Int32Array;
}

/** Hierarchical graph for one ground movement class (§21.6 HPA*). */
export interface HpaGraph {
  cw: number;
  ch: number;
  nc: number;
  clusters: Cluster[];
  /** Per tile: local entrance node index in its cluster, −1 = not a node. */
  nodeOf: Int8Array;
  /** Per tile: local region index in its cluster, 255 = blocked. */
  region: Uint8Array;
  /** Tile costs changed in these clusters since the last refresh. */
  dirty: Uint8Array;
  dirtyList: number[];
  /** Entrances/intra costs must be (re)built before use (lazy). */
  absDirty: Uint8Array;
  compDirty: boolean;
  compCount: number;
  /** Bumped on every change (flow fields compare it). */
  version: number;
  buildSeq: number;
  /** Team-masked intra matrices for clusters containing gates/veils: key = cluster·64 + teamKey. */
  teamIntra: Map<number, { ver: number; epoch: number; m: Int32Array }>;
  teamEpoch: number;
  /** Background warm-up cursor (cluster index) and "nothing left to build" flag. */
  warmCursor: number;
  warmDone: boolean;
}

/** Tile layer for one ground movement class. */
export interface NavLayer {
  move: GroundMove;
  idx: number;
  /** Blocked by Tank Traps (blocksVehiclesOnly). */
  vehicle: boolean;
  /** Step cost and speed percent per terrain id (0 = impassable). */
  terrainCost: Uint16Array;
  terrainPct: Uint8Array;
  /** Step cost per tile including structures (0 = blocked). */
  cost: Uint16Array;
  graph: HpaGraph | null;
}

/** Hierarchical flow field toward one goal region (§21.6), shared by a group order. */
export interface FlowField {
  key: number;
  layer: number;
  tk: number;
  /** Goal cluster and its local region the field leads into. */
  gc: number;
  gr: number;
  graphVersion: number;
  /** g.buildSeq when built: clusters rebuilt later have different node ids → treated as unknown (INF). */
  seq: number;
  epoch: number;
  built: number;
  lastUsed: number;
  /** Distance to the goal region per abstract node (cluster·MAX_NODES + k), INF = unknown/unreachable. */
  abs: Int32Array;
  /** Lazily built per-cluster tile distance fields (CLUSTER² entries, row-major in the cluster). */
  local: (Int32Array | null)[];
}

/** Where a way ends whose goal is closed to a team (a gate, a beam, walls too large to crush). */
export interface ClosedGoal {
  end: number;
  graphVersion: number;
  epoch: number;
  /** Until this tick it is good enough even if something has changed since. */
  until: number;
}

/** A Grace Veil disc (§5.1): core center (sub-units) and owner team key. */
export interface VeilDisc {
  x: number;
  y: number;
  tk: number;
}

export interface NavWorld {
  w: number;
  h: number;
  n: number;
  cw: number;
  ch: number;
  layers: (NavLayer | null)[];
  /** Effective terrain per tile (terrain + temp overrides). */
  eff: Uint8Array;
  /** Structure blocking kind per tile (see grid.ts BK_*). */
  kind: Uint8Array;
  /** Team-conditional flags per tile (TF_GATE, TF_VEIL, TF_BEAM). */
  tflags: Uint8Array;
  /** Grace Veil owner team key per tile (team + 1), valid while graceActive. */
  veilTeam: Int8Array;
  veils: VeilDisc[];
  veilR: number;
  /** Energy Barrier beams (§10.1): owner team key per tile (BEAM_ALL where two teams' beams cross), and what is marked. */
  beamTeam: Int8Array;
  beamTiles: number[];
  beamsRev: number;
  clusterGates: Int32Array;
  clusterVeils: Int32Array;
  clusterBeams: Int32Array;
  graceActive: boolean;
  veilSig: number;
  veilEpoch: number;
  veilCheckTick: number;
  mapVersion: number;
  tempTiles: Set<number>;
  tempSyncTick: number;

  // Low-level search scratch (shared, one search at a time).
  g: Int32Array;
  parent: Int32Array;
  seen: Int32Array;
  closed: Int32Array;
  sid: number;
  heap: MinHeap;
  stack: Int32Array;
  // Abstract search scratch.
  ag: Int32Array;
  apar: Int32Array;
  aseen: Int32Array;
  aclosed: Int32Array;
  asid: number;
  aheap: MinHeap;
  /** Reusable path output buffer. */
  out: number[];

  // Request queue (deterministic FIFO by request sequence): unit ids + the request seq they were queued with.
  queue: number[];
  queueSeq: number[];
  queueKey: number[];
  qhead: number;
  groupCount: Map<number, number>;
  refineQ: number[];
  seqTick: number;
  seqN: number;
  debt: number;

  flows: Map<number, FlowField>;
  /** Closed goals, so that a group sent to one pays for one search (key: see planner.ts `endKey`). */
  ends?: Map<number, ClosedGoal>;

  // Per-tick movement scratch: vehicle tile reservations (stamp = tick), unit tile buckets, infantry slots.
  resvId: Int32Array;
  resvTick: Int32Array;
  bucketHead: Int32Array;
  bucketTick: Int32Array;
  airHead: Int32Array;
  airTick: Int32Array;
  slotMask: Uint8Array;
  slotTick: Int32Array;
  /** Tiles taken up by ground vehicles that stand still, marked before paths are served (see `parkedOn`). */
  parked: Int32Array;

  /** Counters for perf tests / debug overlays. */
  stats: { expansions: number; served: number; flowsBuilt: number; rebuilt: number; lastTickExp: number };
}

/** Per-unit navigation state (u.fx.nav). Plain data only (snapshots serialize it). */
export interface NavState {
  active: boolean;
  /** Effective goal (sub-units): the requested goal or the closest reachable point. */
  gx: number;
  gy: number;
  /** Arrive when within this many sub-units of the goal (0 = default tolerance + infantry slotting). */
  arrive: number;
  force: boolean;
  /** Optional speed cap (sub/tick) for formations; 0 = none. */
  speedCap: number;
  queued: boolean;
  seq: number;
  qkey: number;
  /** 0 = straight to the goal (final approach / air), 1 = following u.path, 2 = following a flow field. */
  mode: number;
  /** Remaining abstract waypoints (tiles) to refine into u.path, from absI on. */
  abs: number[] | null;
  absI: number;
  /** Tile the refined path currently ends at (next refinement starts there). */
  refTail: number;
  refineQueued: boolean;
  flowKey: number;
  /** Current flow-field steering tile (−1 = none) and the tile it was computed from. */
  ft: number;
  ftFrom: number;
  /** Final request must not use a flow field (final approach or flow fallback). */
  noFlow: boolean;
  repaths: number;
  progD: number;
  progTick: number;
  /** Tile the unit was on when it last re-evaluated its steering (smoothing runs on tile change). */
  lastTile: number;
  /** The graph's version when it last looked whether its way is still open. */
  seen?: number;
  /** Infantry sub-cell tile chosen on arrival (−1 = none). */
  slotTile: number;
  waitTicks: number;
  /** Tick from which it may look for (another) way around a parked vehicle. */
  detourAt: number;
  /** Goal was replaced by the closest reachable point. */
  partial: boolean;
  /** Fliers: the way around an enemy's Grace Veil they are taking (1, -1 or 0 = none), and when they last touched it. */
  slide: number;
  slideTick: number;
}
