// Keyboard half of the KeyboardMouse adapter (§17.1, §17.2, §17.0 browser rules, §17.5 options).
import { describe, expect, it } from 'vitest';
import type { Settings } from '../../game/settings';
import { KeyboardAdapter, lockCodes, type KeyIn } from '../keyboard';
import { RIFLE_A, setup, types } from './helpers';

function kb(o: { preset?: 'commander' | 'classic'; settings?: Partial<Settings>; controller?: boolean } = {}) {
  const f = setup({ settings: { preset: o.preset ?? 'commander', ...o.settings }, controller: o.controller });
  f.st.preset = o.preset ?? 'commander';
  let aim: { x: number; y: number } | null = { x: 100, y: 200 };
  let aborted = false;
  const k = new KeyboardAdapter(f.ctx, {
    aim(out) {
      if (!aim) return false;
      out.x = aim.x;
      out.y = aim.y;
      return true;
    },
    abortDrag: () => aborted,
  });
  const ev = (code: string, m: Partial<KeyIn> = {}): KeyIn => ({ code, key: m.key ?? (code.startsWith('Key') ? code.slice(3).toLowerCase() : ''), repeat: false, shift: false, ctrl: false, alt: false, meta: false, typing: false, t: f.clock.t, ...m });
  const down = (code: string, m: Partial<KeyIn> = {}) => k.keyDown(ev(code, m));
  const up = (code: string, m: Partial<KeyIn> = {}) => k.keyUp(ev(code, m));
  const press = (code: string, m: Partial<KeyIn> = {}) => {
    const used = down(code, m);
    up(code, m);
    return used;
  };
  return {
    ...f,
    k,
    down,
    up,
    press,
    setAim: (p: { x: number; y: number } | null) => (aim = p),
    setAborted: (v: boolean) => (aborted = v),
    fly: () => k.fly({ x: 0, y: 0, boost: false }),
    pan: () => k.pan({ x: 0, y: 0 }),
  };
}

/** An ability key pressed at the cursor, and let go there. */
const tapped = (slot: string) => [true, false].map((hold) => ({ t: 'Ability', slot, x: 100, y: 200, target: undefined, hold }));

describe('Commander preset', () => {
  it('WASD flies (diagonals normalized); ignored while Ctrl or Alt is held', () => {
    const t = kb();
    expect(t.down('KeyW')).toBe(true);
    expect(t.fly()).toEqual({ x: 0, y: -1, boost: false });
    t.down('KeyD');
    const f = t.fly();
    expect(f.x).toBeCloseTo(Math.SQRT1_2);
    expect(f.y).toBeCloseTo(-Math.SQRT1_2);
    t.down('ControlLeft', { ctrl: true });
    expect(t.fly()).toEqual({ x: 0, y: 0, boost: false });
    t.up('ControlLeft');
    t.up('KeyD');
    t.down('AltLeft', { alt: true });
    expect(t.fly()).toEqual({ x: 0, y: 0, boost: false });
  });

  it('Shift boosts only while flying; Ctrl+A selects the army instead of flying left', () => {
    const t = kb();
    t.down('ShiftLeft', { shift: true });
    expect(t.fly().boost).toBe(false);
    t.down('KeyW', { shift: true });
    expect(t.fly()).toEqual({ x: 0, y: -1, boost: true });
    t.up('KeyW');
    t.up('ShiftLeft');
    t.take();
    t.down('ControlLeft', { ctrl: true });
    expect(t.down('KeyA', { ctrl: true })).toBe(true);
    expect(t.fly().x).toBe(0);
    expect(t.take()).toEqual([{ t: 'SelectSpecial', what: 'army', add: false }]);
  });

  it('maps the §17.1 press rows to intents', () => {
    const t = kb();
    const cases: [string, Partial<KeyIn>, unknown][] = [
      ['KeyQ', {}, tapped('Q')],
      ['KeyE', {}, tapped('E')],
      // Relic keys only name the slot: the controller aims a point relic, or fires it on the second press (D-CLIENT-29).
      ['KeyY', {}, { t: 'Relic', slot: 0 }],
      ['KeyY', { shift: true }, { t: 'Relic', slot: 1 }],
      ['KeyF', {}, { t: 'CameraFollow' }],
      ['Space', {}, { t: 'SnapToCommander' }],
      ['Backspace', {}, { t: 'JumpAlert' }],
      ['Home', {}, { t: 'JumpCore' }],
      ['KeyM', {}, { t: 'ToggleOverlay', overlay: 'tactical' }],
      ['KeyO', {}, { t: 'ToggleOverlay', overlay: 'grid' }],
      ['Backquote', {}, { t: 'SelectSpecial', what: 'commander', add: false }],
      ['KeyN', {}, { t: 'SelectSpecial', what: 'idle_builders', add: false }],
      ['KeyV', {}, { t: 'UnitOrder', order: 'stop' }],
      ['KeyH', {}, { t: 'UnitOrder', order: 'hold' }],
      ['KeyG', {}, { t: 'SetMode', mode: 'guard' }],
      ['KeyP', {}, { t: 'SetMode', mode: 'patrol' }],
      ['KeyZ', {}, tapped('Z')],
      ['F2', {}, { t: 'SidebarTab', tab: 'IND' }],
      ['F8', {}, { t: 'SidebarTab', tab: 'SPC' }],
      ['KeyJ', {}, { t: 'SetMode', mode: 'repair' }],
      ['KeyK', {}, { t: 'SetMode', mode: 'sell' }],
      ['KeyI', {}, { t: 'Trade' }], // the trade window (D-CLIENT-48)
      ['Enter', {}, { t: 'OpenChat', team: true }],
      ['Enter', { shift: true }, { t: 'OpenChat', team: false }],
      ['Escape', {}, { t: 'Cancel' }],
      ['F10', {}, { t: 'Menu' }],
    ];
    for (const [code, m, want] of cases) {
      t.take();
      expect(t.press(code, m), code).toBe(true);
      expect(t.take(), code).toEqual([want].flat());
    }
  });

  it('L and Shift+L are for what is in the hold: each kind once, in the market\'s order (D-CLIENT-51)', () => {
    for (const preset of ['commander', 'classic'] as const) {
      const t = kb({ preset });
      t.press('KeyL');
      expect(t.take()).toEqual([]);
      const { you } = t.client.view!;
      you.contraband = ['informant', 'smoke_bomb', 'smoke_bomb'];
      t.press('KeyL');
      t.press('KeyL', { shift: true });
      expect(t.take(), preset).toEqual([{ t: 'Contraband', item: 'smoke_bomb' }, { t: 'Contraband', item: 'informant' }]);
      you.contraband = ['informant'];
      t.press('KeyL', { shift: true });
      expect(t.take()).toEqual([]);
    }
  });

  it('B then the cameo letter quick-builds; Esc only disarms', () => {
    const t = kb();
    t.press('KeyB');
    t.press('KeyR', { key: 'r' });
    expect(t.take()).toEqual([{ t: 'QuickBuild', letter: 'R' }]);
    t.press('KeyB');
    t.press('Escape');
    expect(t.take()).toEqual([]);
    t.press('KeyQ'); // disarmed: Q casts again
    expect(t.take()).toEqual(tapped('Q'));
  });

  it('control groups: 1–0 recall, Ctrl assign, Shift add, double-tap centres', () => {
    const t = kb();
    t.press('Digit1', { ctrl: true });
    t.press('Digit1', { shift: true });
    t.press('Digit0');
    expect(t.take()).toEqual([
      { t: 'ControlGroup', index: 1, op: 'assign' },
      { t: 'ControlGroup', index: 1, op: 'add' },
      { t: 'ControlGroup', index: 0, op: 'recall' },
    ]);
    t.press('Digit2');
    t.clock.t += 200;
    t.press('Digit2');
    expect(t.take()).toEqual([
      { t: 'ControlGroup', index: 2, op: 'recall' },
      { t: 'ControlGroup', index: 2, op: 'recall' },
      { t: 'ControlGroup', index: 2, op: 'center' },
    ]);
    t.press('Digit2');
    t.clock.t += 400;
    t.press('Digit2');
    expect(types(t.take())).toEqual(['ControlGroup', 'ControlGroup']);
  });

  it('hold Tab = scoreboard; auto-repeat never re-fires', () => {
    const t = kb();
    t.down('Tab');
    t.down('Tab', { repeat: true });
    t.down('KeyM', { repeat: true });
    expect(t.take()).toEqual([{ t: 'ToggleOverlay', overlay: 'scoreboard', on: true }]);
    expect(t.up('Tab')).toBe(true);
    expect(t.take()).toEqual([{ t: 'ToggleOverlay', overlay: 'scoreboard', on: false }]);
  });

  it('R rotates only while placing (Shift+R the other way)', () => {
    const t = kb({ controller: true });
    t.press('KeyR');
    expect(t.take()).toEqual([]);
    t.client.intents.emit({ t: 'Build', id: 'barracks' });
    t.take();
    t.press('KeyR', { shift: true });
    expect(t.take()).toEqual([{ t: 'Rotate', dir: -1 }]);
  });

  it('Esc drops a box drag first, then cancels through the controller chain', () => {
    const t = kb();
    t.setAborted(true);
    t.press('Escape');
    expect(t.take()).toEqual([]);
    t.setAborted(false);
    t.press('Escape');
    expect(t.take()).toEqual([{ t: 'Cancel' }]);
  });
});

describe('browser rules (§17.0)', () => {
  it('ignores game keys while typing or with the chat open, and leaves Meta and unbound Ctrl chords alone', () => {
    const t = kb();
    expect(t.down('KeyM', { typing: true })).toBe(false);
    t.st.chatOpen = { team: true };
    expect(t.down('KeyM')).toBe(false);
    t.st.chatOpen = null;
    expect(t.down('KeyW', { ctrl: true })).toBe(false); // Ctrl+W stays the browser's
    expect(t.down('KeyT', { ctrl: true })).toBe(false);
    expect(t.down('KeyM', { meta: true })).toBe(false);
    expect(t.take()).toEqual([]);
    expect(t.down('ArrowUp')).toBe(true); // held pan key: no page scroll
  });

  it('with the menu open only Esc / F10 work (they close it)', () => {
    const t = kb();
    t.st.menuOpen = true;
    expect(t.down('KeyM')).toBe(false);
    expect(t.down('Escape')).toBe(true);
    expect(t.take()).toEqual([{ t: 'Menu', open: false }]);
  });

  it('window blur releases held keys and the scoreboard', () => {
    const t = kb();
    t.down('KeyW');
    t.down('Tab');
    t.take();
    t.k.blur();
    expect(t.fly()).toEqual({ x: 0, y: 0, boost: false });
    expect(t.take()).toEqual([{ t: 'ToggleOverlay', overlay: 'scoreboard', on: false }]);
  });

  it('Keyboard Lock covers Esc and the bound F-keys', () => {
    const t = kb();
    expect(lockCodes(t.k.bindings()).sort()).toEqual(['Escape', 'F1', 'F10', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8']);
  });

  it('arrow keys pan; pan is blocked while Ctrl is held', () => {
    const t = kb();
    t.down('ArrowLeft');
    t.down('ArrowDown');
    expect(t.pan()).toEqual({ x: -1, y: 1 });
    t.down('ControlRight', { ctrl: true });
    expect(t.pan()).toEqual({ x: 0, y: 0 });
  });
});

describe('Classic preset (§17.2)', () => {
  it('does not pilot; A (then click) attack-moves and S stops when units are selected', () => {
    const t = kb({ preset: 'classic', controller: true });
    t.down('KeyW');
    expect(t.fly()).toEqual({ x: 0, y: 0, boost: false });
    t.up('KeyW');
    t.client.intents.emit({ t: 'Select', id: RIFLE_A });
    t.take();
    t.press('KeyA', { key: 'a' });
    t.press('KeyS', { key: 's' });
    expect(t.take()).toEqual([
      { t: 'SetMode', mode: 'attack_move' },
      { t: 'UnitOrder', order: 'stop' },
    ]);
  });

  it("the open tab's cameo letters build directly (no B), unless the key's own action applies", () => {
    const t = kb({ preset: 'classic', controller: true });
    t.press('KeyB', { key: 'b' });
    expect(t.take()).toEqual([{ t: 'QuickBuild', letter: 'B' }]);
    expect(t.st.placement?.defId).toBe('barracks');
    t.press('Escape');
    // R = refinery in the CMD tab: rotate only applies while placing...
    t.take();
    t.press('KeyR', { key: 'r' });
    expect(t.take()).toEqual([{ t: 'QuickBuild', letter: 'R' }]);
    expect(t.st.placement?.defId).toBe('refinery');
    // ...and now that a placement is active R rotates.
    t.press('KeyR', { key: 'r' });
    expect(t.take()).toEqual([{ t: 'Rotate', dir: 1 }]);
    // Letters typed on another layout use the character shown on the cameo (AZERTY: the Q key types A).
    t.press('Escape');
    t.take();
    t.client.intents.emit({ t: 'SidebarTab', tab: 'DEF' });
    t.take();
    t.press('KeyZ', { key: 'w' });
    expect(t.take()).toEqual([{ t: 'QuickBuild', letter: 'W' }]);
  });

  it('I opens the trade window (D-CLIENT-48), but a cameo with that letter comes first', () => {
    const t = kb({ preset: 'classic', controller: true });
    t.press('KeyI', { key: 'i' });
    expect(t.take()).toEqual([{ t: 'Trade' }]);
    expect(t.st.trade).not.toBeNull();
    const { buildables } = t.client.view!.you;
    buildables.push({ ...buildables[0], id: 'silicon_smelter', kind: 'structure', tab: t.st.sidebar.tab, hotkey: 'I' });
    t.press('KeyI', { key: 'i' });
    expect(t.take()).toEqual([{ t: 'QuickBuild', letter: 'I' }]);
  });

  it("the SPC tab's power letters work directly too (D-CLIENT-32): S aims Sweep once it's ready", () => {
    const t = kb({ preset: 'classic', controller: true });
    const v = t.client.view!;
    const core = v.structures.find((s) => s.def === 'core')!;
    const comms = { ...core, id: 977, def: 'comms_array', tx: core.tx + 8, w: 2, h: 2 };
    v.structures.push(comms);
    t.client.structures.set(comms.id, comms);
    t.client.intents.emit({ t: 'SidebarTab', tab: 'SPC' });
    t.take();
    // Not researched yet: the greyed cameo still shows S, so the letter is claimed (as for a greyed buildable) and does nothing.
    t.press('KeyS', { key: 's' });
    expect(t.take()).toEqual([{ t: 'QuickBuild', letter: 'S' }]);
    expect(t.st.mode).toBe('normal');
    v.you.upgrades = ['sweep'];
    t.press('KeyS', { key: 's' });
    expect(t.take()).toEqual([{ t: 'QuickBuild', letter: 'S' }]);
    expect(t.st.mode).toBe('aim');
    expect(t.st.aim?.kind).toBe('sweep');
  });
});

describe('§17.5 options', () => {
  it('Shift with an ability key: behind the orders before it (D-CLIENT-57)', () => {
    const t = kb();
    t.press('KeyZ', { shift: true });
    expect(t.take()).toEqual([{ t: 'Ability', slot: 'Z', x: 100, y: 200, target: undefined, hold: true, queue: true }, { t: 'Ability', slot: 'Z', x: 100, y: 200, target: undefined, hold: false }]);
    const now = kb({ settings: { castOn: 'press' } });
    now.press('KeyZ', { shift: true });
    expect(now.take()).toEqual([{ t: 'Ability', slot: 'Z', x: 100, y: 200, target: undefined, queue: true }]);
  });

  it('abilities at once: on key-down, and nothing more when it comes up', () => {
    const t = kb({ settings: { castOn: 'press' } });
    t.down('KeyQ');
    expect(t.take()).toEqual([{ t: 'Ability', slot: 'Q', x: 100, y: 200, target: undefined }]);
    t.up('KeyQ');
    expect(t.take()).toEqual([]);
  });

  describe('a held ability key shows where it would go, and lets it go there (D-CLIENT-56)', () => {
    it('unless you choose otherwise: at the cursor each time', () => {
      const t = kb();
      t.down('KeyQ');
      t.down('KeyQ', { repeat: true });
      expect(t.take()).toEqual([{ t: 'Ability', slot: 'Q', x: 100, y: 200, target: undefined, hold: true }]);
      t.setAim({ x: 5, y: 6 });
      t.up('KeyQ');
      expect(t.take()).toEqual([{ t: 'Ability', slot: 'Q', x: 5, y: 6, target: undefined, hold: false }]);
      // Off the map there is no spot: like its button.
      t.setAim(null);
      t.press('KeyE');
      expect(t.take()).toEqual([true, false].map((hold) => ({ t: 'Ability', slot: 'E', hold })));
    });

    /** Your ship has a Flare to show. */
    const shown = () => {
      const t = kb({ controller: true });
      t.down('KeyE');
      expect([t.st.mode, t.st.aim?.held]).toEqual(['aim', 'E']);
      t.take();
      return { ...t, sent: () => t.transport.sent.filter((c) => c.t === 'cmdr_ability') };
    };

    it('Esc calls it off, and the key coming up does nothing then', () => {
      const t = shown();
      t.press('Escape');
      expect([t.st.mode, t.st.aim, t.st.menuOpen]).toEqual(['normal', null, false]);
      t.up('KeyE');
      expect([t.st.aim, t.sent()]).toEqual([null, []]);
      // The next Esc is an ordinary one, also while a key is down that shows nothing.
      t.down('KeyZ');
      t.press('Escape');
      expect(t.st.menuOpen).toBe(true);
    });

    it('so do a lost window, a key that comes up in the chat, and Cmd, which swallows key-ups', () => {
      const a = shown();
      a.k.blur();
      expect([a.st.mode, a.st.aim, a.sent()]).toEqual(['normal', null, []]);
      a.k.blur();
      expect([a.st.menuOpen, types(a.take())]).toEqual([false, ['Cancel']]);
      const b = shown();
      b.press('Enter');
      b.up('KeyE', { typing: true });
      expect([b.st.mode, b.st.aim, b.sent(), !!b.st.chatOpen]).toEqual(['normal', null, [], true]);
      const c = shown();
      c.down('MetaLeft', { meta: true });
      c.up('MetaLeft');
      expect([c.st.mode, c.st.aim, c.sent()]).toEqual(['normal', null, []]);
    });
  });

  it('modifier toggle mode: a lone Shift tap latches the Queue toggle (not while flying)', () => {
    const t = kb({ settings: { modifierMode: 'toggle' } });
    t.press('ShiftLeft', { shift: true });
    expect(t.take()).toEqual([{ t: 'QueueToggle' }]);
    t.down('ShiftLeft', { shift: true });
    t.press('Digit1', { shift: true });
    t.up('ShiftLeft');
    expect(t.take()).toEqual([{ t: 'ControlGroup', index: 1, op: 'add' }]);
  });
});
