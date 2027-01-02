// What a click on something means for the units that are selected (D-CLIENT-58): who gets into it (§11.9), who captures it
// (§11.3), and why not; who mends it (§15.5); whether anybody can shoot at it (§11.4, D-CLIENT-69). The controller gives its
// orders by these rules, and the taps of tablets and phones go by them too (input/). The simulation decides
// (sim/systems/behavior.ts canBoard, canCaptureStructure, canMend, canHit); this says the same beforehand.
import { BEHAVIOR, SUB_PER_TILE, hasStructureDef, hasUnitDef, structureRole, unitDef, type WeaponDef } from '@fallpoint/shared';
import { inClass } from '@fallpoint/shared/data/classes';
import { UF, sideOf, type StructureView, type UnitView } from '@fallpoint/shared/net/index';
import { garrisonCap, type ActionWorld } from './actions';
import type { Relation } from './client';

export interface OrderWorld extends ActionWorld {
  relation(owner: number): Relation;
}

const friendly = (rel: Relation): boolean => rel === 'own' || rel === 'ally';

// ------------------------------------------------------------------------------------------ capturing
/** Those who can take a building over: Engineers. */
export function capturers(units: readonly UnitView[]): UnitView[] {
  return units.filter((u) => hasUnitDef(u.def) && unitDef(u.def).flags?.includes('canCapture'));
}

/** Neutral units with weapons this close keep Engineers off (Sentinels). */
function guarded(w: OrderWorld, s: StructureView): boolean {
  const [x, y] = [(s.tx + s.w / 2) * SUB_PER_TILE, (s.ty + s.h / 2) * SUB_PER_TILE];
  const r2 = (BEHAVIOR.captureGuardTiles * SUB_PER_TILE) ** 2;
  for (const u of w.units.values()) {
    if (u.owner < 0 && hasUnitDef(u.def) && unitDef(u.def).weapons.length && (u.x - x) ** 2 + (u.y - y) ** 2 <= r2) return true;
  }
  return false;
}

/** Why an Engineer can't take this building of an enemy's, or of nobody's, right now ('' = it can). */
export function captureRefusal(w: OrderWorld, s: StructureView): string {
  if (!hasStructureDef(s.def) || BEHAVIOR.captureNever.includes(structureRole(s.def))) return "CAN'T BE CAPTURED";
  if (s.state !== 'active') return "CAN'T BE CAPTURED NOW";
  if (w.relation(sideOf(s)) === 'enemy') {
    if (w.view?.phase !== 'live') return 'WEAPONS FREE FIRST';
    return s.hp * 100 < s.maxHp * BEHAVIOR.captureBelowPct ? '' : `CAPTURE BELOW ${BEHAVIOR.captureBelowPct}% HP`;
  }
  return guarded(w, s) ? 'DEFEAT THE GUARDS FIRST' : '';
}

// ------------------------------------------------------------------------------------------ attacking
/** Why none of these can shoot at that, or at the ground (null); '' = somebody can. */
export function attackRefusal(units: readonly UnitView[], t: UnitView | StructureView | null): string {
  const guns = units.flatMap((u): readonly WeaponDef[] => (hasUnitDef(u.def) ? unitDef(u.def).weapons : []));
  const building = !!t && 'men' in t;
  if (!guns.length) return 'UNARMED';
  if (!building && t && t.flags & UF.AIR) return guns.some((w) => w.targetsAir) ? '' : "CAN'T HIT AIRCRAFT";
  if (!guns.some((w) => w.targetsGround)) return 'ONLY HITS AIRCRAFT';
  // (A weapon that hits everybody around hits no buildings.)
  return building && !guns.some((w) => w.targetsGround && !w.everybody) ? "CAN'T HIT BUILDINGS" : '';
}

// ------------------------------------------------------------------------------------------ mending
/** Is there something on `t` that `u` can mend (§15.5 Linesman)? */
export function canMend(w: OrderWorld, u: UnitView, t: UnitView): boolean {
  const on = hasUnitDef(u.def) ? unitDef(u.def).mends?.on : undefined;
  return !!on && u.id !== t.id && t.hp < t.maxHp && friendly(w.relation(t.owner)) && hasUnitDef(t.def) && inClass('unit', unitDef(t.def), on);
}

/** Is it going there to mend it, or at it? */
export function isMending(u: UnitView, t: UnitView): boolean {
  return u.beam === t.id || (u.order === 'repair' && Math.abs(u.orderX - t.x) < SUB_PER_TILE && Math.abs(u.orderY - t.y) < SUB_PER_TILE);
}

// ------------------------------------------------------------------------------------------ getting in
/** Room a unit takes in a transport with so many slots: a vehicle needs all of it. */
const slotCost = (def: string, slots: number): number => (unitDef(def).armor === 'infantry' ? 1 : slots);

/** What this could get into at all: infantry into some buildings of your side and nobody's, infantry and light vehicles into transports. */
export function isKindFor(w: OrderWorld, u: UnitView, target: number): boolean {
  const armor = hasUnitDef(u.def) ? unitDef(u.def).armor : '';
  const s = w.structures.get(target);
  if (s) {
    const side = sideOf(s);
    return armor === 'infantry' && s.state === 'active' && garrisonCap(s.def) > 0 && (side < 0 || friendly(w.relation(side)));
  }
  const t = w.units.get(target);
  const tr = t && t.id !== u.id && hasUnitDef(t.def) ? unitDef(t.def).transport : undefined;
  return !!tr && friendly(w.relation(t!.owner)) && (armor === 'infantry' || armor === 'light') && tr.accepts.includes(armor);
}

const slotsOf = (u: UnitView | undefined): number => (u && hasUnitDef(u.def) ? (unitDef(u.def).transport?.slots ?? 0) : 0);

/**
 * How full something is: men in a building of your side or of nobody's, slots of a transport of yours. Null = nobody gets
 * into it, or only somebody else knows.
 */
export function holds(w: OrderWorld, id: number): { used: number; cap: number } | null {
  const s = w.structures.get(id);
  if (s) {
    const cap = s.state === 'active' ? garrisonCap(s.def) : 0;
    const side = sideOf(s);
    return cap && (side < 0 || friendly(w.relation(side))) ? { used: s.men, cap } : null;
  }
  const t = w.units.get(id);
  const cap = slotsOf(t);
  if (!cap || t!.owner !== w.me) return null;
  let used = 0;
  for (const u of w.units.values()) if (u.inside === id && hasUnitDef(u.def)) used += slotCost(u.def, cap);
  return { used, cap };
}

/** Room left in it. An ally's transport counts as empty: what is in it only the ally knows. */
function roomIn(w: OrderWorld, target: number): number {
  const h = holds(w, target);
  return h ? h.cap - h.used : slotsOf(w.units.get(target));
}

/** Can it get in as things stand? */
export function canGetIn(w: OrderWorld, u: UnitView, target: number): boolean {
  if (!isKindFor(w, u, target)) return false;
  return roomIn(w, target) >= slotCost(u.def, slotsOf(w.units.get(target)));
}
