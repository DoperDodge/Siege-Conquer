// Where the machines of the Voltwrights have power (§15.5 Electric Army), which lines between nodes hurt their enemies (Live
// Wires), what a surplus is worth to them, who feeds their Arclights (D-FAC-43), and how far nodes and the Build Area reach,
// worked out from the view. The rules are the simulation's (sim/fields.ts, sim/wires.ts, sim/factions/voltwrights.ts,
// sim/systems/combat.ts, sim/grid.ts, sim/buildarea.ts); which nodes have power on them the view says (SF.LIVE).
import { CORE_RADIUS_TIER_MULT, MILLI, PX_PER_TILE, SUB_PER_PX, SUB_PER_TILE, clamp, factionStructureId, hasStructureDef, hasUnitDef, structureDef, unitDef, type FactionId, type StructureDef } from '@fallpoint/shared';
import { SF, STATUS_BITS, UF, type StructureView, type UnitView } from '@fallpoint/shared/net/index';
import { dataStat, traitParams } from '@fallpoint/shared/sim/traits';
import { worksOf, type AimWorld } from './aim';
import type { GameClient } from './client';
import type { ClientState } from './state';

type FieldWorld = Pick<AimWorld, 'info' | 'view' | 'me'>;

/** A circle, world px. */
export interface Field {
  x: number;
  y: number;
  r: number;
}

/** A battery with this much left (%) or less is running low. */
export const LOW_BATTERY = 25;

export const factionOf = (w: FieldWorld, owner: number): FactionId => w.info!.players[owner].faction;

/** How far a node of that faction's reaches (§8.5), in tiles; 0 for what isn't one. */
export function nodeTiles(faction: FactionId, d: StructureDef): number {
  return d.node ? dataStat(faction, 'structure', d, 'nodeRange', d.node.range) : 0;
}

/**
 * How far the Build Area of a Core of that tier reaches, or that of a tower beside it (§9.1), in tiles; 0 for what has none.
 * `powered`: does the owner's Main Grid have all it needs? Conductor Towers (§15.5) claim more then.
 */
export function areaRadius(w: FieldWorld, owner: number, d: StructureDef, tier: number, powered: boolean): number {
  const faction = factionOf(w, owner);
  const pct = (of: StructureDef) => dataStat(faction, 'structure', of, 'buildRadiusPct', 100) / 100;
  const core = structureDef('core');
  const r = w.info!.coreRadius * (CORE_RADIUS_TIER_MULT[tier] ?? 1) * pct(core);
  if (d.id === core.id) return r;
  if (!d.buildArea) return 0;
  const fed = powered ? Number(traitParams(faction, 'conductor_towers')?.fedPct ?? 100) / 100 : 1;
  return r * d.buildArea.radiusMult * pct(d) * fed;
}

/** The same for your own Core at the moment, or one of your towers. */
export function buildRadius(w: FieldWorld, d: StructureDef = structureDef('core')): number {
  const { coreTier, power } = w.view!.you;
  return areaRadius(w, w.me, d, coreTier, power.satisfaction >= 1000);
}

/** The power fields your side has: around its live nodes and Cores, and around its parked Coil Rovers. */
export function powerFields(w: FieldWorld): Field[] {
  const out: Field[] = [];
  const { structures, units } = w.view!;
  const ours = SF.OWN | SF.ALLY; // the same bits as UF's
  for (const s of structures) {
    if (!(s.flags & SF.LIVE) || !(s.flags & ours)) continue;
    const faction = factionOf(w, s.owner);
    const d = structureDef(s.def === 'core' ? factionStructureId(faction, 'power_node') : s.def);
    out.push({ x: (s.tx + s.w / 2) * PX_PER_TILE, y: (s.ty + s.h / 2) * PX_PER_TILE, r: nodeTiles(faction, d) * PX_PER_TILE });
  }
  for (const u of units) if (u.flags & UF.PYLON && u.flags & ours) out.push({ x: u.x / SUB_PER_PX, y: u.y / SUB_PER_PX, r: unitDef(u.def).pylon!.radius * PX_PER_TILE });
  return out;
}

const isNode = (def: string) => hasStructureDef(def) && !!structureDef(def).node;

/** Is there power worth showing: with the Grid overlay, while you put up a node, and for whoever of yours runs on a battery? */
export function showsFields(client: GameClient, st: ClientState): boolean {
  if (st.overlays.grid || (st.placement && isNode(st.placement.defId))) return true;
  const works = st.aim?.ability && worksOf(client, st.aim.ability);
  if (works && isNode(works.def)) return true;
  for (const id of st.selection) if ((client.units.get(id)?.charge ?? -1) >= 0) return true;
  return false;
}

/** What nobody on your Main Grid needs, PU/s; below 0 when there is too little. */
const spare = (w: FieldWorld): number => (w.view!.you.power.gen - w.view!.you.power.demand) / MILLI;

/** What you earn by selling your surplus at the moment, and at most ($/s); it has to fill the batteries first. Null if you can't sell any. */
export function surplusPay(w: FieldWorld): { now: number; max: number; pu: number; filling: boolean } | null {
  const q = traitParams(factionOf(w, w.me), 'sell_surplus') as { pu: number; max: number } | undefined;
  if (!q) return null;
  const { stored, cap } = w.view!.you.power;
  const filling = stored < cap;
  return { now: filling ? 0 : clamp(spare(w) / q.pu, 0, q.max), max: q.max, pu: q.pu, filling };
}

/** How much more damage your surplus gives a unit of that kind (a Thunder Walker), in %; −1 for one that gets nothing from it. */
export function surplusBoost(w: FieldWorld, def: string): number {
  const b = hasUnitDef(def) ? unitDef(def).surplusBoost : undefined;
  return b ? clamp(Math.floor(spare(w) / b.perPU), 0, b.maxPct) : -1;
}

/** Knocked out, or nothing left in its battery: of no use to an Arclight. */
const POWERLESS = (['stun', 'frozen', 'emp', 'drained'] as const).reduce((m, id) => m | (1 << STATUS_BITS.indexOf(id)), 0);

/** Who makes a unit stronger by standing near it (an Arclight's comrades, D-FAC-43), the nearest first; no more than it has use for. */
export function feeders(w: FieldWorld, u: UnitView): UnitView[] {
  const f = hasUnitDef(u.def) ? unitDef(u.def).fedBy : undefined;
  if (!f) return [];
  const far = (v: UnitView) => (v.x - u.x) ** 2 + (v.y - u.y) ** 2;
  const feeds = (v: UnitView) =>
    v.owner === u.owner && v.def !== u.def && !v.inside && !(v.status & POWERLESS) && far(v) <= (f.radius * SUB_PER_TILE) ** 2 &&
    hasUnitDef(v.def) && unitDef(v.def).weapons.some((g) => g.damageType === f.type);
  return w.view!.units.filter(feeds).sort((a, b) => far(a) - far(b)).slice(0, Math.ceil(f.maxPct / f.pct));
}

/** How much more damage they give it, in %; −1 for a unit that nobody can feed. */
export function fedBoost(w: FieldWorld, u: UnitView): number {
  const f = hasUnitDef(u.def) ? unitDef(u.def).fedBy : undefined;
  return f ? Math.min(f.maxPct, feeders(w, u).length * f.pct) : -1;
}

/** How far a building's own ability goes (a Capacitor Bank's Discharge), in tiles; 0 = it has none. */
export function abilityTiles(def: string): number {
  return hasStructureDef(def) ? Number(structureDef(def).ability?.params.radius ?? 0) : 0;
}

/** Does the line between two buildings that are linked hurt the enemies of whoever it belongs to? */
export function liveWire(a: StructureView, b: StructureView): boolean {
  return (a.flags & b.flags & SF.LIVE) !== 0 && isNode(a.def) && isNode(b.def);
}
