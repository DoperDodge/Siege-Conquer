// System 8 (§21.3): deaths. Units/structures with hp ≤ 0 are removed; bounties (20% cost, §8.2), veterancy XP
// split by damage share (§11.5), wrecks (§8.9), Rebuild Ghosts (§10.4), commander death, loot pile and respawn
// timer (§7.3), Core destroyed → 20% cash to the killer, Core Vault, elimination (§13.4), transport/garrison
// ejection (§11.9), self-destruct of eliminated players' units, kill-feed events, stats and attack alerts.
import { COMBAT, COMMANDER, ECON, GUARDIAN } from '../../data/constants';
import { structureDef, structureRole, unitDef } from '../../data/registry';
import type { MaterialId } from '../../data/types';
import { MATERIALS } from '../../data/constants';
import { damageEntity, onAfterDamage } from '../damage';
import { moveClassOf, nearestPassable } from '../nav';
import { pickupsTick, spawnLoot, spawnVault, spawnWreck, vehicleWreckScrap } from '../pickups';
import { addCash } from '../resources';
import type { Entity, Player, Structure, Unit, World } from '../types';
import { awardXp, costValueMilli, unitValueMilli, veterancySelfRepair } from '../veterancy';
import { startExile } from '../royale/exile';
import { coreBroken, unitKilled } from '../royale/medals';
import { bountyPct, netWorthMilli, worths } from '../royale/wanted';
import { brExtrasEnabled } from '../settings';
import { modifyBounty } from '../traits';
import { areEnemies, emit, removeStructure, removeUnit, vox } from '../world';
import { addRebuildGhost } from './construction';
import { eliminate, freeSite } from './matchflow';

const MILLI = 1000;

// ------------------------------------------------------------------------------------------ alerts
/** VOX + minimap alert, at most once per `sec` per line (§18 alerts). */
function alertOnce(world: World, pid: number, line: string, kind: string, x: number, y: number, sec: number): void {
  const p = world.players[pid];
  if (!p || !p.alive) return;
  const last = p.lastVoxTick[line] ?? -1e9;
  if (world.tick - last < sec * 20) return;
  p.lastVoxTick[line] = world.tick;
  vox(world, pid, line);
  emit(world, { t: 'alert', to: pid, kind, x, y });
}

const harvesterDefs = new Map<string, boolean>();
function isHarvester(u: Unit): boolean {
  let v = harvesterDefs.get(u.def);
  if (v === undefined) {
    v = !!unitDef(u.def).flags?.includes('harvester');
    harvesterDefs.set(u.def, v);
  }
  return v;
}

/** "Base under attack." / "Harvester under attack." (D-DEATHS-8). */
onAfterDamage((world, target, dealt, o) => {
  if (dealt <= 0 || target.owner < 0 || o.environment) return;
  if (o.attackerOwner >= 0 && !areEnemies(world, o.attackerOwner, target.owner)) return;
  if (target.kind === 'structure') alertOnce(world, target.owner, 'Base under attack.', 'base_attack', target.x, target.y, 20);
  else if (isHarvester(target)) alertOnce(world, target.owner, 'Harvester under attack.', 'harvester_attack', target.x, target.y, 20);
});

// ------------------------------------------------------------------------------------------ credit
interface Credit {
  /** Owner credited with the kill (last enemy hit within the XP window), −1 = none. */
  owner: number;
  /** Entity that landed the last hit (0 = none). */
  id: number;
}

function creditOf(world: World, e: Entity): Credit {
  if (e.fx.selfDestruct) return { owner: -1, id: 0 };
  const log = e.damageLog;
  const window = COMBAT.vetXpWindowSec * 20;
  for (let i = log.length - 1; i >= 0; i--) {
    const r = log[i];
    if (world.tick - r.tick > window) break;
    if (r.owner >= 0 && areEnemies(world, r.owner, e.owner)) return { owner: r.owner, id: r.attacker };
  }
  return { owner: -1, id: 0 };
}

/** XP = victim value split by damage share over its last 10 s (units only earn XP, §11.5). */
function shareXp(world: World, victim: Entity, valueMilli: number): void {
  if (valueMilli <= 0 || !victim.damageLog.length || victim.fx.selfDestruct) return;
  const window = COMBAT.vetXpWindowSec * 20;
  const ids: number[] = [];
  const amt: number[] = [];
  let total = 0;
  for (const r of victim.damageLog) {
    if (world.tick - r.tick > window || r.owner < 0 || !areEnemies(world, r.owner, victim.owner)) continue;
    total += r.amount;
    const k = ids.indexOf(r.attacker);
    if (k >= 0) amt[k] += r.amount;
    else {
      ids.push(r.attacker);
      amt.push(r.amount);
    }
  }
  if (total <= 0) return;
  for (let i = 0; i < ids.length; i++) {
    const u = world.units.get(ids[i]);
    if (u && u.hp > 0) awardXp(world, u, Math.floor((valueMilli * amt[i]) / total));
  }
}

function payBounty(world: World, credit: Credit, victimOwner: number, milli: number): void {
  if (credit.owner < 0 || milli <= 0 || !areEnemies(world, credit.owner, victimOwner)) return;
  const kp = world.players[credit.owner];
  // The victim's faction may be worth more (§15), and Most Wanted pays +50% on the hunted player's things (§13.6).
  const worth = modifyBounty(world, world.players[victimOwner], milli);
  if (kp) addCash(world, kp, Math.floor((worth * bountyPct(world, victimOwner)) / 100), 'bounty');
}

function creditKill(world: World, credit: Credit, victim: Entity): void {
  if (credit.owner < 0) return;
  const kp = world.players[credit.owner];
  if (victim.kind === 'structure') kp.stats.structuresKilled++;
  else kp.stats.kills++;
  if (victim.kind !== 'unit') return;
  const ku = world.units.get(credit.id);
  if (ku) {
    ku.kills++;
    const mvp = kp.stats.mvpUnit;
    if (!mvp || ku.kills > mvp.kills) kp.stats.mvpUnit = { def: ku.def, kills: ku.kills };
    const { killLoot } = unitDef(ku.def);
    if (killLoot) addCash(world, kp, killLoot * MILLI, 'loot');
  }
  unitKilled(world, credit.owner, victim, ku);
}

// ------------------------------------------------------------------------------------------ ejection
/** Put a unit that was inside something back on the map near (x, y); returns false if there is nowhere to stand. */
function ejectAt(world: World, u: Unit, x: number, y: number): boolean {
  u.inside = 0;
  const spot = nearestPassable(world, x, y, moveClassOf(u), u.owner);
  if (!spot) return false;
  u.x = spot.x;
  u.y = spot.y;
  u.lastMovedTick = world.tick;
  u.order = null;
  u.queue.length = 0;
  u.path = null;
  return true;
}

/** Transport destroyed: passengers get out and take 50% of the overkill (§11.9). */
function ejectPassengers(world: World, t: Unit, credit: Credit): void {
  const share = Math.floor(((t.fx.overkill ?? 0) * COMBAT.transportOverkillShare * 100) / 100);
  for (const id of [...t.passengers]) {
    const p = world.units.get(id);
    if (!p) continue;
    if (!ejectAt(world, p, t.x, t.y)) {
      p.hp = 0; // nowhere to land (deep water, lava): lost with the transport
      continue;
    }
    if (share > 0) damageEntity(world, p, share, { type: 'explosive', trueDamage: true, attackerId: credit.id, attackerOwner: credit.owner, environment: credit.owner < 0 });
  }
  t.passengers.length = 0;
}

/** Garrisoned building destroyed: occupants are ejected and take 25% of their max HP (§11.9, D-DEATHS-4). */
function ejectGarrison(world: World, s: Structure, credit: Credit): void {
  for (const id of [...s.garrison]) {
    const u = world.units.get(id);
    if (!u) continue;
    if (!ejectAt(world, u, s.x, s.y)) {
      u.hp = 0;
      continue;
    }
    const dmg = Math.floor((u.maxHp * COMBAT.garrisonEjectDamagePct) / 100);
    damageEntity(world, u, dmg, { type: 'explosive', trueDamage: true, attackerId: credit.id, attackerOwner: credit.owner, environment: credit.owner < 0 });
  }
  s.garrison.length = 0;
}

// ------------------------------------------------------------------------------------------ units
function unitDied(world: World, u: Unit): void {
  const d = unitDef(u.def);
  const credit = creditOf(world, u);
  const silent = !!u.fx.selfDestruct;
  if (u.passengers.length) ejectPassengers(world, u, credit);
  if (u.inside) {
    // Died inside something (e.g. collateral): leave it cleanly.
    const host = world.units.get(u.inside);
    if (host) host.passengers = host.passengers.filter((id) => id !== u.id);
    const g = world.structures.get(u.inside);
    if (g) g.garrison = g.garrison.filter((id) => id !== u.id);
  }
  if (!silent) {
    const value = unitValueMilli(u.def);
    shareXp(world, u, value);
    let bounty: number;
    if (u.isCommander || d.flags?.includes('commander')) bounty = (COMMANDER.killBounty[d.tier] ?? 0) * MILLI;
    else if (d.flags?.includes('guardian')) bounty = Math.floor(value * GUARDIAN.killPayFrac);
    else bounty = Math.floor((d.cost.cash ?? 0) * MILLI * ECON.killBountyFrac);
    payBounty(world, credit, u.owner, bounty);
    creditKill(world, credit, u);
    // Vehicle / aircraft wrecks: scrap = cost ÷ 20 for 60 s (§8.9). Commanders drop their cargo instead.
    if (!u.isCommander && d.armor !== 'infantry' && (d.cost.cash ?? 0) > 0) {
      spawnWreck(world, u.x, u.y, { scrap: vehicleWreckScrap(d.cost.cash ?? 0) }, ECON.vehicleWreckSec * 20, u.owner);
    }
  }
  if (u.owner >= 0) {
    const p = world.players[u.owner];
    p.stats.unitsLost++;
    if (u.isCommander) commanderDied(world, p, u, credit);
    else if (!silent) vox(world, u.owner, 'Unit lost.', 10);
  }
  emit(world, { t: 'kill', killer: credit.owner, victim: u.owner, what: u.def, big: u.isCommander || undefined });
  emit(world, { t: 'fx', id: 'death', x: u.x, y: u.y, owner: u.owner, r: d.armor === 'infantry' ? 0 : 1 });
  removeUnit(world, u);
}

function commanderDied(world: World, p: Player, u: Unit, _credit: Credit): void {
  // Cargo → loot pile anyone's commander can grab (§7.3). Carried gold is worth $1.00 each (as at the Core).
  const mats: Partial<Record<MaterialId, number>> = {};
  for (const m of MATERIALS) if ((u.cargo[m] ?? 0) > 0) mats[m] = u.cargo[m];
  spawnLoot(world, u.x, u.y, u.gold, mats, u.owner);
  u.gold = 0;
  u.cargo = {};
  const sec = Math.min(COMMANDER.respawnMaxSec, COMMANDER.respawnBaseSec + COMMANDER.respawnPerDeathSec * p.commanderDeaths);
  p.commanderDeaths++;
  p.commanderRespawnTick = p.alive ? world.tick + sec * 20 : -1;
  if (p.alive) vox(world, p.id, 'Commander down.');
}

// ------------------------------------------------------------------------------------------ structures
function structureDied(world: World, s: Structure): void {
  const d = structureDef(s.def);
  const credit = creditOf(world, s);
  if (s.site) {
    siteFell(world, s, credit);
    return;
  }
  if (s.def === 'core' && s.owner >= 0) {
    coreDestroyed(world, s, credit);
    return;
  }
  if (s.garrison.length) ejectGarrison(world, s, credit);
  const silent = !!s.fx.detonated || !!s.fx.selfDestruct;
  const tower = structureRole(s.def) === 'core_tower';
  if (!silent) {
    shareXp(world, s, s.state === 'active' ? costValueMilli(d.cost) : 0);
    if (s.owner >= 0 && !s.derelict) payBounty(world, credit, s.owner, Math.floor((d.cost.cash ?? 0) * MILLI * ECON.structureKillFrac));
    creditKill(world, credit, s);
    // Structure wreck: 30% of the materials spent on it, 90 s (§8.9).
    const mats: Partial<Record<MaterialId, number>> = {};
    for (const [m, v] of Object.entries(s.spentMat)) {
      const k = Math.floor((v ?? 0) * ECON.structureWreckMaterialFrac);
      if (k > 0) mats[m as MaterialId] = k;
    }
    spawnWreck(world, s.x, s.y, mats, ECON.structureWreckSec * 20, s.owner);
  }
  if (s.owner >= 0 && !s.derelict) {
    const p = world.players[s.owner];
    addRebuildGhost(world, s);
    if (!s.fx.detonated) {
      p.stats.structuresLost++; // a landmine that went off did its job
      if (tower) vox(world, s.owner, 'Core Tower lost.', 2);
      else alertOnce(world, s.owner, 'Structure lost.', 'structure_lost', s.x, s.y, 10);
    }
  }
  if (!s.fx.detonated) {
    emit(world, { t: 'kill', killer: credit.owner, victim: s.owner, what: s.def, big: tower || undefined });
    emit(world, { t: 'fx', id: 'collapse', x: s.x, y: s.y, owner: s.owner, r: Math.max(s.w, s.h) });
  }
  removeStructure(world, s);
}

/** The map's sites (Derricks, Comms Towers...) are there to change hands (§13.1): shot down, one is nobody's again (D-BR-33). */
function siteFell(world: World, s: Structure, credit: Credit): void {
  const old = s.owner;
  if (old < 0) {
    s.hp = 1;
    return;
  }
  creditKill(world, credit, s);
  world.players[old].stats.structuresLost++;
  alertOnce(world, old, 'Structure lost.', 'structure_lost', s.x, s.y, 10);
  emit(world, { t: 'kill', killer: credit.owner, victim: old, what: s.def });
  emit(world, { t: 'fx', id: 'collapse', x: s.x, y: s.y, owner: old, r: Math.max(s.w, s.h) });
  s.hp = s.maxHp >> 1;
  freeSite(world, s);
}

/**
 * Core destroyed (§13.4): the killer takes 20% of the victim's cash and (outside Classic/Duel, §3.2) a Core Vault
 * drops 50% cash + 50% materials. Then Exile Protocol (§13.5) or elimination.
 */
function coreDestroyed(world: World, core: Structure, credit: Credit): void {
  const pid = core.owner;
  const p = world.players[pid];
  const worth = netWorthMilli(worths(world)[pid]); // before the payouts: the placement tie-break (§3.3)
  // The Bank's materials as the Core fell: an Exile reboots with 30% of them (§13.5; the Vault is separate).
  const held: Partial<Record<MaterialId, number>> = {};
  for (const m of MATERIALS) if (m !== 'water' && p.materials[m] > 0) held[m] = p.materials[m];
  const cash0 = p.cash;
  if (credit.owner >= 0 && areEnemies(world, credit.owner, pid)) {
    const take = Math.floor(cash0 * ECON.eliminationCashFrac);
    p.cash -= take;
    addCash(world, world.players[credit.owner], take, 'elimination');
    coreBroken(world, credit.owner, pid);
  }
  if (brExtrasEnabled(world.settings)) {
    const vaultCash = Math.floor(cash0 / 2);
    const mats: Partial<Record<MaterialId, number>> = {};
    for (const m of MATERIALS) {
      if (m === 'water') continue;
      const half = Math.floor(p.materials[m] / 2);
      if (half > 0) {
        mats[m] = half;
        p.materials[m] -= half;
      }
    }
    p.cash = Math.max(0, p.cash - vaultCash);
    spawnVault(world, core.x, core.y, vaultCash, mats, pid, credit.owner);
  }
  p.stats.structuresLost++;
  if (credit.owner >= 0) world.players[credit.owner].stats.structuresKilled++;
  emit(world, { t: 'fx', id: 'core_explosion', x: core.x, y: core.y, owner: pid, r: core.w });
  removeStructure(world, core);
  if (!startExile(world, core, credit.owner, held)) eliminate(world, pid, credit.owner, worth);
}

// ------------------------------------------------------------------------------------------ system
/** Eliminated players' units self-destruct 10 s after elimination (§13.4). */
function selfDestructs(world: World): void {
  for (const key in world.timers) {
    if (!key.startsWith('selfDestruct:') || world.tick < world.timers[key]) continue;
    const pid = Number(key.slice('selfDestruct:'.length));
    delete world.timers[key];
    for (const u of world.units.values()) {
      if (u.owner !== pid || u.hp <= 0) continue;
      u.fx.selfDestruct = true;
      u.hp = 0;
    }
  }
}

export function deaths(world: World): void {
  selfDestructs(world);
  // Summons/holograms expire silently.
  let gone: Unit[] | null = null;
  for (const u of world.units.values()) if (u.expiresTick > 0 && world.tick >= u.expiresTick && u.hp > 0) (gone ??= []).push(u);
  if (gone) {
    for (const u of gone) {
      emit(world, { t: 'fx', id: 'vanish', x: u.x, y: u.y, owner: u.owner });
      removeUnit(world, u);
    }
  }
  // Collect first, then resolve: ejection damage can kill more units, which are picked up next tick.
  let deadU: Unit[] | null = null;
  for (const u of world.units.values()) if (u.hp <= 0) (deadU ??= []).push(u);
  let deadS: Structure[] | null = null;
  for (const s of world.structures.values()) if (s.hp <= 0 && s.state !== 'plan') (deadS ??= []).push(s);
  if (deadU) for (const u of deadU) if (world.units.get(u.id) === u) unitDied(world, u);
  if (deadS) for (const s of deadS) if (world.structures.get(s.id) === s) structureDied(world, s);
  veterancySelfRepair(world);
  pickupsTick(world);
}
