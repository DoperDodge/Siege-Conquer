// Where the machines of the Voltwrights have power (§15.5 Electric Army), which lines between nodes hurt their enemies (Live
// Wires), and how far nodes and the Build Area reach, worked out from the view. The rules are the simulation's (sim/fields.ts,
// sim/wires.ts, sim/grid.ts, sim/buildarea.ts); which nodes have power on them the view says (SF.LIVE).
import { CORE_RADIUS_TIER_MULT, PX_PER_TILE, SUB_PER_PX, factionStructureId, hasStructureDef, structureDef, unitDef, type FactionId, type StructureDef } from '@fallpoint/shared';
import { SF, UF, type StructureView } from '@fallpoint/shared/net/index';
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

export const factionOf = (w: FieldWorld, owner: number): FactionId => w.info!.players[owner].faction;

/** How far a node of that faction's reaches (§8.5), in tiles; 0 for what isn't one. */
export function nodeTiles(faction: FactionId, d: StructureDef): number {
  return d.node ? dataStat(faction, 'structure', d, 'nodeRange', d.node.range) : 0;
}

/** How far your Core's Build Area reaches at the moment, or that of one of your towers (§9.1), in tiles; 0 for what has none. */
export function buildRadius(w: FieldWorld, d: StructureDef = structureDef('core')): number {
  const { coreTier, power } = w.view!.you;
  const faction = factionOf(w, w.me);
  const pct = (of: StructureDef) => dataStat(faction, 'structure', of, 'buildRadiusPct', 100) / 100;
  const core = structureDef('core');
  const r = w.info!.coreRadius * (CORE_RADIUS_TIER_MULT[coreTier] ?? 1) * pct(core);
  if (d.id === core.id) return r;
  if (!d.buildArea) return 0;
  // Conductor Towers (§15.5) claim more while the Main Grid has all the power it needs.
  const fed = power.satisfaction >= 1000 ? Number(traitParams(faction, 'conductor_towers')?.fedPct ?? 100) / 100 : 1;
  return r * d.buildArea.radiusMult * pct(d) * fed;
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

/** How far a building's own ability goes (a Capacitor Bank's Discharge), in tiles; 0 = it has none. */
export function abilityTiles(def: string): number {
  return hasStructureDef(def) ? Number(structureDef(def).ability?.params.radius ?? 0) : 0;
}

/** Does the line between two buildings that are linked hurt the enemies of whoever it belongs to? */
export function liveWire(a: StructureView, b: StructureView): boolean {
  return (a.flags & b.flags & SF.LIVE) !== 0 && isNode(a.def) && isNode(b.def);
}
