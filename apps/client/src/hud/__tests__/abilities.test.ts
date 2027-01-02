// The buttons for what your ship and your units can do (§15.1, §18.7; D-CLIENT-51): contraband, the signature, Z / X / C
// on the selection panel and on the phone's command card.
import { FACTION_IDS, TICK_RATE, allUnitDefs, factionDef, registerFaction, unitDef } from '@fallpoint/shared';
import { UF, type PrivateState, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { setSelection } from '../../game/state';
import { contains, overlaps, type DesktopLayout, type PhoneLayout } from '../layout';
import { alertText } from '../model';
import { INK } from '../panel';
import { WIPE_STEPS, abilityIcon, sharedIcon } from '../textures';
import { SCREENS, b, button, hold, press, region, says, setup, struct, texts, tip, unit, view, type Setup } from './helpers';

// Somebody with two things to do, and with three: nobody has yet.
const [HARPOON, GRAPPLE] = [unitDef('scrapjack').abilities[0], unitDef('kraken').abilities[0]];
registerFaction({
  faction: 'plunder',
  units: [
    { ...unitDef('scrapjack'), id: 'htest_two', abilities: [HARPOON, { ...GRAPPLE, hotkeySlot: 'X' }] },
    { ...unitDef('scrapjack'), id: 'htest_three', abilities: [HARPOON, { ...GRAPPLE, hotkeySlot: 'X' }, { ...HARPOON, id: 'htest_third', hotkeySlot: 'C' }] },
  ],
});

/** The next snapshot, changed by `edit`. */
function see(s: Setup, edit: (v: ViewSnapshot) => void): void {
  const v = view((s.client.view?.tick ?? 0) + 1);
  edit(v);
  s.advance(50);
  s.t.views.emit(v);
  s.frame();
}

const you = (o: Partial<PrivateState>, phase: ViewSnapshot['phase'] = 'live') => (v: ViewSnapshot) => {
  v.phase = phase;
  Object.assign(v.you, o);
};

const on = (s: Setup, names: string[]) => names.filter((n) => region(s, n).active);
const reads = (s: Setup, name: string) => texts(s, button(s, name).view).map((t) => t.text);

/** Units of yours of these kinds, whatever they are at, numbered from 20, all selected. */
function posted(s: Setup, ...of: [def: string, flags: number][]): void {
  see(s, (v) => {
    you({})(v);
    of.forEach(([d, flags], i) => v.units.push(unit(20 + i, 0, d, 12 + i, 12, flags)));
  });
  setSelection(s.state, of.map((_, i) => 20 + i));
  s.frame();
}

/** Units of yours of these kinds, numbered from 20, all selected. */
function squad(s: Setup, defs: string[], o: Partial<PrivateState> = {}, phase: ViewSnapshot['phase'] = 'live'): void {
  see(s, (v) => {
    you(o, phase)(v);
    defs.forEach((d, i) => v.units.push(unit(20 + i, 0, d, 12 + i, 12)));
  });
  setSelection(s.state, defs.map((_, i) => 20 + i));
  s.frame();
}
const HOLD = ['hold-0', 'hold-1', 'hold-2'];

describe('what the ship carries (§15.1)', () => {
  it('one button for each kind beside the relics, saying how many; none while the hold is empty', () => {
    const s = setup();
    see(s, you({}));
    expect(on(s, HOLD)).toEqual([]);
    see(s, you({ contraband: ['sticky_mine', 'smoke_bomb', 'sticky_mine'] }));
    expect(on(s, HOLD)).toEqual(['hold-0', 'hold-1']);
    const l = s.hud.layout as DesktopLayout;
    expect(button(s, 'hold-0').rect).toEqual(l.hold[0]);
    // In the market's order. L uses the first (D-CLIENT-51), a number counts pieces of one kind.
    expect(texts(s, button(s, 'hold-0').view).map((t) => t.text)).toEqual(['L']);
    expect(texts(s, button(s, 'hold-1').view).map((t) => t.text)).toEqual(['2']);
    expect(tip(s, 'hold-0')[0]).toBe('SMOKE BOMB (L)');
    expect(tip(s, 'hold-1')[0]).toBe('STICKY MINE (SHIFT+L)');
    see(s, you({ contraband: ['smoke_bomb', 'sticky_mine', 'informant'] }));
    expect(on(s, HOLD)).toEqual(HOLD);
    expect(tip(s, 'hold-2')[0]).toBe('BRIBED INFORMANT');
  });

  it('a press aims it, and it is lit until it is used or put back', () => {
    const s = setup();
    see(s, you({ contraband: ['smoke_bomb', 'sticky_mine'] }));
    press(s, 'hold-1');
    expect(s.history.at(-1)).toEqual({ t: 'Contraband', item: 'sticky_mine' });
    s.frame();
    expect([s.state.aim?.ability?.id, button(s, 'hold-0').active, button(s, 'hold-1').active]).toEqual(['sticky_mine', false, true]);
    s.client.intents.emit({ t: 'Cancel' });
    s.frame();
    expect(button(s, 'hold-1').active).toBe(false);
  });

  it('looks spent while it can’t be used, and says why', () => {
    const s = setup();
    const held = { contraband: ['smoke_bomb', 'sticky_mine', 'informant'] };
    const off = () => HOLD.map((n) => button(s, n).disabled);
    see(s, you(held));
    expect(off()).toEqual([false, false, false]);
    // What does harm waits for the end of the Grace Period.
    see(s, you(held, 'grace'));
    expect(off()).toEqual([false, true, true]);
    expect(tip(s, 'hold-1')).toContain('WEAPONS FREE FIRST');
    expect(tip(s, 'hold-0')).not.toContain('WEAPONS FREE FIRST');
    see(s, you({ ...held, commanderRespawnTick: 500 }));
    expect(off()).toEqual([true, true, true]);
    expect(tip(s, 'hold-0')).toContain('YOUR SHIP IS DOWN');
  });

  it('iPad: the same buttons, big enough for a finger', () => {
    const s = setup('tablet', 1640, 2212, 2, 3);
    see(s, you({ contraband: ['smoke_bomb'] }));
    expect(on(s, HOLD)).toEqual(['hold-0']);
    press(s, 'hold-0', { pointerType: 'touch' });
    expect(s.state.aim?.ability?.id).toBe('smoke_bomb');
    expect((button(s, 'hold-0').rect.h * 3) / 2).toBeGreaterThanOrEqual(40);
  });
});

describe('Smash & Grab on Q (§15.1)', () => {
  /** An enemy Refinery with its left edge at tile `tx`, right of the ship (which is over the middle of tile 10, 10). */
  const refinery = (tx: number, o: Partial<PrivateState> = {}, phase: ViewSnapshot['phase'] = 'live') => (v: ViewSnapshot) => {
    you(o, phase)(v);
    v.structures.push(struct(70, 1, 'refinery', tx, 9, 3, 3));
  };
  const lit = (s: Setup) => button(s, 'cmdr-q').active;

  it('is lit while there is something to rob in reach', () => {
    const s = setup();
    see(s, you({}));
    expect(lit(s)).toBe(false);
    see(s, refinery(12)); // its edge is 1.5 tiles away
    expect(lit(s)).toBe(true);
    see(s, refinery(13));
    expect(lit(s)).toBe(false);
    // A Harvester counts from its middle; one of yours, or a Barracks of theirs, isn't worth it.
    const by = (u: ViewSnapshot['units'][number]) => (v: ViewSnapshot) => {
      you({})(v);
      v.units.push(u);
    };
    see(s, by(unit(80, 1, 'harvester', 11, 10)));
    expect(lit(s)).toBe(true);
    see(s, by(unit(80, 1, 'harvester', 12, 10)));
    expect(lit(s)).toBe(false);
    see(s, by(unit(80, 0, 'harvester', 11, 10)));
    expect(lit(s)).toBe(false);
    see(s, (v) => {
      you({})(v);
      v.structures.push(struct(70, 1, 'barracks', 11, 9, 2, 3));
    });
    expect(lit(s)).toBe(false);
  });

  it('is lit while the theft runs, dark while it recharges', () => {
    const s = setup();
    see(s, refinery(12, { abilities: { boost: 0, flare: 0, signature: 400, payload: 0 } }));
    expect(lit(s)).toBe(false);
    see(s, refinery(12, { channel: { ability: 'smash_and_grab', id: 70, progress: 300 } }));
    expect(lit(s)).toBe(true);
  });

  it('is off during the Grace Period, and says why', () => {
    const s = setup();
    see(s, refinery(12, {}, 'grace'));
    expect([lit(s), button(s, 'cmdr-q').disabled]).toEqual([false, true]);
    expect(tip(s, 'cmdr-q')).toContain('WEAPONS FREE FIRST');
    see(s, refinery(12));
    expect(button(s, 'cmdr-q').disabled).toBe(false);
    expect(tip(s, 'cmdr-q')).not.toContain('WEAPONS FREE FIRST');
    // A signature that does no harm may be used from the start.
    s.client.info!.players[0].faction = 'voltwrights';
    see(s, you({}, 'grace'));
    expect(button(s, 'cmdr-q').disabled).toBe(false);
  });
});

describe('Smash & Grab under way (§15.1)', () => {
  const ready = { abilities: { boost: 0, flare: 0, signature: 0, payload: 0 } };
  const at = (tx: number, o: Partial<PrivateState> = {}, phase: ViewSnapshot['phase'] = 'live') => (v: ViewSnapshot) => {
    you({ ...ready, ...o }, phase)(v);
    v.structures.push(struct(70, 1, 'refinery', tx, 9, 3, 3));
  };
  /** What a press on Q brings up as an alert. */
  const told = (s: Setup): string[] => {
    s.state.alerts.length = 0;
    press(s, 'cmdr-q');
    return s.state.alerts.map((a) => alertText(a.kind));
  };

  it('Q with nothing in reach says so, in one line however often it is pressed', () => {
    const s = setup();
    see(s, at(40));
    expect(told(s)).toEqual(['NOTHING TO STEAL HERE']);
    expect(says(s, 'NOTHING TO STEAL HERE')).toBe(true);
    const { time } = s.state.alerts[0];
    s.advance(5000);
    press(s, 'cmdr-q');
    expect(s.state.alerts).toHaveLength(1);
    expect(s.state.alerts[0].time).toBeGreaterThan(time);
    // It is the simulation that decides: it hears every press.
    expect(s.t.sent.filter((c) => c.t === 'cmdr_ability')).toHaveLength(2);
    // There is no place to jump to.
    expect(tip(s, 'alert-0')).toEqual([]);
    // An alert of the match in between stands on its own.
    s.state.alerts.push({ kind: 'base_attack', x: 256, y: 256, tick: 1, time: s.now() });
    press(s, 'cmdr-q');
    expect(s.state.alerts.map((a) => a.kind)).toHaveLength(3);
    expect(tip(s, 'alert-1')[0]).toBe('JUMP TO ALERT');
  });

  it('Q says nothing while it works, recharges or is at it already; why, while it may not', () => {
    const s = setup();
    see(s, at(12));
    expect(told(s)).toEqual([]);
    see(s, at(40, { abilities: { ...ready.abilities, signature: 300 } }));
    expect(told(s)).toEqual([]);
    see(s, at(40, { channel: { ability: 'smash_and_grab', id: 70, progress: 10 } }));
    expect(told(s)).toEqual([]);
    see(s, at(12, {}, 'grace'));
    expect(told(s)).toEqual(['WEAPONS FREE FIRST']);
    see(s, at(12, { commanderRespawnTick: 9999 }));
    expect(told(s)).toEqual(['YOUR SHIP IS DOWN']);
    // Other factions' signatures don't go for what is near.
    s.client.info!.players[0].faction = 'voltwrights';
    see(s, at(40));
    expect(told(s)).toEqual([]);
  });

  it('while it runs the status strip shows how far it is, on every screen', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      see(s, at(12, { channel: { ability: 'smash_and_grab', id: 70, progress: 456 } }));
      const on = texts(s).map((t) => t.text);
      expect(on).toEqual(expect.arrayContaining(['SMASH & GRAB', '45%', 'REFINERY: STAY CLOSE']));
      see(s, at(12));
      expect(says(s, 'SMASH & GRAB')).toBe(false);
    }
  });

  it('whoever was robbed is told so', () => {
    expect(alertText('theft')).toBe('CASH STOLEN');
  });
});

describe('Raise Rampart on Q, the Flare on E (§15.6, §7.2; D-CLIENT-56)', () => {
  const ready = { boost: 0, flare: 0, signature: 0, payload: 0 };
  /** You as Bulwark, with so much copper on board. */
  function mason(s: Setup, copper = 300, o: Partial<PrivateState> = {}): void {
    s.client.info!.players[0].faction = 'bulwark';
    see(s, (v) => {
      you({ abilities: ready, buildables: [...v.you.buildables, ...LIST], ...o })(v);
      v.you.materials = { ...v.you.materials, copper: copper * 1000 };
    });
  }
  /** What walls and traps cost you (§15.6: 25% less). */
  const LIST = [b('bastion_copper_wall', 'structure', 'DEF', { cost: { materials: { copper: 4.5 } } }), b('tank_trap', 'structure', 'DEF', { cost: { materials: { iron: 3 } } })];
  const tile = (t: number) => t * 16 + 8;
  const WALLS = 'Puts up 5 Copper Walls in a row, anywhere on the map. You pay for the walls.';
  /** The colour of a line of its tooltip. */
  const ink = (s: Setup, name: string, text: string) => region(s, name).tooltip!()!.lines!.find((l) => l.text === text)?.color;

  it('a press aims it, wherever the camera looks; it is lit until it is used or put back', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      mason(s);
      for (const [slot, name, other] of [['Q', 'cmdr-q', 'cmdr-e'], ['E', 'cmdr-e', 'cmdr-q']]) {
        press(s, name);
        expect(s.history.at(-1)).toEqual({ t: 'Ability', slot });
        s.frame();
        expect([s.state.aim?.kind, button(s, name).active, button(s, other).active], name).toEqual(['ship', true, false]);
      }
      s.client.intents.emit({ t: 'AimFire', x: tile(12), y: tile(10) });
      s.frame();
      expect([s.state.aim, button(s, 'cmdr-e').active]).toEqual([null, false]);
      expect(s.t.sent.filter((c) => c.t === 'cmdr_ability')).toMatchObject([{ slot: 'E' }]);
    }
  });

  it('has a picture of its own for every faction that has troops of its own, on every screen', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      const shown = FACTION_IDS.map((id) => {
        s.client.info!.players[0].faction = id;
        s.frame();
        const icon = button(s, 'cmdr-q')['icon']!;
        return icon.visible ? icon.texture : null;
      });
      const star = sharedIcon('signature');
      expect(FACTION_IDS.filter((_, i) => shown[i] !== star)).toEqual(FACTION_IDS.filter((id) => factionDef(id).roster.length));
      const own = shown.filter((t) => t !== star);
      expect([own.includes(null), new Set(own).size]).toEqual([false, own.length]);
    }
  });

  it('says what it does, how far off, and what it costs', () => {
    const s = setup();
    mason(s);
    expect(tip(s, 'cmdr-q')).toEqual(['RAISE RAMPART (Q)', WALLS, '5 COPPER WALLS: Cu22.5', 'REACHES 8 TILES', 'COOLDOWN 20S']);
    expect(ink(s, 'cmdr-q', '5 COPPER WALLS: Cu22.5')).toBe(INK.accent);
    expect(tip(s, 'cmdr-e')).toEqual(['FLARE (E)', 'Lights up radius 8 for 6 s, and whoever hides there.', 'REACHES 20 TILES', 'COOLDOWN 25S']);
    mason(s, 22);
    expect(ink(s, 'cmdr-q', '5 COPPER WALLS: Cu22.5')).toBe(INK.bad);
    mason(s, 300, { commanderRespawnTick: 500 });
    for (const n of ['cmdr-q', 'cmdr-e']) expect(tip(s, n)).toContain('YOUR SHIP IS DOWN');
    // What picks its target itself has no reach to speak of.
    s.client.info!.players[0].faction = 'plunder';
    expect(tip(s, 'cmdr-q').filter((l) => /REACHES|: Cu/.test(l))).toEqual([]);
  });

  it('a Sapper\'s buttons say what its rows cost', () => {
    const s = setup();
    const crew = (o: Partial<PrivateState> = {}) => {
      s.client.info!.players[0].faction = 'bulwark';
      squad(s, ['sapper'], { buildables: LIST, ...o });
      return ['ability-Z', 'ability-X', 'ability-C'].map((n) => tip(s, n)[2]);
    };
    expect(crew()).toEqual(['3 COPPER WALLS: Cu13.5', '3 TANK TRAPS: Fe9', 'LANDMINE: Fe10 C5']);
    expect([ink(s, 'ability-Z', '3 COPPER WALLS: Cu13.5'), ink(s, 'ability-X', '3 TANK TRAPS: Fe9')]).toEqual([INK.accent, INK.bad]);
    // Auto-buy gets what is missing (D-ECON-13).
    crew({ autoBuy: true, trade: { at: 'exchange', sell: {}, buy: { iron: 2250 } } });
    expect(tip(s, 'ability-X')[3]).toBe('AUTO-BUY Fe9: $21');
    expect(ink(s, 'ability-X', '3 TANK TRAPS: Fe9')).toBe(INK.accent);
  });

  it('a key held down says so on the strip, once it is more than a tap', () => {
    const s = setup();
    mason(s);
    const aim = s.hud['common']!.aim;
    const at = { x: tile(12), y: tile(10) };
    Object.assign(s.state.hover, { wx: at.x, wy: at.y, tx: 12, ty: 10 });
    const frame = (ms = 16) => {
      s.advance(ms);
      s.ctl.update(s.now(), ms);
      s.frame(0);
    };
    s.client.intents.emit({ t: 'Ability', slot: 'Q', ...at, hold: true });
    frame();
    expect([s.state.mode, aim.rect]).toEqual(['aim', null]);
    frame(200);
    expect(aim.rect).not.toBeNull();
    expect(aim['help'].text).toBe('LET GO: FIRE   RMB / ESC: CANCEL');
    expect(aim['status'].text.replace(/\n/g, ' ')).toBe('5 COPPER WALLS: 22.5 COPPER');
    // Let go over the HUD, it waits for a click.
    s.client.intents.emit({ t: 'Ability', slot: 'Q', hold: false });
    frame();
    expect(aim['help'].text).toBe('CLICK: FIRE   RMB / ESC: CANCEL');
    // A button's strip is there at once.
    s.client.intents.emit({ t: 'Cancel' });
    frame();
    expect(aim.rect).toBeNull();
    press(s, 'cmdr-q');
    frame();
    expect(aim.rect).not.toBeNull();
  });
});

describe('aiming with a finger (D-CLIENT-51)', () => {
  it('the phone’s card says that a tap uses it there; a relic’s reticle is moved first', () => {
    const s = setup('phone', 1170, 1990, 3, 5);
    see(s, you({ contraband: ['smoke_bomb'], relics: ['emergency_thrusters'] }));
    const help = () => s.hud['common']!.aim['help'].text.replace(/\n/g, ' ');
    s.client.intents.emit({ t: 'Contraband', item: 'smoke_bomb' });
    s.frame();
    expect(help()).toBe('TAP THE MAP TO USE IT THERE');
    s.client.intents.emit({ t: 'Cancel' });
    s.client.intents.emit({ t: 'Relic', slot: 0 });
    s.frame();
    expect(help()).toBe('TAP OR DRAG THE MAP TO MOVE THE RETICLE');
  });
});

describe('Z, X and C on the selection panel (§18.7)', () => {
  const KEYS = ['ability-Z', 'ability-X', 'ability-C'];
  const wiped = (s: Setup, name: string) => !!button(s, name)['wipe']?.visible;

  for (const layout of ['desktop', 'tablet'] as const) {
    it(`${layout}: the one thing they can do has the place of all three, with its name on it`, () => {
      const s = setup(layout, 1920, 1080, 1, 3);
      squad(s, ['scrapjack']);
      expect(on(s, KEYS)).toEqual(['ability-Z']);
      expect(reads(s, 'ability-Z')).toEqual(['HARPOON', 'Z']);
      const b = button(s, 'ability-Z');
      const [name, key] = texts(s, b.view);
      expect([b.disabled, b.active, wiped(s, 'ability-Z')]).toEqual([false, false, false]);
      expect(name.r.x).toBeGreaterThan(key.r.x + key.r.w);
      expect(name.r.x + name.r.w).toBeLessThan(b.rect.x + b.rect.w);
      for (const o of ['order-stop', 'order-patrol']) expect(overlaps(b.rect, button(s, o).rect)).toBe(false);
    });

    it(`${layout}: letter, name and number stand clear of each other`, () => {
      const s = setup(layout, 1920, 1080, 1, 3);
      for (const d of ['scrapjack', 'cutthroat', 'kraken']) {
        squad(s, [d, d, d]);
        const list = texts(s, button(s, 'ability-Z').view).map((t) => t.r).sort((a, b) => a.x - b.x);
        expect(list, d).toHaveLength(3);
        for (let i = 1; i < 3; i++) expect(list[i].x - (list[i - 1].x + list[i - 1].w), d).toBeGreaterThanOrEqual(4);
      }
    });

    it(`${layout}: two things share that place, each by its picture`, () => {
      const s = setup(layout, 1920, 1080, 1, 3);
      squad(s, ['htest_two']);
      expect(on(s, KEYS)).toEqual(['ability-Z', 'ability-X']);
      expect([reads(s, 'ability-Z'), reads(s, 'ability-X')]).toEqual([['Z'], ['X']]);
      const [z, x, stop] = ['ability-Z', 'ability-X', 'order-stop'].map((n) => button(s, n));
      expect([overlaps(z.rect, x.rect), overlaps(x.rect, stop.rect)]).toEqual([false, false]);
      // The picture stands clear of the letter.
      expect(z['icon']!.visible).toBe(true);
      expect(z['icon']!.x).toBeGreaterThan(2 + 5);
      expect(z['icon']!.texture).not.toBe(x['icon']!.texture);
    });
  }

  it('three letters that do nothing while there is nothing to do', () => {
    const s = setup();
    squad(s, ['scrapjack']);
    squad(s, ['rifleman']);
    expect(on(s, KEYS)).toEqual(KEYS);
    expect(KEYS.map((n) => reads(s, n))).toEqual([['Z'], ['X'], ['C']]);
    expect(KEYS.map((n) => button(s, n).disabled)).toEqual([true, true, true]);
    expect(button(s, 'ability-Z')['icon']!.visible).toBe(false);
    const n = s.history.length;
    press(s, 'ability-Z');
    expect(s.state.mode).toBe('normal');
    expect(s.t.sent.filter((c) => c.t === 'ability')).toEqual([]);
    expect(s.history.length).toBe(n);
  });

  it('a press aims it, wherever the camera looks (D-CLIENT-51)', () => {
    const s = setup();
    squad(s, ['rifleman', 'scrapjack', 'scrapjack']);
    press(s, 'ability-Z');
    expect(s.history.at(-1)).toEqual({ t: 'Ability', slot: 'Z' });
    expect(s.state.aim).toMatchObject({ kind: 'ability', units: [21, 22] });
    expect(button(s, 'ability-Z').active).toBe(true);
    s.client.intents.emit({ t: 'Cancel' });
    s.frame();
    expect(button(s, 'ability-Z').active).toBe(false);
  });

  it('counts those who could do it now; while nobody can, the seconds until the first can', () => {
    const s = setup();
    const t = s.client.view!.tick + 1;
    const two = (a: number, b: number) => squad(s, ['scrapjack', 'scrapjack'], { abilityReady: { 20: { harpoon: t + a }, 21: { harpoon: t + b } } });
    two(0, 0);
    expect([reads(s, 'ability-Z'), wiped(s, 'ability-Z')]).toEqual([['HARPOON', 'Z', '2'], false]);
    two(0, 200);
    expect([reads(s, 'ability-Z'), wiped(s, 'ability-Z')]).toEqual([['HARPOON', 'Z', '1'], false]);
    expect(tip(s, 'ability-Z')).toContain('1 OF 2 READY');
    two(202, 113);
    expect([reads(s, 'ability-Z'), wiped(s, 'ability-Z')]).toEqual([['Z', '6'], true]); // 5.5 s
    expect(button(s, 'ability-Z')['icon']!.visible).toBe(true);
    expect(tip(s, 'ability-Z')).toContain('READY IN 0:06');
    // A dozen of them: the number takes the name's room.
    squad(s, Array.from({ length: 12 }, () => 'scrapjack'));
    expect(reads(s, 'ability-Z')).toEqual(['Z', '12']);
  });

  it('counts what they have in store of what can be done more than once in a row', () => {
    const s = setup();
    const each = 30 * TICK_RATE;
    /** Sappers whose mines are all back in so many ticks. */
    const mines = (...left: number[]) => {
      const t = s.client.view!.tick + 1;
      squad(s, left.map(() => 'sapper'), { abilityReady: Object.fromEntries(left.map((n, i) => [20 + i, { field_mine: t + n }])) });
      return [reads(s, 'ability-C'), wiped(s, 'ability-C')];
    };
    expect(mines(0)).toEqual([['C', '2'], false]);
    expect(tip(s, 'ability-C')).toContain('2 OF 2 READY');
    expect(mines(each)).toEqual([['C', '1'], false]);
    expect(tip(s, 'ability-C')).toContain('1 OF 2 READY');
    expect(mines(0, each - 5, each + 5)).toEqual([['C', '3'], false]);
    expect(tip(s, 'ability-C')).toContain('3 OF 6 READY');
    // None left: how long until the next, not until all of them are back.
    expect(mines(2 * each - 10, each + 100)).toEqual([['C', '5'], true]);
    expect(tip(s, 'ability-C')).toContain('READY IN 0:05');
    // One wall at a time: nothing to count.
    expect(reads(s, 'ability-Z')).toEqual(['Z', '2']);
    mines(0);
    expect(reads(s, 'ability-Z')).toEqual(['Z']);
  });

  it('the wipe goes round once in the ability\'s own cooldown', () => {
    const s = setup();
    const at = (left: number) => {
      const t = s.client.view!.tick;
      squad(s, ['scrapjack'], { abilityReady: { 20: { harpoon: t + 1 + left } } });
      return button(s, 'ability-Z')['cooldownStep'];
    };
    const all = unitDef('scrapjack').abilities[0].cooldownSec * TICK_RATE;
    expect([at(all), at(all * 0.75), at(all / 2), at(all / 4)]).toEqual([0, WIPE_STEPS * 0.25, WIPE_STEPS / 2, WIPE_STEPS * 0.75]);
  });

  it('whoever was selected before, only what these can do is there', () => {
    const s = setup();
    const KEYS = ['ability-Z', 'ability-X', 'ability-C'];
    squad(s, ['rifleman']);
    expect([on(s, KEYS), KEYS.map((k) => button(s, k).disabled)]).toEqual([KEYS, [true, true, true]]);
    squad(s, ['scrapjack']);
    expect(on(s, KEYS)).toEqual(['ability-Z']);
    const t = s.client.view!.tick + 1;
    squad(s, ['htest_two', 'htest_two'], { abilityReady: { 20: { harpoon: t + 100 }, 21: { harpoon: t + 100 } } });
    expect([on(s, KEYS), reads(s, 'ability-Z'), wiped(s, 'ability-Z')]).toEqual([['ability-Z', 'ability-X'], ['Z', '5'], true]);
    squad(s, ['rifleman']);
    expect(KEYS.map((k) => [reads(s, k), wiped(s, k), !!button(s, k)['icon']?.visible])).toEqual([[['Z'], false, false], [['X'], false, false], [['C'], false, false]]);
  });

  it('three have room for their letters, and for how many are ready', () => {
    const s = setup();
    const KEYS = ['ability-Z', 'ability-X', 'ability-C'];
    squad(s, ['htest_three']);
    expect(KEYS.map((k) => [reads(s, k), button(s, k)['icon']!.visible])).toEqual([[['Z'], false], [['X'], false], [['C'], false]]);
    squad(s, Array.from({ length: 12 }, () => 'htest_three'));
    for (const k of KEYS) {
      expect([reads(s, k).sort(), button(s, k)['icon']!.visible]).toEqual([['12', k.at(-1)], false]);
      const [a, b] = texts(s, button(s, k).view);
      expect(overlaps(a.r, b.r), k).toBe(false);
    }
  });

  it('the one that somebody could use now comes first', () => {
    const s = setup();
    const t = s.client.view!.tick + 1;
    squad(s, ['scrapjack', 'kraken'], { abilityReady: { 20: { harpoon: t + 200 } } });
    expect(reads(s, 'ability-Z')).toEqual(['GRAPPLE', 'Z']);
    press(s, 'ability-Z');
    expect(s.state.aim?.ability?.id).toBe('grapple');
  });

  it('what does harm looks spent until weapons are free', () => {
    const s = setup();
    squad(s, ['scrapjack'], {}, 'grace');
    expect(button(s, 'ability-Z').disabled).toBe(true);
    expect(tip(s, 'ability-Z')).toEqual(['HARPOON (Z)', unitDef('scrapjack').abilities[0].desc, 'COOLDOWN 15S', 'WEAPONS FREE FIRST']);
    squad(s, ['scrapjack']);
    expect(button(s, 'ability-Z').disabled).toBe(false);
    expect(tip(s, 'ability-Z')).toHaveLength(3);
    squad(s, ['scout_bike'], {}, 'grace');
    expect([reads(s, 'ability-Z')[0], button(s, 'ability-Z').disabled]).toEqual(['FLARE', false]);
    // The Heist spends its thief: there is no cooldown to speak of.
    squad(s, ['cutthroat']);
    expect(tip(s, 'ability-Z')).toEqual(['HEIST (Z)', unitDef('cutthroat').abilities[0].desc]);
  });
});

describe('units that set themselves up (§15.6, D-BEHAV-16)', () => {
  const [WALKER, COLOSSUS] = ['rampart_walker', 'bastion_colossus'];
  const [UNFOLDS, SET_UP, FOLDS] = [UF.DEPLOYING, UF.DEPLOYED, UF.DEPLOYING | UF.DEPLOYED];
  /** The button, once these are selected. */
  const shows = (s: Setup, ...of: [string, number][]) => {
    posted(s, ...of);
    return [...reads(s, 'ability-Z'), button(s, 'ability-Z').active];
  };

  it('the button says what a press does: set up, or pack up once all of them stay where they are', () => {
    const s = setup();
    expect(shows(s, [WALKER, 0])).toEqual(['DEPLOY', 'Z', false]);
    expect(shows(s, [WALKER, UNFOLDS])).toEqual(['PACK UP', 'Z', true]);
    expect(shows(s, [WALKER, SET_UP])).toEqual(['PACK UP', 'Z', true]);
    expect(shows(s, [WALKER, FOLDS])).toEqual(['DEPLOY', 'Z', false]);
    // One order for the lot, Colossi too. They can do it any time, so there is nothing to count; others in the selection don't matter.
    expect(shows(s, [WALKER, SET_UP], [WALKER, 0], [COLOSSUS, SET_UP])).toEqual(['DEPLOY', 'Z', false]);
    expect(shows(s, [WALKER, SET_UP], [COLOSSUS, UNFOLDS], ['rifleman', 0])).toEqual(['PACK UP', 'Z', true]);
    expect(shows(s, ['scrapjack', 0])).toEqual(['HARPOON', 'Z', false]);
    // Nothing but this is undone by a second press.
    expect(shows(s, ['scrapjack', SET_UP])).toEqual(['HARPOON', 'Z', false]);
    posted(s, ['scrapjack', 0]);
    press(s, 'ability-Z');
    expect(s.state.aim?.ability?.id).toBe('harpoon');
  });

  it('its tooltip says what becomes of them and how long that takes', () => {
    const s = setup();
    const what = (def: string) => unitDef(def).abilities[0].desc!;
    const at = (...of: [string, number][]) => {
      posted(s, ...of);
      return tip(s, 'ability-Z');
    };
    const later = 'SHIFT+Z: WHEN IT HAS ARRIVED';
    expect(at([WALKER, 0])).toEqual(['DEPLOY (Z)', what(WALKER), 'TAKES 1S', later]);
    expect(at([WALKER, SET_UP])).toEqual(['PACK UP (Z)', 'TAKES 2S']);
    expect(at([COLOSSUS, 0])).toEqual(['DEPLOY (Z)', what(COLOSSUS), 'TAKES 2.5S', later]);
    expect(at([COLOSSUS, SET_UP])).toEqual(['PACK UP (Z)', 'TAKES 5S']);
    // Both kinds: until the last of them is done.
    expect(at([WALKER, 0], [COLOSSUS, 0])).toContain('TAKES 2.5S');
    expect(at([WALKER, 0], [WALKER, 0])).toEqual(at([WALKER, 0]));
    expect(what(WALKER)).not.toBe(what(COLOSSUS));
    // No Shift on a phone or tablet: there it goes by QUEUE.
    const p = setup('phone', 1170, 1990, 3, 5);
    posted(p, [WALKER, 0]);
    expect(tip(p, 'card-Z')).toEqual(['DEPLOY (Z)', what(WALKER), 'TAKES 1S']);
  });

  it('one press sends it, with Shift or QUEUE behind the orders before it', () => {
    const s = setup();
    posted(s, [WALKER, 0], ['rifleman', 0], [COLOSSUS, 0]);
    press(s, 'ability-Z');
    expect(s.t.sent.at(-1)).toEqual({ t: 'deploy', units: [20, 22] });
    press(s, 'ability-Z', { shiftKey: true });
    expect(s.t.sent.at(-1)).toEqual({ t: 'deploy', units: [20, 22], queue: true });
    const p = setup('phone', 1170, 1990, 3, 5);
    posted(p, [WALKER, 0]);
    press(p, 'card-queue', { pointerType: 'touch' });
    press(p, 'card-Z', { pointerType: 'touch' });
    expect(p.t.sent.at(-1)).toEqual({ t: 'deploy', units: [20], queue: true });
    expect([p.state.mode, p.state.aim]).toEqual(['normal', null]);
  });

  it('a single one says how far it is; the phone’s button is lit while they stay where they are', () => {
    const s = setup();
    const word = (flags: number) => {
      posted(s, [WALKER, flags]);
      return texts(s).map((t) => t.text).find((t) => t.startsWith('HP '));
    };
    expect([0, UNFOLDS, SET_UP, FOLDS].map(word)).toEqual(['', '  DEPLOYING', '  DEPLOYED', '  PACKING UP'].map((w) => `HP 100/100${w}`));
    const p = setup('phone', 1170, 1990, 3, 5);
    const lit = (flags: number) => {
      posted(p, [WALKER, flags], [WALKER, SET_UP]);
      return [button(p, 'card-Z').active, ...reads(p, 'card-Z')];
    };
    expect([0, UNFOLDS, SET_UP, FOLDS].map(lit)).toEqual([[false], [true], [true], [false]]);
  });
});

describe('on a phone', () => {
  const TOUCH = { pointerType: 'touch' };
  const FIVE = ['card-army', 'card-amove', 'card-queue', 'card-stop', 'card-hold'];
  const CARD = [...FIVE, 'card-Z', 'card-X', 'card-C', 'card-unload'];
  it('whatever a unit can do has a picture of its own: the phone shows no names', () => {
    const star = abilityIcon('nobody has this');
    for (const d of allUnitDefs()) {
      if (d.id.startsWith('htest_')) continue;
      const icons = d.abilities.map((a) => abilityIcon(a.icon ?? a.id));
      expect(icons.map((t, i) => t !== star && icons.indexOf(t) === i), `${d.id}: ${d.abilities.map((a) => a.id)}`).toEqual(icons.map(() => true));
    }
  });

  it('one that grounds itself shows that on its button, not the castle of those who dig in (§15.5)', () => {
    const [earth, castle, star] = ['ground_out', 'deploy', 'nobody has this'].map(abilityIcon);
    expect(new Set([earth, castle, star]).size).toBe(3);
    const icon = (s: Setup, name: string, ...defs: string[]) => {
      squad(s, defs);
      const { visible, texture } = button(s, name)['icon']!;
      return visible ? texture : null;
    };
    expect(icon(upright(), 'card-Z', 'tesla_tank', 'rifleman') === earth).toBe(true);
    expect(icon(upright(), 'card-Z', 'rampart_walker', 'rifleman') === castle).toBe(true);
    // On a PC the button has the name on it where that fits, the picture where it doesn't.
    expect(icon(setup(), 'ability-Z', 'tesla_tank', 'rifleman') === earth).toBe(true);
    expect(icon(setup(), 'ability-Z', 'rampart_walker', 'rifleman')).toBe(null);
  });

  const upright = () => setup('phone', 1170, 1990, 3, 5);
  const lying = () => setup('phone', 2250, 985, 3, 5);
  const all = (r: { x: number; y: number; w: number; h: number }, s: Setup, names: string[]) =>
    names.every((n) => {
      const b = button(s, n).rect;
      return contains(r, b.x, b.y) && contains(r, b.x + b.w - 1, b.y + b.h - 1);
    });

  it('the command card has a button for each thing the units can do', () => {
    const s = upright();
    squad(s, ['rifleman']);
    expect(on(s, CARD)).toEqual(FIVE);
    squad(s, ['scrapjack', 'rifleman', 'scrapjack']);
    expect(on(s, CARD)).toEqual([...FIVE, 'card-Z']);
    expect(reads(s, 'card-Z')).toEqual(['2']);
    const b = button(s, 'card-Z');
    expect([b.disabled, b.active, b['icon']!.visible, b['icon']!.scale.x]).toEqual([false, false, true, 2]);
    // Beside the others, as wide as they are, in the card.
    const last = button(s, 'card-hold').rect;
    expect(b.rect).toMatchObject({ y: last.y, h: last.h });
    expect(b.rect.x).toBeGreaterThan(last.x + last.w);
    expect(Math.abs(b.rect.w - last.w)).toBeLessThanOrEqual(1);
    expect(all(s.hud.phone!['cardBg'].region, s, on(s, CARD))).toBe(true);
    press(s, 'card-Z', TOUCH);
    expect(s.history.at(-1)).toEqual({ t: 'Ability', slot: 'Z' });
    expect([s.state.aim?.ability?.id, b.active]).toEqual(['harpoon', true]);
    s.client.intents.emit({ t: 'Cancel' });
    // While they recover: a wipe over it, and how long yet.
    const t = s.client.view!.tick + 1;
    squad(s, ['scrapjack', 'scrapjack'], { abilityReady: { 20: { harpoon: t + 100 }, 21: { harpoon: t + 200 } } });
    expect([reads(s, 'card-Z'), !!b['wipe']?.visible]).toEqual([['5'], true]);
    // What it is, and what it does: a finger held on it.
    squad(s, ['scrapjack']);
    hold(s, 'card-Z');
    expect(says(s, 'HARPOON (Z)')).toBe(true);
  });

  it('what they can do comes before Unload; two units may differ in what they can', () => {
    for (const s of [upright(), lying()]) {
      squad(s, ['kraken']);
      see(s, (v) => {
        you({})(v);
        v.units.push(unit(20, 0, 'kraken', 12, 12), { ...unit(21, 0, 'rifleman', 12, 12, UF.INSIDE), inside: 20 });
      });
      expect(on(s, CARD)).toEqual([...FIVE, 'card-Z', 'card-unload']);
      expect(button(s, 'card-unload').rect.x).toBeGreaterThan(button(s, 'card-Z').rect.x);
      expect(all(s.hud.phone!['cardBg'].region, s, on(s, CARD))).toBe(true);
      press(s, 'card-unload', TOUCH);
      expect(s.t.sent.at(-1)).toMatchObject({ t: 'unload', unit: 20 });
      squad(s, ['htest_two']);
      expect(on(s, CARD)).toEqual([...FIVE, 'card-Z', 'card-X']);
      expect(button(s, 'card-Z')['icon']!.texture).not.toBe(button(s, 'card-X')['icon']!.texture);
      // Nobody selected, only the command mode on: the five.
      setSelection(s.state, []);
      s.state.mode = 'command';
      s.frame();
      expect(on(s, CARD)).toEqual(FIVE);
    }
  });

  it('the RELIC menu holds what the ship carries too', () => {
    for (const s of [upright(), lying()]) {
      const MENU = ['relic-slot-0', 'relic-slot-1', ...HOLD];
      const carry = { relics: ['emergency_thrusters'], contraband: ['sticky_mine', 'smoke_bomb', 'sticky_mine'] };
      see(s, you({}));
      expect(button(s, 'relic').muted).toBe(true);
      see(s, you({ contraband: ['informant'] }));
      expect([button(s, 'relic').muted, reads(s, 'relic')]).toEqual([false, ['RELIC', '1']]);
      see(s, you(carry));
      expect(reads(s, 'relic')).toEqual(['RELIC', '4']);
      const [word, count] = texts(s, button(s, 'relic').view);
      expect(overlaps(word.r, count.r)).toBe(false);
      expect(contains(button(s, 'relic').rect, count.r.x + count.r.w, count.r.y + count.r.h)).toBe(true);
      expect(on(s, MENU)).toEqual([]);
      press(s, 'relic', TOUCH);
      expect(on(s, MENU)).toEqual(MENU.slice(0, 4));
      expect(MENU.slice(0, 4).map((n) => reads(s, n))).toEqual([['EMERGENCY THRUSTERS'], ['EMPTY'], ['SMOKE BOMB'], ['STICKY MINE', '2']]);
      expect(all(s.hud.phone!['relicBg'].region, s, on(s, MENU))).toBe(true);
      // One thing used up while it is open: the menu closes up.
      const { h } = s.hud.phone!['relicBg'].region;
      see(s, you({ ...carry, contraband: ['sticky_mine'] }));
      expect(on(s, MENU)).toEqual(MENU.slice(0, 3));
      expect(reads(s, 'hold-0')).toEqual(['STICKY MINE']);
      expect(s.hud.phone!['relicBg'].region.h).toBeLessThan(h);
      press(s, 'hold-0', TOUCH);
      expect(s.history.at(-1)).toEqual({ t: 'Contraband', item: 'sticky_mine' });
      expect([s.state.aim?.ability?.id, ...on(s, MENU)]).toEqual(['sticky_mine']);
      // It has as many rows the next time as there is to show then.
      s.client.intents.emit({ t: 'Cancel' });
      see(s, you({}));
      press(s, 'relic', TOUCH);
      expect(on(s, MENU)).toEqual(MENU.slice(0, 2));
      expect(s.hud.phone!['relicBg'].region.h).toBe((s.hud.layout as PhoneLayout).relicMenu.h);
    }
  });

  it('what can’t be used yet says why on its row', () => {
    const s = upright();
    see(s, you({ contraband: ['smoke_bomb', 'sticky_mine'] }, 'grace'));
    press(s, 'relic', TOUCH);
    expect([button(s, 'hold-0').disabled, button(s, 'hold-1').disabled]).toEqual([false, true]);
    expect([reads(s, 'hold-0'), reads(s, 'hold-1')]).toEqual([['SMOKE BOMB'], ['STICKY MINE', 'WEAPONS FREE FIRST']]);
    hold(s, 'hold-0');
    expect(says(s, 'YOU CARRY 1')).toBe(true);
    see(s, you({ contraband: ['smoke_bomb', 'sticky_mine'] }));
    expect([button(s, 'hold-1').disabled, reads(s, 'hold-1')]).toEqual([false, ['STICKY MINE']]);
  });
});

describe('a finger held on a button shows its text (§17.3 "long-press = info")', () => {
  it('on touch, instead of pressing it', () => {
    const s = setup('tablet', 1640, 2212, 2, 3);
    see(s, you({ contraband: ['sticky_mine'] }));
    const n = s.history.length;
    hold(s, 'hold-0');
    expect(s.history.slice(n)).toEqual([]);
    expect(s.state.infoCard).not.toBeNull();
    const card = texts(s, s.hud.ctx.layers.overlay).map((t) => t.text);
    expect(card[0]).toBe('STICKY MINE (L)');
    // The next touch puts it away.
    s.canvas.fire('pointerdown', 4, 700, { pointerType: 'touch' });
    s.canvas.fire('pointerup', 4, 700, { pointerType: 'touch' });
    s.frame();
    expect(s.state.infoCard).toBeNull();
  });

  it('a slow click of the mouse still presses it', () => {
    const s = setup();
    see(s, you({ contraband: ['sticky_mine'] }));
    hold(s, 'hold-0', {});
    expect(s.history.at(-1)).toEqual({ t: 'Contraband', item: 'sticky_mine' });
    expect(s.state.infoCard).toBeNull();
  });

  it('a button that has nothing to say, or its own use for a long press, does as before', () => {
    const s = setup('tablet', 1640, 2212, 2, 3);
    see(s, you({}));
    s.client.intents.emit({ t: 'Select', id: 2 });
    s.frame();
    hold(s, 'touch-queue');
    expect(s.state.queueToggle).toBe(true);
    hold(s, 'group-3');
    expect(s.history.at(-1)).toEqual({ t: 'ControlGroup', index: 3, op: 'assign' });
    expect(s.state.infoCard).toBeNull();
  });
});

// Keeps the fixture honest: the ship these tests fly.
it('the ship hovers over tile (10, 10)', () => {
  const s = setup();
  const u = s.client.commander()!;
  expect([u.flags & UF.COMMANDER, u.x / 256 / 16, u.y / 256 / 16]).toEqual([UF.COMMANDER, 10.5, 10.5]);
});
