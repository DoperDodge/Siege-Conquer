// Cash & material helpers. All amounts in milli-units.
import { MATERIALS } from '../data/constants';
import type { Cost, MaterialId, StructureDef, UnitDef } from '../data/types';
import { MILLI } from '../math/fixed';
import { exchangePrice, marketOf } from './exchange';
import type { Player, World } from './types';
import { modifyCost, modifyIncome, type IncomeSource } from './traits';

export interface MilliCost {
  cash: number;
  mats: Partial<Record<MaterialId, number>>;
}

/** Convert a data Cost (whole units) to milli-units. */
export function toMilli(c: Cost): MilliCost {
  const mats: Partial<Record<MaterialId, number>> = {};
  for (const [k, v] of Object.entries(c.materials ?? {})) mats[k as MaterialId] = Math.round((v as number) * MILLI);
  return { cash: Math.round((c.cash ?? 0) * MILLI), mats };
}

/** A price in whole units again, the way the data writes it: what is free is left out. */
export function fromMilli(c: MilliCost): Cost {
  const out: Cost = {};
  if (c.cash) out.cash = c.cash / MILLI;
  for (const [k, v] of Object.entries(c.mats)) if (v) (out.materials ??= {})[k as MaterialId] = v / MILLI;
  return out;
}

/** Effective cost for a player after faction modifiers (§15 trait hooks). */
export function costFor(world: World, p: Player, kind: 'unit' | 'structure', def: UnitDef | StructureDef): MilliCost {
  const base = toMilli(def.cost);
  const out = modifyCost(world, p, kind, def, base.cash, base.mats);
  const mats: Partial<Record<MaterialId, number>> = {};
  for (const [k, v] of Object.entries(out.mats)) mats[k as MaterialId] = Math.round(v as number);
  return { cash: Math.round(out.cash), mats };
}

/** What a player lacks to pay a price ('' = nothing), and how VOX puts it (Appendix A). */
export type Lack = '' | 'funds' | 'materials';
export const LACK_VOX = { funds: 'Insufficient funds.', materials: 'Insufficient materials.' } as const;

/** What paying a price takes from the player: cash in all, and materials out of the stores. */
interface Bill extends MilliCost {
  lack: Lack;
}

/**
 * Materials in store go first. With auto-buy on and an Exchange of the player's, the rest is bought there and then at
 * what the Exchange asks (D-ECON-13); without, it is lacking.
 */
function billFor(p: Player, c: MilliCost): Bill {
  const market = p.autoBuy ? marketOf(p) : null;
  const bill: Bill = { cash: c.cash, mats: {}, lack: c.cash > 0 && p.cash < c.cash ? 'funds' : '' };
  for (const [k, v] of Object.entries(c.mats)) {
    const m = k as MaterialId;
    const want = v as number;
    const take = (bill.mats[m] = Math.min(want, p.materials[m]));
    if (take === want) continue;
    const price = market && exchangePrice(market, m, true);
    if (price === null) bill.lack ||= 'materials';
    else bill.cash += Math.ceil(((want - take) * price) / MILLI);
  }
  if (!bill.lack && bill.cash > 0 && p.cash < bill.cash) bill.lack = 'funds';
  return bill;
}

function settle(p: Player, bill: Bill): void {
  p.cash -= bill.cash;
  for (const [k, v] of Object.entries(bill.mats)) p.materials[k as MaterialId] -= v as number;
}

/** Everything the price asks for is there, with nothing to buy first: what repairs go by, since nobody orders them. */
export function hasAll(p: Player, c: MilliCost): boolean {
  if (p.cash < c.cash) return false;
  for (const [k, v] of Object.entries(c.mats)) if (p.materials[k as MaterialId] < (v as number)) return false;
  return true;
}

/** What the player lacks to pay this right now, purchases by auto-buy included. */
export function lackFor(p: Player, c: MilliCost): Lack {
  return hasAll(p, c) ? '' : billFor(p, c).lack;
}

export function canAfford(p: Player, c: MilliCost): boolean {
  return lackFor(p, c) === '';
}

/** Spend a full cost (assumes canAfford). */
export function spend(p: Player, c: MilliCost): void {
  settle(p, billFor(p, c));
}

/**
 * Pay a fraction of a cost progressively (§7.4, §9.6): `num/den` of the total minus what was already paid. Says what is
 * lacking (and pays nothing) if the player can't afford this increment. What auto-buy buys on the way counts as paid in
 * materials, so a refund brings those back and not the cash.
 */
export function payProgress(p: Player, total: MilliCost, paidCash: number, paidMat: Partial<Record<MaterialId, number>>, num: number, den: number): Bill {
  const now: MilliCost = { cash: Math.max(0, Math.floor((total.cash * num) / den) - paidCash), mats: {} };
  for (const [k, v] of Object.entries(total.mats)) {
    const m = k as MaterialId;
    const want = Math.floor(((v as number) * num) / den) - (paidMat[m] ?? 0);
    if (want > 0) now.mats[m] = want;
  }
  const bill = billFor(p, now);
  if (bill.lack) return { cash: 0, mats: {}, lack: bill.lack };
  settle(p, bill);
  return { ...now, lack: '' };
}

/** Add cash income through the modifyIncome hook. Returns the amount actually added (milli). */
export function addCash(world: World, p: Player, milli: number, source: IncomeSource): number {
  if (milli <= 0) return 0;
  const v = modifyIncome(world, p, milli, source);
  if (source === 'refund' || source === 'transfer') p.cash += v;
  else earn(p, v);
  return v;
}

/** Cash that is counted already: it comes in as it is. */
export function earn(p: Player, milli: number): void {
  p.cash += milli;
  p.stats.cashEarned += milli;
}

/** Add material income (clamped to storage). Returns amount added. */
export function addMaterial(world: World, p: Player, mat: MaterialId, milli: number, source: IncomeSource): number {
  if (milli <= 0) return 0;
  const v = modifyIncome(world, p, milli, source);
  const cap = mat === 'water' ? p.waterCap : p.storageCap;
  const room = Math.max(0, cap - p.materials[mat]);
  const added = Math.min(room, v);
  p.materials[mat] += added;
  if (source !== 'refund' && source !== 'craft' && source !== 'transfer') p.stats.materialsEarned += added;
  return added;
}

/** Refund cash + materials (no income multiplier). */
export function refund(world: World, p: Player, cash: number, mats: Partial<Record<MaterialId, number>>): void {
  p.cash += Math.max(0, cash);
  for (const [k, v] of Object.entries(mats)) addMaterial(world, p, k as MaterialId, v as number, 'refund');
}

export function totalMaterialsMilli(p: Player): number {
  let t = 0;
  for (const m of MATERIALS) t += p.materials[m];
  return t;
}
