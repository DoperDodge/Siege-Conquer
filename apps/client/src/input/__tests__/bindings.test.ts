// Binding tables (§17.1 Commander, §17.2 Classic) and the rebinding API (§17.5).
import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  DEFAULT_BINDINGS,
  chordError,
  chordFromEvent,
  chordLabel,
  compileBindings,
  effectiveBindings,
  isForbiddenChord,
  keyLabel,
  listBindings,
  parseChord,
  rebind,
  resetBindings,
  resolveKey,
  type ActionId,
  type KeyResolution,
} from '../bindings';

const out = (): KeyResolution => ({ action: 'cancel', group: -1 });
const key = (preset: 'commander' | 'classic', code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}, over: Record<string, string> = {}) => {
  const r = resolveKey(compileBindings(preset, over), code, !!mods.ctrl, !!mods.alt, !!mods.shift, out());
  return r ? (r.group >= 0 ? `group ${r.group}` : r.action) : null;
};

describe('default tables', () => {
  it('Commander preset covers every §17.1 row', () => {
    const b = DEFAULT_BINDINGS.commander;
    const rows: Partial<Record<ActionId, string>> = {
      fly_up: 'KeyW', fly_left: 'KeyA', fly_down: 'KeyS', fly_right: 'KeyD', ability_q: 'KeyQ', ability_e: 'KeyE', ability_t: 'KeyT',
      relic_1: 'KeyY', relic_2: 'Shift+KeyY', camera_follow: 'KeyF', snap_commander: 'Space', jump_alert: 'Backspace', jump_core: 'Home',
      pan_up: 'ArrowUp', tactical_view: 'KeyM', grid_overlay: 'KeyO', select_commander: 'Backquote', select_army: 'Ctrl+KeyA',
      select_idle_builders: 'KeyN', group_1: 'Digit1', group_0: 'Digit0', stop: 'KeyV', hold: 'KeyH', guard: 'KeyG', patrol: 'KeyP',
      unit_ability_z: 'KeyZ', unit_ability_x: 'KeyX', unit_ability_c: 'KeyC', tab_cmd: 'F1', tab_spc: 'F8', quick_build: 'KeyB', rotate: 'KeyR',
      repair_mode: 'KeyJ', sell_mode: 'KeyK', chat_team: 'Enter', chat_all: 'Shift+Enter', scoreboard: 'Tab', cancel: 'Escape', menu: 'F10',
    };
    for (const [a, chord] of Object.entries(rows)) expect(b[a as ActionId][0], a).toBe(chord);
    expect(b.boost).toEqual(['ShiftLeft', 'ShiftRight']);
    expect(b.attack_move).toEqual(['', '']); // Ctrl+RMB in the Commander preset
    // Not in the plan's table: D-CLIENT-48, D-CLIENT-51.
    for (const preset of ['commander', 'classic'] as const) expect(DEFAULT_BINDINGS[preset]).toMatchObject({ trade: ['KeyI', ''], contraband_1: ['KeyL', ''], contraband_2: ['Shift+KeyL', ''] });
  });

  it('Classic preset: no piloting, A = attack-move, S = stop, no B prefix, WASD free for optional panning', () => {
    const b = DEFAULT_BINDINGS.classic;
    for (const a of ['fly_up', 'fly_down', 'fly_left', 'fly_right', 'boost', 'quick_build'] as const) expect(b[a]).toEqual(['', '']);
    expect(b.attack_move[0]).toBe('KeyA');
    expect(b.stop[0]).toBe('KeyS');
    expect(b.pan_up).toEqual(['ArrowUp', '']);
    expect(key('classic', 'KeyA')).toBe('attack_move');
    expect(key('classic', 'KeyS')).toBe('stop');
    expect(key('classic', 'KeyB')).toBeNull();
  });

  it('defaults are valid, never Ctrl+W/T/N, and no two actions of a preset share a chord', () => {
    for (const preset of ['commander', 'classic'] as const) {
      const seen = new Map<string, string>();
      for (const a of ACTIONS) {
        for (const chord of DEFAULT_BINDINGS[preset][a.id]) {
          if (!chord) continue;
          expect(chordError(a.kind, chord), `${preset}.${a.id}`).toBeNull();
          expect(isForbiddenChord(chord)).toBe(false);
          // Conflict check through the rebinding API: rebinding a default onto itself frees nothing else.
          const slot = DEFAULT_BINDINGS[preset][a.id].indexOf(chord) as 0 | 1;
          expect(rebind({}, preset, a.id, slot, chord).conflicts, `${preset}.${a.id} ${chord}`).toEqual([]);
          const k = `${a.kind}:${chord}`;
          expect(seen.has(k), k).toBe(false);
          seen.set(k, a.id);
        }
      }
    }
  });
});

describe('resolveKey', () => {
  it('matches Ctrl/Alt exactly and falls back from Shift to the plain chord', () => {
    expect(key('commander', 'KeyA', { ctrl: true })).toBe('select_army');
    expect(key('commander', 'KeyA')).toBeNull(); // held (fly left), polled every frame
    expect(key('commander', 'KeyQ', { shift: true })).toBe('ability_q'); // Shift = boost while casting
    expect(key('commander', 'KeyY')).toBe('relic_1');
    expect(key('commander', 'KeyY', { shift: true })).toBe('relic_2');
    expect(key('commander', 'Enter', { shift: true })).toBe('chat_all');
    expect(key('commander', 'KeyQ', { alt: true })).toBeNull();
  });

  it('control group keys take Ctrl and Shift (assign / add) but not Alt', () => {
    expect(key('commander', 'Digit3')).toBe('group 3');
    expect(key('commander', 'Digit3', { ctrl: true })).toBe('group 3');
    expect(key('commander', 'Digit0', { shift: true })).toBe('group 0');
    expect(key('commander', 'Digit3', { alt: true })).toBeNull();
  });
});

describe('rebinding', () => {
  it('rebinds a slot and unbinds whatever used the chord', () => {
    const r = rebind({}, 'commander', 'ability_q', 0, 'KeyG');
    expect(r.error).toBeNull();
    expect(r.conflicts).toEqual([{ action: 'guard', slot: 0 }]);
    expect(r.bindings).toEqual({ 'commander.guard': '', 'commander.ability_q': 'KeyG' });
    expect(key('commander', 'KeyG', {}, r.bindings)).toBe('ability_q');
    expect(key('commander', 'KeyQ', {}, r.bindings)).toBeNull();
    expect(key('classic', 'KeyG', {}, r.bindings)).toBe('guard'); // other preset untouched
  });

  it('a held key also claims its Shift chord, a group key its Ctrl/Shift chords', () => {
    expect(rebind({}, 'commander', 'fly_up', 0, 'KeyY').conflicts).toEqual([
      { action: 'relic_1', slot: 0 },
      { action: 'relic_2', slot: 0 },
    ]);
    expect(rebind({}, 'commander', 'group_1', 0, 'KeyA').conflicts).toEqual([
      { action: 'fly_left', slot: 0 },
      { action: 'select_army', slot: 0 },
    ]);
  });

  it('refuses Ctrl+W/T/N (also via a group key), Meta and bare modifiers on press actions', () => {
    expect(rebind({}, 'commander', 'menu', 0, 'Ctrl+KeyW').error).toBe('forbidden');
    expect(rebind({}, 'commander', 'group_2', 0, 'KeyT').error).toBe('forbidden'); // Ctrl+T = assign
    expect(rebind({}, 'commander', 'menu', 0, 'MetaLeft').error).toBe('reserved');
    expect(rebind({}, 'commander', 'menu', 0, 'ControlLeft').error).toBe('reserved');
    expect(rebind({}, 'commander', 'boost', 1, 'ControlLeft').error).toBeNull();
    expect(rebind({}, 'commander', 'menu', 0, 'Ctrl+Bogus+KeyA').error).toBe('invalid_chord');
    expect(rebind({}, 'commander', 'no_such_action', 0, 'KeyA').error).toBe('unknown_action');
  });

  it('Classic optional WASD panning: bind the free secondary pan slots', () => {
    let o: Record<string, string> = {};
    o = rebind(o, 'classic', 'pan_up', 1, 'KeyW').bindings;
    o = rebind(o, 'classic', 'pan_left', 1, 'KeyA').bindings; // takes A from attack-move
    expect(effectiveBindings('classic', o).pan_up).toEqual(['ArrowUp', 'KeyW']);
    expect(effectiveBindings('classic', o).attack_move).toEqual(['', '']);
    const b = compileBindings('classic', o);
    expect(b.held.get('pan_left')).toEqual(['ArrowLeft', 'KeyA']);
    expect(b.heldCodes.has('KeyW')).toBe(true);
  });

  it('global overrides apply to both presets; per-preset ones win; "" unbinds; invalid ones are ignored', () => {
    const o = { select_commander: 'KeyU', 'classic.select_commander': 'KeyI', 'commander.camera_follow': '', 'commander.jump_core': 'Ctrl+KeyT' };
    expect(key('commander', 'KeyU', {}, o)).toBe('select_commander');
    expect(key('classic', 'KeyI', {}, o)).toBe('select_commander');
    expect(key('commander', 'KeyF', {}, o)).toBeNull();
    expect(key('commander', 'Home', {}, o)).toBe('jump_core');
  });

  it('resetBindings restores one action or the whole preset', () => {
    const o = rebind({}, 'commander', 'ability_q', 0, 'KeyG').bindings;
    expect(resetBindings(o, 'commander', 'ability_q')).toEqual({ 'commander.guard': '' });
    expect(resetBindings(o, 'commander')).toEqual({});
    // A both-presets override is shadowed by the preset default.
    expect(resetBindings({ tactical_view: 'KeyL' }, 'classic', 'tactical_view')).toEqual({ tactical_view: 'KeyL', 'classic.tactical_view': 'KeyM' });
  });

  it('lists rows for the settings screen with defaults', () => {
    const rows = listBindings('commander', { 'commander.ability_q': 'KeyL' });
    const q = rows.find((r) => r.action === 'ability_q')!;
    expect(q).toMatchObject({ label: 'Signature ability', group: 'commander', kind: 'press', slots: ['KeyL', ''], defaults: ['KeyQ', ''] });
    expect(rows.length).toBe(ACTIONS.length);
  });
});

describe('chords and labels', () => {
  it('captures chords from key events (never Meta)', () => {
    expect(chordFromEvent({ code: 'KeyA', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false })).toBe('Ctrl+Shift+KeyA');
    expect(chordFromEvent({ code: 'ShiftLeft', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false })).toBe('ShiftLeft');
    expect(chordFromEvent({ code: 'KeyA', ctrlKey: false, altKey: false, shiftKey: false, metaKey: true })).toBeNull();
    expect(parseChord('Alt+Ctrl+KeyA')).toEqual({ code: 'KeyA', ctrl: true, alt: true, shift: false });
  });

  it('labels keys, optionally from the keyboard layout map', () => {
    expect(chordLabel('Shift+KeyY')).toBe('Shift+Y');
    expect(chordLabel('Backquote')).toBe('`');
    expect(chordLabel('')).toBe('');
    expect(keyLabel('Digit7')).toBe('7');
    expect(keyLabel('KeyQ', new Map([['KeyQ', 'a']]))).toBe('A'); // AZERTY
  });
});
