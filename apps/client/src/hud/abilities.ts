// What the selected units can do on Z / X / C (§18.7 "abilities with cooldown wipes") and what your ship carries
// (§15.1), as buttons show it: those of the selection panel, of the ship's bar, and of the phone's command card and RELIC
// menu. Pressing one aims it (D-CLIENT-51).
import { TICK_RATE, type AbilityDef } from '@fallpoint/shared';
import type { ViewSnapshot } from '@fallpoint/shared/net/index';
import { abilityReady, buttonAbility, selectedUnits, type HeldItem, type UnitAbility } from '../game/abilities';
import { abilityBlocked, clock, shipBlocked } from '../game/aim';
import type { GameClient } from '../game/client';
import type { AbilitySlot } from '../game/intents';
import { cooldownFrac } from './model';
import { INK } from './panel';
import type { TooltipSpec } from './regions';
import { abilityIcon } from './textures';
import type { Button } from './widgets';

export const ABILITY_KEYS: readonly AbilitySlot[] = ['Z', 'X', 'C'];

/** What a press on that key's button would use. */
export interface AbilityItem extends UnitAbility {
  key: AbilitySlot;
}

export function abilityItems(c: GameClient): AbilityItem[] {
  const v = c.view;
  if (!v) return [];
  const units = selectedUnits(c);
  return ABILITY_KEYS.flatMap((key) => {
    const a = buttonAbility(v, units, key);
    return a ? [{ key, ...a }] : [];
  });
}

const titleOf = (a: AbilityDef) => (a.name ?? a.id).toUpperCase();

/** The state of its button: how many could do it now, or a clock wipe and the seconds until the first can. Returns the badge. */
export function showAbility(b: Button, a: AbilityItem, v: ViewSnapshot, aimed: AbilityDef | undefined): string {
  const { ready, wait } = abilityReady(v, a.def.id, a.units);
  const badge = !ready ? String(Math.ceil(wait / TICK_RATE)) : a.units.length > 1 ? String(ready) : '';
  b.active = aimed === a.def;
  b.disabled = abilityBlocked(v, a.def) !== '';
  b.setCooldown(ready ? 0 : cooldownFrac(wait, a.def.cooldownSec * TICK_RATE));
  b.setBadge(badge, ready ? INK.accent : INK.white);
  return badge;
}

/** Its name, on a button that is ready and has the room for it beside its letter and the badge, else ''. */
export function abilityLabel(a: AbilityItem, v: ViewSnapshot, badge: string, room: (text: string) => boolean): string {
  const name = titleOf(a.def);
  return badge.length < 2 && abilityReady(v, a.def.id, a.units).ready && room(name) ? name : '';
}

export function abilityTooltip(a: AbilityItem, v: ViewSnapshot | null): TooltipSpec {
  const { def, units, key } = a;
  const lines: { text: string; color?: number }[] = def.desc ? [{ text: def.desc }] : [];
  if (def.cooldownSec) lines.push({ text: `COOLDOWN ${def.cooldownSec}S`, color: INK.dim });
  if (v) {
    const { ready, wait } = abilityReady(v, def.id, units);
    if (!ready) lines.push({ text: `READY IN ${clock(wait / TICK_RATE)}`, color: INK.warn });
    else if (units.length > 1) lines.push({ text: `${ready} OF ${units.length} READY`, color: INK.text });
    const blocked = abilityBlocked(v, def);
    if (blocked) lines.push({ text: blocked, color: INK.bad });
  }
  return { title: `${titleOf(def)} (${key})`, lines };
}

// ------------------------------------------------------------------------------------------ the ship's hold
/** The keys of what it carries, in that order (input/bindings.ts). */
export const HOLD_KEYS = ['L', 'SHIFT+L'];

/** The state of the button of something it carries. Returns why it can't be used now, or ''. */
export function showHeld(b: Button, h: HeldItem, v: ViewSnapshot, aimed: AbilityDef | undefined): string {
  const why = shipBlocked(v, h.def);
  b.setIcon(abilityIcon(h.def.id));
  b.setBadge(h.count > 1 ? String(h.count) : '');
  b.active = aimed === h.def;
  b.disabled = why !== '';
  return why;
}

/** `i`: its place in the hold. */
export function heldTooltip(h: HeldItem | undefined, i: number, v: ViewSnapshot | null): TooltipSpec | null {
  if (!h) return null;
  const why = v ? shipBlocked(v, h.def) : '';
  return {
    title: h.def.name.toUpperCase() + (HOLD_KEYS[i] ? ` (${HOLD_KEYS[i]})` : ''),
    lines: [{ text: h.def.desc }, { text: `YOU CARRY ${h.count}`, color: INK.dim }, ...(why ? [{ text: why, color: INK.bad }] : [])],
  };
}
