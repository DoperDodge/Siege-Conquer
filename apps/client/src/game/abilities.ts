// The selected units' abilities (§17.1 Z / X / C) and what your ship has in its hold (§15.1): what the keys, the
// buttons and aim mode (game/aim.ts) go by.
import { CONTRABAND, hasUnitDef, unitDef, type AbilityDef, type ContrabandDef } from '@fallpoint/shared';
import { UF, type PrivateState, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { abilityStock } from '@fallpoint/shared/sim/abilities';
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

/** Has it set itself up (§15.6), or is it at it? Then it stays where it is, and the next order to deploy packs it up. */
export function staysPut(u: UnitView): boolean {
  const f = u.flags & (UF.DEPLOYED | UF.DEPLOYING);
  return f === UF.DEPLOYED || f === UF.DEPLOYING;
}

/** How often these units of yours could use the ability now, out of how often at best, and in how many ticks one of them can (0 = now). */
export function abilityReady(v: ViewSnapshot, a: AbilityDef, units: readonly number[]): { ready: number; of: number; wait: number } {
  let ready = 0;
  let wait = Infinity;
  for (const u of units) {
    const s = abilityStock(a, v.you.abilityReady[u]?.[a.id] ?? 0, v.tick);
    ready += s.uses;
    wait = Math.min(wait, s.wait);
  }
  return { ready, of: units.length * (a.charges ?? 1), wait };
}

/** The one a button is for: the first that one of them could use now, else the first. */
export function buttonAbility(v: ViewSnapshot, units: Iterable<UnitView>, slot: string): UnitAbility | undefined {
  const all = unitAbilities(units, slot);
  return all.find((g) => abilityReady(v, g.def, g.units).ready > 0) ?? all[0];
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
