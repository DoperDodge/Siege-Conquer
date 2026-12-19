// System 3 (§21.3): economy. Grids (grid.ts), power balance → satisfaction (§8.7), batteries, extraction
// (drills, pumps, tappers, extractors → Bank on the Main Grid, Depots / internal buffers when isolated, flush
// 50/s on reconnect, §8.5), crafting (§8.6), Core stipend (§8.2), Derricks, storage caps, gold vein regrowth
// (§8.3), Harvesters (harvest.ts), Exchange trades (§8.8).
// Command handlers: exchange (and harvest, in harvest.ts).

import { CORE_TIERS, CORE_WATER_STORAGE, DAY_NIGHT, DEFENSES, ECON, MATERIAL_VALUE } from '../../data/constants';
import { structureDef, structureRole, unitDef } from '../../data/registry';
import { Ore, ORE_MATERIAL, TERRAIN } from '../../data/terrain';
import type { MaterialId, StructureDef } from '../../data/types';
import { MILLI } from '../../math/fixed';
import { allGrids, ensureGrids, mainGrid, type GridInfo } from '../grid';
import { adjacentRubberTrees } from '../placerules';
import { addCash, addMaterial } from '../resources';
import { modifyIncome, modifyStat } from '../traits';
import type { Player, Structure, World } from '../types';
import { vox } from '../world';
import { defineCommand } from './apply';
import { harvesters } from './harvest';

const PPM = 1_000_000;
/** Internal buffer of an extractor/crafter on an isolated Grid with no Depot (milli, §8.5). */
const BUFFER_MILLI = ECON.isolatedBuffer * MILLI;
/** Reconnected local storage flushes into the Bank at 50 items/s per structure (§8.5). */
const FLUSH_PER_TICK = Math.round((ECON.flushRatePerSec * MILLI) / 20);

// ------------------------------------------------------------------------------------------ storage
/** A Grid's material store: the Bank for the Main Grid; Depots / Water Tanks / buffers for an isolated Grid. */
export interface Store {
  main: boolean;
  /** Milli available. */
  has(mat: MaterialId): number;
  /** Take exactly `milli` (false and nothing taken if short). */
  take(mat: MaterialId, milli: number): boolean;
  /** Room for `mat` (milli), counting `src`'s own buffer when the Grid has no Depot. */
  room(mat: MaterialId, src: Structure): number;
  /** Store up to `milli` produced by `src` (income modifiers apply to 'extractor'); returns milli stored. */
  put(mat: MaterialId, milli: number, src: Structure, source: 'extractor' | 'craft'): number;
}

const capOf = (p: Player, mat: MaterialId) => (mat === 'water' ? p.waterCap : p.storageCap);

function bankStore(world: World, p: Player): Store {
  return {
    main: true,
    has: (m) => p.materials[m],
    take: (m, v) => {
      if (p.materials[m] < v) return false;
      p.materials[m] -= v;
      return true;
    },
    room: (m) => Math.max(0, capOf(p, m) - p.materials[m]),
    put: (m, v, _src, source) => addMaterial(world, p, m, v, source),
  };
}

function holderCap(s: Structure, mat: MaterialId): number {
  const d = structureDef(s.def);
  if (mat === 'water') return d.waterStorage ? d.waterStorage * MILLI : 0;
  return d.storage ? ECON.depotStorage * MILLI : 0;
}

function localStore(world: World, g: GridInfo): Store {
  const p = world.players[g.owner];
  const holders = (mat: MaterialId) => (mat === 'water' ? g.tanks : g.depots);
  const total = (m: MaterialId) => {
    let t = 0;
    for (const s of g.members) t += s.buffer[m] ?? 0;
    return t;
  };
  const room = (m: MaterialId, src: Structure) => {
    const hs = holders(m);
    if (!hs.length) return Math.max(0, BUFFER_MILLI - (src.buffer[m] ?? 0));
    let r = 0;
    for (const s of hs) r += Math.max(0, holderCap(s, m) - (s.buffer[m] ?? 0));
    return r;
  };
  return {
    main: false,
    has: total,
    take: (m, v) => {
      if (total(m) < v) return false;
      // Depots / tanks first, then other members' buffers, in id order.
      let left = v;
      for (const pass of [holders(m), g.members]) {
        for (const s of pass) {
          const have = s.buffer[m] ?? 0;
          if (!have) continue;
          const k = Math.min(have, left);
          if (have - k > 0) s.buffer[m] = have - k;
          else delete s.buffer[m];
          left -= k;
          if (!left) return true;
        }
      }
      return true;
    },
    room,
    put: (m, v, src, source) => {
      // Income modifiers apply when produced, not when flushed (D-ECON-7).
      const amount = source === 'extractor' ? modifyIncome(world, p, v, 'extractor') : v;
      let left = Math.min(amount, room(m, src));
      const stored = left;
      const hs = holders(m);
      if (!hs.length) {
        if (left > 0) src.buffer[m] = (src.buffer[m] ?? 0) + left;
      } else {
        for (const s of hs) {
          const k = Math.min(Math.max(0, holderCap(s, m) - (s.buffer[m] ?? 0)), left);
          if (k > 0) s.buffer[m] = (s.buffer[m] ?? 0) + k;
          left -= k;
          if (!left) break;
        }
      }
      if (source === 'extractor') p.stats.materialsEarned += stored;
      return stored;
    },
  };
}

function storeFor(world: World, g: GridInfo): Store {
  return g.main ? bankStore(world, world.players[g.owner]) : localStore(world, g);
}

/** The store of a structure's Grid (the Bank if it is the Main Grid). */
export function storeOf(world: World, s: Structure): Store | null {
  if (!s.gridId || s.owner < 0) return null;
  const g = ensureGrids(world).grids.get(s.gridId);
  return g ? storeFor(world, g) : null;
}

// ------------------------------------------------------------------------------------------ power (§8.7)
/** Map wind (PU/s per turbine): the midpoint of the map's range (D-ECON-4). */
function windPU(world: World): number {
  const [a, b] = world.mapDef.windPU ?? [3, 9];
  return (a + b) / 2;
}

/** Generator output this tick (milli-PU/s), burning fuel from the Grid store. */
function generate(world: World, s: Structure, d: StructureDef, store: Store): number {
  if (!d.powerGen || !s.on || s.state !== 'active') return 0;
  const role = structureRole(s.def);
  let pu = d.powerGen;
  if (s.def === 'core') pu = CORE_TIERS[world.players[s.owner].coreTier]!.power;
  else if (role === 'wind_turbine') pu = windPU(world);
  if (d.fuel) {
    const { perSec, inputs, alternatives } = d.fuel;
    if (alternatives) {
      // Burns perSec of the first available input (in data order).
      const need = Math.round((perSec * MILLI) / 20);
      let burnt = false;
      for (const m of Object.keys(inputs) as MaterialId[]) {
        if (store.take(m, need)) {
          burnt = true;
          break;
        }
      }
      if (!burnt) return 0;
    } else {
      const needs: [MaterialId, number][] = [];
      for (const [m, v] of Object.entries(inputs)) needs.push([m as MaterialId, Math.round(((v as number) * perSec * MILLI) / 20)]);
      for (const [m, v] of needs) if (store.has(m) < v) return 0;
      for (const [m, v] of needs) store.take(m, v);
    }
  }
  if (world.night && (role === 'solar_panel' || role === 'large_solar')) pu *= DAY_NIGHT.solarNightMult;
  return Math.round(modifyStat(world, world.players[s.owner], 'structure', d, 'powerGen', pu) * MILLI);
}

/** Demand this tick (milli-PU/s). Idle turrets draw 20% of their rating, firing turrets 100% (§8.7). */
function demandOf(world: World, s: Structure, d: StructureDef): number {
  if (!d.powerUse || !s.on || s.state !== 'active') return 0;
  let pu = d.powerUse;
  if ((d.turret || d.flags?.includes('pointDefense')) && !s.targetId) pu *= ECON.idleTurretPowerFrac;
  // Shield Projector: +20 PU/s while absorbing (combat sets fx.absorbUntil).
  if (d.shield && (s.fx.absorbUntil ?? 0) > world.tick) pu += DEFENSES.shieldAbsorbExtraPU;
  return Math.round(pu * MILLI);
}

/** Guardian upkeep (milli-PU/s) per owner, drawn from the Main Grid (§10.3). */
function guardianUpkeep(world: World): Map<number, number> {
  const m = new Map<number, number>();
  for (const u of world.units.values()) {
    if (u.owner < 0) continue;
    const up = unitDef(u.def).upkeepPU;
    if (up) m.set(u.owner, (m.get(u.owner) ?? 0) + Math.round(up * MILLI));
  }
  return m;
}

function power(world: World): void {
  const upkeep = guardianUpkeep(world);
  for (const g of allGrids(world).values()) {
    const store = storeFor(world, g);
    let gen = 0;
    let demand = g.main ? (upkeep.get(g.owner) ?? 0) : 0;
    let cap = 0;
    const batteries: Structure[] = [];
    for (const s of g.members) {
      const d = structureDef(s.def);
      gen += generate(world, s, d, store);
      demand += demandOf(world, s, d);
      if (d.batteryPU) {
        const c = d.batteryPU * MILLI;
        if (s.batteryStored > c) s.batteryStored = c;
        cap += c;
        batteries.push(s);
      }
    }
    let discharge = 0;
    let sat = PPM;
    if (gen >= demand) {
      // Surplus charges batteries in id order (energy per tick = PU/s ÷ 20).
      let surplus = Math.floor((gen - demand) / 20);
      for (const b of batteries) {
        if (surplus <= 0) break;
        const k = Math.min(structureDef(b.def).batteryPU! * MILLI - b.batteryStored, surplus);
        b.batteryStored += k;
        surplus -= k;
      }
    } else if (g.main && (world.players[g.owner].fx.chronoUntil ?? 0) > world.tick) {
      // Chrono Battery (§13.3): the Main Grid holds 100% without draining its batteries.
    } else {
      let deficit = Math.ceil((demand - gen) / 20);
      for (const b of batteries) {
        if (deficit <= 0) break;
        const k = Math.min(b.batteryStored, deficit);
        b.batteryStored -= k;
        deficit -= k;
        discharge += k * 20;
      }
      sat = Math.min(PPM, Math.floor(((gen + discharge) * PPM) / demand));
    }
    let stored = 0;
    for (const b of batteries) stored += b.batteryStored;
    g.gen = gen;
    g.demand = demand;
    g.discharge = discharge;
    g.stored = stored;
    g.cap = cap;
    g.satisfaction = sat;
    for (const s of g.members) s.satisfaction = sat;
  }
  // VOX "Low power." after 3 s under 100% on the Main Grid; "Power restored." when it recovers.
  for (const p of world.players) {
    if (!p.alive) continue;
    const g = mainGrid(world, p.id);
    if (g && g.satisfaction < PPM) {
      p.fx.lowPowerTicks = (p.fx.lowPowerTicks ?? 0) + 1;
      if (p.fx.lowPowerTicks === ECON.lowPowerVoxSec * 20) {
        vox(world, p.id, 'Low power.', 10);
        p.fx.lowPowerAnnounced = 1;
      }
    } else {
      p.fx.lowPowerTicks = 0;
      if (p.fx.lowPowerAnnounced) {
        p.fx.lowPowerAnnounced = 0;
        vox(world, p.id, 'Power restored.', 5);
      }
    }
  }
}

// ------------------------------------------------------------------------------------------ extraction (§9.4)
export interface ExtractPlan {
  /** Material id, or 'gold' (cash), or '' (nothing to extract). */
  mat: string;
  /** Output in milli-items per second at full power, before Water Boost. */
  rate: number;
  /** Gold tiles under the drill (they deplete). */
  goldTiles?: number[];
}

/** What an extractor produces where it stands (re-planned every second: ore can deplete or regrow). */
export function extractPlan(world: World, s: Structure): ExtractPlan {
  const none: ExtractPlan = { mat: '', rate: 0 };
  const d = structureDef(s.def);
  const ex = d.extractor;
  if (!ex) return none;
  const { width: W, height: H } = world.map;
  const p = world.players[s.owner];
  const rateOf = (mat: string, perSec: number) => Math.round(modifyStat(world, p, 'structure', d, `extract:${mat}`, perSec) * MILLI);
  const each = (fn: (i: number) => void) => {
    for (let y = s.ty; y < s.ty + s.h; y++) for (let x = s.tx; x < s.tx + s.w; x++) fn(y * W + x);
  };
  if (ex.outputs.includes('water')) {
    if (d.placeOn !== 'water') return { mat: 'water', rate: rateOf('water', ex.ratePerSec) };
    // Pumps: per water tile covered (Rotary max 16/s = 4 tiles).
    let n = 0;
    each((i) => {
      if (TERRAIN[world.map.terrain[i]]?.water) n++;
    });
    return n ? { mat: 'water', rate: rateOf('water', ex.ratePerSec * Math.min(n, 4)) } : none;
  }
  if (ex.outputs.includes('latex')) {
    const n = Math.min(4, adjacentRubberTrees(world.map.terrain, W, H, s.tx, s.ty, s.w, s.h));
    return n ? { mat: 'latex', rate: rateOf('latex', ex.ratePerSec * n) } : none;
  }
  if (d.placeOn === 'aetherite') {
    let on = false;
    each((i) => {
      if (world.map.ore[i] === Ore.Aetherite) on = true;
    });
    return on ? { mat: 'aetherite', rate: rateOf('aetherite', ex.ratePerSec) } : none;
  }
  // Drills: the most common extractable material under the footprint (ties → data order), rate ×
  // (tiles of it ÷ footprint area).
  const counts = new Map<string, number>();
  const gold: number[] = [];
  each((i) => {
    const ore = world.map.ore[i];
    let mat = '';
    if (ore !== Ore.None && world.map.oreAmount[i] !== 0 && ex.outputs.includes(ORE_MATERIAL[ore])) mat = ORE_MATERIAL[ore];
    else if (ore === Ore.None && ex.outputs.includes('sand') && TERRAIN[world.map.terrain[i]]?.sandy) mat = 'sand';
    if (!mat) return;
    counts.set(mat, (counts.get(mat) ?? 0) + 1);
    if (mat === 'gold') gold.push(i);
  });
  let best = '';
  let bestN = 0;
  for (const m of ex.outputs) {
    const c = counts.get(m) ?? 0;
    if (c > bestN) {
      best = m;
      bestN = c;
    }
  }
  if (!best) return none;
  return { mat: best, rate: rateOf(best, (ex.ratePerSec * bestN) / (s.w * s.h)), goldTiles: best === 'gold' ? gold : undefined };
}

function extract(world: World, s: Structure, d: StructureDef, store: Store): void {
  if (!s.fx.ex || (world.tick + s.id) % 20 === 0) s.fx.ex = extractPlan(world, s);
  const plan = s.fx.ex as ExtractPlan;
  if (!plan.mat || plan.rate <= 0) return;
  const sat = d.powerUse ? s.satisfaction : PPM;
  if (sat <= 0) return;
  let rate = plan.rate;
  // Water Boost (§9.4): +50% output for 1 water/s.
  if (s.waterBoost && plan.mat !== 'water' && store.take('water', Math.round((ECON.waterBoostUse * MILLI) / 20))) rate = Math.floor(rate * ECON.waterBoostMult);
  s.acc += Math.floor((rate * sat) / PPM);
  const out = Math.floor(s.acc / 20);
  if (out <= 0) return;
  s.acc -= out * 20;
  const p = world.players[s.owner];
  if (plan.mat === 'gold') {
    // Gold drills deplete the vein; on the Main Grid gold converts to cash at $1.00 (§8.3).
    let left = out;
    for (const i of plan.goldTiles ?? []) {
      const have = world.map.oreAmount[i];
      if (have <= 0) continue;
      const k = Math.min(have, left);
      world.map.oreAmount[i] = have - k;
      left -= k;
      if (!left) break;
    }
    if (left > 0) s.fx.ex = null; // a tile ran dry: re-plan next tick
    const mined = out - left;
    if (mined <= 0) return;
    if (store.main) addCash(world, p, Math.floor(mined * ECON.coreGoldValue), 'gold');
    else s.fx.goldBuf = Math.min(BUFFER_MILLI, (s.fx.goldBuf ?? 0) + modifyIncome(world, p, mined, 'gold'));
    return;
  }
  const mat = plan.mat as MaterialId;
  store.put(mat, out, s, 'extractor');
  if (store.main && mat !== 'water' && p.materials[mat] >= p.storageCap) vox(world, p.id, 'Storage full.', 30);
}

// ------------------------------------------------------------------------------------------ crafting (§8.6)
const RECYCLE: [MaterialId, number][] = [
  ['copper', 40],
  ['iron', 30],
  ['sand', 20],
  ['titanium', 10],
];

function craft(world: World, s: Structure, d: StructureDef, store: Store): void {
  const cr = d.crafter!;
  if (!s.on) return;
  const total = Math.round(cr.cycleSec * 20) * 1000;
  if (!s.fx.loaded) {
    // Inputs are taken at the start of a cycle.
    const needs: [MaterialId, number][] = [];
    for (const [m, v] of Object.entries(cr.inputs)) needs.push([m as MaterialId, Math.round((v as number) * MILLI)]);
    for (const [m, v] of needs) if (store.has(m) < v) return;
    for (const [m, v] of needs) store.take(m, v);
    s.fx.loaded = 1;
    s.craftTicks = 0;
  }
  const sat = d.powerUse ? s.satisfaction : PPM;
  if (s.craftTicks < total) s.craftTicks = Math.min(total, s.craftTicks + Math.floor((1000 * sat) / PPM));
  if (s.craftTicks < total) return;
  // Output; held at 100% while there's no room.
  let outs: [MaterialId, number][];
  if (Object.keys(cr.outputs).length === 0) {
    // Recycler: 1 random raw (Cu 40%, Fe 30%, sand 20%, Ti 10%), rolled once per cycle.
    if (!s.fx.recycleOut) {
      let roll = world.rng.misc.int(100);
      let pick: MaterialId = 'copper';
      for (const [m, w] of RECYCLE) {
        if (roll < w) {
          pick = m;
          break;
        }
        roll -= w;
      }
      s.fx.recycleOut = pick;
    }
    outs = [[s.fx.recycleOut as MaterialId, MILLI]];
  } else {
    outs = [];
    for (const [m, v] of Object.entries(cr.outputs)) outs.push([m as MaterialId, Math.round((v as number) * MILLI)]);
  }
  for (const [m, v] of outs) {
    if (store.room(m, s) < v) {
      if (store.main) vox(world, s.owner, 'Storage full.', 30);
      return;
    }
  }
  for (const [m, v] of outs) store.put(m, v, s, 'craft');
  s.fx.loaded = 0;
  s.fx.recycleOut = undefined;
  s.craftTicks = 0;
}

// ------------------------------------------------------------------------------------------ misc income
function stipendAndDerricks(world: World): void {
  for (const p of world.players) {
    if (!p.alive || !p.coreId || !world.structures.has(p.coreId)) continue;
    addCash(world, p, Math.round((CORE_TIERS[p.coreTier]!.stipend * MILLI) / 20), 'stipend');
  }
  const derrick = Math.round((ECON.derrickPerSec * MILLI) / 20);
  for (const s of world.structures.values()) {
    if (s.owner < 0 || s.state !== 'active' || structureRole(s.def) !== 'derrick') continue;
    const p = world.players[s.owner];
    if (p.alive) addCash(world, p, derrick, 'derrick');
  }
}

/** Storage caps: Core tier storage + Main-Grid Depots (+300 each) and Water Tanks (+1,000) (§8.5, §9.4). */
function storageCaps(world: World): void {
  for (const p of world.players) {
    const g = mainGrid(world, p.id);
    p.storageCap = (CORE_TIERS[p.coreTier]!.storage + (g?.depots.length ?? 0) * ECON.depotStorage) * MILLI;
    p.waterCap = (CORE_WATER_STORAGE + (g?.tanks.length ?? 0) * ECON.waterTankStorage) * MILLI;
  }
}

/** Local storage on structures now on the Main Grid flushes into the Bank at 50 items/s each (§8.5). */
function flush(world: World): void {
  for (const g of allGrids(world).values()) {
    if (!g.main) continue;
    const p = world.players[g.owner];
    for (const s of g.members) {
      let budget = FLUSH_PER_TICK;
      for (const k of Object.keys(s.buffer) as MaterialId[]) {
        const have = s.buffer[k] ?? 0;
        if (have <= 0 || budget <= 0) continue;
        const moved = addMaterial(world, p, k, Math.min(have, budget), 'transfer');
        budget -= moved;
        if (have - moved > 0) s.buffer[k] = have - moved;
        else delete s.buffer[k];
      }
      if (s.fx.goldBuf > 0 && budget > 0) {
        const k = Math.min(s.fx.goldBuf, budget);
        s.fx.goldBuf -= k;
        addCash(world, p, Math.floor(k * ECON.coreGoldValue), 'transfer');
      }
    }
  }
}

/** Vein Hearts regrow gold tiles within 3 tiles by +20 gold per 10 s each, up to the cap (§8.3, D-ECON-5). */
function regrow(world: World): void {
  const { width: W, height: H } = world.map;
  const c = world.cache;
  if (!c.regrowTiles || c.regrowVersion !== world.map.version) {
    const set = new Set<number>();
    for (let i = 0; i < W * H; i++) {
      if (!world.map.veinHeart[i]) continue;
      const hx = i % W;
      const hy = (i / W) | 0;
      for (let y = Math.max(0, hy - 3); y <= Math.min(H - 1, hy + 3); y++) {
        for (let x = Math.max(0, hx - 3); x <= Math.min(W - 1, hx + 3); x++) {
          const j = y * W + x;
          if (world.map.ore[j] === Ore.Gold && world.map.oreCap[j] > 0) set.add(j);
        }
      }
    }
    c.regrowTiles = [...set].sort((a, b) => a - b);
    c.regrowVersion = world.map.version;
  }
  const add = ECON.veinHeartRegrow * MILLI;
  for (const j of c.regrowTiles as number[]) {
    const cap = world.map.oreCap[j];
    if (world.map.oreAmount[j] < cap) world.map.oreAmount[j] = Math.min(cap, Math.max(0, world.map.oreAmount[j]) + add);
  }
}

// ------------------------------------------------------------------------------------------ system
export function economy(world: World): void {
  ensureGrids(world);
  storageCaps(world);
  power(world);
  for (const g of allGrids(world).values()) {
    const store = storeFor(world, g);
    // Crafters by priority (High first) so they get scarce inputs first (§8.5).
    const crafters: Structure[] = [];
    for (const s of g.members) {
      const d = structureDef(s.def);
      if (d.extractor) {
        if (s.on) extract(world, s, d, store);
      } else if (d.crafter) crafters.push(s);
    }
    if (crafters.length > 1) crafters.sort((a, b) => b.priority - a.priority || a.id - b.id);
    for (const s of crafters) craft(world, s, structureDef(s.def), store);
  }
  flush(world);
  stipendAndDerricks(world);
  harvesters(world);
  if (world.tick % (ECON.veinHeartRegrowSec * 20) === 0) regrow(world);
}

// ------------------------------------------------------------------------------------------ Exchange (§8.8)
/** Price per unit in milli-$ (sell 60% / buy 150% of base value), or null if not tradable that way. */
export function exchangePrice(mat: MaterialId, buy: boolean): number | null {
  const v = MATERIAL_VALUE[mat];
  if (v === null || v === undefined) return null;
  if (buy && mat === 'aetherite') return null;
  return Math.round(v * (buy ? ECON.exchangeBuyFrac : ECON.exchangeSellFrac) * MILLI);
}

export function hasExchange(world: World, pid: number): boolean {
  for (const s of world.structures.values()) {
    if (s.owner === pid && s.state === 'active' && structureRole(s.def) === 'exchange') return true;
  }
  return false;
}

defineCommand('exchange', (world, pid, cmd) => {
  const p = world.players[pid];
  if (!p.alive || !(cmd.material in p.materials) || !hasExchange(world, pid)) return;
  const price = exchangePrice(cmd.material, !!cmd.buy);
  if (price === null) return;
  let units = Math.max(0, Math.floor(cmd.amount));
  if (cmd.buy) {
    const room = Math.floor((p.storageCap - p.materials[cmd.material]) / MILLI);
    units = Math.min(units, Math.floor(p.cash / price), Math.max(0, room));
    if (units <= 0) return;
    p.cash -= units * price;
    addMaterial(world, p, cmd.material, units * MILLI, 'transfer');
  } else {
    units = Math.min(units, Math.floor(p.materials[cmd.material] / MILLI));
    if (units <= 0) return;
    p.materials[cmd.material] -= units * MILLI;
    addCash(world, p, units * price, 'exchange');
  }
});
