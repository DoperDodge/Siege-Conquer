// Vision masks: Grace Veils (§5.1, §21.6 "a hard mask during grace") and the per-team shroud-mask
// provider registry (§15.2 hook point for Fog Disciples; the faction code registers later).
//
// Masks are applied while painting footprints, so whenever a mask changes the affected teams are
// rebuilt from scratch (masks change rarely: touchdown, weapons free, relaunch, Disciple anchors).

import { SUB_PER_TILE } from '../../math/fixed';
import { coreRadius } from '../systems/matchflow';
import type { World } from '../types';
import type { VisionState } from './state';

// ------------------------------------------------------------------------------------------ Grace Veils
/** Veils are up while cores are landing or in grace (§5.1); they shatter at weapons free (§5.2). */
export function veilsActive(world: World): boolean {
  return world.phase === 'grace' || world.phase === 'landing';
}

const sigScratch: number[] = [];

/**
 * Rebuild the veil mask if the set of veiled cores changed. Returns true when it changed (every team
 * must then be rebuilt). Tiles within coreRadius(world) of a core center belong to its veil; if two
 * different teams' veils overlap, the lower player id's veil keeps the tile (D-VIS-6).
 */
export function syncVeil(world: World, st: VisionState): boolean {
  const sig = sigScratch;
  sig.length = 0;
  if (veilsActive(world)) {
    for (const p of world.players) {
      if (!p.alive || !p.coreId) continue;
      const core = world.structures.get(p.coreId);
      if (!core || core.state === 'plan' || core.state === 'packed') continue;
      sig.push(core.id, core.x, core.y, p.team, p.id);
    }
  }
  if (sameNumbers(sig, st.veilSig)) return false;
  st.veilSig = sig.slice();
  st.veils = [];
  st.veilSeenBits.fill(0);
  if (sig.length === 0) {
    st.veilIdx = null;
    st.veilTeam = new Int16Array(1);
    return true;
  }
  const idx = st.veilIdx ?? new Uint8Array(st.W * st.H);
  idx.fill(0);
  const R = coreRadius(world);
  for (let k = 0; k < sig.length; k += 5) {
    st.veils.push({ coreId: sig[k], x: sig[k + 1], y: sig[k + 2], team: sig[k + 3], owner: sig[k + 4] });
    rasterVeil(st, idx, sig[k + 1], sig[k + 2], R, st.veils.length);
  }
  st.veilIdx = idx;
  st.veilTeam = new Int16Array(st.veils.length + 1);
  for (let k = 0; k < st.veils.length; k++) st.veilTeam[k + 1] = st.veils[k].team;
  return true;
}

/** Mark tiles whose center lies within R tiles of (cx, cy) (sub-units). */
function rasterVeil(st: VisionState, idx: Uint8Array, cx: number, cy: number, R: number, k: number): void {
  const rSub = R * SUB_PER_TILE;
  const r2 = rSub * rSub;
  const tx0 = Math.max(0, Math.floor((cx - rSub) / SUB_PER_TILE));
  const tx1 = Math.min(st.W - 1, Math.floor((cx + rSub) / SUB_PER_TILE));
  const ty0 = Math.max(0, Math.floor((cy - rSub) / SUB_PER_TILE));
  const ty1 = Math.min(st.H - 1, Math.floor((cy + rSub) / SUB_PER_TILE));
  const half = SUB_PER_TILE >> 1;
  for (let ty = ty0; ty <= ty1; ty++) {
    const dy = ty * SUB_PER_TILE + half - cy;
    for (let tx = tx0; tx <= tx1; tx++) {
      const dx = tx * SUB_PER_TILE + half - cx;
      if (dx * dx + dy * dy > r2) continue;
      const i = ty * st.W + tx;
      if (idx[i] === 0) idx[i] = k;
    }
  }
}

/** Is this tile inside another team's Grace Veil right now? */
export function veiledFor(st: VisionState | undefined, team: number, tile: number): boolean {
  if (!st || st.veilIdx === null) return false;
  const v = st.veilIdx[tile];
  return v !== 0 && st.veilTeam[v] !== team;
}

/**
 * Record veils first touched by each team's vision in world.cache.veilSeen (team → Set(coreId)) for
 * the minimap (§5.1 "a veil edge appears on a player's minimap only after ... has actually seen it").
 * Returns the newly seen veils so the caller can alert.
 */
export function syncVeilSeen(world: World, st: VisionState, onNew: (team: number, v: { coreId: number; x: number; y: number }) => void): void {
  const seen = (world.cache.veilSeen ??= []) as Set<number>[];
  for (let t = 0; t < st.teams; t++) {
    const bits = st.veilSeenBits[t];
    if (bits === 0) continue;
    const set = (seen[t] ??= new Set<number>());
    for (let k = 0; k < st.veils.length; k++) {
      if ((bits & (1 << k)) === 0) continue;
      const v = st.veils[k];
      if (set.has(v.coreId)) continue;
      set.add(v.coreId);
      onNew(t, v);
    }
  }
}

// ------------------------------------------------------------------------------------------ shroud masks (§15.2)
/** A per-team shroud mask contributed by faction code (Disciple mist, Censer Crawler, Fog Bank...). */
export interface ShroudMask {
  /** 1 byte per tile: 1 = shrouded for the team being asked about. Owned by the provider. */
  tiles: Uint8Array;
  /** Bump whenever `tiles` changes; vision rebuilds the team only when a version changes. */
  version: number;
  /** Vision radius cap for sources standing inside the mask (Fog Blind: 3 tiles). */
  insideCap: number;
}

/** Called once per team per vision update; return null when nothing is shrouded for that team. */
export type ShroudProvider = (world: World, team: number) => ShroudMask | null;

const providers: { id: string; fn: ShroudProvider }[] = [];

/** Register (or replace) a shroud-mask provider. Providers run in registration order. */
export function registerShroudProvider(id: string, fn: ShroudProvider): void {
  const i = providers.findIndex((p) => p.id === id);
  if (i >= 0) providers[i].fn = fn;
  else providers.push({ id, fn });
}

export function unregisterShroudProvider(id: string): void {
  const i = providers.findIndex((p) => p.id === id);
  if (i >= 0) providers.splice(i, 1);
}

const maskScratch: ShroudMask[] = [];

/**
 * Ask every provider for each team's mask. Teams whose combined mask changed are flagged for rebuild.
 * Several masks for one team are OR-ed into a per-team buffer (recomputed only on change).
 */
export function syncShroud(world: World, st: VisionState): void {
  for (let t = 0; t < st.teams; t++) {
    const masks = maskScratch;
    masks.length = 0;
    const sig = sigScratch;
    sig.length = 0;
    for (let k = 0; k < providers.length; k++) {
      const m = providers[k].fn(world, t);
      if (!m) continue;
      masks.push(m);
      sig.push(k, m.version, m.insideCap);
    }
    if (sameNumbers(sig, st.shroudSig[t])) continue;
    st.shroudSig[t] = sig.slice();
    st.rebuild[t] = true;
    if (masks.length === 0) {
      st.shroud[t] = null;
      st.shroudCap[t] = 0;
      continue;
    }
    let cap = masks[0].insideCap;
    if (masks.length === 1) {
      st.shroud[t] = masks[0].tiles;
    } else {
      const buf = (st.shroudBuf[t] ??= new Uint8Array(st.W * st.H));
      buf.fill(0);
      for (const m of masks) {
        cap = Math.min(cap, m.insideCap);
        for (let i = 0; i < buf.length; i++) buf[i] |= m.tiles[i];
      }
      st.shroud[t] = buf;
    }
    st.shroudCap[t] = cap;
  }
}

/** Is this tile shrouded for the team (a shroud provider's mask)? */
export function shroudedFor(st: VisionState | undefined, team: number, tile: number): boolean {
  const sm = st?.shroud[team];
  return !!sm && sm[tile] !== 0;
}

function sameNumbers(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
