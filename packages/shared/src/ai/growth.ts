// What a bot pays for the steps of its growth list (data/ai.ts, §24 Build). Tech needs materials the bots don't make
// (steel, silicon, circuits): what the Bank lacks comes from the Exchange (§8.8), so the price of a step is its cash
// plus what the missing materials cost there.
import type { MaterialId } from '../data/types';
import type { MilliCost } from '../sim/resources';
import { exchangePrice } from '../sim/systems/economy';

/** What something takes out of the cash (milli-$), purchases included, and what to buy first (whole units). */
export interface Bill {
  cash: number;
  buy: [MaterialId, number][];
}

/**
 * The bill for `cost` with `stock` (milli-units not promised to anything else) in the Bank. Null when a material is
 * missing that can't be bought (Aetherite, or anything without an Exchange).
 */
export function billFor(cost: MilliCost, stock: Readonly<Record<string, number>>, exchange: boolean): Bill | null {
  const out: Bill = { cash: cost.cash, buy: [] };
  for (const [m, v] of Object.entries(cost.mats) as [MaterialId, number][]) {
    const units = Math.ceil((v - Math.max(0, stock[m] ?? 0)) / 1000);
    if (units <= 0) continue;
    const price = exchange ? exchangePrice(m, true) : null;
    if (price === null) return null;
    out.cash += units * price;
    out.buy.push([m, units]);
  }
  return out;
}
