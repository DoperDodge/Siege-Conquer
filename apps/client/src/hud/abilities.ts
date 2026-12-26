// What the selected units can do on Z / X / C (§18.7 "abilities with cooldown wipes") and what your ship carries
// (§15.1), as buttons show it: those of the selection panel, of the ship's bar, and of the phone's command card and RELIC
// menu. Pressing one aims it (D-CLIENT-51).
import { TICK_RATE, unitDef, type AbilityDef } from '@fallpoint/shared';
import type { ViewSnapshot } from '@fallpoint/shared/net/index';
import { abilityReady, buttonAbility, selectedUnits, staysPut, type HeldItem, type UnitAbility } from '../game/abilities';
import { shortfall } from '../game/actions';
import { abilityBlocked, clock, shipBlocked, timesCost, worksName, worksOf } from '../game/aim';
import type { GameClient } from '../game/client';
import type { AbilitySlot } from '../game/intents';
import { autoBuyText, costText } from './cameos';
import { cooldownFrac } from './model';
import { INK } from './panel';
import type { TooltipSpec } from './regions';
import { abilityIcon } from './textures';
import type { Button } from './widgets';

export const ABILITY_KEYS: readonly AbilitySlot[] = ['Z', 'X', 'C'];

/** What a press on that key's button would use. */
export interface AbilityItem extends UnitAbility {
  key: AbilitySlot;
  /** All of them have set themselves up (§15.6): it packs them up again. */
  packs: boolean;
}

export function abilityItems(c: GameClient): AbilityItem[] {
  const v = c.view;
  if (!v) return [];
  const units = selectedUnits(c);
  return ABILITY_KEYS.flatMap((key) => {
    const a = buttonAbility(v, units, key);
    return a ? [{ key, ...a, packs: a.def.id === 'deploy' && a.units.every((id) => staysPut(c.units.get(id)!)) }] : [];
  });
}

const titleOf = (a: AbilityDef, packs = false) => (packs ? 'PACK UP' : (a.name ?? a.id).toUpperCase());

/** The state of its button: how often it could be done now, or a clock wipe and the seconds until the first can. Returns the badge. */
export function showAbility(b: Button, a: AbilityItem, v: ViewSnapshot, aimed: AbilityDef | undefined): string {
  const { ready, of, wait } = abilityReady(v, a.def, a.units);
  const badge = !ready ? String(Math.ceil(wait / TICK_RATE)) : of > 1 && a.def.id !== 'deploy' ? String(ready) : '';
  b.active = aimed === a.def || a.packs;
  b.disabled = abilityBlocked(v, a.def) !== '';
  b.setCooldown(ready ? 0 : cooldownFrac(wait, a.def.cooldownSec * TICK_RATE));
  b.setBadge(badge, ready ? INK.accent : INK.white);
  return badge;
}

/** Its name, on a button that is ready and has the room for it beside its letter and the badge, else ''. */
export function abilityLabel(a: AbilityItem, v: ViewSnapshot, badge: string, room: (text: string) => boolean): string {
  const name = titleOf(a.def, a.packs);
  return badge.length < 2 && abilityReady(v, a.def, a.units).ready && room(name) ? name : '';
}

/** What it does, and what the works cost that it puts up: in red if you can't pay for all of them. */
function whatItDoes(c: GameClient, a: AbilityDef): { text: string; color?: number }[] {
  const lines: { text: string; color?: number }[] = a.desc ? [{ text: a.desc }] : [];
  const v = c.view;
  const works = worksOf(c, a);
  if (!v || !works) return lines;
  const cost = timesCost(works.price, works.count);
  const color = shortfall(v, cost) ? INK.bad : INK.accent;
  lines.push({ text: `${worksName(works.def, works.count)}: ${costText(cost)}`, color });
  const buys = autoBuyText(v.you, cost);
  if (buys) lines.push({ text: buys, color });
  return lines;
}

export function abilityTooltip(a: AbilityItem, c: GameClient): TooltipSpec {
  const { def, units, key, packs } = a;
  const v = c.view;
  const lines = packs ? [] : whatItDoes(c, def);
  if (def.id === 'deploy') {
    const sec = units.map((id) => unitDef(c.units.get(id)!.def).deploy?.[packs ? 'packSec' : 'setupSec'] ?? 0);
    lines.push({ text: `TAKES ${Math.max(...sec)}S`, color: INK.dim });
    if (!packs && c.state.layout === 'desktop') lines.push({ text: `SHIFT+${key}: WHEN IT HAS ARRIVED`, color: INK.dim });
  }
  if (def.cooldownSec) lines.push({ text: `COOLDOWN ${def.cooldownSec}S`, color: INK.dim });
  if (v) {
    const { ready, of, wait } = abilityReady(v, def, units);
    if (!ready) lines.push({ text: `READY IN ${clock(wait / TICK_RATE)}`, color: INK.warn });
    else if (of > 1 && def.id !== 'deploy') lines.push({ text: `${ready} OF ${of} READY`, color: INK.text });
    const blocked = abilityBlocked(v, def);
    if (blocked) lines.push({ text: blocked, color: INK.bad });
  }
  return { title: `${titleOf(def, packs)} (${key})`, lines };
}

/** Your ship's own: its signature, the Flare. */
export function shipTooltip(a: AbilityDef, key: 'Q' | 'E', c: GameClient): TooltipSpec {
  const lines = whatItDoes(c, a);
  if (a.range && a.targeting !== 'near') lines.push({ text: `REACHES ${a.range} TILES`, color: INK.dim });
  lines.push({ text: `COOLDOWN ${a.cooldownSec}S`, color: INK.dim });
  const why = c.view ? shipBlocked(c.view, a) : '';
  if (why) lines.push({ text: why, color: INK.bad });
  return { title: `${titleOf(a)} (${key})`, lines };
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
