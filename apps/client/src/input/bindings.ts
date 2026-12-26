// Key bindings (§17.0 "All bindings are rebindable", §17.1 Commander preset, §17.2 Classic RTS
// preset, §17.5 rebinding). The default tables are plain data; Settings.bindings holds the player's
// overrides. compileBindings() merges both into the lookups the keyboard adapter queries on every key
// event; listBindings / rebind / resetBindings / chordFromEvent / chordLabel are the API the settings
// screen uses to show and change them.
//
// A chord is a KeyboardEvent.code (a physical key position, so WASD stays under the left hand on
// AZERTY) with optional modifier prefixes in canonical order: "Ctrl+Alt+Shift+KeyA". Meta/Cmd is never
// bound (OS and browser shortcuts), and no binding may produce Ctrl+W, Ctrl+T or Ctrl+N (§17.0:
// browsers don't let pages block them).
//
// Settings.bindings keys: "<preset>.<action>" for the primary slot and "<preset>.<action>.alt" for the
// secondary one; a bare "<action>" (or "<action>.alt") applies to both presets. "" unbinds a slot.
// Mouse buttons are fixed by §17.1 (LMB select, RMB command, MMB pan) and are not in these tables.
import type { ControlPreset } from '../game/settings';

/** press = fires on key down (abilities: and when it comes up, Settings.castOn); held = polled every frame; group = control group key. */
export type ActionKind = 'press' | 'held' | 'group';
export type BindingGroup = 'commander' | 'camera' | 'selection' | 'orders' | 'building' | 'interface';

interface ActionSpec {
  readonly id: string;
  readonly label: string;
  readonly group: BindingGroup;
  readonly kind: ActionKind;
  /**
   * Only meaningful with own units selected / while placing (Classic cameo letters fall through otherwise, §17.2);
   * 'spare' = always, but a cameo letter comes first there.
   */
  readonly when?: 'units' | 'placing' | 'cargo' | 'spare';
}

export const ACTIONS = [
  { id: 'fly_up', label: 'Fly up', group: 'commander', kind: 'held' },
  { id: 'fly_down', label: 'Fly down', group: 'commander', kind: 'held' },
  { id: 'fly_left', label: 'Fly left', group: 'commander', kind: 'held' },
  { id: 'fly_right', label: 'Fly right', group: 'commander', kind: 'held' },
  { id: 'boost', label: 'Boost (while flying)', group: 'commander', kind: 'held' },
  { id: 'ability_q', label: 'Signature ability', group: 'commander', kind: 'press' },
  { id: 'ability_e', label: 'Flare', group: 'commander', kind: 'press' },
  { id: 'ability_t', label: 'Payload pick up / drop', group: 'commander', kind: 'press' },
  { id: 'relic_1', label: 'Use relic 1', group: 'commander', kind: 'press' },
  { id: 'relic_2', label: 'Use relic 2', group: 'commander', kind: 'press' },
  { id: 'contraband_1', label: 'Use contraband 1', group: 'commander', kind: 'press', when: 'spare' },
  { id: 'contraband_2', label: 'Use contraband 2', group: 'commander', kind: 'press', when: 'spare' },
  { id: 'camera_follow', label: 'Camera follow on/off', group: 'camera', kind: 'press' },
  { id: 'snap_commander', label: 'Snap camera to commander', group: 'camera', kind: 'press' },
  { id: 'jump_alert', label: 'Jump to last alert', group: 'camera', kind: 'press' },
  { id: 'jump_core', label: 'Jump to Core', group: 'camera', kind: 'press' },
  { id: 'pan_up', label: 'Pan up', group: 'camera', kind: 'held' },
  { id: 'pan_down', label: 'Pan down', group: 'camera', kind: 'held' },
  { id: 'pan_left', label: 'Pan left', group: 'camera', kind: 'held' },
  { id: 'pan_right', label: 'Pan right', group: 'camera', kind: 'held' },
  { id: 'tactical_view', label: 'Tactical View', group: 'camera', kind: 'press' },
  { id: 'grid_overlay', label: 'Grid & Build Area overlay', group: 'camera', kind: 'press' },
  { id: 'select_commander', label: 'Select commander', group: 'selection', kind: 'press' },
  { id: 'select_army', label: 'Select all combat units', group: 'selection', kind: 'press' },
  { id: 'select_idle_builders', label: 'Select idle builders', group: 'selection', kind: 'press' },
  { id: 'group_1', label: 'Control group 1', group: 'selection', kind: 'group' },
  { id: 'group_2', label: 'Control group 2', group: 'selection', kind: 'group' },
  { id: 'group_3', label: 'Control group 3', group: 'selection', kind: 'group' },
  { id: 'group_4', label: 'Control group 4', group: 'selection', kind: 'group' },
  { id: 'group_5', label: 'Control group 5', group: 'selection', kind: 'group' },
  { id: 'group_6', label: 'Control group 6', group: 'selection', kind: 'group' },
  { id: 'group_7', label: 'Control group 7', group: 'selection', kind: 'group' },
  { id: 'group_8', label: 'Control group 8', group: 'selection', kind: 'group' },
  { id: 'group_9', label: 'Control group 9', group: 'selection', kind: 'group' },
  { id: 'group_0', label: 'Control group 0', group: 'selection', kind: 'group' },
  { id: 'attack_move', label: 'Attack-move (then click)', group: 'orders', kind: 'press', when: 'units' },
  { id: 'stop', label: 'Stop', group: 'orders', kind: 'press', when: 'units' },
  { id: 'hold', label: 'Hold', group: 'orders', kind: 'press', when: 'units' },
  { id: 'guard', label: 'Guard (then click)', group: 'orders', kind: 'press', when: 'units' },
  { id: 'patrol', label: 'Patrol (then click)', group: 'orders', kind: 'press', when: 'units' },
  { id: 'unload', label: 'Unload transports / garrisons', group: 'orders', kind: 'press', when: 'cargo' },
  { id: 'unit_ability_z', label: 'Unit ability 1', group: 'orders', kind: 'press', when: 'units' },
  { id: 'unit_ability_x', label: 'Unit ability 2', group: 'orders', kind: 'press', when: 'units' },
  { id: 'unit_ability_c', label: 'Unit ability 3', group: 'orders', kind: 'press', when: 'units' },
  { id: 'tab_cmd', label: 'Sidebar: Command', group: 'building', kind: 'press' },
  { id: 'tab_ind', label: 'Sidebar: Industry', group: 'building', kind: 'press' },
  { id: 'tab_pwr', label: 'Sidebar: Power', group: 'building', kind: 'press' },
  { id: 'tab_def', label: 'Sidebar: Defense', group: 'building', kind: 'press' },
  { id: 'tab_inf', label: 'Sidebar: Infantry', group: 'building', kind: 'press' },
  { id: 'tab_veh', label: 'Sidebar: Vehicles', group: 'building', kind: 'press' },
  { id: 'tab_air', label: 'Sidebar: Air', group: 'building', kind: 'press' },
  { id: 'tab_spc', label: 'Sidebar: Special', group: 'building', kind: 'press' },
  { id: 'quick_build', label: 'Quick build (then the cameo letter)', group: 'building', kind: 'press' },
  { id: 'rotate', label: 'Rotate placement', group: 'building', kind: 'press', when: 'placing' },
  { id: 'repair_mode', label: 'Repair mode', group: 'building', kind: 'press' },
  { id: 'sell_mode', label: 'Sell mode', group: 'building', kind: 'press' },
  { id: 'trade', label: 'Materials / Exchange', group: 'building', kind: 'press', when: 'spare' },
  { id: 'chat_team', label: 'Chat: team', group: 'interface', kind: 'press' },
  { id: 'chat_all', label: 'Chat: all', group: 'interface', kind: 'press' },
  { id: 'scoreboard', label: 'Scoreboard (hold)', group: 'interface', kind: 'press' },
  { id: 'cancel', label: 'Cancel / menu', group: 'interface', kind: 'press' },
  { id: 'menu', label: 'Menu', group: 'interface', kind: 'press' },
] as const satisfies readonly ActionSpec[];

export type ActionId = (typeof ACTIONS)[number]['id'];
export interface ActionDef extends ActionSpec {
  readonly id: ActionId;
}
/** Primary and secondary chord ("" = unbound). */
export type Slots = readonly [string, string];

const DEFS = new Map<ActionId, ActionDef>(ACTIONS.map((a) => [a.id, a as ActionDef]));

export function actionDef(id: ActionId): ActionDef {
  return DEFS.get(id)!;
}

export function isActionId(id: string): id is ActionId {
  return DEFS.has(id as ActionId);
}

// ------------------------------------------------------------------------------------------ defaults
type TableSpec = Partial<Record<ActionId, string | Slots>>;

/** Rows shared by both presets (§17.1; §17.2 lists only the differences). */
const COMMON: TableSpec = {
  ability_q: 'KeyQ',
  ability_e: 'KeyE',
  ability_t: 'KeyT',
  relic_1: 'KeyY',
  relic_2: 'Shift+KeyY',
  contraband_1: 'KeyL',
  contraband_2: 'Shift+KeyL',
  camera_follow: 'KeyF',
  snap_commander: 'Space',
  jump_alert: 'Backspace',
  jump_core: 'Home',
  pan_up: 'ArrowUp',
  pan_down: 'ArrowDown',
  pan_left: 'ArrowLeft',
  pan_right: 'ArrowRight',
  tactical_view: 'KeyM',
  grid_overlay: 'KeyO',
  select_commander: 'Backquote',
  select_army: 'Ctrl+KeyA',
  select_idle_builders: 'KeyN',
  group_1: 'Digit1',
  group_2: 'Digit2',
  group_3: 'Digit3',
  group_4: 'Digit4',
  group_5: 'Digit5',
  group_6: 'Digit6',
  group_7: 'Digit7',
  group_8: 'Digit8',
  group_9: 'Digit9',
  group_0: 'Digit0',
  hold: 'KeyH',
  guard: 'KeyG',
  patrol: 'KeyP',
  unload: 'KeyU',
  unit_ability_z: 'KeyZ',
  unit_ability_x: 'KeyX',
  unit_ability_c: 'KeyC',
  tab_cmd: 'F1',
  tab_ind: 'F2',
  tab_pwr: 'F3',
  tab_def: 'F4',
  tab_inf: 'F5',
  tab_veh: 'F6',
  tab_air: 'F7',
  tab_spc: 'F8',
  rotate: 'KeyR',
  repair_mode: 'KeyJ',
  sell_mode: 'KeyK',
  trade: 'KeyI',
  chat_team: 'Enter',
  chat_all: 'Shift+Enter',
  scoreboard: 'Tab',
  cancel: 'Escape',
  menu: 'F10',
};

function table(over: TableSpec): Readonly<Record<ActionId, Slots>> {
  const out = {} as Record<ActionId, Slots>;
  for (const a of ACTIONS) {
    const v = over[a.id] ?? COMMON[a.id] ?? '';
    out[a.id] = typeof v === 'string' ? [v, ''] : v;
  }
  return out;
}

/** Default binding tables per preset. */
export const DEFAULT_BINDINGS: Readonly<Record<ControlPreset, Readonly<Record<ActionId, Slots>>>> = {
  // §17.1: WASD flies, Shift boosts while flying, V stops, B + letter quick-builds; attack-move is Ctrl+RMB.
  commander: table({
    fly_up: 'KeyW',
    fly_down: 'KeyS',
    fly_left: 'KeyA',
    fly_right: 'KeyD',
    boost: ['ShiftLeft', 'ShiftRight'],
    stop: 'KeyV',
    quick_build: 'KeyB',
  }),
  // §17.2: no piloting; A then click attack-moves, S stops, cameo letters work directly (no B), and
  // WASD panning is optional: the secondary pan slots are free for it (rebinding A/S away first).
  classic: table({
    attack_move: 'KeyA',
    stop: 'KeyS',
  }),
};

// ------------------------------------------------------------------------------------------ chords
export interface Chord {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

/** Codes of modifier keys: bindable only as held keys (Boost), never as a chord's main key otherwise. */
export const MODIFIER_CODES: ReadonlySet<string> = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight']);
const META_CODES: ReadonlySet<string> = new Set(['MetaLeft', 'MetaRight', 'OSLeft', 'OSRight']);
/** Ctrl+W / Ctrl+T / Ctrl+N can't be blocked by a page (§17.0). */
const UNBLOCKABLE_WITH_CTRL: ReadonlySet<string> = new Set(['KeyW', 'KeyT', 'KeyN']);
const CODE_RE = /^[A-Za-z][A-Za-z0-9]*$/;

/** Canonical chord string for a key event's code and modifiers. */
export function chordKey(code: string, ctrl: boolean, alt: boolean, shift: boolean): string {
  if (MODIFIER_CODES.has(code)) return code;
  return `${ctrl ? 'Ctrl+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${code}`;
}

export function parseChord(s: string): Chord | null {
  if (!s) return null;
  const parts = s.split('+');
  const code = parts.pop()!;
  if (!CODE_RE.test(code)) return null;
  const c: Chord = { code, ctrl: false, alt: false, shift: false };
  for (const p of parts) {
    if (p === 'Ctrl') c.ctrl = true;
    else if (p === 'Alt') c.alt = true;
    else if (p === 'Shift') c.shift = true;
    else return null;
  }
  if (MODIFIER_CODES.has(code)) c.ctrl = c.alt = c.shift = false;
  return c;
}

export function formatChord(c: Chord): string {
  return chordKey(c.code, c.ctrl, c.alt, c.shift);
}

/**
 * Every chord a binding reacts to (for conflict checks): held keys also fire with Shift held (boost /
 * fast pan), control group keys take Ctrl (assign) and Shift (add).
 */
function effectiveChords(kind: ActionKind, c: Chord): string[] {
  if (kind === 'group') return [c.code, `Ctrl+${c.code}`, `Shift+${c.code}`, `Ctrl+Shift+${c.code}`];
  if (kind === 'held') return MODIFIER_CODES.has(c.code) ? [c.code] : [c.code, `Shift+${c.code}`];
  return [formatChord(c)];
}

/** Normalize a chord for an action kind (held and group keys are bare codes). */
function normalize(kind: ActionKind, c: Chord): Chord {
  return kind === 'press' ? c : { code: c.code, ctrl: false, alt: false, shift: false };
}

export type BindError = 'unknown_action' | 'invalid_chord' | 'forbidden' | 'reserved';

/** Why `chord` can't be bound to an action of `kind` (null = fine). */
export function chordError(kind: ActionKind, chord: string): BindError | null {
  const p = parseChord(chord);
  if (!p) return 'invalid_chord';
  const c = normalize(kind, p);
  if (META_CODES.has(c.code)) return 'reserved';
  if (MODIFIER_CODES.has(c.code) && kind !== 'held') return 'reserved';
  if (effectiveChords(kind, c).some((s) => s.startsWith('Ctrl+') && UNBLOCKABLE_WITH_CTRL.has(s.slice(s.lastIndexOf('+') + 1)))) return 'forbidden';
  return null;
}

/** True if the chord would produce Ctrl+W / Ctrl+T / Ctrl+N (never bindable, §17.0). */
export function isForbiddenChord(chord: string): boolean {
  const c = parseChord(chord);
  return !!c && c.ctrl && UNBLOCKABLE_WITH_CTRL.has(c.code);
}

// ------------------------------------------------------------------------------------------ overrides
function overrideKey(preset: ControlPreset, action: ActionId, slot: 0 | 1): string {
  return `${preset}.${action}${slot ? '.alt' : ''}`;
}

function globalKey(action: ActionId, slot: 0 | 1): string {
  return `${action}${slot ? '.alt' : ''}`;
}

/** The chord in one slot after overrides ("" = unbound). Invalid or forbidden overrides are ignored. */
export function bindingSlot(preset: ControlPreset, overrides: Readonly<Record<string, string>>, action: ActionId, slot: 0 | 1): string {
  const def = actionDef(action);
  for (const k of [overrideKey(preset, action, slot), globalKey(action, slot)]) {
    const v = overrides[k];
    if (v === undefined) continue;
    if (v === '') return '';
    if (chordError(def.kind, v)) continue;
    return formatChord(normalize(def.kind, parseChord(v)!));
  }
  return DEFAULT_BINDINGS[preset][action][slot];
}

/** Both slots of every action for a preset, overrides applied. */
export function effectiveBindings(preset: ControlPreset, overrides: Readonly<Record<string, string>>): Record<ActionId, Slots> {
  const out = {} as Record<ActionId, Slots>;
  for (const a of ACTIONS) out[a.id] = [bindingSlot(preset, overrides, a.id, 0), bindingSlot(preset, overrides, a.id, 1)];
  return out;
}

// ------------------------------------------------------------------------------------------ compiled
/** Lookups for the keyboard adapter (rebuilt when the preset or Settings.bindings change). */
export interface CompiledBindings {
  readonly preset: ControlPreset;
  readonly slots: Readonly<Record<ActionId, Slots>>;
  /** Exact chord → press action. */
  readonly press: ReadonlyMap<string, ActionId>;
  /** Bare code → control group index (key 1 → 1 … key 0 → 0). */
  readonly groups: ReadonlyMap<string, number>;
  /** Held action → its codes. */
  readonly held: ReadonlyMap<ActionId, readonly string[]>;
  /** Codes of held actions (preventDefault on press, e.g. arrows don't scroll the page). */
  readonly heldCodes: ReadonlySet<string>;
  /** Every code any binding uses (Keyboard Lock list, §17.0). */
  readonly codes: ReadonlySet<string>;
}

export function compileBindings(preset: ControlPreset, overrides: Readonly<Record<string, string>>): CompiledBindings {
  const slots = effectiveBindings(preset, overrides);
  const press = new Map<string, ActionId>();
  const groups = new Map<string, number>();
  const held = new Map<ActionId, string[]>();
  const heldCodes = new Set<string>();
  const codes = new Set<string>();
  for (const a of ACTIONS) {
    for (const s of slots[a.id]) {
      const c = parseChord(s);
      if (!c) continue;
      codes.add(c.code);
      if (a.kind === 'held') {
        const list = held.get(a.id) ?? [];
        list.push(c.code);
        held.set(a.id, list);
        heldCodes.add(c.code);
      } else if (a.kind === 'group') {
        if (!groups.has(c.code)) groups.set(c.code, Number(a.id.slice(6)));
      } else {
        const k = formatChord(c);
        if (!press.has(k)) press.set(k, a.id);
      }
    }
  }
  return { preset, slots, press, groups, held, heldCodes, codes };
}

/** A key press resolved against the bindings. */
export interface KeyResolution {
  action: ActionId;
  /** Control group index for group actions, else −1. */
  group: number;
}

/**
 * Press action for a key event. Ctrl and Alt must match exactly; an unmatched Shift falls back to the
 * unshifted chord (so Q still casts while Shift boosts), unless a Shift chord is bound (Shift+Y = relic 2).
 */
export function resolveKey(b: CompiledBindings, code: string, ctrl: boolean, alt: boolean, shift: boolean, out: KeyResolution): KeyResolution | null {
  const a = b.press.get(chordKey(code, ctrl, alt, shift)) ?? (shift ? b.press.get(chordKey(code, ctrl, alt, false)) : undefined);
  if (a) {
    out.action = a;
    out.group = -1;
    return out;
  }
  const g = alt ? undefined : b.groups.get(code);
  if (g === undefined) return null;
  out.action = (g === 0 ? 'group_0' : `group_${g}`) as ActionId;
  out.group = g;
  return out;
}

// ------------------------------------------------------------------------------------------ rebinding API
export interface BindingInfo {
  action: ActionId;
  label: string;
  group: BindingGroup;
  kind: ActionKind;
  slots: Slots;
  defaults: Slots;
}

/** Rows for the settings screen. */
export function listBindings(preset: ControlPreset, overrides: Readonly<Record<string, string>>): BindingInfo[] {
  const eff = effectiveBindings(preset, overrides);
  return ACTIONS.map((a) => ({ action: a.id, label: a.label, group: a.group, kind: a.kind, slots: eff[a.id], defaults: DEFAULT_BINDINGS[preset][a.id] }));
}

export interface RebindResult {
  /** New Settings.bindings (the input object is not mutated). */
  bindings: Record<string, string>;
  /** Slots that lost their chord because the new one took it. */
  conflicts: { action: ActionId; slot: 0 | 1 }[];
  error: BindError | null;
}

/**
 * Bind `chord` (null/"" = unbind) to one slot of an action in a preset. Other slots using an
 * overlapping chord in that preset are unbound and reported. Refuses Ctrl+W/T/N, Meta and bare
 * modifiers on non-held actions.
 */
export function rebind(overrides: Readonly<Record<string, string>>, preset: ControlPreset, action: string, slot: 0 | 1, chord: string | null): RebindResult {
  const bindings = { ...overrides };
  if (!isActionId(action)) return { bindings, conflicts: [], error: 'unknown_action' };
  const def = actionDef(action);
  if (!chord) {
    bindings[overrideKey(preset, action, slot)] = '';
    return { bindings, conflicts: [], error: null };
  }
  const err = chordError(def.kind, chord);
  if (err) return { bindings, conflicts: [], error: err };
  const c = normalize(def.kind, parseChord(chord)!);
  const mine = new Set(effectiveChords(def.kind, c));
  const eff = effectiveBindings(preset, overrides);
  const conflicts: RebindResult['conflicts'] = [];
  for (const a of ACTIONS) {
    for (const s of [0, 1] as const) {
      if (a.id === action && s === slot) continue;
      const other = parseChord(eff[a.id][s]);
      if (!other) continue;
      if (effectiveChords(a.kind, other).some((x) => mine.has(x))) {
        bindings[overrideKey(preset, a.id, s)] = '';
        conflicts.push({ action: a.id, slot: s });
      }
    }
  }
  bindings[overrideKey(preset, action, slot)] = formatChord(c);
  return { bindings, conflicts, error: null };
}

/** Restore defaults for one action (or every action) of a preset; other presets are untouched. */
export function resetBindings(overrides: Readonly<Record<string, string>>, preset: ControlPreset, action?: ActionId): Record<string, string> {
  const out = { ...overrides };
  for (const a of ACTIONS) {
    if (action && a.id !== action) continue;
    for (const s of [0, 1] as const) {
      delete out[overrideKey(preset, a.id, s)];
      // A both-presets override would still apply: shadow it with the default.
      if (out[globalKey(a.id, s)] !== undefined) out[overrideKey(preset, a.id, s)] = DEFAULT_BINDINGS[preset][a.id][s];
    }
  }
  return out;
}

/** Chord for a captured key event (settings screen "press a key"); null for Meta or unknown keys. */
export function chordFromEvent(e: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): string | null {
  if (e.metaKey || META_CODES.has(e.code) || !CODE_RE.test(e.code) || e.code === 'Unidentified') return null;
  return chordKey(e.code, e.ctrlKey, e.altKey, e.shiftKey);
}

const CODE_LABELS: Readonly<Record<string, string>> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Space: 'Space',
  Escape: 'Esc',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Tab: 'Tab',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ShiftLeft: 'Shift',
  ShiftRight: 'Right Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Right Ctrl',
  AltLeft: 'Alt',
  AltRight: 'Right Alt',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Delete: 'Del',
  Insert: 'Ins',
};

/** Label for a key code; pass navigator.keyboard.getLayoutMap() (Chromium) to show the user's layout. */
export function keyLabel(code: string, layout?: { get(code: string): string | undefined }): string {
  const fromLayout = layout?.get(code);
  if (fromLayout && fromLayout.trim()) return fromLayout.length === 1 ? fromLayout.toUpperCase() : fromLayout;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `Num ${code.slice(6)}`;
  return CODE_LABELS[code] ?? code;
}

/** Human-readable chord ("Shift+Y", "Ctrl+A", "`"); "" for unbound. */
export function chordLabel(chord: string, layout?: { get(code: string): string | undefined }): string {
  const c = parseChord(chord);
  if (!c) return '';
  return `${c.ctrl ? 'Ctrl+' : ''}${c.alt ? 'Alt+' : ''}${c.shift ? 'Shift+' : ''}${keyLabel(c.code, layout)}`;
}
