// Trading at the Exchange (§8.8, D-CLIENT-48): what the trade window offers (game/trade.ts) on plain view data, then
// the controller's Trade and Exchange intents on the input fixture (real GameClient + GameController).
import '@fallpoint/shared';
import { MATERIALS, type Command, type MaterialId } from '@fallpoint/shared';
import type { PrivateState } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { fallen, setup as inputSetup } from '../../input/__tests__/helpers';
import { DEFAULT_SETTINGS, mergeSettings } from '../settings';
import { contrabandOffer, fenceOffer, lacking, sellsContraband, tradeOffer, type ShopStock, type TradeStock } from '../trade';

const PRICES: PrivateState['trade'] = { at: 'exchange', sell: { copper: 600, sand: 300, aetherite: 15_000 }, buy: { copper: 1500, sand: 750 } };

/** Whole units in store and whole $ in the bank. */
function stock(have: Partial<Record<MaterialId, number>>, cash = 1000, o: Partial<TradeStock> = {}): TradeStock {
  const materials = Object.fromEntries(MATERIALS.map((m) => [m, (have[m] ?? 0) * 1000])) as TradeStock['materials'];
  return { cash: cash * 1000, materials, storageCap: 500_000, trade: PRICES, autoBuy: false, ...o };
}

describe('what the Exchange offers for a material', () => {
  it('sells a bundle at its price, and MAX sells all there is', () => {
    const s = stock({ copper: 250.9 });
    expect(tradeOffer(s, 'copper', false, 10)).toEqual({ units: 10, cash: 6, ok: true, why: '' });
    expect(tradeOffer(s, 'copper', false, 100)).toEqual({ units: 100, cash: 60, ok: true, why: '' });
    expect(tradeOffer(s, 'copper', false, 'max')).toEqual({ units: 250, cash: 150, ok: true, why: '' });
  });

  it('a bundle you do not have in full is shut and still shows its price; MAX sells what is left', () => {
    const s = stock({ copper: 7 });
    expect(tradeOffer(s, 'copper', false, 10)).toEqual({ units: 10, cash: 6, ok: false, why: '' });
    expect(tradeOffer(s, 'copper', false, 'max')).toEqual({ units: 7, cash: 4, ok: true, why: '' }); // $4.20
    for (const b of [10, 100, 'max'] as const) expect(tradeOffer(stock({}), 'copper', false, b)).toMatchObject({ ok: false, why: 'NONE' });
  });

  it('buys what the cash pays for: MAX as much as that', () => {
    const s = stock({}, 100);
    expect(tradeOffer(s, 'copper', true, 10)).toEqual({ units: 10, cash: 15, ok: true, why: '' });
    expect(tradeOffer(s, 'copper', true, 100)).toEqual({ units: 100, cash: 150, ok: false, why: '' });
    expect(tradeOffer(s, 'copper', true, 'max')).toEqual({ units: 66, cash: 99, ok: true, why: '' });
    expect(tradeOffer(stock({}, 1), 'copper', true, 'max')).toMatchObject({ units: 0, ok: false, why: 'NO CASH' });
    // What it costs is never shown too low.
    expect(tradeOffer(stock({}, 5), 'sand', true, 10)).toMatchObject({ cash: 8, ok: false }); // $7.50
  });

  it('buys what the storage has room for', () => {
    const s = stock({ copper: 495 });
    expect(tradeOffer(s, 'copper', true, 10)).toMatchObject({ ok: false, why: 'NO ROOM' });
    expect(tradeOffer(s, 'copper', true, 'max')).toEqual({ units: 5, cash: 8, ok: true, why: '' }); // $7.50
    for (const b of [10, 100, 'max'] as const) expect(tradeOffer(stock({ copper: 500 }), 'copper', true, b)).toMatchObject({ ok: false, why: 'FULL' });
    // A Core that lost its Depots holds more than fits.
    expect(tradeOffer(stock({ copper: 900 }), 'copper', true, 'max')).toMatchObject({ units: 0, ok: false, why: 'FULL' });
  });

  it('says what is not traded', () => {
    const s = stock({ aetherite: 50, water: 50 });
    expect(tradeOffer(s, 'aetherite', false, 10)).toMatchObject({ cash: 150, ok: true });
    expect(tradeOffer(s, 'aetherite', true, 10)).toEqual({ units: 0, cash: 0, ok: false, why: 'NOT SOLD' });
    for (const buy of [false, true]) expect(tradeOffer(s, 'water', buy, 10)).toEqual({ units: 0, cash: 0, ok: false, why: 'NO TRADE' });
    expect(tradeOffer(stock({ copper: 50 }, 1000, { trade: null }), 'copper', false, 10)).toMatchObject({ ok: false });
  });
});

const MARKET: PrivateState['trade'] = { at: 'black_market', sell: PRICES!.sell, buy: PRICES!.buy };

describe('what a Black Market does on the side (§15.1, D-CLIENT-52)', () => {
  const shop = (o: Partial<ShopStock> = {}): ShopStock => ({ cash: 1_000_000, trade: MARKET, contraband: [], relics: [], ...o });

  it('sells contraband as long as you can pay it and the hold has room', () => {
    expect(contrabandOffer(shop(), 'smoke_bomb')).toEqual({ cash: 300, ok: true, why: '' });
    expect(contrabandOffer(shop({ cash: 300_000 }), 'smoke_bomb').ok).toBe(true);
    expect(contrabandOffer(shop({ cash: 299_999 }), 'smoke_bomb')).toEqual({ cash: 300, ok: false, why: '' });
    expect(contrabandOffer(shop({ contraband: ['informant', 'smoke_bomb'] }), 'sticky_mine').ok).toBe(true);
    expect(contrabandOffer(shop({ contraband: ['informant', 'smoke_bomb', 'smoke_bomb'] }), 'sticky_mine')).toEqual({ cash: 400, ok: false, why: 'HOLD FULL' });
  });

  it('pays the same for any relic you hold', () => {
    const s = shop({ relics: ['cloak_field'] });
    expect(fenceOffer(s, 0)).toEqual({ relic: 'cloak_field', cash: 2000, ok: true });
    expect(fenceOffer(s, 1)).toEqual({ relic: '', cash: 2000, ok: false });
  });

  it('an Exchange does neither', () => {
    for (const trade of [PRICES, null]) {
      const s = shop({ trade, relics: ['cloak_field'] });
      expect([sellsContraband(s), contrabandOffer(s, 'smoke_bomb').ok, fenceOffer(s, 0).ok]).toEqual([false, false, false]);
    }
    expect(sellsContraband(shop())).toBe(true);
  });
});

describe('what a price lacks (auto-buy, D-ECON-13)', () => {
  const PRICE = { cash: 500, materials: { copper: 40, sand: 5 } };

  it('is bought at the Exchange when auto-buy is on', () => {
    // 29.5 Cu at $1.50 and 5 sand at $0.75.
    expect(lacking(stock({ copper: 10.5 }, 1, { autoBuy: true }), PRICE)).toEqual({ bought: { copper: 29.5, sand: 5 }, cash: 48_000, missing: [] });
    expect(lacking(stock({ copper: 40, sand: 5 }, 1, { autoBuy: true }), PRICE)).toEqual({ bought: {}, cash: 0, missing: [] });
    // What it costs is never shown too low: a thousandth of a copper is $0.0015.
    const hair = stock({}, 1, { autoBuy: true });
    hair.materials.copper = 39_999;
    expect(lacking(hair, { materials: { copper: 40 } })).toEqual({ bought: { copper: 0.001 }, cash: 2, missing: [] });
  });

  it('is missing when it is off, without an Exchange, or when nobody sells it', () => {
    for (const o of [{ autoBuy: false }, { autoBuy: true, trade: null }]) expect(lacking(stock({ copper: 10 }, 1, o), PRICE)).toEqual({ bought: {}, cash: 0, missing: ['copper', 'sand'] });
    expect(lacking(stock({}, 1, { autoBuy: true }), { materials: { copper: 2, aetherite: 10 } })).toEqual({ bought: { copper: 2 }, cash: 3000, missing: ['aetherite'] });
    expect(lacking(stock({}), { cash: 5 })).toEqual({ bought: {}, cash: 0, missing: [] });
  });
});

describe('controller: auto-buy (D-ECON-13)', () => {
  function rig() {
    const f = inputSetup({ controller: true });
    const { you } = f.client.view!;
    return {
      ...f,
      you,
      want: (autoBuy: boolean) => f.client.intents.emit({ t: 'Setting', key: 'autoBuy', value: autoBuy }),
      /** What it sends in one frame, `ms` after the last one. */
      frame: (ms: number) => {
        f.clock.t += ms;
        f.ctl!.update(f.clock.t, ms);
        return f.transport.sent.splice(0).filter((c: Command) => c.t === 'auto_buy');
      },
    };
  }

  it('is a setting of yours, off at first', () => {
    expect(DEFAULT_SETTINGS.autoBuy).toBe(false);
    expect([mergeSettings({ autoBuy: true }).autoBuy, mergeSettings({ autoBuy: 1 }).autoBuy]).toEqual([true, false]);
    const { st, want } = rig();
    const before = st.settings;
    want(true);
    expect(st.settings).toEqual({ ...before, autoBuy: true });
    expect(before.autoBuy).toBe(false);
  });

  it('tells the match until the match has it, once a second at most', () => {
    const { you, want, frame } = rig();
    expect(frame(16)).toEqual([]);
    want(true);
    expect(frame(16)).toEqual([{ t: 'auto_buy', on: true }]);
    expect([frame(16), frame(900)]).toEqual([[], []]);
    expect(frame(100)).toEqual([{ t: 'auto_buy', on: true }]); // the first one got lost
    you.autoBuy = true;
    expect(frame(2000)).toEqual([]);
    want(false);
    expect(frame(16)).toEqual([{ t: 'auto_buy', on: false }]);
    // Once the match has it, a change of mind goes out at once.
    you.autoBuy = false;
    expect(frame(16)).toEqual([]);
    want(true);
    expect(frame(16)).toEqual([{ t: 'auto_buy', on: true }]);
  });

  it('keeps out of it once you are out of the match, or the match is over', () => {
    for (const over of [false, true]) {
      const f = rig();
      f.want(true);
      if (over) f.client.view!.phase = 'ended';
      else fallen(f, 1);
      f.client.view!.you.autoBuy = false;
      expect(f.frame(16), String(over)).toEqual([]);
    }
  });
});

describe('controller: the trade window', () => {
  function rig(layout: 'desktop' | 'phone' = 'desktop') {
    const f = inputSetup({ controller: true, layout });
    Object.assign(f.client.view!.you, stock({ copper: 250, steel: 40 }));
    const sent = () => f.transport.sent.filter((c: Command) => c.t !== 'cmdr');
    return { ...f, sent, emit: f.client.intents.emit.bind(f.client.intents) };
  }

  it('opens and shuts, and comes back on the material picked last', () => {
    const { st, emit } = rig();
    expect(st.trade).toBeNull();
    emit({ t: 'Trade' });
    expect(st.trade).toEqual({ material: 'copper' });
    emit({ t: 'Trade', material: 'steel' });
    expect(st.trade).toEqual({ material: 'steel' });
    emit({ t: 'Trade' });
    expect(st.trade).toBeNull();
    emit({ t: 'Trade', open: true });
    expect(st.trade).toEqual({ material: 'steel' });
    emit({ t: 'Trade', open: false });
    expect(st.trade).toBeNull();
  });

  it('has a second desk where they deal in contraband, and comes back to that one too', () => {
    const { st, emit, client } = rig();
    emit({ t: 'Trade', shop: true });
    expect(st.trade).toBeNull(); // not at an Exchange
    emit({ t: 'Trade' });
    emit({ t: 'Trade', shop: true });
    expect(st.trade).toEqual({ material: 'copper' });
    client.view!.you.trade = MARKET;
    emit({ t: 'Trade', shop: true });
    expect(st.trade).toEqual({ material: 'copper', shop: true });
    emit({ t: 'Trade' });
    expect(st.trade).toBeNull();
    emit({ t: 'Trade' });
    expect(st.trade).toEqual({ material: 'copper', shop: true });
    emit({ t: 'Trade', material: 'steel' });
    expect(st.trade).toEqual({ material: 'steel' });
    emit({ t: 'Trade', open: false });
    emit({ t: 'Trade' });
    expect(st.trade).toEqual({ material: 'steel' });
  });

  it('buys contraband and sells relics, if that goes through', () => {
    const { emit, sent, client } = rig();
    const { you } = client.view!;
    Object.assign(you, { trade: MARKET, relics: ['cloak_field'], cash: 500_000 });
    emit({ t: 'BuyContraband', item: 'sticky_mine' });
    emit({ t: 'BuyContraband', item: 'informant' }); // $1,500
    emit({ t: 'Fence', slot: 1 });
    emit({ t: 'Fence', slot: 0 });
    expect(sent()).toEqual([{ t: 'contraband_buy', item: 'sticky_mine' }, { t: 'fence', slot: 0 }]);
    you.trade = PRICES;
    emit({ t: 'BuyContraband', item: 'sticky_mine' });
    emit({ t: 'Fence', slot: 0 });
    expect(sent().length).toBe(2);
  });

  it('trades what the button says, and nothing that cannot go through', () => {
    const { emit, sent } = rig();
    emit({ t: 'Exchange', buy: false, bundle: 10 });
    expect(sent()).toEqual([]); // no window, no material
    emit({ t: 'Trade' });
    emit({ t: 'Exchange', buy: false, bundle: 100 });
    emit({ t: 'Exchange', buy: false, bundle: 'max' });
    emit({ t: 'Exchange', buy: true, bundle: 10 });
    expect(sent()).toEqual([
      { t: 'exchange', material: 'copper', amount: 100, buy: false },
      { t: 'exchange', material: 'copper', amount: 250, buy: false },
      { t: 'exchange', material: 'copper', amount: 10, buy: true },
    ]);
    emit({ t: 'Trade', material: 'steel' });
    emit({ t: 'Exchange', buy: false, bundle: 100 });
    expect(sent()).toHaveLength(3);
  });

  it('Esc shuts it before anything else', () => {
    const { st, emit } = rig();
    emit({ t: 'Build', id: 'barracks' });
    emit({ t: 'Trade' });
    expect(st.placement).not.toBeNull(); // buy what the building lacks, then go on placing it
    emit({ t: 'Cancel' });
    expect([st.trade, !!st.placement, st.menuOpen]).toEqual([null, true, false]);
  });

  it('makes way for a building to place, a power to aim and the player picker', () => {
    const { st, emit, client } = rig();
    client.view!.you.relics = ['orbital_strike', 'signal_scrambler'];
    emit({ t: 'Trade' });
    emit({ t: 'Build', id: 'rifleman' }); // training needs no map
    expect(st.trade).not.toBeNull();
    emit({ t: 'Build', id: 'barracks' });
    expect(st.trade).toBeNull();
    emit({ t: 'Trade' });
    emit({ t: 'Relic', slot: 0 });
    expect([st.trade, st.mode]).toEqual([null, 'aim']);
    emit({ t: 'Trade' });
    emit({ t: 'Relic', slot: 1 });
    expect([st.trade, !!st.picker]).toEqual([null, true]);
    emit({ t: 'Trade' });
    expect([!!st.trade, st.picker]).toEqual([true, null]);
  });

  it('is not for those who are out', () => {
    const f = rig();
    f.emit({ t: 'Trade' });
    fallen(f, 1);
    expect(f.st.trade).toBeNull();
    f.emit({ t: 'Trade' });
    expect(f.st.trade).toBeNull();
  });
});
