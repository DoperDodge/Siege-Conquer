// Selection actions besides orders (D-CLIENT-30): what the command card offers for the current selection.
//  - Unload (§11.9): own transports with passengers (the Skylifter) and buildings your infantry garrison;
//  - the Core tier upgrade (§9.3): cost, "Requires Tech Lab", progress while it builds, cancel (refunds what was paid);
//  - Comms / Locator Array research (Sweep, Detection Suite, Phased Array, Deep Scan);
//  - the water toggles: Water Boost on drills (§8.3) and Coolant on turrets (§8.9), so water has a use before the
//    Steam Turbine.
// Pure rules over the client view, shared by the desktop / tablet selection panel and the phone's structure card.
// The sim re-checks everything (construction.ts upgradeBlocked / coreUpgradeBlocked / config, behavior.ts unload).
import {
  CORE_TIERS,
  DEFENSES,
  ECON,
  MILLI,
  TICK_RATE,
  UPGRADES,
  hasStructureDef,
  hasUnitDef,
  structureDef,
  structureRole,
  unitDef,
  type Cost,
  type MaterialId,
  type UpgradeId,
} from '@fallpoint/shared';
import { SF, UF, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import type { Intent } from './intents';

export interface ActionWorld {
  readonly view: ViewSnapshot | null;
  readonly me: number;
  readonly units: ReadonlyMap<number, UnitView>;
  readonly structures: ReadonlyMap<number, StructureView>;
}

export type ActionKind = 'unload' | 'core' | 'core_cancel' | 'research' | 'coolant' | 'water';

export interface SelAction {
  kind: ActionKind;
  /** Stable per button: 'unload', 'core', 'coolant', 'water', 'research:<id>'. */
  key: string;
  /** Button label (fits a ~56 px slot). */
  label: string;
  /** Full name (tooltips, the phone card). */
  title: string;
  /** What it does. */
  desc: string;
  cost: Cost | null;
  /** Toggles: on now (for a group: on for every eligible structure). */
  on: boolean;
  /** Why it can't be used now ('' = usable). */
  reason: string;
  /** A hint that doesn't block it (e.g. no water stored yet). */
  note: string;
  /** One short line (about 32 characters) for small screens: the phone card's second line. */
  brief: string;
  /** Core upgrade underway: 0..1, else −1. */
  progress: number;
  /** Unload: units inside (and the capacity, 0 = unknown); `transport` = aboard transports, not in a building. */
  count: number;
  capacity: number;
  transport: boolean;
  /** Core upgrade: the tier it goes to (0 = n/a). */
  tier: number;
  /** Toggles: the effect while on, e.g. '+30% FIRE RATE'. */
  effect: string;
  intent: Intent;
}

/** Turrets can run Coolant (§8.9; config 'coolant'). */
export function canCoolant(def: string): boolean {
  return hasStructureDef(def) && !!structureDef(def).turret;
}

/** Drills can run Water Boost (§8.3; config 'waterBoost'): extractors that don't need a special tile or make water. */
export function canWaterBoost(def: string): boolean {
  if (!hasStructureDef(def)) return false;
  const d = structureDef(def);
  return !!d.extractor && !d.placeOn && !d.extractor.outputs.includes('water');
}

/** Own units inside each of `hosts` (transports or buildings), from the `inside` field of own units. */
export function insideCounts(w: ActionWorld, hosts: Iterable<number>, out = new Map<number, number>()): Map<number, number> {
  out.clear();
  for (const id of hosts) out.set(id, 0);
  if (!out.size) return out;
  for (const u of w.units.values()) {
    if (!u.inside || u.owner !== w.me) continue;
    const n = out.get(u.inside);
    if (n !== undefined) out.set(u.inside, n + 1);
  }
  return out;
}

/** Does the selection hold something to unload (own transport or garrisoned building with your units inside)? */
export function selectionHasCargo(w: ActionWorld, sel: Iterable<number>): boolean {
  const hosts: number[] = [];
  for (const id of sel) {
    const u = w.units.get(id);
    if (u ? u.owner === w.me && !!(u.flags & UF.SELECTABLE) && hasUnitDef(u.def) && !!unitDef(u.def).transport : w.structures.has(id)) hosts.push(id);
  }
  for (const n of insideCounts(w, hosts).values()) if (n > 0) return true;
  return false;
}

/** Garrison capacity of a building (0 = not garrisonable). */
export function garrisonCap(def: string): number {
  return hasStructureDef(def) ? (structureDef(def).garrison ?? 0) : 0;
}

/** Own active structure with this role (tech requirements, §9.2: the sim derives tech from active structures). */
export function hasTech(w: ActionWorld, role: string): boolean {
  for (const s of w.structures.values()) if (s.owner === w.me && s.state === 'active' && hasStructureDef(s.def) && structureRole(s.def) === role) return true;
  return false;
}

function techReason(w: ActionWorld, tier: number): string {
  if (tier >= 2 && !hasTech(w, 'tech_lab')) return 'REQUIRES TECH LAB';
  if (tier >= 3 && !hasTech(w, 'advanced_lab')) return 'REQUIRES ADVANCED LAB';
  return '';
}

/** "NEEDS $1,000" / "NEEDS 30 SILICON" when the cost can't be paid now, else ''. */
export function shortfall(view: ViewSnapshot, cost: Cost): string {
  // Costs are whole units; your cash and stores are milli-units (the server's canAfford scales the same way).
  const you = view.you;
  if (cost.cash && you.cash < cost.cash * MILLI) return `NEEDS $${cost.cash.toLocaleString('en-US')}`;
  if (cost.materials) {
    for (const [k, v] of Object.entries(cost.materials) as [MaterialId, number][]) {
      if (v && (you.materials[k] ?? 0) < v * MILLI) return `NEEDS ${v} ${k.toUpperCase()}`;
    }
  }
  return '';
}

function action(kind: ActionKind, key: string, label: string, title: string, intent: Intent): SelAction {
  return { kind, key, label, title, desc: '', cost: null, on: false, reason: '', note: '', brief: '', progress: -1, count: 0, capacity: 0, transport: false, tier: 0, effect: '', intent };
}

/**
 * The actions for a selection: Unload for own units (when transports are selected), else the actions of one structure,
 * else the water toggles over a group of structures.
 */
export function selectionActions(w: ActionWorld, sel: Iterable<number>, out: SelAction[] = []): SelAction[] {
  out.length = 0;
  if (!w.view) return out;
  const transports: number[] = [];
  const structs: StructureView[] = [];
  let ownUnits = 0;
  for (const id of sel) {
    const u = w.units.get(id);
    if (u) {
      if (u.owner === w.me && u.flags & UF.SELECTABLE) {
        ownUnits++;
        if (hasUnitDef(u.def) && unitDef(u.def).transport) transports.push(id);
      }
      continue;
    }
    const s = w.structures.get(id);
    if (s) structs.push(s);
  }
  if (ownUnits > 0) {
    if (transports.length) out.push(unloadTransports(w, transports));
    return out;
  }
  if (structs.length === 1) structureActions(w, structs[0], out);
  else if (structs.length > 1) groupToggles(w, structs, out);
  return out;
}

function unloadTransports(w: ActionWorld, ids: number[]): SelAction {
  const counts = insideCounts(w, ids);
  const loaded: number[] = [];
  let n = 0;
  let cap = 0;
  for (const id of ids) {
    const k = counts.get(id) ?? 0;
    const u = w.units.get(id)!;
    cap += unitDef(u.def).transport?.slots ?? 0;
    if (k > 0) {
      loaded.push(id);
      n += k;
    }
  }
  const a = action('unload', 'unload', 'UNLOAD', 'UNLOAD', { t: 'Unload', ids: loaded });
  a.desc = 'Passengers get out where the transport is now.';
  a.brief = 'PASSENGERS GET OUT HERE';
  a.count = n;
  a.capacity = cap;
  a.transport = true;
  if (!n) a.reason = 'NOBODY ABOARD';
  return a;
}

/** The actions for one structure (own, or a building your infantry garrison). */
export function structureActions(w: ActionWorld, s: StructureView, out: SelAction[] = []): SelAction[] {
  const v = w.view;
  if (!v) return out;
  const own = s.owner === w.me;
  // Garrison: your infantry inside get out (any building they're in, §11.9).
  const cap = garrisonCap(s.def);
  const inside = insideCounts(w, [s.id]).get(s.id) ?? 0;
  if (inside > 0 || (own && cap > 0)) {
    const a = action('unload', 'unload', 'UNLOAD', 'UNLOAD', { t: 'Unload', ids: [s.id] });
    a.desc = 'Your infantry inside get out.';
    a.brief = 'YOUR INFANTRY STEP OUT';
    a.count = inside;
    a.capacity = cap;
    if (!inside) a.reason = 'NOBODY INSIDE';
    out.push(a);
  }
  if (!own || s.state === 'plan') return out;
  const you = v.you;
  // Core tier upgrade (§9.3).
  if (s.id === you.coreId && s.def === 'core') {
    const up = you.coreUpgrade;
    if (up) {
      const a = action('core_cancel', 'core', 'CANCEL', `UPGRADING TO T${up.toTier}`, { t: 'Upgrade', upgrade: 'core_cancel' });
      a.desc = 'Cancel refunds what has been paid so far.';
      a.brief = 'CANCEL REFUNDS WHAT WAS PAID';
      a.progress = Math.max(0, Math.min(1, up.progress / 1000));
      a.tier = up.toTier;
      out.push(a);
    } else if (you.coreTier < 3) {
      const next = (you.coreTier + 1) as 2 | 3;
      const t = CORE_TIERS[next];
      const a = action('core', 'core', 'UPGRADE', `UPGRADE CORE TO T${next}`, { t: 'Upgrade', upgrade: 'core' });
      a.cost = t.upgradeCost;
      a.tier = next;
      a.desc = `Takes ${t.upgradeSec} s and pays as it builds. T${next}: ${t.hp.toLocaleString('en-US')} HP, supply ${t.supply}, ${t.droneCap} drones.`;
      a.reason = s.state !== 'active' ? 'CORE NOT READY' : techReason(w, next);
      if (!a.reason) a.note = shortfall(v, t.upgradeCost) ? 'SHORT ON FUNDS: PAYS AS IT BUILDS' : '';
      a.brief = a.note || `T${next}: ${t.hp.toLocaleString('en-US')} HP, SUPPLY ${t.supply}, ${t.droneCap} DRONES`;
      out.push(a);
    }
  }
  // Research on its host (Comms Array, Locator Array).
  const role = hasStructureDef(s.def) ? structureRole(s.def) : '';
  for (const id of Object.keys(UPGRADES) as UpgradeId[]) {
    const u = UPGRADES[id];
    if (u.on !== role || you.upgrades.includes(id)) continue;
    const a = action('research', `research:${id}`, u.short, u.name.toUpperCase(), { t: 'Upgrade', upgrade: id, id: s.id });
    a.cost = u.cost;
    a.desc = u.desc;
    a.brief = u.brief.toUpperCase();
    a.reason = s.state !== 'active' ? 'NOT BUILT YET' : techReason(w, u.tier) || shortfall(v, u.cost);
    out.push(a);
  }
  // Water toggles.
  if (canCoolant(s.def)) out.push(coolant(v, [s], !!(s.flags & SF.COOLANT)));
  if (canWaterBoost(s.def)) out.push(waterBoost(v, [s], !!(s.flags & SF.WATER_BOOST)));
  return out;
}

const NO_WATER = 'NO WATER';
const GET_WATER = 'BUILD A PUMP OR WATER EXTRACTOR';

function coolant(v: ViewSnapshot, ss: StructureView[], on: boolean): SelAction {
  const a = action('coolant', 'coolant', 'COOLANT', 'COOLANT', { t: 'Config', key: 'coolant', ids: ss.map((s) => s.id), on: !on });
  const perSec = (DEFENSES.coolantWaterPerTick * TICK_RATE) / 1000;
  a.desc = `+${DEFENSES.coolantFireRatePct - 100}% fire rate for ${perSec} water/s from the Grid.`;
  a.effect = `+${DEFENSES.coolantFireRatePct - 100}% FIRE RATE`;
  a.on = on;
  if (!(v.you.materials.water > 0)) a.note = NO_WATER;
  a.brief = a.note ? GET_WATER : `${a.effect}, ${perSec} WATER/S`;
  return a;
}

function waterBoost(v: ViewSnapshot, ss: StructureView[], on: boolean): SelAction {
  const a = action('water', 'water', 'WATER', 'WATER BOOST', { t: 'Config', key: 'waterBoost', ids: ss.map((s) => s.id), on: !on });
  a.desc = `+${Math.round((ECON.waterBoostMult - 1) * 100)}% output for ${ECON.waterBoostUse} water/s from the Grid.`;
  a.effect = `+${Math.round((ECON.waterBoostMult - 1) * 100)}% OUTPUT`;
  a.on = on;
  if (!(v.you.materials.water > 0)) a.note = NO_WATER;
  a.brief = a.note ? GET_WATER : `${a.effect}, ${ECON.waterBoostUse} WATER/S`;
  return a;
}

/** Several structures: Coolant / Water Boost for every eligible one (on = all of them on). */
function groupToggles(w: ActionWorld, structs: StructureView[], out: SelAction[]): void {
  const v = w.view!;
  const turrets = structs.filter((s) => s.owner === w.me && s.state !== 'plan' && canCoolant(s.def));
  const drills = structs.filter((s) => s.owner === w.me && s.state !== 'plan' && canWaterBoost(s.def));
  if (turrets.length) out.push(coolant(v, turrets, turrets.every((s) => s.flags & SF.COOLANT)));
  if (drills.length) out.push(waterBoost(v, drills, drills.every((s) => s.flags & SF.WATER_BOOST)));
}
