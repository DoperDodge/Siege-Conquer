// Placement geometry shared by controller, renderer (ghost drawing) and HUD (§9.1, §17.1 line
// placement, §17.4 phone lines). Footprint rules come from shared/net/placement.ts.
import { DEFENSES, PX_PER_TILE, structureDef } from '@fallpoint/shared';
import { footprintOf } from '@fallpoint/shared/net/index';
import { isEmitterDef } from './barriers';
import type { PlacementState } from './state';

/** Top-left tile of a footprint centred on a world point (world px). */
export function placementOrigin(defId: string, rot: number, wx: number, wy: number): { tx: number; ty: number } {
  const [w, h] = footprintOf(structureDef(defId), rot);
  return { tx: Math.round(wx / PX_PER_TILE - w / 2), ty: Math.round(wy / PX_PER_TILE - h / 2) };
}

/**
 * The building being placed whose reach is shown (turret range, a Core Tower's ring, a Mass Driver's shots): the one under
 * the cursor; on phones, where nothing hovers, the newest plan that waits for ✓.
 */
export function reachOf(pl: PlacementState): { def: string; tx: number; ty: number; w: number; h: number } | null {
  const p = pl.linePreview[0] ?? pl.preview;
  if (p) return p;
  const g = pl.ghosts[pl.ghosts.length - 1];
  if (!g) return null;
  const [w, h] = footprintOf(structureDef(g.def), g.rot);
  return { def: g.def, tx: g.tx, ty: g.ty, w, h };
}

/** Can this def rotate (4 pre-drawn orientations, §9.1 factories' exit side)? */
export function canRotate(defId: string): boolean {
  return structureDef(defId).sprite.rotations === 4;
}

/**
 * Footprint origins for a line of `defId` from origin (tx0, ty0) toward (tx1, ty1), stepping by the
 * footprint size. Straight lines follow the dominant axis; diagonal lines step both axes. Energy Barrier emitters
 * always make a straight fence: as far apart as a beam reaches, evenly spaced, one at each end (§10.1).
 */
export function lineOrigins(defId: string, rot: number, tx0: number, ty0: number, tx1: number, ty1: number, diagonal = false, max = 64): { tx: number; ty: number }[] {
  const [w, h] = footprintOf(structureDef(defId), rot);
  const dx = tx1 - tx0;
  const dy = ty1 - ty0;
  const out: { tx: number; ty: number }[] = [];
  if (isEmitterDef(defId)) {
    const east = Math.abs(dx) >= Math.abs(dy);
    const d = east ? dx : dy;
    const n = Math.abs(d) < 2 ? 0 : Math.min(max - 1, Math.ceil(Math.abs(d) / (DEFENSES.energyBarrierMaxGap + 1)));
    for (let i = 0; i <= n; i++) {
      const at = n === 0 ? 0 : Math.round((d * i) / n);
      out.push({ tx: tx0 + (east ? at : 0), ty: ty0 + (east ? 0 : at) });
    }
  } else if (diagonal) {
    const n = Math.min(max - 1, Math.max(Math.round(Math.abs(dx) / w), Math.round(Math.abs(dy) / h)));
    for (let i = 0; i <= n; i++) {
      const t = n === 0 ? 0 : i / n;
      out.push({ tx: tx0 + Math.round((dx * t) / w) * w, ty: ty0 + Math.round((dy * t) / h) * h });
    }
  } else if (Math.abs(dx) >= Math.abs(dy)) {
    const n = Math.min(max - 1, Math.round(Math.abs(dx) / w));
    for (let i = 0; i <= n; i++) out.push({ tx: tx0 + Math.sign(dx) * i * w, ty: ty0 });
  } else {
    const n = Math.min(max - 1, Math.round(Math.abs(dy) / h));
    for (let i = 0; i <= n; i++) out.push({ tx: tx0, ty: ty0 + Math.sign(dy) * i * h });
  }
  // Drop duplicates (diagonal rounding).
  return out.filter((p, i) => i === 0 || p.tx !== out[i - 1].tx || p.ty !== out[i - 1].ty);
}
