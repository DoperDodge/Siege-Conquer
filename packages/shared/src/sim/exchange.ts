// The Exchange (§8.8, D-ECON-10): what materials cost there. The trade itself is a command (systems/economy.ts).
import { ECON, MATERIALS, MATERIAL_VALUE } from '../data/constants';
import type { MaterialId } from '../data/types';
import { MILLI } from '../math/fixed';
import { modifyIncome } from './traits';
import type { Player, World } from './types';

/** Price per unit in milli-$ (sell 60% / buy 150% of base value), or null if not tradable that way. */
export function exchangePrice(mat: MaterialId, buy: boolean): number | null {
  const v = MATERIAL_VALUE[mat];
  if (v === null || v === undefined) return null;
  if (buy && mat === 'aetherite') return null;
  return Math.round(v * (buy ? ECON.exchangeBuyFrac : ECON.exchangeSellFrac) * MILLI);
}

/** An Exchange of the player's stands finished (tech.ts looks after every change). */
export function hasExchange(p: Player): boolean {
  return p.tech.has('exchange');
}

/** Milli-$ a player gets (sell) or pays (buy) per unit; a material that isn't traded that way is left out. */
export interface TradePrices {
  sell: Partial<Record<MaterialId, number>>;
  buy: Partial<Record<MaterialId, number>>;
}

/** What trading really moves for this player, faction income included; null without an Exchange. */
export function tradePrices(world: World, p: Player): TradePrices | null {
  if (!hasExchange(p)) return null;
  const out: TradePrices = { sell: {}, buy: {} };
  for (const m of MATERIALS) {
    const sell = exchangePrice(m, false);
    const buy = exchangePrice(m, true);
    if (sell !== null) out.sell[m] = modifyIncome(world, p, sell, 'exchange');
    if (buy !== null) out.buy[m] = buy;
  }
  return out;
}
