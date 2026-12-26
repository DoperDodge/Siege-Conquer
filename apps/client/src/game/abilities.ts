// The selected units' abilities (§17.1 Z / X / C) and what your ship has in its hold (§15.1): what the keys, the
// buttons and aim mode (game/aim.ts) go by.
import { CONTRABAND, hasUnitDef, unitDef, type AbilityDef, type ContrabandDef } from '@fallpoint/shared';
import { UF, type PrivateState, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import type { GameClient } from './client';

/** An ability, and those of the units that have it. */
export interface UnitAbility {
  def: AbilityDef;
  units: number[];
}

/** The selected units that take your orders (your ship too, once it is in the selection). */
export function selectedUnits(c: Pick<GameClient, 'state' | 'units'>): UnitView[] {
  const out: UnitView[] = [];
  for (const id of c.state.selection) {
    const u = c.units.get(id);
    if (u && u.flags & UF.SELECTABLE) out.push(u);
  }
  return out;
}

/** What these units do on that key, in their order. */
export function unitAbilities(units: Iterable<UnitView>, slot: string): UnitAbility[] {
  const out: UnitAbility[] = [];
  for (const u of units) {
    const def = hasUnitDef(u.def) ? unitDef(u.def).abilities.find((a) => a.hotkeySlot === slot) : undefined;
    if (!def) continue;
    const same = out.find((g) => g.def.id === def.id);
    if (same) same.units.push(u.id);
    else out.push({ def, units: [u.id] });
  }
  return out;
}

/** How many of these units of yours could use the ability now, and how many ticks the first of the others takes yet. */
export function abilityReady(v: ViewSnapshot, id: string, units: readonly number[]): { ready: number; wait: number } {
  let ready = 0;
  let wait = Infinity;
  for (const u of units) {
    const left = (v.you.abilityReady[u]?.[id] ?? 0) - v.tick;
    if (left <= 0) ready++;
    else wait = Math.min(wait, left);
  }
  return { ready, wait };
}

/** The one a button is for: the first that one of them could use now, else the first. */
export function buttonAbility(v: ViewSnapshot, units: Iterable<UnitView>, slot: string): UnitAbility | undefined {
  const all = unitAbilities(units, slot);
  return all.find((g) => abilityReady(v, g.def.id, g.units).ready > 0) ?? all[0];
}

/** One kind of contraband in the hold, and how many of it. */
export interface HeldItem {
  def: ContrabandDef;
  count: number;
}

/** What is in the hold: each kind once, in the market's order. */
export function heldContraband(you: Pick<PrivateState, 'contraband'>): HeldItem[] {
  return CONTRABAND.map((def) => ({ def, count: you.contraband.filter((id) => id === def.id).length })).filter((h) => h.count > 0);
}
