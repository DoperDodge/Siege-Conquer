// Hit testing against the client's view data (no Pixi): what's under the cursor / inside a box.
// Units are hit by a radius around their interpolated position (≈ half their sprite size), one that has made a wall of
// itself (§15.6) by that around each of its tiles, structures by their footprint. World coordinates are world px (16 per tile).
import { PX_PER_TILE, hasUnitDef, unitDef } from '@fallpoint/shared';
import { UF, rampartOf, type UnitView } from '@fallpoint/shared/net/index';
import type { GameClient, Relation } from './client';

export type OwnerFilter = 'any' | 'own' | 'selectable' | 'enemy';

export interface PickOptions {
  /** Which entities count (default 'any'). 'selectable' = own units with UF.SELECTABLE + own structures. */
  filter?: OwnerFilter;
  /** Consider units / structures / ghosts (defaults: units + structures, no ghosts). */
  units?: boolean;
  structures?: boolean;
  ghosts?: boolean;
  /** Extra pick slop in world px (touch uses ~4). */
  slop?: number;
  /** Frame time for interpolated positions (defaults to client.now()). */
  now?: number;
}

const DEFAULT_UNIT_RADIUS = 6;
const radiusCache = new Map<string, number>();

/** Pick radius in world px for a unit def (half its sprite canvas, at least 4). */
export function unitPickRadius(def: string): number {
  let r = radiusCache.get(def);
  if (r === undefined) {
    r = hasUnitDef(def) ? Math.max(4, Math.ceil(unitDef(def).sprite.size / 2)) : DEFAULT_UNIT_RADIUS;
    radiusCache.set(def, r);
  }
  return r;
}

function relationOk(rel: Relation, filter: OwnerFilter): boolean {
  switch (filter) {
    case 'any':
      return true;
    case 'own':
    case 'selectable':
      return rel === 'own';
    case 'enemy':
      return rel === 'enemy' || rel === 'neutral';
  }
}

const pos = { x: 0, y: 0 };

/**
 * Topmost entity id at a world point, or 0. Units win over structures (they're drawn above); among
 * units the closest centre wins; aircraft/commanders win over ground units at equal distance.
 * The ships of your own side come last: they hover over what they see to, yours on touch screens over
 * whatever you look at, and must not hide it (D-CLIENT-59).
 */
export function pickEntityAt(client: GameClient, wx: number, wy: number, opts: PickOptions = {}): number {
  const filter = opts.filter ?? 'any';
  const slop = opts.slop ?? 0;
  const now = opts.now ?? client.now();
  const view = client.view;
  if (!view) return 0;
  let ship = 0;
  let shipD = Infinity;
  if (opts.units !== false) {
    let best = 0;
    let bestD = Infinity;
    for (const u of view.units) {
      if (u.flags & UF.INSIDE) continue;
      if (filter === 'selectable' && !(u.flags & UF.SELECTABLE)) continue;
      const rel = client.relation(u.owner);
      if (!relationOk(rel, filter)) continue;
      if (!client.interpolatedPos(u.id, now, pos)) continue;
      const r = unitPickRadius(u.def) + slop;
      let d = (pos.x - wx) ** 2 + (pos.y - wy) ** 2;
      // The arms of a wall count a little less than its middle: whoever stands on one is hit there.
      for (const [tx, ty] of rampartOf(u)) d = Math.min(d, ((tx + 0.5) * PX_PER_TILE - wx) ** 2 + ((ty + 0.5) * PX_PER_TILE - wy) ** 2 + 0.5);
      if (d > r * r) continue;
      if (u.flags & UF.COMMANDER && (rel === 'own' || rel === 'ally')) {
        if (d < shipD) {
          shipD = d;
          ship = u.id;
        }
        continue;
      }
      const score = u.flags & (UF.AIR | UF.COMMANDER) ? d - 0.5 : d;
      if (score < bestD) {
        bestD = score;
        best = u.id;
      }
    }
    if (best) return best;
  }
  const tx = wx / PX_PER_TILE;
  const ty = wy / PX_PER_TILE;
  const s = slop / PX_PER_TILE;
  if (opts.structures !== false) {
    for (const st of view.structures) {
      if (st.state === 'packed' || !relationOk(client.relation(st.owner), filter)) continue; // packed: off the ground (a Core in flight)
      if (tx >= st.tx - s && tx < st.tx + st.w + s && ty >= st.ty - s && ty < st.ty + st.h + s) return st.id;
    }
  }
  if (opts.ghosts) {
    for (const g of view.ghosts) {
      if (!relationOk(client.relation(g.owner), filter)) continue;
      if (tx >= g.tx && tx < g.tx + g.w && ty >= g.ty && ty < g.ty + g.h) return g.id;
    }
  }
  return ship;
}

export interface RectOptions {
  /** Include the viewer's commander (Classic preset; Commander preset pilots it instead). Default false. */
  includeCommander?: boolean;
  /** Only units matching this predicate. */
  where?: (u: UnitView) => boolean;
  now?: number;
}

/**
 * Own selectable units whose interpolated centre lies inside the world-px rectangle (any corner order).
 * C&C box-select semantics: units only; structures are never box-selected.
 */
export function entitiesInRect(client: GameClient, x0: number, y0: number, x1: number, y1: number, opts: RectOptions = {}): number[] {
  const out: number[] = [];
  const view = client.view;
  if (!view) return out;
  const now = opts.now ?? client.now();
  const ax = Math.min(x0, x1);
  const bx = Math.max(x0, x1);
  const ay = Math.min(y0, y1);
  const by = Math.max(y0, y1);
  for (const u of view.units) {
    if (!(u.flags & UF.SELECTABLE)) continue;
    if (!opts.includeCommander && u.flags & UF.COMMANDER) continue;
    if (opts.where && !opts.where(u)) continue;
    if (!client.interpolatedPos(u.id, now, pos)) continue;
    if (pos.x >= ax && pos.x <= bx && pos.y >= ay && pos.y <= by) out.push(u.id);
  }
  return out;
}
