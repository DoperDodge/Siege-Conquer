// Faction traits (§15, §23): "code registers a handler per trait id; data turns them on with params".
//
// A faction is a list of traits and drawbacks (data/factions/*.ts). What is only a number ("walls +50% HP") stands in
// the data as `mods`. What is a rule of its own has code, registered here under the trait's id (sim/factions/*.ts) and
// run with the trait's `params`. The systems ask through the functions at the bottom and never name a faction.
// Every hook is a pure function of the world and its arguments, so the simulation stays deterministic.

import { inClass } from '../data/classes';
import { FACTIONS } from '../data/factions';
import type { FactionId, MaterialId, StatusId, StructureDef, TraitDef, TraitMod, UnitDef } from '../data/types';
import type { Entity, Player, World } from './types';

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

export type TraitParams = TraitDef['params'];
type Def = UnitDef | StructureDef;
type Kind = 'unit' | 'structure';
export type StatHook = (world: World, p: Player, q: TraitParams, kind: Kind, def: Def, value: number) => number;

/** The code of a trait. `p` is the player who has it, `q` the numbers from the data. */
export interface TraitRules {
  /** Income of any source except refunds, transfers and crafting (milli-$ or milli-items). */
  income?: (world: World, p: Player, q: TraitParams, amount: number, source: IncomeSource) => number;
  /** Stats of the player's units and buildings, by the name modifyStat is asked for. */
  stats?: Record<string, StatHook>;
  /** What an enemy gets for killing something of p's (milli-$, before Most Wanted). */
  bounty?: (world: World, p: Player, q: TraitParams, milli: number) => number;
  /** How long a status effect lasts on something of p's (ticks). */
  status?: (world: World, p: Player, q: TraitParams, e: Entity, id: StatusId, ticks: number) => number;
  /** What a hit of p's does to something that isn't on p's side (HP, armor already counted). */
  damage?: (world: World, p: Player, q: TraitParams, target: Entity, amount: number) => number;
  /** A hit of p's took `dealt` HP from something that isn't on p's side. */
  dealt?: (world: World, p: Player, q: TraitParams, target: Entity, dealt: number) => void;
  /** Once a tick, when everything has moved and nothing has fired yet. */
  tick?: (world: World, p: Player, q: TraitParams) => void;
  /** Once a tick: the power nobody on p's Main Grid has any use for, its batteries full (milli-PU/s, above 0). */
  surplus?: (world: World, p: Player, q: TraitParams, left: number) => void;
}

const rules = new Map<string, TraitRules>();
let version = 0;

export function defineTrait(id: string, r: TraitRules): void {
  rules.set(id, r);
  version++;
}

// ------------------------------------------------------------------------------------------ one faction's traits, ready to use
type Hook<K extends keyof TraitRules> = [TraitParams, NonNullable<TraitRules[K]>];

interface Compiled {
  traits: TraitDef[];
  drawbacks: TraitDef[];
  version: number;
  income: Hook<'income'>[];
  bounty: Hook<'bounty'>[];
  status: Hook<'status'>[];
  damage: Hook<'damage'>[];
  dealt: Hook<'dealt'>[];
  tick: Hook<'tick'>[];
  surplus: Hook<'surplus'>[];
  stats: Map<string, [TraitParams, StatHook][]>;
  mods: TraitMod[];
  /** Percentages by stat and def, looked up once. */
  pct: Map<string, Map<Def, number[]>>;
}

const cache = new Map<FactionId, Compiled>();

/** Traits stay what they are during a match; they're looked at again when the data or the code behind them changes. */
function traitsOf(f: FactionId): Compiled {
  const d = FACTIONS[f];
  const old = cache.get(f);
  if (old && old.traits === d.traits && old.drawbacks === d.drawbacks && old.version === version) return old;
  const c: Compiled = { traits: d.traits, drawbacks: d.drawbacks, version, income: [], bounty: [], status: [], damage: [], dealt: [], tick: [], surplus: [], stats: new Map(), mods: [], pct: new Map() };
  for (const t of [...d.traits, ...d.drawbacks]) {
    c.mods.push(...(t.mods ?? []));
    const r = rules.get(t.id);
    if (!r) continue;
    if (r.income) c.income.push([t.params, r.income]);
    if (r.bounty) c.bounty.push([t.params, r.bounty]);
    if (r.status) c.status.push([t.params, r.status]);
    if (r.damage) c.damage.push([t.params, r.damage]);
    if (r.dealt) c.dealt.push([t.params, r.dealt]);
    if (r.tick) c.tick.push([t.params, r.tick]);
    if (r.surplus) c.surplus.push([t.params, r.surplus]);
    for (const [stat, h] of Object.entries(r.stats ?? {})) c.stats.set(stat, [...(c.stats.get(stat) ?? []), [t.params, h]]);
  }
  cache.set(f, c);
  return c;
}

const NONE: number[] = [];

/** The percentages the faction's data puts on this stat of this def, usually none. */
function percents(c: Compiled, kind: Kind, def: Def, stat: string): number[] {
  if (!c.mods.length) return NONE;
  let byDef = c.pct.get(stat);
  if (!byDef) c.pct.set(stat, (byDef = new Map()));
  let list = byDef.get(def);
  if (!list) {
    list = c.mods.filter((m) => m.pct[stat] !== undefined && m.of.some((cls) => inClass(kind, def, cls))).map((m) => m.pct[stat]);
    byDef.set(def, list);
  }
  return list;
}

function scaled(value: number, pcts: number[]): number {
  let v = value;
  for (const p of pcts) v = (v * p) / 100;
  return v;
}

// ------------------------------------------------------------------------------------------ what the systems ask
/** Applied to every income source except refunds, transfers and crafting conversions. */
export function modifyIncome(world: World, p: Player, amount: number, source: IncomeSource): number {
  if (source === 'refund' || source === 'craft' || source === 'transfer') return amount;
  let v = amount;
  for (const [q, h] of traitsOf(p.faction).income) v = h(world, p, q, v, source);
  return Math.floor(v);
}

export function modifyCost(_world: World, p: Player, kind: Kind, def: Def, cash: number, mats: Partial<Record<MaterialId, number>>) {
  const c = traitsOf(p.faction);
  const out = { cash: scaled(cash, percents(c, kind, def, 'cash')), mats: { ...mats } };
  const pcts = percents(c, kind, def, 'materials');
  if (pcts.length) for (const k in out.mats) out.mats[k as MaterialId] = scaled(out.mats[k as MaterialId]!, pcts);
  return out;
}

export function modifyStat(world: World, p: Player | undefined, kind: Kind, def: Def, stat: string, value: number): number {
  if (!p) return value;
  const c = traitsOf(p.faction);
  let v = scaled(value, percents(c, kind, def, stat));
  const hooks = c.stats.get(stat);
  if (hooks) for (const [q, h] of hooks) v = h(world, p, q, kind, def, v);
  return v;
}

/** The numbers of one of the faction's traits or drawbacks; undefined when it has no such trait. */
export function traitParams(faction: FactionId, id: string): TraitParams | undefined {
  const c = traitsOf(faction);
  return (c.traits.find((t) => t.id === id) ?? c.drawbacks.find((t) => t.id === id))?.params;
}

/** What the faction's data alone makes of a stat, without the code of its traits: for the client, which has no World. */
export function dataStat(faction: FactionId, kind: Kind, def: Def, stat: string, value: number): number {
  return scaled(value, percents(traitsOf(faction), kind, def, stat));
}

/** What killing something of `victim`'s is worth to an enemy (milli-$; undefined = nobody's). */
export function modifyBounty(world: World, victim: Player | undefined, milli: number): number {
  let v = milli;
  if (victim) for (const [q, h] of traitsOf(victim.faction).bounty) v = h(world, victim, q, v);
  return v;
}

/** What a hit by something of `by`'s does to an enemy's or nobody's `target` (HP). */
export function modifyDamage(world: World, by: Player, target: Entity, amount: number): number {
  let v = amount;
  for (const [q, h] of traitsOf(by.faction).damage) v = h(world, by, q, target, v);
  return Math.floor(v);
}

/** Something of `by`'s has taken `dealt` HP from an enemy's or nobody's `target`. */
export function damageDealt(world: World, by: Player, target: Entity, dealt: number): void {
  for (const [q, h] of traitsOf(by.faction).dealt) h(world, by, q, target, dealt);
}

/** What the traits do by themselves, for everybody still in the match. */
export function traitsTick(world: World): void {
  for (const p of world.players) if (p.alive) for (const [q, h] of traitsOf(p.faction).tick) h(world, p, q);
}

/** Power nobody on this player's Main Grid has any use for, its batteries full (milli-PU/s, above 0). */
export function onSurplus(world: World, p: Player, left: number): void {
  for (const [q, h] of traitsOf(p.faction).surplus) h(world, p, q, left);
}

/** How long a status lasts on this unit or building (ticks). */
export function modifyStatusTicks(world: World, e: Entity, id: StatusId, ticks: number): number {
  let v = ticks;
  const p = world.players[e.owner];
  if (p) for (const [q, h] of traitsOf(p.faction).status) v = h(world, p, q, e, id, v);
  return Math.round(v);
}
