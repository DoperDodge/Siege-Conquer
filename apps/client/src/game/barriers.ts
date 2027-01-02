// What the client works out about Energy Barrier emitters (§10.1, D-CLIENT-42): the beams a planned one would hold, and
// why a standing one holds none. The rule itself is `barrierLines` in the shared placement code.
import { PX_PER_TILE, SUB_PER_TILE, hasStructureDef, structureDef } from '@fallpoint/shared';
import { barrierLines, type StructureView } from '@fallpoint/shared/net/index';
import type { GameClient } from './client';
import type { PlacementState } from './state';

export function isEmitterDef(defId: string): boolean {
  return hasStructureDef(defId) && !!structureDef(defId).flags?.includes('barrier');
}

/** From the middle of one tile to the middle of another, west to east or north to south, world px. */
export interface FenceLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** A beam that would stand; otherwise how far from a lone emitter a second one may be. */
  link: boolean;
}

/** The beams of the emitters being placed: under the cursor or along the dragged line, and plans not confirmed yet. */
export function fencePreview(client: GameClient, pl: PlacementState): FenceLine[] {
  const { info, view } = client;
  const out: FenceLine[] = [];
  if (!info || !view) return out;
  const next = pl.linePreview.length ? pl.linePreview : pl.preview ? [pl.preview] : [];
  const plans = pl.ghosts.concat(next.filter((p) => p.ok).map((p) => ({ def: p.def, tx: p.tx, ty: p.ty, rot: p.rot })));
  for (const p of plans) {
    if (!isEmitterDef(p.def)) continue;
    const lines = barrierLines(info, view, p.tx, p.ty, plans);
    const linked = lines.some((l) => l.link);
    for (const l of lines) {
      if (linked ? !l.link : l.n < 2) continue;
      const ends = [
        [p.tx, p.ty],
        [p.tx + l.dx * l.n, p.ty + l.dy * l.n],
      ];
      if (l.dx + l.dy < 0) ends.reverse();
      const px = (t: number) => (t + 0.5) * PX_PER_TILE;
      out.push({ x0: px(ends[0][0]), y0: px(ends[0][1]), x1: px(ends[1][0]), y1: px(ends[1][1]), link: l.link });
    }
  }
  return out;
}

/** Why your standing emitter holds no beam: no second one in line ('alone'), or there is one but the beam is 'down'. */
export function barrierTrouble(client: GameClient, s: StructureView): 'alone' | 'down' | null {
  const { info, view } = client;
  if (!info || !view || s.owner !== client.me || s.state !== 'active' || !isEmitterDef(s.def)) return null;
  const x = (s.tx + 0.5) * SUB_PER_TILE;
  const y = (s.ty + 0.5) * SUB_PER_TILE;
  for (const b of view.you.beams) if (b.owner === s.owner && ((b.x0 === x && b.y0 === y) || (b.x1 === x && b.y1 === y))) return null;
  return barrierLines(info, view, s.tx, s.ty).some((l) => l.link) ? 'down' : 'alone';
}
