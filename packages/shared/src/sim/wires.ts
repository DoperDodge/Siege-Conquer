// The links between two Power Nodes (§8.5) as lines on the ground, and who stands on one (§15.5 Live Wires).
import { structureDef } from '../data/registry';
import { SUB_PER_TILE, isqrt } from '../math/fixed';
import { ensureGrids, isPowered } from './grid';
import type { Structure, World } from './types';

/** Two nodes of one player that are linked. */
export interface Wire {
  a: Structure;
  b: Structure;
}

/** A player's wires, and which of them come within a tile of each tile. Good for as long as the Grids stay the same. */
interface Wires {
  of: object;
  near: Map<number, Wire[]>;
}

/** Nothing on the ground is wider than this, from its middle. */
const REACH = SUB_PER_TILE;

/** Is (x, y) within `r` sub-units of the line from one node's middle to the other's? */
function touches(w: Wire, x: number, y: number, r: number): boolean {
  const [dx, dy, px, py] = [w.b.x - w.a.x, w.b.y - w.a.y, x - w.a.x, y - w.a.y];
  const len2 = dx * dx + dy * dy;
  const along = px * dx + py * dy;
  if (along <= 0) return px * px + py * py <= r * r;
  if (along >= len2) return (px - dx) ** 2 + (py - dy) ** 2 <= r * r;
  return Math.abs(px * dy - py * dx) <= r * isqrt(len2);
}

function wiresOf(world: World, pid: number): Wires {
  const { grids } = ensureGrids(world);
  const all = (world.cache.wires ??= new Map<number, Wires>()) as Map<number, Wires>;
  let ws = all.get(pid);
  if (ws?.of === grids) return ws;
  ws = { of: grids, near: new Map() };
  all.set(pid, ws);
  const { width: W, height: H } = world.map;
  for (const g of grids.values()) {
    if (g.owner !== pid) continue;
    for (const a of g.members) {
      if (!structureDef(a.def).node) continue;
      for (const id of a.links) {
        const b = id > a.id ? world.structures.get(id) : undefined; // each link once
        if (!b || b.gridId !== a.gridId || !structureDef(b.def).node) continue;
        const w: Wire = { a, b };
        const tile = (v: number) => Math.floor(v / SUB_PER_TILE);
        for (let ty = Math.max(0, tile(Math.min(a.y, b.y)) - 2); ty <= Math.min(H - 1, tile(Math.max(a.y, b.y)) + 2); ty++) {
          for (let tx = Math.max(0, tile(Math.min(a.x, b.x)) - 2); tx <= Math.min(W - 1, tile(Math.max(a.x, b.x)) + 2); tx++) {
            if (!touches(w, (tx + 0.5) * SUB_PER_TILE, (ty + 0.5) * SUB_PER_TILE, 2 * REACH)) continue;
            const list = ws.near.get(ty * W + tx);
            if (list) list.push(w);
            else ws.near.set(ty * W + tx, [w]);
          }
        }
      }
    }
  }
  return ws;
}

/** The wire of this player's, with power on it, that somebody at (x, y) stands on: closer to it than `r` (a tile at most). */
export function liveWireAt(world: World, pid: number, x: number, y: number, r: number): Wire | undefined {
  const list = wiresOf(world, pid).near.get(Math.floor(y / SUB_PER_TILE) * world.map.width + Math.floor(x / SUB_PER_TILE));
  return list?.find((w) => isPowered(world, w.a) && isPowered(world, w.b) && touches(w, x, y, Math.min(r, REACH)));
}
