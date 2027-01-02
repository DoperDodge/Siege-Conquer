// KeyboardMouse adapter, keyboard half (§17.1 Commander preset, §17.2 Classic RTS, §17.0 browser
// rules, §17.5 smart cast and hold-vs-toggle). Key presses resolve through the binding tables
// (bindings.ts) to intents; held keys (fly, pan, boost) are polled every frame by index.ts through
// fly() / pan(). Nothing here touches the DOM: index.ts converts KeyboardEvents into KeyIn and calls
// preventDefault when keyDown/keyUp return true.
//
// Rules: game keys are ignored while the chat input is open or focus is in a DOM text field; Meta/Cmd
// chords are left to the OS and browser; auto-repeat never re-fires an action; WASD is ignored while
// Ctrl or Alt is held (so Ctrl+A selects the army instead of flying); Shift boosts only while flying.
import type { SidebarTab } from '@fallpoint/shared';
import { heldContraband } from '../game/abilities';
import { selectionHasCargo } from '../game/actions';
import { ZONE_NAMES } from '../game/br';
import { orbitPhase } from '../game/drop';
import { finaleCovers } from '../game/finale';
import type { AbilitySlot } from '../game/intents';
import { spcPowers } from '../game/powers';
import type { ControlPreset } from '../game/settings';
import { lookOnly, type InputMode } from '../game/state';
import { MODIFIER_CODES, actionDef, compileBindings, parseChord, resolveKey, type ActionId, type CompiledBindings, type KeyResolution } from './bindings';
import { PICK_SLOP_CSS, hasUnitSelection, pickAt, shiftHeld, type InputContext } from './context';

/** A key event, DOM-free. */
export interface KeyIn {
  /** KeyboardEvent.code (physical key). */
  code: string;
  /** KeyboardEvent.key (the character, for cameo letters shown on screen). */
  key: string;
  repeat: boolean;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
  /** Focus is in a DOM text field (chat, forms): the game ignores the key. */
  typing: boolean;
  t: number;
}

export interface KeyboardHooks {
  /** World point under the cursor into `out`; false when the pointer is outside the canvas. */
  aim(out: { x: number; y: number }): boolean;
  /** Abort a pointer drag in progress (box select); true if one was aborted (Esc then does nothing else). */
  abortDrag(): boolean;
}

const TAB_FOR: Partial<Record<ActionId, SidebarTab>> = {
  tab_cmd: 'CMD',
  tab_ind: 'IND',
  tab_pwr: 'PWR',
  tab_def: 'DEF',
  tab_inf: 'INF',
  tab_veh: 'VEH',
  tab_air: 'AIR',
  tab_spc: 'SPC',
};

const ABILITY_FOR: Partial<Record<ActionId, AbilitySlot>> = {
  ability_q: 'Q',
  ability_e: 'E',
  ability_t: 'T',
  unit_ability_z: 'Z',
  unit_ability_x: 'X',
  unit_ability_c: 'C',
};

/** What else a key does while you watch somebody (§13.10): the camera, the menus and the chat. */
const WATCH_KEYS: ReadonlySet<ActionId> = new Set<ActionId>(['camera_follow', 'snap_commander', 'jump_core', 'jump_alert', 'tactical_view', 'scoreboard', 'chat_team', 'chat_all', 'cancel', 'menu']);

const isShiftCode = (code: string) => code === 'ShiftLeft' || code === 'ShiftRight';

/** The letter a key types (the cameo hotkey the player reads), falling back to the physical key. */
export function letterOf(k: Pick<KeyIn, 'key' | 'code'>): string | null {
  if (k.key.length === 1 && /[a-z]/i.test(k.key)) return k.key.toUpperCase();
  return /^Key[A-Z]$/.test(k.code) ? k.code.slice(3) : null;
}

export class KeyboardAdapter {
  /** Codes currently held (polled for fly / pan / boost). */
  readonly held = new Set<string>();
  private compiled: CompiledBindings | null = null;
  private compiledPreset: ControlPreset | null = null;
  private compiledFrom: Readonly<Record<string, string>> | null = null;
  /** B pressed: the next letter quick-builds (§17.1). */
  quickBuild = false;
  private lastGroup = -1;
  private lastGroupT = -Infinity;
  /** Ability keys that are down and show where theirs would go until they come up (Settings.castOn, D-CLIENT-56): code → slot. */
  private readonly heldCasts = new Map<string, AbilitySlot>();
  private scoreboard = false;
  private shiftTap = false;
  private readonly res: KeyResolution = { action: 'cancel', group: -1 };
  private readonly aimPt = { x: 0, y: 0 };
  private readonly flyTmp = { x: 0, y: 0, boost: false };

  constructor(
    private readonly ctx: InputContext,
    private readonly hooks: KeyboardHooks,
  ) {}

  /** Bindings for the current preset + Settings.bindings (recompiled when either changes). */
  bindings(): CompiledBindings {
    const st = this.ctx.st;
    const over = st.settings.bindings ?? {};
    if (!this.compiled || this.compiledPreset !== st.preset || this.compiledFrom !== over) {
      this.compiled = compileBindings(st.preset, over);
      this.compiledPreset = st.preset;
      this.compiledFrom = over;
    }
    return this.compiled;
  }

  /** A key went down. Returns true when the game used it (the caller calls preventDefault). */
  keyDown(k: KeyIn): boolean {
    const st = this.ctx.st;
    if (k.typing || st.chatOpen) return false;
    // The last explosion and the results are DOM screens with buttons of their own (§3.3).
    if (finaleCovers(st.finale)) return false;
    const b = this.bindings();
    if (st.menuOpen) {
      // The DOM menu has focus; Esc / F10 close it (resuming an offline match).
      const r = resolveKey(b, k.code, k.ctrl, k.alt, k.shift, this.res);
      if (!r || (r.action !== 'cancel' && r.action !== 'menu')) return false;
      if (!k.repeat) this.ctx.emit({ t: 'Menu', open: false });
      return true;
    }
    if (k.meta) return false;
    this.held.add(k.code);
    if (!isShiftCode(k.code)) this.shiftTap = false;
    else if (!k.repeat) this.shiftTap = true;
    if (MODIFIER_CODES.has(k.code)) return b.heldCodes.has(k.code);

    // Out of the match while a vote is on (D-CLIENT-47): each zone's name is its key.
    const zone = st.spectate && !k.ctrl && !k.alt ? ZONE_NAMES.indexOf(letterOf(k) ?? ' ') : -1;
    if (zone >= 0 && zone < (this.ctx.client.view?.you.vote?.zones.length ?? 0)) {
      if (!k.repeat) this.ctx.emit({ t: 'Vote', zone });
      return true;
    }
    const r = resolveKey(b, k.code, k.ctrl, k.alt, k.shift, this.res);
    // B, then the letter shown on the cameo (§17.1). Any other key disarms; Esc only disarms.
    if (this.quickBuild) {
      this.quickBuild = false;
      const letter = !k.ctrl && !k.alt ? letterOf(k) : null;
      if (letter) {
        if (!k.repeat) this.ctx.emit({ t: 'QuickBuild', letter });
        return true;
      }
      if (r?.action === 'cancel') return true;
    }
    // Classic: the open tab's cameo letters work directly (§17.2), unless the key's own action applies right now.
    if (st.preset === 'classic' && !lookOnly(st) && !k.ctrl && !k.alt && !b.heldCodes.has(k.code)) {
      const letter = letterOf(k);
      if (letter && (!r || !this.applies(r.action)) && this.tabHasHotkey(letter)) {
        if (!k.repeat) this.ctx.emit({ t: 'QuickBuild', letter });
        return true;
      }
    }
    // Unbound chords stay with the browser (Ctrl+W/T/N and friends are never swallowed).
    if (!r) return !k.ctrl && !k.alt && b.heldCodes.has(k.code);
    if (!k.repeat) this.run(r, k);
    return true;
  }

  /** A key went up. Returns true when it was a game key. */
  keyUp(k: KeyIn): boolean {
    const st = this.ctx.st;
    this.held.delete(k.code);
    // macOS drops key-ups of keys released while Cmd is down: forget everything when Cmd lifts.
    if (k.code === 'MetaLeft' || k.code === 'MetaRight') {
      this.held.clear();
      this.callOff();
    }
    const b = this.bindings();
    let used = b.codes.has(k.code);
    if (isShiftCode(k.code)) {
      // Hold-vs-toggle (§17.5): in toggle mode a lone Shift tap latches the queue / add / keep modifier.
      if (this.shiftTap && st.settings.modifierMode === 'toggle' && !this.flying()) {
        this.ctx.emit({ t: 'QueueToggle' });
        used = true;
      }
      this.shiftTap = false;
    }
    const slot = this.heldCasts.get(k.code);
    if (slot) {
      if (k.typing || st.chatOpen || st.menuOpen) this.callOff();
      else this.cast(slot, false);
      this.heldCasts.delete(k.code);
      used = true;
    }
    if (this.scoreboard && this.codeOf(b, 'scoreboard', k.code)) {
      this.scoreboard = false;
      this.ctx.emit({ t: 'ToggleOverlay', overlay: 'scoreboard', on: false });
      used = true;
    }
    return used;
  }

  /** A pointer press while Shift is down used Shift as a modifier, so it isn't a toggle tap. */
  modifierUsed(): void {
    this.shiftTap = false;
  }

  /** Window lost focus: release everything (key-ups won't arrive). */
  blur(): void {
    this.held.clear();
    this.quickBuild = false;
    this.callOff();
    this.shiftTap = false;
    if (this.scoreboard) {
      this.scoreboard = false;
      this.ctx.emit({ t: 'ToggleOverlay', overlay: 'scoreboard', on: false });
    }
  }

  /** Commander fly input from held keys: Commander preset only (§17.2 Classic doesn't pilot). */
  fly(out: { x: number; y: number; boost: boolean }): typeof out {
    out.x = out.y = 0;
    out.boost = false;
    const st = this.ctx.st;
    if (st.preset !== 'commander' || this.blocked()) return out;
    const b = this.bindings();
    const fx = (this.isHeld(b, 'fly_right') ? 1 : 0) - (this.isHeld(b, 'fly_left') ? 1 : 0);
    const fy = (this.isHeld(b, 'fly_down') ? 1 : 0) - (this.isHeld(b, 'fly_up') ? 1 : 0);
    const n = fx && fy ? Math.SQRT1_2 : 1;
    out.x = fx * n;
    out.y = fy * n;
    out.boost = (fx !== 0 || fy !== 0) && this.isHeld(b, 'boost');
    return out;
  }

  /** Held pan keys (arrows; optional WASD in Classic), each axis −1..1. */
  pan(out: { x: number; y: number }): typeof out {
    out.x = out.y = 0;
    if (this.blocked()) return out;
    const b = this.bindings();
    out.x = (this.isHeld(b, 'pan_right') ? 1 : 0) - (this.isHeld(b, 'pan_left') ? 1 : 0);
    out.y = (this.isHeld(b, 'pan_down') ? 1 : 0) - (this.isHeld(b, 'pan_up') ? 1 : 0);
    return out;
  }

  // ---------------------------------------------------------------------------------------- internals
  private run(r: KeyResolution, k: KeyIn): void {
    const { st } = this.ctx;
    const emit = this.ctx.emit;
    const shift = shiftHeld(st, k.shift);
    const a = r.action;
    // Orbital View (§4.1): Space locks the pick in, R picks a random spot; the menus, chat and scoreboard still work.
    if (orbitPhase(this.ctx.client.view)) {
      if (a === 'snap_commander') return emit({ t: 'DropLock' });
      if (a === 'rotate') return emit({ t: 'DropRandom' });
      if (r.group >= 0 || (a !== 'cancel' && a !== 'menu' && a !== 'chat_team' && a !== 'chat_all' && a !== 'scoreboard')) return;
    }
    // Looking around after the end (§3.3): the camera, the menus and the chat.
    if (st.finale && (r.group >= 0 || (a !== 'cancel' && a !== 'menu' && a !== 'chat_team' && a !== 'chat_all' && a !== 'scoreboard' && a !== 'tactical_view'))) return;
    // Out of the match (§13.10): Q and E go through the players you may watch, 1 to 0 pick one off the list.
    if (st.spectate) {
      if (r.group >= 0) {
        const o = this.ctx.client.view?.you.spectate?.options[(r.group + 9) % 10];
        if (o) emit({ t: 'Spectate', player: o.player });
        return;
      }
      if (a === 'ability_q') return emit({ t: 'Spectate', step: -1 });
      if (a === 'ability_e') return emit({ t: 'Spectate', step: 1 });
      if (!WATCH_KEYS.has(a)) return;
    }
    if (r.group >= 0) return this.group(r.group, k, shift);
    const tab = TAB_FOR[a];
    if (tab) return emit({ t: 'SidebarTab', tab });
    const slot = ABILITY_FOR[a];
    if (slot) {
      if (st.settings.castOn === 'press') return this.cast(slot, undefined, shift);
      this.heldCasts.set(k.code, slot);
      return this.cast(slot, true, shift);
    }
    switch (a) {
      case 'relic_1':
      case 'relic_2':
        // Point relics aim first (the reticle follows the cursor); the same key again fires at it (D-CLIENT-29).
        return emit({ t: 'Relic', slot: a === 'relic_1' ? 0 : 1 });
      case 'contraband_1':
      case 'contraband_2': {
        const view = this.ctx.client.view;
        const kind = view && heldContraband(view.you)[a === 'contraband_1' ? 0 : 1];
        if (kind) emit({ t: 'Contraband', item: kind.def.id });
        return;
      }
      case 'camera_follow':
        return emit({ t: 'CameraFollow' });
      case 'snap_commander':
        return emit({ t: 'SnapToCommander' });
      case 'jump_alert':
        return emit({ t: 'JumpAlert' });
      case 'jump_core':
        return emit({ t: 'JumpCore' });
      case 'tactical_view':
        return emit({ t: 'ToggleOverlay', overlay: 'tactical' });
      case 'grid_overlay':
        return emit({ t: 'ToggleOverlay', overlay: 'grid' });
      case 'select_commander':
        return emit({ t: 'SelectSpecial', what: 'commander', add: shift });
      case 'select_army':
        return emit({ t: 'SelectSpecial', what: 'army', add: shift });
      case 'select_idle_builders':
        return emit({ t: 'SelectSpecial', what: 'idle_builders', add: shift });
      case 'attack_move':
      case 'guard':
      case 'patrol':
        return this.toggleMode(a);
      case 'repair_mode':
        return this.toggleMode('repair');
      case 'sell_mode':
        return this.toggleMode('sell');
      case 'trade':
        return emit({ t: 'Trade' });
      case 'stop':
        return emit({ t: 'UnitOrder', order: 'stop' });
      case 'hold':
        return emit({ t: 'UnitOrder', order: 'hold' });
      case 'unload':
        return emit({ t: 'Unload' });
      case 'quick_build':
        this.quickBuild = true;
        return;
      case 'rotate':
        if (st.placement) emit({ t: 'Rotate', dir: k.shift ? -1 : 1 });
        return;
      case 'chat_team':
        return emit({ t: 'OpenChat', team: true });
      case 'chat_all':
        return emit({ t: 'OpenChat', team: false });
      case 'scoreboard':
        if (!this.scoreboard) {
          this.scoreboard = true;
          emit({ t: 'ToggleOverlay', overlay: 'scoreboard', on: true });
        }
        return;
      case 'cancel':
        // Esc: abort a box drag first, then the controller's cancel chain (what a held ability key shows → trade window →
        // line → placement → mode → chat → menu, D-CLIENT-15, D-CLIENT-48).
        if (this.hooks.abortDrag()) return;
        return emit({ t: 'Cancel' });
      case 'menu':
        return emit({ t: 'Menu' });
      default:
        return; // held actions are polled
    }
  }

  /** 1–0 recall · Ctrl+# assign · Shift+# add · double-tap # centres the camera (§17.1). */
  private group(index: number, k: KeyIn, shift: boolean): void {
    const emit = this.ctx.emit;
    if (k.ctrl) return emit({ t: 'ControlGroup', index, op: 'assign' });
    if (shift) return emit({ t: 'ControlGroup', index, op: 'add' });
    emit({ t: 'ControlGroup', index, op: 'recall' });
    if (this.lastGroup === index && k.t - this.lastGroupT <= this.ctx.st.settings.doubleTapMs) {
      emit({ t: 'ControlGroup', index, op: 'center' });
      this.lastGroup = -1;
    } else {
      this.lastGroup = index;
      this.lastGroupT = k.t;
    }
  }

  /** Drops what a held ability key shows: nothing goes out when it comes up. */
  private callOff(): void {
    this.heldCasts.clear();
    if (this.ctx.st.aim?.held) this.ctx.emit({ t: 'Cancel' });
  }

  private cast(slot: AbilitySlot, hold?: boolean, queue?: boolean): void {
    const has = this.hooks.aim(this.aimPt);
    const x = has ? this.aimPt.x : undefined;
    const y = has ? this.aimPt.y : undefined;
    const target = has ? pickAt(this.ctx, this.aimPt.x, this.aimPt.y, PICK_SLOP_CSS.mouse) || undefined : undefined;
    this.ctx.emit({ t: 'Ability', slot, x, y, target, hold, queue: queue || undefined });
  }

  private toggleMode(mode: InputMode): void {
    this.ctx.emit({ t: 'SetMode', mode: this.ctx.st.mode === mode ? 'normal' : mode });
  }

  /** Does the action do something right now? (Classic cameo letters fall through otherwise.) */
  private applies(action: ActionId): boolean {
    const when = actionDef(action).when;
    if (when === 'units') return hasUnitSelection(this.ctx.client);
    if (when === 'placing') return !!this.ctx.st.placement;
    if (when === 'cargo') return selectionHasCargo(this.ctx.client, this.ctx.st.selection);
    return when !== 'spare';
  }

  private tabHasHotkey(letter: string): boolean {
    const st = this.ctx.st;
    const list = this.ctx.client.view?.you.buildables;
    if (list && list.some((b) => b.tab === st.sidebar.tab && b.hotkey === letter)) return true;
    // The SPC tab's powers have letters too (D-CLIENT-32).
    return st.sidebar.tab === 'SPC' && spcPowers(this.ctx.client).some((p) => p.hotkey === letter);
  }

  private blocked(): boolean {
    const st = this.ctx.st;
    if (st.chatOpen || st.menuOpen || finaleCovers(st.finale)) return true;
    const h = this.held;
    return h.has('ControlLeft') || h.has('ControlRight') || h.has('AltLeft') || h.has('AltRight');
  }

  private flying(): boolean {
    const f = this.fly(this.flyTmp);
    return f.x !== 0 || f.y !== 0;
  }

  private isHeld(b: CompiledBindings, action: ActionId): boolean {
    const codes = b.held.get(action);
    if (!codes) return false;
    for (const c of codes) if (this.held.has(c)) return true;
    return false;
  }

  private codeOf(b: CompiledBindings, action: ActionId, code: string): boolean {
    for (const s of b.slots[action]) if (parseChord(s)?.code === code) return true;
    return false;
  }
}

// ------------------------------------------------------------------------------------------ Keyboard Lock
interface KeyboardLockApi {
  lock(codes?: string[]): Promise<void>;
  unlock(): void;
}

/** navigator.keyboard (Chromium only), or null. */
export function keyboardLockApi(): KeyboardLockApi | null {
  if (typeof navigator === 'undefined') return null;
  const k = (navigator as unknown as { keyboard?: Partial<KeyboardLockApi> }).keyboard;
  return k && typeof k.lock === 'function' && typeof k.unlock === 'function' ? (k as KeyboardLockApi) : null;
}

/** Keys to lock in fullscreen so Esc and the bound F-keys reach the game (§17.0). */
export function lockCodes(b: CompiledBindings): string[] {
  const out = ['Escape'];
  for (const c of b.codes) if (/^F\d+$/.test(c) && c !== 'F11' && c !== 'F12') out.push(c);
  return out;
}
