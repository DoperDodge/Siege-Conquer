// The trade window (§8.8, D-CLIENT-48) and what a Black Market does on the side (§15.1, D-CLIENT-52): its place on every
// screen, what it says, what its buttons do and what opens it.
import { CONTRABAND, MATERIALS, MATERIAL_SHORT, RELICS, contrabandDef, relicDef, structureDef, type Command, type FactionId, type MaterialId } from '@fallpoint/shared';
import type { BuildableView, PrivateState, StructureView, ViewSnapshot } from '@fallpoint/shared/net/index';
import { exchangePrice } from '@fallpoint/shared/sim/exchange';
import { describe, expect, it } from 'vitest';
import { abilityBrief } from '../../game/abilities';
import { PHONE_MIN_SHORT } from '../../game/layout';
import type { Layout } from '../../game/settings';
import { cellRect, computeLayout, overlaps, phoneCashTap, type DesktopLayout, type PhoneLayout, type Rect } from '../layout';
import { INK, STYLE } from '../panel';
import { textWidth } from '../text';
import { tradeLayout } from '../trade';
import { contrast } from './contrast';
import { PHONES, SCREENS, WIDE, b, press, region, says, setup, struct, texts, type Setup } from './helpers';

const inside = (o: Rect, r: Rect) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;

describe('layout', () => {
  function rules(layout: Layout, W: number, H: number): string[] {
    const { popupArea } = computeLayout({ screenW: W, screenH: H, hudScale: 1, layout, leftHanded: false });
    const l = tradeLayout(popupArea, layout);
    const parts = [l.head, l.close, ...l.cells, l.detail, ...l.buttons, l.auto];
    const bad: string[] = [];
    const rule = (ok: boolean, name: string) => ok || bad.push(name);
    rule(inside(popupArea, l.rect), 'on the screen');
    rule(parts.every((r) => inside(l.rect, r) && [r.x, r.y, r.w, r.h].every(Number.isInteger)), 'inside');
    rule(!parts.some((r, i) => parts.slice(i + 1).some((o) => overlaps(r, o))), 'apart');
    rule(l.cells.length === MATERIALS.length && l.buttons.length === 6, 'complete');
    rule(l.buttons.every((r) => inside(l.desk, r)), 'desk');
    // An icon and a short name; "SELL 100": with the button's border.
    rule(l.cells.every((r) => r.w >= 8 + 2 + textWidth('H2O') + 6), 'names fit');
    rule(l.buttons.every((r) => r.w >= textWidth('SELL 100') + 5) && l.auto.w >= textWidth('MISSING MATERIALS ARE BOUGHT') + 5, 'labels fit');
    // A Black Market's other side: its button where the materials leave two cells free, the pieces in place of the
    // materials, the relics in place of the trades. A piece's row has its icon, its name with the price, and what it does.
    const other = [l.head, l.close, ...l.items, l.detail, ...l.relics, l.auto];
    const priced = (c: (typeof CONTRABAND)[number]) => c.name.toUpperCase() + ' $' + c.price.toLocaleString('en-US');
    rule([l.shop, ...other].every((r) => inside(l.rect, r) && [r.x, r.y, r.w, r.h].every(Number.isInteger)), 'the other side: inside');
    rule(!parts.some((r) => overlaps(r, l.shop)) && !other.some((r, i) => other.slice(i + 1).some((o) => overlaps(r, o))), 'the other side: apart');
    rule(l.items.length === CONTRABAND.length && l.relics.length === 2 && l.relics.every((r) => inside(l.desk, r)), 'the other side: complete');
    rule(l.shop.w >= textWidth('CONTRABAND') + 5 && RELICS.every((r) => l.relics[0].w >= textWidth('SELL ' + r.name.toUpperCase()) + 5), 'the other side: labels fit');
    rule(CONTRABAND.every((c) => l.items[0].w >= Math.max(12 + textWidth(priced(c)), textWidth(abilityBrief(c)) + 2 * 9) + 5), 'the other side: pieces fit');
    const touched = [...l.cells, ...l.buttons, l.auto, l.shop, ...l.items, ...l.relics];
    if (layout !== 'desktop') rule(touched.every((r) => r.w >= 33 && r.h >= 26) && l.close.w >= 20 && l.close.h >= 20, 'big enough for a finger');
    return bad;
  }

  for (const [name, layout, W, H] of [...WIDE, ...PHONES]) it(`${name} ${W}×${H}`, () => expect(rules(layout, W, H)).toEqual([]));

  /** Every canvas a phone can have, lying down and upright. */
  function* phones(): Generator<[number, number]> {
    for (let W = 362; W <= 640; W += 3) for (let H = PHONE_MIN_SHORT; H <= Math.min(290, (W * 9) / 16); H += 5) yield [W, H];
    for (let W = PHONE_MIN_SHORT; W <= 275; W += 3) for (let H = Math.ceil(Math.max(320, W * 1.45)); H <= 580; H += 5) yield [W, H];
  }

  it('every canvas a phone can have', () => {
    const bad: string[] = [];
    for (const [W, H] of phones()) for (const r of rules('phone', W, H)) bad.push(`${W}x${H}: ${r}`);
    expect(bad).toEqual([]);
  });

  it('the money on a phone, which opens it, takes the gaps around it for the finger, but no button', () => {
    const bad: string[] = [];
    for (const leftHanded of [false, true]) {
      for (const [W, H] of phones()) {
        const l = computeLayout({ screenW: W, screenH: H, hudScale: 1, layout: 'phone', leftHanded }) as PhoneLayout;
        const r = phoneCashTap(l);
        const c = l.clusters;
        const others = [l.buildPanel, l.minimap, l.menu, l.relic, c.q, c.e, c.lock, c.brk, c.rot, c.diag, c.x, c.pause, c.units, c.ok];
        if (r.h < 16 || !inside(r, l.cash) || !inside(l.canvas.full, r) || others.some((o) => overlaps(o, r))) bad.push(`${W}x${H}${leftHanded ? ' left' : ''}: ${JSON.stringify(r)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------ the window
const TOUCH = { pointerType: 'touch' };
const PRICES = { at: 'exchange', sell: {}, buy: {} } as NonNullable<PrivateState['trade']>;
for (const m of MATERIALS) {
  const market = structureDef('exchange').market!;
  const [sell, buy] = [exchangePrice(market, m, false), exchangePrice(market, m, true)];
  if (sell !== null) PRICES.sell[m] = sell;
  if (buy !== null) PRICES.buy[m] = buy;
}
const EXCHANGE = 61;
const all = (n: number) => Object.fromEntries(MATERIALS.map((m) => [m, n])) as Record<MaterialId, number>;

/** The next snapshot: this much in store (whole units), an Exchange of yours that stands, and whatever else changes. */
function market(s: Setup, have: Partial<Record<MaterialId, number>>, you: Partial<PrivateState> = {}, more: (v: ViewSnapshot) => void = () => {}): void {
  const last = s.client.view!;
  const v: ViewSnapshot = {
    ...last,
    tick: last.tick + 1,
    events: [],
    structures: [...last.structures.filter((x) => x.id !== EXCHANGE), struct(EXCHANGE, 0, 'exchange', 24, 4, 2, 2)],
    you: { ...last.you, materials: Object.fromEntries(MATERIALS.map((m) => [m, (have[m] ?? 0) * 1000])) as Record<MaterialId, number>, storageCap: 1_500_000, waterCap: 500_000, trade: PRICES, autoBuy: s.state.settings.autoBuy, ...you },
  };
  more(v);
  s.t.views.emit(v);
  s.frame(0);
}
const open = (s: Setup, material?: MaterialId) => {
  s.client.intents.emit({ t: 'Trade', open: true, material });
  s.frame();
};
const windowOf = (s: Setup) => s.hud['common']!.trade;
/** What the window says, but for its switch. */
const reads = (s: Setup) => {
  const t = texts(s, windowOf(s)['view']).map((x) => x.text);
  const own = texts(s, button(s, 'trade-auto').view).map((x) => x.text);
  return t.filter((x) => !own.includes(x));
};
const trades = (s: Setup) => s.t.sent.filter((c: Command) => c.t === 'exchange');
const button = (s: Setup, name: string) => s.hud.ctx.buttons.find((x) => x.region.name === name)!;

describe('the trade window', () => {
  it('shows all you have, and what the Exchange gives and takes for the material picked', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      market(s, { copper: 1240, iron: 12, aetherite: 30 }, { materialRates: { ...all(0), copper: 3200 } });
      expect(reads(s)).toEqual([]);
      open(s);
      const t = reads(s);
      for (const x of ['EXCHANGE', '$4,350', ...MATERIALS.map((m) => MATERIAL_SHORT[m]), '1.2K', '12', '30', 'COPPER 1,240/1,500', '+3.2/s']) expect(t, `${layout} ${x}`).toContain(x);
      expect(t.slice(-12)).toEqual(['SELL 10', '+$6', 'SELL 100', '+$60', 'SELL MAX', '+$744', 'BUY 10', '-$15', 'BUY 100', '-$150', 'BUY MAX', '-$390']);
      open(s, 'aetherite');
      expect(reads(s).slice(-12)).toEqual(['SELL 10', '+$150', 'SELL 100', '+$1,500', 'SELL MAX', '+$450', 'BUY 10', 'NOT SOLD', 'BUY 100', 'NOT SOLD', 'BUY MAX', 'NOT SOLD']);
      expect(['sell-10', 'sell-100', 'sell-max', 'buy-10', 'buy-100', 'buy-max'].map((n) => button(s, `trade-${n}`).disabled)).toEqual([false, true, false, true, true, true]);
      s.hud.destroy();
    }
  });

  it('every text stays inside and off its neighbours, with the longest there are', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      for (const [n, cap] of [[12_345, 12_500], [0, 1500], [1500, 1500]]) {
        for (const m of MATERIALS) {
          market(s, all(n), { trade: { ...PRICES, at: 'black_market' }, cash: 12_345_678_000, storageCap: cap * 1000, waterCap: cap * 1000, materialRates: all(-123_000) });
          open(s, m);
          const { rect } = windowOf(s);
          const pane = { x: rect!.x + 3, y: rect!.y + 3, w: rect!.w - 6, h: rect!.h - 6 };
          const list = texts(s, windowOf(s)['view']);
          for (const t of list) expect(inside(pane, t.r), `${layout} ${m} ${n} "${t.text}"`).toBe(true);
          for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) expect(overlaps(list[i].r, list[k].r), `${layout} ${m} ${n} "${list[i].text}" / "${list[k].text}"`).toBe(false);
          for (const x of s.hud.ctx.buttons.filter((o) => o.visible && /^trade-/.test(o.region.name))) {
            const own = texts(s, x.view);
            for (const t of own) expect(t.r.x >= x.rect.x + 2 && t.r.x + t.r.w <= x.rect.x + x.rect.w - 2, `${layout} ${m} ${n} "${t.text}" on ${x.region.name}`).toBe(true);
          }
        }
      }
      s.hud.destroy();
    }
  });

  it('amounts and prices stand out from their buttons', () => {
    const s = setup('desktop', 1920, 1080, 1, 3);
    market(s, { copper: 1500, iron: 12 }); // one full, one not
    open(s, 'iron');
    const on = s.hud.ctx.buttons.filter((x) => x.visible && /^trade-/.test(x.region.name) && !x.disabled && !x.muted && x['sub']);
    expect(on.length).toBeGreaterThan(4);
    for (const x of on) expect(contrast(x['subColor'], (x.active ? STYLE.active : STYLE.button).fill), x.region.name).toBeGreaterThan(4);
    s.hud.destroy();
  });

  it('a press picks a material, trades it, and shuts the window', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      const how = layout === 'desktop' ? {} : TOUCH;
      market(s, { copper: 250, steel: 40 });
      open(s);
      press(s, 'trade-sell-100', how);
      press(s, 'trade-steel', how);
      expect(s.state.trade).toEqual({ material: 'steel' });
      expect([button(s, 'trade-steel').active, button(s, 'trade-copper').active]).toEqual([true, false]);
      press(s, 'trade-sell-max', how);
      press(s, 'trade-sell-100', how); // only 40 there
      press(s, 'trade-buy-10', how);
      expect(trades(s)).toEqual([
        { t: 'exchange', material: 'copper', amount: 100, buy: false },
        { t: 'exchange', material: 'steel', amount: 40, buy: false },
        { t: 'exchange', material: 'steel', amount: 10, buy: true },
      ]);
      press(s, 'trade-close', how);
      expect([s.state.trade, windowOf(s).rect, region(s, 'trade-steel').active]).toEqual([null, null, false]);
      s.hud.destroy();
    }
  });

  it('has a switch for auto-buy, which is a setting of yours', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      const how = layout === 'desktop' ? {} : TOUCH;
      const now = () => [...texts(s, button(s, 'trade-auto').view).map((t) => t.text), button(s, 'trade-auto').active, s.state.settings.autoBuy];
      market(s, {});
      open(s);
      expect(now()).toEqual(['AUTO-BUY: OFF', 'ORDERS WAIT FOR MATERIALS', false, false]);
      press(s, 'trade-auto', how);
      expect(now()).toEqual(['AUTO-BUY: ON', 'MISSING MATERIALS ARE BOUGHT', true, true]);
      expect(contrast(button(s, 'trade-auto')['subColor'], STYLE.active.fill)).toBeGreaterThan(4);
      expect(s.state.trade).not.toBeNull(); // no trade, no reason to shut
      market(s, {}, { trade: null });
      expect(now()).toEqual(['AUTO-BUY: ON', 'NEEDS A BLACK MARKET', true, true]); // (the player is Plunder)
      press(s, 'trade-auto', how);
      expect(now()).toEqual(['AUTO-BUY: OFF', 'NEEDS A BLACK MARKET', false, false]);
      s.client.info!.players[0].faction = 'bulwark';
      market(s, {}, { trade: null });
      expect(now()[1]).toBe('NEEDS AN EXCHANGE');
      press(s, 'trade-close', how);
      expect(region(s, 'trade-auto').active).toBe(false);
      s.hud.destroy();
    }
  });

  it('a tap beside it shuts it on a phone; on PC and iPad the map beside it stays in reach', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      market(s, {});
      open(s);
      const { rect } = windowOf(s);
      const beside = { x: rect!.x - 7, y: rect!.y + 20, w: 2, h: 2 };
      const p = s.phys(beside);
      expect(s.hud.hitTest(p.x, p.y)).toBe(layout === 'phone');
      s.click(beside, TOUCH);
      expect(s.state.trade === null).toBe(layout === 'phone');
      s.hud.destroy();
    }
  });

  it('goes by the name of the building whose prices these are', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      market(s, {}, { trade: { ...PRICES, at: 'black_market' } });
      open(s);
      expect(reads(s)).toContain('BLACK MARKET');
      expect(reads(s)).not.toContain('EXCHANGE');
      s.hud.destroy();
    }
  });

  const OWN: [FactionId, string, string, string][] = [
    ['bulwark', 'exchange', 'AN EXCHANGE', 'EXCHANGE'],
    ['plunder', 'black_market', 'A BLACK MARKET', 'BLACK MARKET'],
  ];
  for (const [faction, def, one, name] of OWN) it(`without ${one} it is the list of your materials, and offers to build one`, () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      s.client.info!.players[0].faction = faction;
      const none = (o: Partial<StructureView> | null, enabled = true) =>
        market(s, { copper: 1240 }, { trade: null, buildables: [b(def, 'structure', 'CMD', { cost: { cash: 800, materials: { copper: 30 } }, enabled, reason: enabled ? null : 'Requires Core' })] }, (v) => {
          v.structures = [...v.structures.filter((x) => x.id !== EXCHANGE), ...(o ? [struct(EXCHANGE, 0, def, 24, 4, 2, 2, o)] : [])];
        });
      none(null);
      open(s);
      for (const x of ['MATERIALS', 'COPPER 1,240/1,500', `BUILD ${one}`, '$800 Cu30']) expect(reads(s), `${layout} ${x}`).toContain(x);
      expect(reads(s).join(' ').replace(/\n/g, ' ')).toContain(`${one} SELLS THEM, AND BUYS WHAT YOU LACK.`);
      expect(region(s, 'trade-sell-10').active).toBe(false);
      none(null, false);
      expect(reads(s)).toContain('REQUIRES CORE');
      expect(button(s, 'trade-build').disabled).toBe(true);
      // One on its way needs no second.
      for (const state of ['plan', 'building'] as const) {
        none({ state });
        expect(reads(s).join(' ').replace(/\n/g, ' ')).toContain(`YOUR ${name} IS BEING BUILT.`);
        expect(region(s, 'trade-build').active).toBe(false);
      }
      none(null);
      press(s, 'trade-build', layout === 'desktop' ? {} : TOUCH);
      expect([s.state.placement?.defId, s.state.trade]).toEqual([def, null]);
      s.hud.destroy();
    }
  });
});

describe('what a Black Market does on the side (§15.1, D-CLIENT-52)', () => {
  const BLACK = { ...PRICES, at: 'black_market' };
  const PIECES = ['trade-smoke_bomb', 'trade-sticky_mine', 'trade-informant'];
  const SLOTS = ['trade-relic-0', 'trade-relic-1'];
  const how = (layout: Layout) => (layout === 'desktop' ? {} : TOUCH);
  const shown = (s: Setup) => s.hud.ctx.buttons.filter((x) => x.visible && /^trade-/.test(x.region.name)).map((x) => x.region.name);
  const on = (s: Setup, name: string) => texts(s, button(s, name).view).map((t) => t.text);
  const sent = (s: Setup) => s.t.sent.filter((c: Command) => c.t === 'contraband_buy' || c.t === 'fence');
  /** At a Black Market of yours, on its other side. */
  function other(layout: Layout, w: number, h: number, scale: number, you: Partial<PrivateState> = {}): Setup {
    const s = setup(layout, w, h, 1, scale);
    market(s, { copper: 250 }, { trade: BLACK, ...you });
    s.client.intents.emit({ t: 'Trade', shop: true });
    s.frame();
    return s;
  }

  it('CONTRABAND stands beside the last materials, with what is in the hold; an Exchange has none', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      market(s, { copper: 250 });
      open(s);
      expect(shown(s)).not.toContain('trade-contraband');
      market(s, { copper: 250 }, { trade: BLACK, contraband: ['smoke_bomb'] });
      expect(on(s, 'trade-contraband')).toEqual(['CONTRABAND', 'HOLD 1/3']);
      expect(shown(s)).toHaveLength(MATERIALS.length + 6 + 3); // the trades; the way out, this, auto-buy
      press(s, 'trade-contraband', how(layout));
      expect(s.state.trade).toEqual({ material: 'copper', shop: true });
      expect(shown(s).sort()).toEqual(['trade-close', 'trade-materials', ...PIECES, ...SLOTS].sort());
      expect(reads(s)).toEqual(expect.arrayContaining(['BLACK MARKET', '$4,350', 'YOU CARRY 1 OF 3']));
      // Back to the material you came from, and shut.
      press(s, 'trade-materials', how(layout));
      expect(s.state.trade).toEqual({ material: 'copper' });
      expect(shown(s)).toHaveLength(MATERIALS.length + 6 + 3);
      press(s, 'trade-contraband', how(layout));
      press(s, 'trade-close', how(layout));
      expect([s.state.trade, shown(s)]).toEqual([null, []]);
      s.hud.destroy();
    }
  });

  it('three pieces, what each costs and does; a press buys one', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = other(layout, w, h, scale, { contraband: ['sticky_mine'], cash: 1_499_000 });
      expect(PIECES.map((n) => on(s, n))).toEqual([
        ['SMOKE BOMB $300', 'BLOCKS THE SIGHT FOR 12S'],
        ['STICKY MINE $400', '1', '400 DAMAGE AFTER 5S'],
        ['BRIBED INFORMANT $1,500', 'FINDS ONE ENEMY CORE'],
      ]);
      expect(PIECES.map((n) => button(s, n).disabled)).toEqual([false, false, true]); // a dollar short
      for (const n of PIECES) press(s, n, how(layout));
      expect(sent(s)).toEqual([
        { t: 'contraband_buy', item: 'smoke_bomb' },
        { t: 'contraband_buy', item: 'sticky_mine' },
      ]);
      expect(region(s, 'trade-informant').tooltip!()).toEqual({ title: 'BRIBED INFORMANT', lines: [{ text: contrabandDef('informant')!.desc }] });
      s.hud.destroy();
    }
  });

  it('a full hold takes no more', () => {
    const s = other('desktop', 1920, 1080, 3, { contraband: ['smoke_bomb', 'smoke_bomb', 'informant'], cash: 9_000_000 });
    expect(reads(s)).toContain('YOU CARRY 3 OF 3');
    expect(PIECES.map((n) => [button(s, n).disabled, on(s, n).at(-1)])).toEqual(PIECES.map(() => [true, 'HOLD FULL']));
    press(s, 'trade-smoke_bomb');
    expect(sent(s)).toEqual([]);
    s.hud.destroy();
  });

  it('it buys relics too: which one, and for how much', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = other(layout, w, h, scale, { relics: ['gold_seeder'] });
      expect(SLOTS.map((n) => [...on(s, n), button(s, n).disabled])).toEqual([
        ['SELL GOLD SEEDER', '+$2,000', false],
        ['RELIC SLOT 2 IS EMPTY', '$2,000 FOR A RELIC', true],
      ]);
      expect(region(s, 'trade-relic-0').tooltip!()).toEqual({ title: 'GOLD SEEDER', lines: [{ text: relicDef('gold_seeder')!.desc }] });
      expect(region(s, 'trade-relic-1').tooltip!()).toBeNull();
      for (const n of SLOTS) press(s, n, how(layout));
      expect(sent(s)).toEqual([{ t: 'fence', slot: 0 }]);
      s.hud.destroy();
    }
  });

  it('on a phone it says where to find what you carry: under RELIC', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = other(layout, w, h, scale);
      expect(reads(s)).not.toContain('USE: RELIC');
      market(s, {}, { trade: BLACK, contraband: ['informant'] });
      expect(reads(s).includes('USE: RELIC')).toBe(layout === 'phone');
      s.hud.destroy();
    }
  });

  it('every text stays inside and off its neighbours, with the longest there are', () => {
    const longest = [...RELICS].sort((a, c) => textWidth(c.name.toUpperCase()) - textWidth(a.name.toUpperCase()))[0].id;
    for (const [layout, w, h, scale] of SCREENS) {
      for (const contraband of [[], ['informant', 'informant'], ['informant', 'informant', 'informant']]) {
        const s = other(layout, w, h, scale, { contraband, relics: contraband.length ? [longest, longest] : [], cash: 12_345_678_000 });
        const { rect } = windowOf(s);
        const pane = { x: rect!.x + 3, y: rect!.y + 3, w: rect!.w - 6, h: rect!.h - 6 };
        const list = texts(s, windowOf(s)['view']);
        for (const t of list) expect(inside(pane, t.r), layout + ' ' + t.text).toBe(true);
        for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) expect(overlaps(list[i].r, list[k].r), [layout, list[i].text, list[k].text].join(' / ')).toBe(false);
        for (const x of shown(s).map((n) => button(s, n))) {
          for (const t of texts(s, x.view)) {
            const edge = t.text === x['badge'].text ? 1 : 2; // the badge has a shadow
            expect(t.r.x >= x.rect.x + 2 && t.r.x + t.r.w <= x.rect.x + x.rect.w - edge, [layout, t.text, x.region.name].join(' / ')).toBe(true);
          }
          if (x['sub'] && !x.disabled) expect(contrast(x['subColor'], STYLE.button.fill), x.region.name).toBeGreaterThan(4);
        }
        s.hud.destroy();
      }
    }
  });

  it('the market falls while you are at it: the list of your materials again', () => {
    const s = other('desktop', 1920, 1080, 3);
    market(s, { copper: 250 }, { trade: null });
    expect(shown(s)).not.toContain('trade-smoke_bomb');
    expect(shown(s)).not.toContain('trade-contraband');
    expect(reads(s)).toEqual(expect.arrayContaining(['MATERIALS', 'COPPER 250/1,500']));
    const hints = () => reads(s).some((t) => /IS BEING\s+BUILT/.test(t));
    expect(hints()).toBe(true);
    // Rebuilt: on it goes, without that.
    market(s, { copper: 250 }, { trade: BLACK });
    expect(shown(s)).toContain('trade-smoke_bomb');
    expect(hints()).toBe(false);
    s.hud.destroy();
  });
});

describe('what opens it', () => {
  it('TRADE on the Exchange', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      market(s, {});
      s.client.intents.emit({ t: 'Select', id: EXCHANGE });
      s.frame();
      expect(says(s, 'TRADE')).toBe(true);
      press(s, layout === 'phone' ? 'struct-action-0' : 'sel-action-0', layout === 'desktop' ? {} : TOUCH);
      expect(s.state.trade).toEqual({ material: 'copper' });
      s.hud.destroy();
    }
  });

  it('your money', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      market(s, {});
      const how = layout === 'desktop' ? {} : TOUCH;
      if (layout === 'phone') {
        const { x, y, w: rw, h: rh } = region(s, 'cash');
        expect({ x, y, w: rw, h: rh }).toEqual(phoneCashTap(s.hud.layout as PhoneLayout));
        press(s, 'cash', how);
      } else press(s, 'credits', how);
      expect(s.state.trade, layout).toEqual({ material: 'copper' });
      s.hud.destroy();
    }
  });

  it('on PC and iPad a material in the sidebar, or in the list of all', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      if (layout === 'phone') continue;
      const s = setup(layout, w, h, 1, scale);
      const how = layout === 'desktop' ? {} : TOUCH;
      market(s, { iron: 30, coal: 20 });
      s.frame(600); // the strip ranks its materials twice a second
      const tip = region(s, 'material-1').tooltip!;
      expect(tip()).toEqual({ title: 'COAL', lines: [{ text: 'C: 20 of 1,500 in store, 0/s', color: INK.text }, { text: 'Click to sell or buy it.', color: INK.dim }] });
      press(s, 'material-1', how);
      expect(s.state.trade).toEqual({ material: 'coal' });
      expect(tip()).toBeNull(); // it would lie over the window, which says all that
      expect(region(s, 'material-2').active).toBe(false); // two materials, two places
      // The list lies where the window opens: one makes way for the other.
      const list = (s.hud.layout as DesktopLayout).materialsList;
      expect(overlaps(list, windowOf(s).rect!)).toBe(true);
      press(s, 'materials-more', how);
      expect([s.state.trade, region(s, 'materials-steel').active]).toEqual([null, true]);
      press(s, 'materials-steel', how);
      expect([s.state.trade, region(s, 'materials-list').active, region(s, 'materials-steel').active]).toEqual([{ material: 'steel' }, false, false]);
      s.hud.destroy();
    }
  });
});

describe('what auto-buy will buy for an order (D-ECON-13)', () => {
  const COST = { cash: 800, materials: { copper: 30, iron: 20 } };

  it('stands under the price: on the tooltip of a cameo (PC), on its info card (touch)', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      const card = (id: string) => s.hud['common']!.info['spec']({ defId: id })!.lines!.map((l) => l.text);
      const lines = (have: Partial<Record<MaterialId, number>>, you: Partial<PrivateState>, cost: BuildableView['cost'] = COST) => {
        market(s, have, { buildables: [b('refinery', 'structure', 'CMD', { cost })], ...you });
        if (layout !== 'desktop') return card('refinery');
        const p = s.at(cellRect((s.hud.layout as DesktopLayout).sidebar.grid, 0, 0)!);
        s.canvas.fire('pointermove', p.x, p.y);
        s.frame(500);
        return s.hud['pointer']!.hoverRegion!.tooltip!()!.lines!.map((l) => l.text);
      };
      expect(lines({ copper: 12.5 }, { autoBuy: true }).slice(0, 2), layout).toEqual(['$800 Cu30 Fe20', 'AUTO-BUY Cu17.5 Fe20: $72']); // $26.25 + $45
      expect(card('relaunch').slice(0, 2)).toEqual(['$2,500 St150', 'AUTO-BUY St150: $1,125']);
      // All there; switched off; one of them not for sale.
      expect(lines({ copper: 30, iron: 20 }, { autoBuy: true }).join()).not.toContain('AUTO-BUY');
      expect(lines({}, { autoBuy: false }).join()).not.toContain('AUTO-BUY');
      expect(lines({}, { autoBuy: true }, { materials: { copper: 30, aetherite: 1 } }).join()).not.toContain('AUTO-BUY');
      s.hud.destroy();
    }
  });

  it('is on the tooltip of the Core upgrade too', () => {
    const s = setup('desktop', 1920, 1080, 1, 3);
    market(s, { copper: 300, steel: 200, silicon: 100 }, { autoBuy: true }, (v) => v.structures.push(struct(62, 0, 'tech_lab', 28, 4, 3, 3)));
    s.client.intents.emit({ t: 'Select', id: 50 });
    s.frame();
    expect(region(s, 'sel-action-0').tooltip!()!.lines!.map((l) => l.text)).toContain('AUTO-BUY Cu100: $150');
    s.hud.destroy();
  });
});

it('the materials in the sidebar: a thousand and more stays off the next icon', () => {
  const s = setup('desktop', 1920, 1080, 1, 3);
  market(s, { copper: 1240, iron: 1310, coal: 1480, sand: 1500 });
  s.frame(600);
  const bar = s.hud['desktop']!.sidebar;
  const { materials } = (s.hud.layout as DesktopLayout).sidebar;
  for (let i = 0; i < 4; i++) {
    const [icon, amount] = [bar['matIcons'][i], bar['matText'][i]];
    expect(amount.text).toMatch(/^1\.\dK$/);
    expect(amount.x).toBeGreaterThanOrEqual(icon.x + 8);
    expect(amount.x + amount.textW).toBeLessThanOrEqual(i < 3 ? bar['matIcons'][i + 1].x : materials.x + materials.w);
  }
});
