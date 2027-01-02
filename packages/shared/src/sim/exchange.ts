// The Exchange (§8.8, D-ECON-10) and what factions have instead (the Black Market, §15.1): what materials cost there. The
// trade itself is a command (systems/economy.ts).
import { MATERIALS, MATERIAL_VALUE } from '../data/constants';
import { hasStructureDef, structureDef } from '../data/registry';
import type { MaterialId, StructureDef } from '../data/types';
import { MILLI } from '../math/fixed';
import { modifyIncome } from './traits';
import type { Player, World } from './types';

export type Market = NonNullable<StructureDef['market']>;

/** Which of the player's buildings that stand finished (tech.ts looks after every change) has the best market; null: none. */
function marketAt(p: Player): StructureDef | null {
  let best: StructureDef | null = null;
  for (const id of p.tech) {
    const d = hasStructureDef(id) ? structureDef(id) : undefined;
    if (d?.market && (!best || d.market.sellPct > best.market!.sellPct)) best = d;
  }
  return best;
}

/** The market the player trades at, or null. */
export function marketOf(p: Player): Market | null {
  return marketAt(p)?.market ?? null;
}

/** What a market asks (buy) or pays (sell) per unit, in milli-$, or null if the material isn't traded that way. */
export function exchangePrice(market: Market, mat: MaterialId, buy: boolean): number | null {
  const v = MATERIAL_VALUE[mat];
  if (v === null || v === undefined) return null;
  if (buy && mat === 'aetherite') return null;
  return Math.round((v * (buy ? market.buyPct : market.sellPct) * MILLI) / 100);
}

/**
 * What the player gets per unit (milli-$), faction income included, but never more than the market asks for the same
 * thing: Plunder's ×1.75 on the Black Market's 85% would make buying and selling back a money machine (D-FAC-9).
 */
export function sellPrice(world: World, p: Player, market: Market, mat: MaterialId): number | null {
  const pays = exchangePrice(market, mat, false);
  if (pays === null) return null;
  return Math.min(modifyIncome(world, p, pays, 'exchange'), exchangePrice(market, mat, true) ?? Infinity);
}

/** Milli-$ a player gets (sell) or pays (buy) per unit; a material that isn't traded that way is left out. */
export interface TradePrices {
  /** The building whose prices these are (def id). */
  at: string;
  sell: Partial<Record<MaterialId, number>>;
  buy: Partial<Record<MaterialId, number>>;
}

/** What trading really moves for this player; null without an Exchange. */
export function tradePrices(world: World, p: Player): TradePrices | null {
  const at = marketAt(p);
  if (!at) return null;
  const market = at.market!;
  const out: TradePrices = { at: at.id, sell: {}, buy: {} };
  for (const m of MATERIALS) {
    const sell = sellPrice(world, p, market, m);
    const buy = exchangePrice(market, m, true);
    if (sell !== null) out.sell[m] = sell;
    if (buy !== null) out.buy[m] = buy;
  }
  return out;
}
