// Trading at the Exchange (§8.8, D-CLIENT-48): what the trade window offers (game/trade.ts) on plain view data, then
// the controller's Trade and Exchange intents on the input fixture (real GameClient + GameController).
import '@fallpoint/shared';
import { MATERIALS, type Command, type MaterialId } from '@fallpoint/shared';
import type { PrivateState } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { fallen, setup as inputSetup } from '../../input/__tests__/helpers';
import { tradeOffer, type TradeStock } from '../trade';

const PRICES: PrivateState['trade'] = { sell: { copper: 600, sand: 300, aetherite: 15_000 }, buy: { copper: 1500, sand: 750 } };

/** Whole units in store and whole $ in the bank. */
function stock(have: Partial<Record<MaterialId, number>>, cash = 1000, o: Partial<TradeStock> = {}): TradeStock {
  const materials = Object.fromEntries(MATERIALS.map((m) => [m, (have[m] ?? 0) * 1000])) as TradeStock['materials'];
  return { cash: cash * 1000, materials, storageCap: 500_000, trade: PRICES, ...o };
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
