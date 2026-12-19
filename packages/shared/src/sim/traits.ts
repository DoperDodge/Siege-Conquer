// Trait hook points (§23). Code registers a handler per hook; faction modules (M4/M5) add handlers.
// Hooks are pure functions of (world, player, ...) → value so they stay deterministic.

import type { FactionId, MaterialId, StructureDef, UnitDef } from '../data/types';
import type { Player, World } from './types';

export type IncomeSource =
  | 'stipend'
  | 'gold'
  | 'bounty'
  | 'salvage'
  | 'derrick'
  | 'cache'
  | 'vault'
  | 'exchange'
  | 'theft'
  | 'surplus'
  | 'intel'
  | 'elimination'
  | 'sell'
  | 'extractor'
  | 'loot'
  | 'transfer'
  | 'refund'
  | 'craft';

type IncomeHook = (world: World, p: Player, amount: number, source: IncomeSource) => number;
type CostHook = (world: World, p: Player, kind: 'unit' | 'structure', def: UnitDef | StructureDef, cash: number, mats: Partial<Record<MaterialId, number>>) => { cash: number; mats: Partial<Record<MaterialId, number>> };
type StatHook = (world: World, p: Player, kind: 'unit' | 'structure', def: UnitDef | StructureDef, stat: string, value: number) => number;

const incomeHooks: Partial<Record<FactionId, IncomeHook[]>> = {};
const costHooks: Partial<Record<FactionId, CostHook[]>> = {};
const statHooks: Partial<Record<FactionId, StatHook[]>> = {};

export function onModifyIncome(f: FactionId, h: IncomeHook): void {
  (incomeHooks[f] ??= []).push(h);
}
export function onModifyCost(f: FactionId, h: CostHook): void {
  (costHooks[f] ??= []).push(h);
}
export function onModifyStats(f: FactionId, h: StatHook): void {
  (statHooks[f] ??= []).push(h);
}

/** modifyIncome: applied to every income source except refunds and crafting conversions. */
export function modifyIncome(world: World, p: Player, amount: number, source: IncomeSource): number {
  if (source === 'refund' || source === 'craft' || source === 'transfer') return amount;
  let v = amount;
  for (const h of incomeHooks[p.faction] ?? []) v = h(world, p, v, source);
  return Math.floor(v);
}

export function modifyCost(world: World, p: Player, kind: 'unit' | 'structure', def: UnitDef | StructureDef, cash: number, mats: Partial<Record<MaterialId, number>>) {
  let out = { cash, mats: { ...mats } };
  for (const h of costHooks[p.faction] ?? []) out = h(world, p, kind, def, out.cash, out.mats);
  return out;
}

export function modifyStat(world: World, p: Player | undefined, kind: 'unit' | 'structure', def: UnitDef | StructureDef, stat: string, value: number): number {
  if (!p) return value;
  let v = value;
  for (const h of statHooks[p.faction] ?? []) v = h(world, p, kind, def, stat, v);
  return v;
}

// ------------------------------------------------------------------------------------------ Built-in simple hooks
// (Complex faction mechanics live in sim/factions/*.ts and register more hooks.)

// Plunder: Golden Hoard ×1.75 from every income source (§15.1).
onModifyIncome('plunder', (_w, _p, amount) => (amount * 7) / 4);
// Brood: Feeding Frenzy bounties ×1.5 (§15.4).
onModifyIncome('brood', (_w, _p, amount, source) => (source === 'bounty' ? (amount * 3) / 2 : amount));
