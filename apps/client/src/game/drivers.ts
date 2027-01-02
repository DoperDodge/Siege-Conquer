// What the client works out about Mass Drivers (§8.5.7, D-CLIENT-43): where bundles go, what one being placed would send
// or catch, and what a selected one is doing. The rules themselves are the simulation's (sim/drivers.ts).
import { MASS_DRIVER, MILLI, PX_PER_TILE, SUB_PER_TILE, hasStructureDef, structureDef } from '@fallpoint/shared';
import { SF, footprintOf, mainGridId, plannedGrid, type OutpostView, type StructureView } from '@fallpoint/shared/net/index';
import { BUNDLE, driverRoutes, gridNeeds, pickCargo, type DriverNode } from '@fallpoint/shared/sim/drivers';
import { missesGrid } from '@fallpoint/shared/sim/placerules';
import type { CargoId } from '@fallpoint/shared/sim/types';
import type { GameClient } from './client';
import type { ClientState, PlacementState } from './state';

export function isDriverDef(defId: string): boolean {
  return hasStructureDef(defId) && !!structureDef(defId).flags?.includes('massDriver');
}

/** Is `s` of yours cut off from your Main Grid, and worse off for it (§8.5)? */
export function cutOff(s: StructureView): boolean {
  return (s.flags & SF.ISOLATED) !== 0 && hasStructureDef(s.def) && missesGrid(structureDef(s.def));
}

/** From the middle of the driver that sends to the middle of the one that catches, world px. */
export interface DriverLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Structure ids, sender first; negative: being placed. */
  ids: [number, number];
  /** False: there is nothing to send to. The line runs from a lone new driver towards your Core, as far as a shot goes. */
  link: boolean;
}

const PX_PER_SUB = PX_PER_TILE / SUB_PER_TILE;
/** The middle of a w×h footprint at (tx, ty), sub-units. */
const middle = (tx: number, ty: number, w: number, h: number) => ({ x: (tx + w / 2) * SUB_PER_TILE, y: (ty + h / 2) * SUB_PER_TILE });

function works(s: StructureView): boolean {
  return s.state === 'active' && !(s.flags & SF.OFF) && s.satisfaction > 0;
}

function ownDrivers(client: GameClient): StructureView[] {
  return client.view!.structures.filter((s) => s.owner === client.me && isDriverDef(s.def));
}

/** Your drivers as they stand. */
function standing(client: GameClient): DriverNode[] {
  return ownDrivers(client).map((s) => ({ id: s.id, gridId: s.gridId, ...middle(s.tx, s.ty, s.w, s.h), ready: works(s) }));
}

/** Your drivers, the ones being placed and the ones planned, as if all of it stood and had power. */
function planned(client: GameClient, pl: PlacementState): DriverNode[] {
  const view = client.view!;
  const next = (pl.linePreview.length ? pl.linePreview : pl.preview ? [pl.preview] : []).filter((p) => p.ok);
  const plans = pl.ghosts.concat(next.map((p) => ({ def: p.def, tx: p.tx, ty: p.ty, rot: p.rot })));
  const grid = (def: string, tx: number, ty: number, rot: number, id: number) => plannedGrid(client.info!, view, def, tx, ty, plans, rot) || -Math.abs(id) - 1e6; // one of its own
  const out: DriverNode[] = [];
  for (const s of ownDrivers(client)) {
    if (s.state === 'selling' || s.state === 'packed') continue;
    out.push({ id: s.id, gridId: s.gridId || grid(s.def, s.tx, s.ty, s.rot, s.id), ...middle(s.tx, s.ty, s.w, s.h), ready: true });
  }
  plans.forEach((p, i) => {
    if (!isDriverDef(p.def)) return;
    const [w, h] = footprintOf(structureDef(p.def), p.rot);
    out.push({ id: -1 - i, gridId: grid(p.def, p.tx, p.ty, p.rot, -1 - i), ...middle(p.tx, p.ty, w, h), ready: true });
  });
  return out;
}

/** Is a driver being placed where it could stand? */
function placing(pl: PlacementState | null): pl is PlacementState {
  if (!pl) return false;
  const next = pl.linePreview.length ? pl.linePreview : pl.preview ? [pl.preview] : [];
  return pl.ghosts.some((g) => isDriverDef(g.def)) || next.some((p) => p.ok && isDriverDef(p.def));
}

/** Where your drivers fire, with the ones being placed (`pl`) as if they stood already. */
export function driverLines(client: GameClient, pl: PlacementState | null): DriverLine[] {
  const { view } = client;
  const out: DriverLine[] = [];
  if (!view) return out;
  const main = mainGridId(view);
  if (!main) return out;
  const fresh = placing(pl);
  const list = fresh ? planned(client, pl) : standing(client);
  if (!list.length) return out;
  const line = (a: DriverNode, b: { x: number; y: number }, to: number, link: boolean) =>
    out.push({ x0: a.x * PX_PER_SUB, y0: a.y * PX_PER_SUB, x1: b.x * PX_PER_SUB, y1: b.y * PX_PER_SUB, ids: [a.id, to], link });
  const routes = driverRoutes(list, main);
  for (const a of list) {
    const b = list.find((n) => n.id === routes.get(a.id));
    if (b) line(a, b, b.id, true);
  }
  const core = client.core();
  for (const a of list) {
    if (a.id > 0 || a.gridId === main || routes.has(a.id) || !core) continue;
    const c = middle(core.tx, core.ty, core.w, core.h);
    const far = Math.hypot(c.x - a.x, c.y - a.y) / (MASS_DRIVER.range * SUB_PER_TILE);
    line(a, far <= 1 ? c : { x: a.x + (c.x - a.x) / far, y: a.y + (c.y - a.y) / far }, 0, false);
  }
  return out;
}

const NO_LINES: DriverLine[] = [];

/**
 * The lines to draw now: all of them with the Grid overlay on or while a driver is being placed, else those of the
 * driver that is selected or pointed at.
 */
export function shownDriverLines(client: GameClient, st: ClientState): DriverLine[] {
  const { hover, selection, placement } = st;
  const all = st.overlays.grid || placing(placement);
  const picked = (id: number) => id > 0 && (id === hover.entityId || selection.has(id));
  if (!all) {
    let any = false;
    for (const id of [hover.entityId, ...selection]) any ||= isDriverDef(client.structures.get(id)?.def ?? '');
    if (!any) return NO_LINES;
  }
  return driverLines(client, placement).filter((l) => all || l.ids.some(picked));
}

export type DriverState =
  /** On the Main Grid: `from` drivers send here. */
  | { k: 'catch'; from: number }
  /**
   * Fires home, or at the next outpost on the way. `mat` is what goes next, `have` how many of it are there to spare: less
   * than a bundle means that it waits for more. `full`: a bundle is ready, but your base has no room for it.
   */
  | { k: 'send'; home: boolean; mat: CargoId | null; have: number; full: boolean }
  /** Nothing to send to. */
  | { k: 'none' };

/** What your standing driver `s` is doing; null if it has no power (the panel says so) or isn't one. */
export function driverState(client: GameClient, s: StructureView): DriverState | null {
  const { view } = client;
  if (!view || s.owner !== client.me || !isDriverDef(s.def) || !works(s)) return null;
  const main = mainGridId(view);
  const list = standing(client);
  const routes = driverRoutes(list, main);
  if (s.gridId === main) return { k: 'catch', from: [...routes.values()].filter((id) => id === s.id).length };
  const to = client.structures.get(routes.get(s.id) ?? 0);
  if (!to) return { k: 'none' };
  const home = to.gridId === main;
  const items = outpostOf(client, s)?.items ?? {};
  const you = view.you;
  const next = (fits: (m: CargoId) => boolean) =>
    pickCargo(
      1,
      (m) => (items[m] ?? 0) * MILLI,
      () => gridNeeds(view.structures.filter((x) => x.owner === s.owner && x.gridId === s.gridId).map((x) => ({ def: x.def, on: !(x.flags & SF.OFF) }))),
      fits,
    );
  const room = (m: CargoId) => m === 'gold' || !home || you.storageCap - (you.materials[m] ?? 0) >= BUNDLE;
  const any = next(() => true);
  const best = next(room);
  const full = !!any && any.spare >= BUNDLE && !(best && best.spare >= BUNDLE);
  const pick = full ? any : best;
  return { k: 'send', home, mat: pick?.mat ?? null, have: Math.floor((pick?.spare ?? 0) / MILLI), full };
}

function outpostOf(client: GameClient, s: StructureView): OutpostView | undefined {
  return s.owner === client.me && s.gridId ? client.view?.you.outposts.find((o) => o.gridId === s.gridId) : undefined;
}

/** What the isolated Grid of your building `s` holds, the most plentiful first (empty on the Main Grid). */
export function holdings(client: GameClient, s: StructureView): [CargoId, number][] {
  return (Object.entries(outpostOf(client, s)?.items ?? {}) as [CargoId, number][]).sort((a, b) => b[1] - a[1]);
}
