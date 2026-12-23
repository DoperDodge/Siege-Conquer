// Trading at the Exchange (§8.8, D-CLIENT-48): what the trade window offers for the material picked in it. Pure rules
// over your view; the sim checks and clamps every trade again (sim/systems/economy.ts).
import { MILLI, type MaterialId } from '@fallpoint/shared';
import type { PrivateState } from '@fallpoint/shared/net/index';

export const BUNDLES = [10, 100, 'max'] as const;
export type Bundle = (typeof BUNDLES)[number];

export type TradeStock = Pick<PrivateState, 'cash' | 'materials' | 'storageCap' | 'trade'>;

export interface TradeOffer {
  /** Whole units that change hands; MAX: as many as go right now. */
  units: number;
  /** What that brings or costs in whole $ (never better than it is). */
  cash: number;
  /** It goes through now. */
  ok: boolean;
  /** Why it doesn't, where the price alone doesn't say it. */
  why: string;
}

export function tradeOffer(you: TradeStock, material: MaterialId, buy: boolean, bundle: Bundle): TradeOffer {
  const price = (buy ? you.trade?.buy : you.trade?.sell)?.[material];
  if (price === undefined) return { units: 0, cash: 0, ok: false, why: buy && you.trade?.sell[material] !== undefined ? 'NOT SOLD' : 'NO TRADE' };
  const have = you.materials[material];
  const room = Math.floor((you.storageCap - have) / MILLI);
  const most = Math.max(0, buy ? Math.min(room, Math.floor(you.cash / price)) : Math.floor(have / MILLI));
  const units = bundle === 'max' ? most : bundle;
  const ok = units > 0 && units <= most;
  let why = '';
  if (!ok && buy) why = room <= 0 ? 'FULL' : units > room ? 'NO ROOM' : bundle === 'max' ? 'NO CASH' : '';
  else if (!ok) why = most > 0 ? '' : 'NONE';
  const milli = units * price;
  return { units, cash: buy ? Math.ceil(milli / MILLI) : Math.floor(milli / MILLI), ok, why };
}
