// Pickups: wrecks (§8.9), loot piles (§7.3), Core Vaults (§13.4) and their collection.
// Used by deaths (spawning), Salvagers (here), commander (hover-to-collect, §8.9 "commanders hover 2 s") and
// royale (vault claims, caches).
import { CACHES, ECON } from '../data/constants';
import { structureDef } from '../data/registry';
import type { MaterialId } from '../data/types';
import { SUB_PER_TILE } from '../math/fixed';
import { satisfactionOf } from './grid';
import { addCash, addMaterial } from './resources';
import { storeOf } from './store';
import { forUnitsInRadius } from './spatial';
import { giveMedals } from './royale/medals';
import { canAct } from './status';
import type { Pickup, PickupKind, Structure, World } from './types';
import { areEnemies, emit, newId, teamOf } from './world';

/** Loot piles (dropped commander cargo) last this long (D-DEATHS-6). */
export const LOOT_PILE_SEC = 120;
/** Core Vault beacon: visible to everyone for 30 s (§13.4). */
export const VAULT_BEACON_SEC = 30;
/** Salvagers collect wrecks within 6 tiles, one every 2 s (D-DEATHS-7). */
export const SALVAGER_RANGE_TILES = 6;
export const SALVAGER_INTERVAL_TICKS = 40;

function nonEmpty(cash: number, mats: Partial<Record<MaterialId, number>>): boolean {
  if (cash > 0) return true;
  for (const v of Object.values(mats)) if ((v ?? 0) > 0) return true;
  return false;
}

function clean(mats: Partial<Record<MaterialId, number>>): Partial<Record<MaterialId, number>> {
  const out: Partial<Record<MaterialId, number>> = {};
  for (const [k, v] of Object.entries(mats)) if ((v ?? 0) > 0) out[k as MaterialId] = Math.floor(v!);
  return out;
}

function spawn(world: World, kind: PickupKind, x: number, y: number, cash: number, mats: Partial<Record<MaterialId, number>>, ticks: number, from: number, beaconTicks = 0): Pickup | null {
  if (!nonEmpty(cash, mats)) return null;
  return make(world, kind, x, y, cash, mats, ticks, from, beaconTicks);
}

function make(world: World, kind: PickupKind, x: number, y: number, cash: number, mats: Partial<Record<MaterialId, number>>, ticks: number, from: number, beaconTicks: number): Pickup {
  const pk: Pickup = {
    id: newId(world),
    kind,
    x,
    y,
    cash: Math.max(0, Math.floor(cash)),
    materials: clean(mats),
    beaconUntil: beaconTicks ? world.tick + beaconTicks : 0,
    landTick: world.tick,
    expiresTick: ticks > 0 ? world.tick + ticks : 0,
    claim: null,
    from,
  };
  world.pickups.set(pk.id, pk);
  return pk;
}

/** Spawn a wreck holding materials (milli) at (x, y) for `ticks`. Returns the pickup (or null if empty). */
export function spawnWreck(world: World, x: number, y: number, mats: Partial<Record<MaterialId, number>>, ticks: number, from: number): Pickup | null {
  return spawn(world, 'wreck', x, y, 0, mats, ticks, from);
}

/** Spawn a loot pile (commander cargo, §7.3) with cash (milli) and materials (milli). */
export function spawnLoot(world: World, x: number, y: number, cash: number, mats: Partial<Record<MaterialId, number>>, from: number): Pickup | null {
  return spawn(world, 'loot', x, y, cash, mats, LOOT_PILE_SEC * 20, from);
}

/** Spawn a Core Vault (§13.4): never expires, beacon visible to everyone for 30 s. `by`: who destroyed the Core (−1 = nobody). */
export function spawnVault(world: World, x: number, y: number, cash: number, mats: Partial<Record<MaterialId, number>>, from: number, by = -1): Pickup | null {
  const pk = spawn(world, 'vault', x, y, cash, mats, 0, from, VAULT_BEACON_SEC * 20);
  if (pk) pk.by = by;
  return pk;
}

/**
 * Resolves what a cache or a ground relic gives (royale registers it, §13.2): may fill pk.cash / pk.materials,
 * hand out a relic, units or pings. Returns false when the pickup must stay where it is (no room for a relic).
 */
export type PickupResolver = (world: World, pk: Pickup, pid: number) => boolean;
const resolvers: Partial<Record<PickupKind, PickupResolver>> = {};

export function setPickupResolver(kind: PickupKind, fn: PickupResolver): void {
  resolvers[kind] = fn;
}

/** A Core Vault is the prize for everyone else: an Exile can't take back its own (§13.5 "still drops for the killer"). */
export function ownVault(pk: Pickup, owner: number): boolean {
  return pk.kind === 'vault' && pk.from === owner;
}

/** Orbital Caches, ground Relics and Core Vaults are claimed by channeling (§13.2, §13.4). */
export function isChannelPickup(kind: PickupKind): boolean {
  return kind === 'cache' || kind === 'vault' || kind === 'relic';
}

/** Is an enemy of `owner` (a living unit or commander) within claim range? The claim timer pauses (§13.2). */
export function claimContested(world: World, pk: Pickup, owner: number): boolean {
  let c = false;
  const team = teamOf(world, owner);
  forUnitsInRadius(world, pk.x, pk.y, CACHES.claimRange * SUB_PER_TILE, (o) => {
    if (!c && o.hp > 0 && o.owner >= 0 && !o.inside && teamOf(world, o.owner) !== team) c = true;
  });
  return c;
}

/**
 * An Orbital Cache (§13.2) announced now, landing at `landTick`. Its contents are the `roll`, resolved on claim.
 * The beacon (exact marker + light column) stays up for everyone until it is claimed.
 */
export function spawnCache(world: World, x: number, y: number, roll: string, landTick: number): Pickup {
  const pk = make(world, 'cache', x, y, 0, {}, 0, -1, Number.MAX_SAFE_INTEGER - world.tick);
  pk.roll = roll;
  pk.landTick = landTick;
  return pk;
}

/** A Relic on the ground (D-BR-6): any unit or commander claims it like a cache. */
export function spawnRelicPickup(world: World, x: number, y: number, relic: string, from: number): Pickup {
  const pk = make(world, 'relic', x, y, 0, {}, 0, from, 0);
  pk.relic = relic;
  return pk;
}

/** Give a pickup's contents to player `pid` (Bank, clamped to storage) and remove it. */
export function grantPickup(world: World, pk: Pickup, pid: number): void {
  if (!world.pickups.has(pk.id)) return;
  const p = world.players[pid];
  const resolve = resolvers[pk.kind];
  if (p && resolve && !resolve(world, pk, pid)) {
    pk.claim = null;
    return;
  }
  world.pickups.delete(pk.id);
  if (!p) return;
  const source = pk.kind === 'vault' ? 'vault' : pk.kind === 'loot' ? 'loot' : pk.kind === 'cache' || pk.kind === 'relic' ? 'cache' : 'salvage';
  addCash(world, p, pk.cash, source);
  for (const [m, v] of Object.entries(pk.materials)) addMaterial(world, p, m as MaterialId, v ?? 0, source);
  emit(world, { t: 'fx', id: 'pickup', x: pk.x, y: pk.y, owner: pid });
  if (pk.kind === 'vault' && (pk.by ?? -1) >= 0 && areEnemies(world, pk.by!, pid)) giveMedals(world, pid, ['grave_robber']);
}

/** Salvager: collect the nearest wreck within range into its Grid's store (Bank on the Main Grid). */
function salvagerTick(world: World, s: Structure): void {
  if (s.owner < 0 || s.derelict || satisfactionOf(world, s) <= 0 || !canAct(s)) return;
  const r = SALVAGER_RANGE_TILES * SUB_PER_TILE;
  let best: Pickup | null = null;
  let bd = 0;
  for (const pk of world.pickups.values()) {
    if (pk.kind !== 'wreck') continue;
    const dx = pk.x - s.x;
    const dy = pk.y - s.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > r * r || (best && d2 >= bd)) continue;
    best = pk;
    bd = d2;
  }
  if (!best) return;
  const store = storeOf(world, s);
  if (!store || store.main) {
    grantPickup(world, best, s.owner);
  } else {
    // Isolated Grid: into its Depots / the Salvager's own buffer (no income multiplier twice, D-ECON-7).
    world.pickups.delete(best.id);
    for (const [m, v] of Object.entries(best.materials)) store.put(m as MaterialId, v ?? 0, s, 'craft');
    emit(world, { t: 'fx', id: 'pickup', x: best.x, y: best.y, owner: s.owner });
  }
  emit(world, { t: 'fx', id: 'salvage', x: s.x, y: s.y, owner: s.owner });
}

/** Expire old pickups and run Salvagers. Called from deaths() each tick. */
export function pickupsTick(world: World): void {
  if (!world.pickups.size) return;
  let expired: number[] | null = null;
  for (const pk of world.pickups.values()) {
    if (pk.expiresTick > 0 && world.tick >= pk.expiresTick) (expired ??= []).push(pk.id);
  }
  if (expired) for (const id of expired) world.pickups.delete(id);
  if (world.tick % SALVAGER_INTERVAL_TICKS !== 0) return;
  for (const s of world.structures.values()) {
    if (s.state === 'active' && s.hp > 0 && isSalvager(s)) salvagerTick(world, s);
  }
}

const salvagers = new Map<string, boolean>();
function isSalvager(s: Structure): boolean {
  let v = salvagers.get(s.def);
  if (v === undefined) {
    const d = structureDef(s.def);
    v = d.id === 'salvager' || !!d.flags?.includes('salvager');
    salvagers.set(s.def, v);
  }
  return v;
}

/** Scrap held by a vehicle/aircraft wreck: cost ÷ 20 (a $900 tank leaves 45 scrap, §8.9), in milli. */
export function vehicleWreckScrap(cashCost: number): number {
  return Math.floor((cashCost * 1000) / ECON.vehicleWreckScrapDiv);
}
