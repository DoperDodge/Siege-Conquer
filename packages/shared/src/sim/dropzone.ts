// Where a Core may land at the start of a match (§4.1, §4.2), from the generated map alone: the Orbital View shades
// valid ground blue and invalid ground red before anyone has landed. The client regenerates the map from its id and
// seed (D-CLIENT-1), so it can compute this without the server. At that moment only neutral sites occupy tiles,
// so this matches isLandable() for the whole drop phase (a test keeps the two in step). Spacing to other picks is
// deliberately not part of it: picks are secret (§4.3 rule 1).
import { CORE_SIZE, DROP_EDGE_MARGIN, DROP_NEUTRAL_EXCLUSION } from '../data/constants';
import { structureDef } from '../data/registry';
import { TERRAIN } from '../data/terrain';
import type { MapDef } from '../data/types';
import type { GeneratedSite } from '../mapgen/generate';

export interface SiteRect {
  tx: number;
  ty: number;
  w: number;
  h: number;
}

/** Footprints of generated neutral sites. */
export function siteRects(sites: readonly Pick<GeneratedSite, 'structure' | 'tx' | 'ty'>[]): SiteRect[] {
  return sites.map((s) => {
    const [w, h] = structureDef(s.structure).size;
    return { tx: s.tx, ty: s.ty, w, h };
  });
}

/**
 * 1 where a 4×4 Core can land with its top-left tile there at the start of a match, else 0 (row-major, one byte
 * per tile): landable terrain under all 16 tiles, the edge margin, no site footprint, the neutral exclusion around
 * sites and Aetherite nodes, and the map's no-drop zones.
 */
export function dropLandableMask(def: MapDef, terrain: ArrayLike<number>, sites: readonly Pick<GeneratedSite, 'structure' | 'tx' | 'ty'>[]): Uint8Array {
  const W = def.width;
  const H = def.height;
  const rects = siteRects(sites);
  // Blocked tiles (unlandable terrain or a site footprint), then a summed-area table for O(1) 4×4 windows.
  const bad = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) bad[i] = TERRAIN[terrain[i]]?.landable ? 0 : 1;
  for (const r of rects) {
    for (let y = Math.max(0, r.ty); y < Math.min(H, r.ty + r.h); y++) for (let x = Math.max(0, r.tx); x < Math.min(W, r.tx + r.w); x++) bad[y * W + x] = 1;
  }
  const S = new Int32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += bad[y * W + x];
      S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(W * H);
  const M = DROP_EDGE_MARGIN;
  const C = CORE_SIZE;
  for (let ty = M; ty + C <= H - M; ty++) {
    for (let tx = M; tx + C <= W - M; tx++) {
      const sum = S[(ty + C) * (W + 1) + tx + C] - S[ty * (W + 1) + tx + C] - S[(ty + C) * (W + 1) + tx] + S[ty * (W + 1) + tx];
      if (sum === 0) out[ty * W + tx] = 1;
    }
  }
  const E = DROP_NEUTRAL_EXCLUSION;
  const E2 = E * E;
  // Neutral exclusion: the gap between the Core's footprint and the site's.
  for (const r of rects) {
    for (let ty = Math.max(0, r.ty - C - E); ty <= Math.min(H - 1, r.ty + r.h + E); ty++) {
      for (let tx = Math.max(0, r.tx - C - E); tx <= Math.min(W - 1, r.tx + r.w + E); tx++) {
        const dx = Math.max(r.tx - (tx + C), tx - (r.tx + r.w), 0);
        const dy = Math.max(r.ty - (ty + C), ty - (r.ty + r.h), 0);
        if (dx * dx + dy * dy < E2) out[ty * W + tx] = 0;
      }
    }
  }
  // Aetherite nodes (3×3 ore overlays, not structures): from the node's centre tile to the Core's centre.
  for (const ns of def.neutralSites) {
    if (ns.type !== 'aetherite_node') continue;
    for (const at of Array.isArray(ns.at) ? ns.at : [ns.at]) {
      for (let ty = Math.max(0, at.y + 1 - C / 2 - E); ty <= Math.min(H - 1, at.y + 1 - C / 2 + E); ty++) {
        for (let tx = Math.max(0, at.x + 1 - C / 2 - E); tx <= Math.min(W - 1, at.x + 1 - C / 2 + E); tx++) {
          const dx = at.x + 1 - (tx + C / 2);
          const dy = at.y + 1 - (ty + C / 2);
          if (dx * dx + dy * dy < E2) out[ty * W + tx] = 0;
        }
      }
    }
  }
  // No-drop zones (their bounding boxes, like isLandable): the Core's centre may not fall inside.
  for (const z of def.noDropZones) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of z) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    for (let ty = Math.max(0, Math.ceil(minY - C / 2)); ty <= Math.min(H - 1, Math.floor(maxY - C / 2)); ty++) {
      for (let tx = Math.max(0, Math.ceil(minX - C / 2)); tx <= Math.min(W - 1, Math.floor(maxX - C / 2)); tx++) out[ty * W + tx] = 0;
    }
  }
  return out;
}

/** The Core's top-left tile for a pin on its centre tile (the drop pick is the centre, §4.3). */
export function coreTopLeft(cx: number, cy: number): { tx: number; ty: number } {
  return { tx: cx - CORE_SIZE / 2, ty: cy - CORE_SIZE / 2 };
}
