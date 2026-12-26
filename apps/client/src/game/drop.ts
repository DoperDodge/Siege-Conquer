// Orbital View helpers (§4.1–§4.3): where a Core may land, and turning a click into a pick the server will accept
// as it stands. The mask comes from the regenerated map (dropLandableMask, the same rule as the server's isLandable
// for the whole drop phase), cached per MatchInfo. Picks are the tile of the Core's centre (the drop_pick command);
// the mask is indexed by the Core's top-left tile, two tiles up and left of it.
//
// Spacing to other players' picks is not part of the mask on purpose (§4.3 rule 1: picks are secret), so a pick
// on blue ground can still be rerouted at the resolution ("CONTESTED DROP — REROUTED").
import { CORE_SIZE, PX_PER_TILE, dropLandableMask, hasMapDef, mapDef } from '@fallpoint/shared';
import type { DropView, MatchInfo, ViewSnapshot } from '@fallpoint/shared/net/index';

const HALF = CORE_SIZE / 2;
const masks = new WeakMap<MatchInfo, Uint8Array | null>();

export type OrbitPhase = 'drop' | 'landing';

/**
 * The Orbital View's two phases (§3.1): 'drop' (picking a spot) and 'landing' (the pods falling, §4.4), or null
 * outside them (the match proper, or a skipped drop).
 */
export function orbitPhase(v: Pick<ViewSnapshot, 'phase'> & { you: { drop: DropView | null } } | null | undefined): OrbitPhase | null {
  if (!v || !v.you.drop) return null;
  return v.phase === 'drop' ? 'drop' : v.phase === 'landing' ? 'landing' : null;
}

/** A pick as the Orbital View shows it: the Core-centre tile and whether it is locked in. */
export interface ShownPick {
  x: number;
  y: number;
  locked: boolean;
}

/**
 * Your pick as shown and sent: the last one sent this phase (ClientState.drop, ahead of the server by a round
 * trip), else the server's (after a reconnect); locked when either side says so.
 */
export function shownPick(local: ShownPick | null, drop: DropView | null | undefined, out: ShownPick = { x: 0, y: 0, locked: false }): ShownPick | null {
  if (local) {
    out.x = local.x;
    out.y = local.y;
    out.locked = local.locked || !!drop?.locked;
    return out;
  }
  if (!drop?.pick) return null;
  out.x = drop.pick.x;
  out.y = drop.pick.y;
  out.locked = drop.locked;
  return out;
}

/** The Core-centre tile for a world point: the tile corner nearest to it (the Core's centre sits on a corner). */
export function centreTileAt(wx: number, wy: number): { x: number; y: number } {
  return { x: Math.round(wx / PX_PER_TILE), y: Math.round(wy / PX_PER_TILE) };
}

/** 1 per top-left tile where a Core may land (null when the map isn't known to this build). */
export function dropMask(info: MatchInfo): Uint8Array | null {
  let m = masks.get(info);
  if (m === undefined) {
    m = hasMapDef(info.mapId) ? dropLandableMask(mapDef(info.mapId), info.terrain, info.sites) : null;
    masks.set(info, m);
  }
  return m;
}

/** A Core centred on tile (cx, cy) may land there. */
export function pickValid(info: MatchInfo, cx: number, cy: number): boolean {
  const m = dropMask(info);
  const tx = cx - HALF;
  const ty = cy - HALF;
  if (!m || tx < 0 || ty < 0 || tx >= info.mapW || ty >= info.mapH) return false;
  return m[ty * info.mapW + tx] === 1;
}

/**
 * The valid Core centre nearest to tile (cx, cy) (Euclidean, ties to the first found scanning ring by ring), or
 * null when nothing on the map is valid.
 */
export function nearestPick(info: MatchInfo, cx: number, cy: number): { x: number; y: number } | null {
  const m = dropMask(info);
  if (!m) return null;
  const W = info.mapW;
  const H = info.mapH;
  const x0 = Math.max(0, Math.min(W - 1, Math.round(cx))) - HALF;
  const y0 = Math.max(0, Math.min(H - 1, Math.round(cy))) - HALF;
  let best = -1;
  let bestD = Infinity;
  const maxR = Math.max(W, H);
  for (let r = 0; r < maxR; r++) {
    // Once a hit is known, rings farther than its distance can't beat it.
    if (best >= 0 && r * r > bestD) break;
    for (let dy = -r; dy <= r; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= H) continue;
      const step = Math.abs(dy) === r ? 1 : 2 * r;
      for (let dx = -r; dx <= r; dx += Math.max(1, step)) {
        const x = x0 + dx;
        if (x < 0 || x >= W || m[y * W + x] !== 1) continue;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = y * W + x;
        }
      }
    }
  }
  return best < 0 ? null : { x: (best % W) + HALF, y: Math.floor(best / W) + HALF };
}

/** A uniformly random valid Core centre (RANDOM SPOT), or null. `rand` returns 0 ≤ r < 1. */
export function randomPick(info: MatchInfo, rand: () => number = Math.random): { x: number; y: number } | null {
  const m = dropMask(info);
  if (!m) return null;
  let n = 0;
  for (let i = 0; i < m.length; i++) n += m[i];
  if (!n) return null;
  let k = Math.floor(rand() * n);
  for (let i = 0; i < m.length; i++) {
    if (!m[i]) continue;
    if (k-- === 0) return { x: (i % info.mapW) + HALF, y: Math.floor(i / info.mapW) + HALF };
  }
  return null;
}
