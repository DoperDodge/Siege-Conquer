// Cash & material helpers. All amounts in milli-units.
import { MATERIALS } from '../data/constants';
import type { Cost, MaterialId, StructureDef, UnitDef } from '../data/types';
import { MILLI } from '../math/fixed';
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

export function canAfford(p: Player, c: MilliCost): boolean {
  if (p.cash < c.cash) return false;
  for (const [k, v] of Object.entries(c.mats)) if (p.materials[k as MaterialId] < (v as number)) return false;
  return true;
}

/** Spend a full cost (assumes canAfford). */
export function spend(p: Player, c: MilliCost): void {
  p.cash -= c.cash;
  for (const [k, v] of Object.entries(c.mats)) p.materials[k as MaterialId] -= v as number;
}

/**
 * Pay a fraction of a cost progressively (§7.4, §9.6). Pays `num/den` of the total minus what was already
 * paid. Returns false (and pays nothing) if the player cannot afford this increment.
 */
export function payProgress(p: Player, total: MilliCost, paidCash: number, paidMat: Partial<Record<MaterialId, number>>, num: number, den: number): { ok: boolean; cash: number; mats: Partial<Record<MaterialId, number>> } {
  const wantCash = Math.floor((total.cash * num) / den) - paidCash;
  const wantMats: Partial<Record<MaterialId, number>> = {};
  if (wantCash > 0 && p.cash < wantCash) return { ok: false, cash: 0, mats: {} };
  for (const [k, v] of Object.entries(total.mats)) {
    const m = k as MaterialId;
    const want = Math.floor(((v as number) * num) / den) - (paidMat[m] ?? 0);
    if (want > 0) {
      if (p.materials[m] < want) return { ok: false, cash: 0, mats: {} };
      wantMats[m] = want;
    }
  }
  if (wantCash > 0) p.cash -= wantCash;
  for (const [k, v] of Object.entries(wantMats)) p.materials[k as MaterialId] -= v as number;
  return { ok: true, cash: Math.max(0, wantCash), mats: wantMats };
}

/** Add cash income through the modifyIncome hook. Returns the amount actually added (milli). */
export function addCash(world: World, p: Player, milli: number, source: IncomeSource): number {
  if (milli <= 0) return 0;
  const v = modifyIncome(world, p, milli, source);
  p.cash += v;
  if (source !== 'refund' && source !== 'transfer') p.stats.cashEarned += v;
  return v;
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
