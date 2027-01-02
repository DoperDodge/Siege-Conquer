// Tile layers per movement class (§21.6: "one nav grid per movement class"), kept in sync with terrain
// (§12.6 speed table, map.version, map.tempTerrain overrides), structures (world.occ + dirtyRects pushed by
// occupy()), Grace Veils (§5.1) and Energy Barrier beams (§10.1). Team-conditional blockers (gates, veils, beams)
// are flags checked per team.
import { structureDef } from '../../data/registry';
import { T, TERRAIN, terrainSpeedPct } from '../../data/terrain';
import { SUB_PER_TILE } from '../../math/fixed';
import { beams, beamsRev } from '../beams';
import { ramparts } from '../ramparts';
import { coreRadius } from '../systems/matchflow';
import type { World } from '../types';
import { CLUSTER, CLUSTER_SHIFT, COST_BASE, MAX_NODES } from './consts';
import { MinHeap } from './heap';
import type { GroundMove, NavLayer, NavState, NavWorld } from './types';
// Imported constants snapshotted into module locals (hot loops; avoids live-binding getters).
const L_SUB_PER_TILE = SUB_PER_TILE;
const L_CLUSTER_SHIFT = CLUSTER_SHIFT;

export const GROUND_MOVES: readonly GroundMove[] = ['foot', 'wheeled', 'tracked', 'hover', 'burrowed'];

export function moveIndex(m: GroundMove): number {
  switch (m) {
    case 'foot':
      return 0;
    case 'wheeled':
      return 1;
    case 'tracked':
      return 2;
    case 'hover':
      return 3;
    default:
      return 4;
  }
}

/** Team-conditional tile flags. */
export const TF_GATE = 1;
export const TF_VEIL = 2;
export const TF_BEAM = 4;
/** `beamTeam` of a tile where beams of two teams cross: closed to everybody. */
const BEAM_ALL = 127;

/** Structure blocking kinds per tile. */
export const BK_NONE = 0;
export const BK_SOLID = 1;
export const BK_VEHICLES = 2; // Tank Trap (§10.1): blocks wheeled/tracked/hover only
export const BK_GATE = 3; // Gate (§10.1): passable for owner + allies only

/** Ground vehicles that stand still: one that others can shove aside, and one that has dug in. */
export const PK_SHOVE = 1;
export const PK_DUG = 2;

/** Mark a tile as taken up by a parked vehicle. Marks are good for one tick: tick × 4 + PK_*. */
export function park(nav: NavWorld, i: number, tick: number, kind: number): void {
  const m = tick * 4 + kind;
  if (m > nav.parked[i]) nav.parked[i] = m;
}

/** What stands parked on tile `i` this tick (PK_*, 0 = nothing). */
export function parkedOn(nav: NavWorld, i: number, tick: number): number {
  const m = nav.parked[i] - tick * 4;
  return m > 0 ? m : 0;
}

const blockKindByDef = new Map<string, number>();

/** How a structure def blocks ground movement (cached per def id; pure function of data). */
export function blockKindOf(defId: string): number {
  let k = blockKindByDef.get(defId);
  if (k === undefined) {
    const d = structureDef(defId);
    if (d.flags?.includes('landmine')) k = BK_NONE;
    else if (d.gate) k = BK_GATE;
    else if (d.blocksVehiclesOnly) k = BK_VEHICLES;
    else k = BK_SOLID;
    blockKindByDef.set(defId, k);
  }
  return k;
}

/** Team key used by nav: 0 = neutral, team + 1 otherwise. */
export function teamKeyOf(world: World, owner: number): number {
  return owner < 0 ? 0 : world.players[owner].team + 1;
}

/**
 * Effective terrain of a tile (§12.6). map.terrain always holds the current terrain; map.tempTerrain is
 * its owner's bookkeeping (`base` = terrain restored at untilTick). Nav re-reads temp tiles every tick,
 * so ice bridges/craters apply even if their owner forgets to bump map.version (D-NAV-1).
 */
export function effectiveTerrainAt(world: World, i: number): number {
  return world.map.terrain[i];
}

// ------------------------------------------------------------------------------------------ creation
export function getNav(world: World): NavWorld {
  let nav = world.cache.nav as NavWorld | undefined;
  if (!nav || nav.w !== world.map.width || nav.h !== world.map.height) {
    nav = createNav(world);
    world.cache.nav = nav;
  }
  return nav;
}

function createNav(world: World): NavWorld {
  const w = world.map.width;
  const h = world.map.height;
  const n = w * h;
  const cw = Math.ceil(w / CLUSTER);
  const ch = Math.ceil(h / CLUSTER);
  const nAbs = cw * ch * MAX_NODES + 2;
  const nav: NavWorld = {
    w,
    h,
    n,
    cw,
    ch,
    layers: [null, null, null, null, null],
    eff: new Uint8Array(n),
    kind: new Uint8Array(n),
    tflags: new Uint8Array(n),
    veilTeam: new Int8Array(n),
    veils: [],
    veilR: 0,
    clusterGates: new Int32Array(cw * ch),
    clusterVeils: new Int32Array(cw * ch),
    clusterBeams: new Int32Array(cw * ch),
    beamTeam: new Int8Array(n),
    beamTiles: [],
    beamsRev: -1,
    graceActive: false,
    veilSig: -1,
    veilEpoch: 0,
    veilCheckTick: -1,
    mapVersion: world.map.version,
    tempTiles: new Set(),
    tempSyncTick: -1,
    g: new Int32Array(n),
    parent: new Int32Array(n),
    seen: new Int32Array(n),
    closed: new Int32Array(n),
    sid: 0,
    heap: new MinHeap(4096),
    stack: new Int32Array(CLUSTER * CLUSTER),
    ag: new Int32Array(nAbs),
    apar: new Int32Array(nAbs),
    aseen: new Int32Array(nAbs),
    aclosed: new Int32Array(nAbs),
    asid: 0,
    aheap: new MinHeap(1024),
    out: [],
    queue: [],
    queueSeq: [],
    queueKey: [],
    qhead: 0,
    groupCount: new Map(),
    refineQ: [],
    seqTick: -1,
    seqN: 0,
    debt: 0,
    flows: new Map(),
    resvId: new Int32Array(n),
    resvTick: new Int32Array(n).fill(-1),
    bucketHead: new Int32Array(n),
    bucketTick: new Int32Array(n).fill(-1),
    airHead: new Int32Array(n),
    airTick: new Int32Array(n).fill(-1),
    slotMask: new Uint8Array(n),
    slotTick: new Int32Array(n).fill(-1),
    parked: new Int32Array(n).fill(-1),
    stats: { expansions: 0, served: 0, flowsBuilt: 0, rebuilt: 0, lastTickExp: 0 },
  };
  for (let i = 0; i < n; i++) nav.eff[i] = effectiveTerrainAt(world, i);
  for (const i of world.map.tempTerrain.keys()) nav.tempTiles.add(i);
  for (let i = 0; i < n; i++) {
    const sid = world.occ[i];
    if (sid !== 0) setKind(world, nav, i, sid);
  }
  applyBeams(world, nav);
  // Everything pushed before creation is already reflected.
  if (world.cache.dirtyRects) world.cache.dirtyRects.length = 0;
  restoreQueue(world, nav);
  return nav;
}

/** Rebuild the FIFO from unit state if the cache was lost (snapshot restore): order = request sequence. */
function restoreQueue(world: World, nav: NavWorld): void {
  const pending: { id: number; seq: number; st: NavState }[] = [];
  for (const u of world.units.values()) {
    const st = u.fx.nav as NavState | undefined;
    if (st && st.queued) pending.push({ id: u.id, seq: st.seq, st });
  }
  pending.sort((a, b) => a.seq - b.seq || a.id - b.id);
  for (const p of pending) {
    nav.queue.push(p.id);
    nav.queueSeq.push(p.seq);
    nav.queueKey.push(p.st.qkey);
    nav.groupCount.set(p.st.qkey, (nav.groupCount.get(p.st.qkey) ?? 0) + 1);
  }
}

function setKind(world: World, nav: NavWorld, i: number, sid: number): void {
  const s = sid !== 0 ? world.structures.get(sid) : undefined;
  const k = s ? blockKindOf(s.def) : BK_NONE;
  const c = clusterOfTile(nav, i);
  const wasGate = (nav.tflags[i] & TF_GATE) !== 0;
  nav.kind[i] = k;
  if (k === BK_GATE) {
    nav.tflags[i] |= TF_GATE;
    if (!wasGate) nav.clusterGates[c]++;
  } else {
    nav.tflags[i] &= ~TF_GATE;
    if (wasGate) nav.clusterGates[c]--;
  }
}

export function clusterOfTile(nav: NavWorld, i: number): number {
  const x = i % nav.w;
  const y = (i - x) / nav.w;
  return (y >> L_CLUSTER_SHIFT) * nav.cw + (x >> L_CLUSTER_SHIFT);
}

// ------------------------------------------------------------------------------------------ layers
export function getLayer(world: World, move: GroundMove): NavLayer {
  const nav = syncNav(world);
  const idx = moveIndex(move);
  let layer = nav.layers[idx];
  if (!layer) {
    layer = createLayer(nav, move, idx);
    nav.layers[idx] = layer;
  }
  return layer;
}

function createLayer(nav: NavWorld, move: GroundMove, idx: number): NavLayer {
  const terrainCost = new Uint16Array(T.Count);
  const terrainPct = new Uint8Array(T.Count);
  for (let t = 0; t < T.Count; t++) {
    const pct = terrainSpeedPct(t, move);
    terrainPct[t] = pct;
    terrainCost[t] = pct > 0 ? Math.max(1, Math.floor(COST_BASE / pct)) : 0;
  }
  const layer: NavLayer = {
    move,
    idx,
    vehicle: move === 'wheeled' || move === 'tracked' || move === 'hover',
    terrainCost,
    terrainPct,
    cost: new Uint16Array(nav.n),
    graph: null,
  };
  for (let i = 0; i < nav.n; i++) layer.cost[i] = tileCost(nav, layer, i);
  return layer;
}

function tileCost(nav: NavWorld, layer: NavLayer, i: number): number {
  const c = layer.terrainCost[nav.eff[i]];
  if (c === 0) return 0;
  const k = nav.kind[i];
  if (k === BK_SOLID) return 0;
  if (k === BK_VEHICLES && layer.vehicle) return 0;
  return c;
}

/** Recompute one tile for every layer; marks HPA* clusters dirty where the cost changed. */
function retile(nav: NavWorld, i: number, teamFlagChanged: boolean): void {
  const c = clusterOfTile(nav, i);
  for (const layer of nav.layers) {
    if (!layer) continue;
    const nc = tileCost(nav, layer, i);
    if (nc !== layer.cost[i] || teamFlagChanged) {
      layer.cost[i] = nc;
      const g = layer.graph;
      if (g && !g.dirty[c]) {
        g.dirty[c] = 1;
        g.dirtyList.push(c);
      }
    }
  }
}

/** Mark a tile rectangle as changed (terrain edits by other systems; structures use occupy()). */
export function markRectDirty(world: World, tx: number, ty: number, w: number, h: number): void {
  const nav = getNav(world);
  applyRect(world, nav, tx, ty, w, h, true);
}

function applyRect(world: World, nav: NavWorld, tx: number, ty: number, w: number, h: number, terrainToo: boolean): void {
  const x0 = Math.max(0, tx);
  const y0 = Math.max(0, ty);
  const x1 = Math.min(nav.w, tx + w);
  const y1 = Math.min(nav.h, ty + h);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * nav.w + x;
      if (terrainToo) nav.eff[i] = effectiveTerrainAt(world, i);
      const oldGate = nav.tflags[i] & TF_GATE;
      setKind(world, nav, i, world.occ[i]);
      retile(nav, i, (nav.tflags[i] & TF_GATE) !== oldGate);
    }
  }
}

// ------------------------------------------------------------------------------------------ sync
/**
 * Bring the tile layers up to date: consume world.cache.dirtyRects (structures), diff terrain when
 * map.version changed, re-read temp-terrain tiles (once per tick), refresh Grace Veils.
 * Cheap when nothing changed, so it is safe to call from passable().
 */
export function syncNav(world: World): NavWorld {
  const nav = getNav(world);
  const rects = world.cache.dirtyRects as [number, number, number, number][] | undefined;
  if (rects && rects.length > 0) {
    for (let r = 0; r < rects.length; r++) {
      const q = rects[r];
      applyRect(world, nav, q[0], q[1], q[2], q[3], false);
    }
    rects.length = 0;
  }
  if (world.map.version !== nav.mapVersion) {
    nav.mapVersion = world.map.version;
    diffTerrain(world, nav);
  }
  if (nav.tempSyncTick !== world.tick) {
    nav.tempSyncTick = world.tick;
    syncTemp(world, nav);
  }
  if ((world.phase === 'grace') !== nav.graceActive || (nav.graceActive && nav.veilCheckTick !== world.tick)) {
    ensureVeil(world, nav);
  }
  if (nav.beamsRev !== beamsRev(world)) applyBeams(world, nav);
  return nav;
}

/** Turn the tiles of the standing Energy Barrier beams (§10.1) and of units that are walls (§15.6) into walls for the other teams. */
function applyBeams(world: World, nav: NavWorld): void {
  nav.beamsRev = beamsRev(world);
  const next = new Map<number, number>();
  for (const b of [...beams(world), ...ramparts(world)]) {
    const tk = b.team + 1;
    for (const i of b.tiles) {
      const other = next.get(i);
      next.set(i, other === undefined || other === tk ? tk : BEAM_ALL);
    }
  }
  for (const i of nav.beamTiles) {
    if (next.has(i)) continue;
    nav.tflags[i] &= ~TF_BEAM;
    nav.beamTeam[i] = 0;
    nav.clusterBeams[clusterOfTile(nav, i)]--;
    retile(nav, i, true);
  }
  for (const [i, tk] of next) {
    const had = (nav.tflags[i] & TF_BEAM) !== 0;
    if (had && nav.beamTeam[i] === tk) continue;
    if (!had) nav.clusterBeams[clusterOfTile(nav, i)]++;
    nav.tflags[i] |= TF_BEAM;
    nav.beamTeam[i] = tk;
    retile(nav, i, true);
  }
  nav.beamTiles = [...next.keys()];
}

function diffTerrain(world: World, nav: NavWorld): void {
  for (let i = 0; i < nav.n; i++) {
    const e = effectiveTerrainAt(world, i);
    if (e !== nav.eff[i]) {
      nav.eff[i] = e;
      retile(nav, i, false);
    }
  }
}

function syncTemp(world: World, nav: NavWorld): void {
  const tt = world.map.tempTerrain;
  const terrain = world.map.terrain;
  for (const i of tt.keys()) {
    nav.tempTiles.add(i);
    if (nav.eff[i] !== terrain[i]) {
      nav.eff[i] = terrain[i];
      retile(nav, i, false);
    }
  }
  if (nav.tempTiles.size === tt.size) return;
  // Tiles whose temporary terrain ended (entry removed): pick up the restored terrain.
  for (const i of nav.tempTiles) {
    if (tt.has(i)) continue;
    nav.tempTiles.delete(i);
    if (nav.eff[i] !== terrain[i]) {
      nav.eff[i] = terrain[i];
      retile(nav, i, false);
    }
  }
}

// ------------------------------------------------------------------------------------------ Grace Veil (§5.1)
function veilSignature(world: World): number {
  let h = coreRadius(world) | 0;
  for (const p of world.players) {
    if (!p.alive || !p.coreId) continue;
    const c = world.structures.get(p.coreId);
    if (!c) continue;
    h = (Math.imul(h, 31) + c.id) | 0;
    h = (Math.imul(h, 31) + c.tx * 4099 + c.ty) | 0;
    h = (Math.imul(h, 31) + p.team) | 0;
  }
  return h;
}

/** Rebuild veil masks when grace starts/ends or a core changes during grace. */
export function ensureVeil(world: World, nav: NavWorld): void {
  nav.veilCheckTick = world.tick;
  const grace = world.phase === 'grace';
  if (!grace) {
    if (nav.graceActive) {
      nav.graceActive = false;
      nav.veilEpoch++;
    }
    return;
  }
  const sig = veilSignature(world);
  if (nav.graceActive && sig === nav.veilSig) return;
  nav.graceActive = true;
  nav.veilSig = sig;
  nav.veilEpoch++;
  for (let i = 0; i < nav.n; i++) nav.tflags[i] &= ~TF_VEIL;
  nav.veilTeam.fill(0);
  nav.clusterVeils.fill(0);
  nav.veils.length = 0;
  const r = coreRadius(world);
  nav.veilR = r * L_SUB_PER_TILE;
  const rSub = r * L_SUB_PER_TILE;
  const r2 = rSub * rSub;
  for (const p of world.players) {
    if (!p.alive || !p.coreId) continue;
    const core = world.structures.get(p.coreId);
    if (!core) continue;
    const tk = p.team + 1;
    nav.veils.push({ x: core.x, y: core.y, tk });
    const ctx = Math.floor(core.x / L_SUB_PER_TILE);
    const cty = Math.floor(core.y / L_SUB_PER_TILE);
    for (let ty = Math.max(0, cty - r - 1); ty <= Math.min(nav.h - 1, cty + r + 1); ty++) {
      for (let tx = Math.max(0, ctx - r - 1); tx <= Math.min(nav.w - 1, ctx + r + 1); tx++) {
        const dx = tx * L_SUB_PER_TILE + L_SUB_PER_TILE / 2 - core.x;
        const dy = ty * L_SUB_PER_TILE + L_SUB_PER_TILE / 2 - core.y;
        if (dx * dx + dy * dy > r2) continue;
        const i = ty * nav.w + tx;
        if ((nav.tflags[i] & TF_VEIL) === 0) nav.clusterVeils[clusterOfTile(nav, i)]++;
        nav.tflags[i] |= TF_VEIL;
        nav.veilTeam[i] = tk;
      }
    }
  }
}

// ------------------------------------------------------------------------------------------ passability
/** Is a tile blocked for this team by an enemy gate, an enemy beam or (during grace) an enemy veil? */
export function teamBlocked(world: World, nav: NavWorld, i: number, tk: number): boolean {
  const f = nav.tflags[i];
  if (f === 0) return false;
  if ((f & TF_GATE) !== 0) {
    const s = world.structures.get(world.occ[i]);
    if (s && teamKeyOf(world, s.owner) !== tk) return true;
  }
  if ((f & TF_BEAM) !== 0 && nav.beamTeam[i] !== tk) return true;
  if ((f & TF_VEIL) !== 0 && nav.graceActive && nav.veilTeam[i] !== tk) return true;
  return false;
}

/** Ground passability for a layer + team (tk < 0 = ignore team-conditional blockers). */
export function openFor(world: World, nav: NavWorld, layer: NavLayer, i: number, tk: number): boolean {
  if (layer.cost[i] === 0) return false;
  return tk < 0 || nav.tflags[i] === 0 || !teamBlocked(world, nav, i, tk);
}

/** Does this cluster need team-masked intra costs (gates, beams, or veils during grace)? */
export function clusterSensitive(nav: NavWorld, c: number): boolean {
  return nav.clusterGates[c] > 0 || nav.clusterBeams[c] > 0 || (nav.graceActive && nav.clusterVeils[c] > 0);
}

/** Is the tile thin ice / lava etc. — terrain def of the effective terrain. */
export function terrainDefAt(nav: NavWorld, i: number) {
  return TERRAIN[nav.eff[i]];
}

export function tileOfSub(nav: NavWorld, x: number, y: number): number {
  let tx = Math.floor(x / L_SUB_PER_TILE);
  let ty = Math.floor(y / L_SUB_PER_TILE);
  if (tx < 0) tx = 0;
  else if (tx >= nav.w) tx = nav.w - 1;
  if (ty < 0) ty = 0;
  else if (ty >= nav.h) ty = nav.h - 1;
  return ty * nav.w + tx;
}

export function tileCenterX(nav: NavWorld, i: number): number {
  return (i % nav.w) * L_SUB_PER_TILE + (L_SUB_PER_TILE >> 1);
}

export function tileCenterY(nav: NavWorld, i: number): number {
  return Math.floor(i / nav.w) * L_SUB_PER_TILE + (L_SUB_PER_TILE >> 1);
}

/**
 * Nearest tile (Chebyshev rings, then Euclidean within the ring) accepted by `ok`, or −1.
 * Ring order and in-ring tie-breaking are fixed → deterministic.
 * (offX, offY) is where in the first tile the distance is measured from, in sub-units from its middle.
 */
export function spiralFind(nav: NavWorld, from: number, maxR: number, ok: (i: number) => boolean, offX = 0, offY = 0): number {
  const fx = from % nav.w;
  const fy = (from - fx) / nav.w;
  if (ok(from)) return from;
  for (let r = 1; r <= maxR; r++) {
    let best = -1;
    let bestD = Infinity;
    const y0 = fy - r;
    const y1 = fy + r;
    for (let y = y0; y <= y1; y++) {
      if (y < 0 || y >= nav.h) continue;
      const edgeRow = y === y0 || y === y1;
      const step = edgeRow ? 1 : 2 * r;
      for (let x = fx - r; x <= fx + r; x += step) {
        if (x < 0 || x >= nav.w) continue;
        const i = y * nav.w + x;
        const d = ((x - fx) * L_SUB_PER_TILE - offX) ** 2 + ((y - fy) * L_SUB_PER_TILE - offY) ** 2;
        if (d < bestD && ok(i)) {
          bestD = d;
          best = i;
        }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}
