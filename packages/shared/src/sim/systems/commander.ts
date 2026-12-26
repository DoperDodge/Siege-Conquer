// Commander (§7): flight from the player's fly vector (WASD / follow stick), boost, auto-shoot target selection
// (priority target → manual fire point → nearest enemy in range; combat fires), mining (§7.2) with auto-deposit
// near the Core (gold also at Refineries, +15%), Assist mode (auto-build/repair within 20 tiles after 3 s idle,
// then return), auto-repair of own structures (2%/s, 25% cost), hover-to-collect wrecks/loot (2 s) and Core
// Vaults (5 s channel, broken by damage), Flare (E), faction Signature (Q, registered by faction modules),
// respawn at the Core or an Outpost Beacon (§7.3). Construction (beam building) is in construction.ts.
// Command handlers: cmdr, cmdr_ability, respawn_at.
import { CACHES, COMMANDER, COMMANDER_TIERS, ECON, VAULT } from '../../data/constants';
import { factionDef, structureRole } from '../../data/registry';
import { Ore, ORE_MATERIAL, TERRAIN } from '../../data/terrain';
import type { AbilityDef, MaterialId } from '../../data/types';
import { HALF_TILE, isqrt, MILLI, SUB_PER_TILE } from '../../math/fixed';
import { castAbility, channelTick, withinReach } from '../abilities';
import { footprintInArea } from '../buildarea';
import { isMoving, issueMove, stopMoving } from '../nav';
import { claimContested, grantPickup, isChannelPickup, ownVault } from '../pickups';
import { addCash, addMaterial } from '../resources';
import { canAct } from '../status';
import { findTarget, inWeaponRange, isValidTarget, primaryWeapon, weaponCanHit, weaponRangeSub } from '../targeting';
import type { Pickup, Player, Structure, Unit, World } from '../types';
import { emit, getEntity, unitSpeed, vox } from '../world';
import { defineCommand } from './apply';
import { builderRangeSub, distToFootprint2, isBuildable, REPAIR_EVERY, repairStep } from './construction';
import { spawnCommander } from './matchflow';
import { autopilot } from './presence';

const T = 20; // ticks per second

/** The commander's Flare (§7.2): reveal radius 8 for 6 s within 20 tiles, 25 s cooldown. */
export const COMMANDER_FLARE: AbilityDef = {
  id: 'flare',
  hotkeySlot: 'E',
  cooldownSec: COMMANDER.flareCooldownSec,
  targeting: 'point',
  range: COMMANDER.flareRange,
  params: { radius: COMMANDER.flareRadius, durationSec: COMMANDER.flareSec },
  name: 'Flare',
};

// ------------------------------------------------------------------------------------------ mining
/** Material a commander of this player can mine from tile t right now (null if none). */
export function commanderMineable(world: World, p: Player, t: number): MaterialId | 'gold' | null {
  const m = world.map;
  if (t < 0 || t >= m.width * m.height || world.occ[t]) return null;
  const ore = m.ore[t] as Ore;
  let mat: string | null = null;
  if (ore !== Ore.None) {
    if (m.oreAmount[t] === 0) return null;
    mat = ORE_MATERIAL[ore];
  } else if (TERRAIN[m.terrain[t]]?.sandy) mat = 'sand';
  if (!mat) return null;
  const tier = COMMANDER_TIERS[p.coreTier]!;
  return (tier.mine as readonly string[]).includes(mat) ? (mat as MaterialId | 'gold') : null;
}

function cargoTotal(u: Unit): number {
  let n = 0;
  for (const v of Object.values(u.cargo)) n += v ?? 0;
  return n;
}

function tileCenter(world: World, t: number): { x: number; y: number } {
  const W = world.map.width;
  return { x: (t % W) * SUB_PER_TILE + HALF_TILE, y: Math.floor(t / W) * SUB_PER_TILE + HALF_TILE };
}

/** Returns true when mining (or its delivery trip) is driving the commander's movement. */
function mine(world: World, p: Player, u: Unit, flying: boolean): boolean {
  const c = p.cmdr;
  if (c.mineTile < 0) {
    u.mineTile = -1;
    return false;
  }
  const mat = commanderMineable(world, p, c.mineTile);
  if (!mat) {
    c.mineTile = -1;
    u.mineTile = -1;
    return false;
  }
  const tier = COMMANDER_TIERS[p.coreTier]!;
  const gold = mat === 'gold';
  const cap = (gold ? tier.goldCargo : tier.cargo) * MILLI;
  const held = gold ? u.gold : cargoTotal(u);
  const at = tileCenter(world, c.mineTile);
  if (held >= cap) {
    // Full: fly home to deposit, then come back (D-CMDR-3). Manual flight overrides.
    u.mineTile = -1;
    if (flying) return false;
    const dock = depositDock(world, p, u, gold);
    if (dock) issueMove(world, u, dock.x, dock.y, { arriveRange: (COMMANDER.depositRange - 2) * SUB_PER_TILE });
    return true;
  }
  const r = COMMANDER.mineRange * SUB_PER_TILE + HALF_TILE;
  const dx = at.x - u.x;
  const dy = at.y - u.y;
  if (dx * dx + dy * dy > r * r) {
    u.mineTile = -1;
    if (flying) return false;
    issueMove(world, u, at.x, at.y, { arriveRange: COMMANDER.mineRange * SUB_PER_TILE - HALF_TILE });
    return true;
  }
  if (!flying && isMoving(u)) stopMoving(world, u);
  u.mineTile = c.mineTile;
  const rate = Math.floor(((gold ? COMMANDER.mineGoldRatePerSec : COMMANDER.mineRatePerSec) * MILLI) / T);
  const left = world.map.oreAmount[c.mineTile];
  let k = Math.min(rate, cap - held);
  if (left > 0) k = Math.min(k, left);
  if (k <= 0) return true;
  if (left > 0) world.map.oreAmount[c.mineTile] = left - k;
  if (gold) u.gold += k;
  else u.cargo[mat] = (u.cargo[mat] ?? 0) + k;
  return true;
}

/** Where a full commander delivers: the nearest active Refinery (gold only) or the Core. */
function depositDock(world: World, p: Player, u: Unit, gold: boolean): Structure | undefined {
  const core = world.structures.get(p.coreId);
  let best = core && core.state === 'active' ? core : undefined;
  let bestD = best ? distToFootprint2(u.x, u.y, best) : Infinity;
  if (gold) {
    for (const s of world.structures.values()) {
      if (s.owner !== p.id || s.state !== 'active' || structureRole(s.def) !== 'refinery') continue;
      const d = distToFootprint2(u.x, u.y, s);
      if (d < bestD) {
        best = s;
        bestD = d;
      }
    }
  }
  return best;
}

/** Auto-deposit within 6 tiles: materials and gold at the Core (×1.00), gold at a Refinery (×1.15). */
function deposit(world: World, p: Player, u: Unit): void {
  const hasCargo = cargoTotal(u) > 0;
  if (u.gold <= 0 && !hasCargo) return;
  if ((world.tick + u.id) % 5 !== 0) return;
  const r = COMMANDER.depositRange * SUB_PER_TILE;
  const r2 = r * r;
  const core = world.structures.get(p.coreId);
  const nearCore = !!core && core.state === 'active' && distToFootprint2(u.x, u.y, core) <= r2;
  if (u.gold > 0) {
    let value = nearCore ? ECON.coreGoldValue : 0;
    for (const s of world.structures.values()) {
      if (s.owner !== p.id || s.state !== 'active' || structureRole(s.def) !== 'refinery') continue;
      if (distToFootprint2(u.x, u.y, s) <= r2) {
        value = ECON.refineryGoldValue;
        break;
      }
    }
    if (value > 0) {
      addCash(world, p, Math.floor(u.gold * value), 'gold');
      u.gold = 0;
      emit(world, { t: 'fx', id: 'deposit', x: u.x, y: u.y, owner: p.id });
    }
  }
  if (nearCore && hasCargo) {
    let full = false;
    for (const [m, v] of Object.entries(u.cargo)) {
      if (!v) continue;
      const added = addMaterial(world, p, m as MaterialId, v, 'extractor');
      const rest = v - added;
      if (rest > 0) {
        u.cargo[m as MaterialId] = rest;
        full = true;
      } else delete u.cargo[m as MaterialId];
    }
    if (full) vox(world, p.id, 'Storage full.', 30);
    emit(world, { t: 'fx', id: 'deposit', x: u.x, y: u.y, owner: p.id });
  }
}

// ------------------------------------------------------------------------------------------ pickups
const HOVER_KINDS = new Set(['wreck', 'loot', 'vault', 'coins', 'cache', 'relic']);

/**
 * Hover over a wreck/loot pile for 2 s to collect it (§8.9). Core Vaults (5 s, §13.4), landed Orbital Caches and
 * ground Relics (4 s, §13.2) are channels: taking damage restarts them, an enemy in claim range pauses them.
 */
function hoverPickups(world: World, p: Player, u: Unit): void {
  if (!world.pickups.size) {
    delete u.fx.hover;
    return;
  }
  const r2 = SUB_PER_TILE * SUB_PER_TILE;
  let best: Pickup | null = null;
  let bestD = 0;
  for (const pk of world.pickups.values()) {
    if (!HOVER_KINDS.has(pk.kind) || pk.landTick > world.tick || ownVault(pk, p.id)) continue;
    const dx = pk.x - u.x;
    const dy = pk.y - u.y;
    const d = dx * dx + dy * dy;
    if (d > r2 || (best && d >= bestD)) continue;
    best = pk;
    bestD = d;
  }
  const h = u.fx.hover as { id: number; start: number } | undefined;
  if (!best) {
    if (h) {
      const old = world.pickups.get(h.id);
      if (old?.claim?.by === u.id) old.claim = null;
    }
    delete u.fx.hover;
    return;
  }
  const channel = isChannelPickup(best.kind);
  const need = (best.kind === 'vault' ? VAULT.claimSec : channel ? CACHES.claimSec : COMMANDER.wreckHoverSec) * T;
  if (!h || h.id !== best.id || (channel && u.lastDamagedTick > h.start)) {
    u.fx.hover = { id: best.id, start: world.tick };
    if (channel) best.claim = { by: u.id, progress: 0, total: need };
    return;
  }
  // Contested: the channel holds (its start moves with the clock) until the enemy leaves or dies.
  if (channel && claimContested(world, best, p.id)) h.start++;
  const done = world.tick - h.start;
  if (channel && best.claim) best.claim.progress = done;
  if (done < need) return;
  grantPickup(world, best, p.id);
  delete u.fx.hover;
}

// ------------------------------------------------------------------------------------------ assist & repair
interface Assist {
  x: number;
  y: number;
  target: number;
  next: number;
}

function assistTargetOk(world: World, p: Player, s: Structure | undefined, a: Assist, r2: number): s is Structure {
  if (!s || s.owner !== p.id) return false;
  if (distToFootprint2(a.x, a.y, s) > r2) return false;
  if (isBuildable(s)) return footprintInArea(world, s);
  return s.state === 'active' && s.hp < s.maxHp;
}

/**
 * Taking something over time where it hovers: a pickup (§8.9, §13.2, §13.4), a salvage (§13.4, §13.5), a reboot (§13.5) or
 * what its signature is after (Smash & Grab).
 */
function channeling(p: Player, u: Unit): boolean {
  return !!u.fx.channel || !!u.fx.hover || !!u.fx.siteSalvage || !!u.fx.salvage || (p.exile?.channel ?? -1) >= 0;
}

/** Assist mode (§7.2): after 3 s without fly input, build/repair own plans within 20 tiles, then return. */
function assist(world: World, p: Player, u: Unit): void {
  if (u.noInputTicks < COMMANDER.assistIdleSec * T) return;
  const a = (u.fx.assist ??= { x: u.x, y: u.y, target: 0, next: 0 }) as Assist;
  const ar = COMMANDER.assistRadius * SUB_PER_TILE;
  const r2 = ar * ar;
  let s = a.target ? world.structures.get(a.target) : undefined;
  if (!assistTargetOk(world, p, s, a, r2) || world.tick >= a.next) {
    // Re-pick every 0.5 s: plans first (nearest), then damaged structures.
    a.next = world.tick + 10;
    let best: Structure | undefined;
    let bestD = Infinity;
    let bestPlan = false;
    for (const o of world.structures.values()) {
      if (o.owner !== p.id) continue;
      const plan = isBuildable(o);
      if (!plan && !(o.state === 'active' && o.hp < o.maxHp)) continue;
      if (bestPlan && !plan) continue;
      const d = distToFootprint2(u.x, u.y, o);
      if ((plan === bestPlan && d >= bestD) || distToFootprint2(a.x, a.y, o) > r2) continue;
      if (plan && !footprintInArea(world, o)) continue;
      best = o;
      bestD = d;
      bestPlan = plan;
    }
    s = best;
    a.target = s ? s.id : 0;
  }
  const range = builderRangeSub(world, u);
  if (s) {
    if (distToFootprint2(u.x, u.y, s) > (range - SUB_PER_TILE) * (range - SUB_PER_TILE)) {
      issueMove(world, u, s.x, s.y, { arriveRange: Math.max(SUB_PER_TILE, range - 2 * SUB_PER_TILE) });
    } else if (isMoving(u)) stopMoving(world, u);
    return;
  }
  const dx = a.x - u.x;
  const dy = a.y - u.y;
  if (dx * dx + dy * dy > SUB_PER_TILE * SUB_PER_TILE) issueMove(world, u, a.x, a.y, { arriveRange: HALF_TILE });
}

/** Auto-repair (§7.2): the nearest damaged own structure in beam range, 1% every 0.5 s while not building. */
function autoRepair(world: World, p: Player, u: Unit): void {
  if (u.buildTarget && isBuildable(world.structures.get(u.buildTarget))) {
    delete u.fx.repairTarget;
    return;
  }
  const range = builderRangeSub(world, u);
  const r2 = range * range;
  let s = u.fx.repairTarget ? world.structures.get(u.fx.repairTarget) : undefined;
  if (!s || s.owner !== p.id || s.state !== 'active' || s.hp <= 0 || s.hp >= s.maxHp || s.repairing || distToFootprint2(u.x, u.y, s) > r2) {
    s = undefined;
    if ((world.tick + u.id) % REPAIR_EVERY === 0) {
      let bestD = Infinity;
      for (const o of world.structures.values()) {
        if (o.owner !== p.id || o.state !== 'active' || o.hp <= 0 || o.hp >= o.maxHp || o.repairing) continue;
        const d = distToFootprint2(u.x, u.y, o);
        if (d > r2 || d >= bestD) continue;
        s = o;
        bestD = d;
      }
    }
  }
  if (!s) {
    if (u.fx.repairTarget) {
      delete u.fx.repairTarget;
      if (!isBuildable(world.structures.get(u.buildTarget))) u.buildTarget = 0;
    }
    return;
  }
  u.fx.repairTarget = s.id;
  u.buildTarget = s.id; // beam
  if ((world.tick + u.id) % REPAIR_EVERY === 0 && !repairStep(world, s)) {
    delete u.fx.repairTarget;
    u.buildTarget = 0;
  }
}

// ------------------------------------------------------------------------------------------ targeting
/** Auto-shoot (§7.2): priority target in range → manual fire point → current target → nearest enemy in range. */
function aim(world: World, p: Player, u: Unit): void {
  const c = p.cmdr;
  const w = primaryWeapon(u);
  if (!w) return;
  if (c.priority) {
    const t = getEntity(world, c.priority);
    if (!t || t.hp <= 0) c.priority = 0;
    else if (isValidTarget(world, u.owner, t, t.owner < 0) && weaponCanHit(w, t) && inWeaponRange(world, u, w, t)) {
      u.targetId = t.id;
      u.fx.forceTarget = t.owner < 0 || undefined;
      delete u.fx.groundTarget;
      return;
    }
  }
  if (c.fireX !== null && c.fireY !== null) {
    u.targetId = 0;
    delete u.fx.forceTarget;
    u.fx.groundTarget = { x: c.fireX, y: c.fireY };
    return;
  }
  delete u.fx.groundTarget;
  delete u.fx.forceTarget;
  if (u.targetId) {
    const t = getEntity(world, u.targetId);
    if (t && isValidTarget(world, u.owner, t) && weaponCanHit(w, t) && inWeaponRange(world, u, w, t)) return;
    u.targetId = 0;
  }
  if ((world.tick + u.id) % 3 !== 0) return;
  const t = findTarget(world, u, u.x, u.y, weaponRangeSub(world, u, w), 'nearest', (e) => inWeaponRange(world, u, w, e));
  u.targetId = t ? t.id : 0;
}

// ------------------------------------------------------------------------------------------ system
function respawn(world: World, p: Player): void {
  if (p.commanderRespawnTick < 0 || world.tick < p.commanderRespawnTick) return;
  spawnCommander(world, p);
  vox(world, p.id, 'Commander online.');
}

function tickCommander(world: World, p: Player, u: Unit): void {
  if (!p.connected) autopilot(world, p, u);
  channelTick(world, u, factionDef(p.faction).commander.signature);
  const c = p.cmdr;
  if (!canAct(u)) {
    if (isMoving(u)) stopMoving(world, u);
    u.fx.flying = false;
    u.mineTile = -1;
    return;
  }
  const flying = c.fx !== 0 || c.fy !== 0;
  // Boost (§7.2): +60% speed for 2.5 s, 12 s cooldown, while flying.
  if (flying && c.boost && world.tick >= u.boostReadyTick) {
    u.boostUntil = world.tick + COMMANDER.boostSec * T;
    u.boostReadyTick = world.tick + COMMANDER.boostCooldownSec * T;
    emit(world, { t: 'fx', id: 'boost', x: u.x, y: u.y, owner: p.id });
  }
  const base = unitSpeed(u.def, u.owner, world);
  u.speed = u.boostUntil > world.tick ? Math.floor(base * COMMANDER.boostMult) : base;
  if (flying) {
    u.noInputTicks = 0;
    delete u.fx.assist;
    const len = isqrt(c.fx * c.fx + c.fy * c.fy) || 1;
    const look = Math.max(u.speed * 4, 2 * SUB_PER_TILE);
    issueMove(world, u, u.x + Math.trunc((c.fx * look) / len), u.y + Math.trunc((c.fy * look) / len));
    u.fx.flying = true;
  } else {
    u.noInputTicks++;
    if (u.fx.flying) {
      stopMoving(world, u);
      u.fx.flying = false;
    }
  }
  // Once it is after something (Q), the ship stays; mining goes on afterwards.
  if (u.fx.channel) u.mineTile = -1;
  const mining = !u.fx.channel && mine(world, p, u, flying);
  deposit(world, p, u);
  hoverPickups(world, p, u);
  // Assist never flies off in the middle of a channel; it picks up again right after.
  if (flying || mining || !c.assist) delete u.fx.assist;
  else if (!channeling(p, u)) assist(world, p, u);
  autoRepair(world, p, u);
  aim(world, p, u);
}

export function commander(world: World): void {
  for (const p of world.players) {
    if (!p.alive) continue;
    const u = p.commanderId ? world.units.get(p.commanderId) : undefined;
    if (!u) respawn(world, p);
    else if (u.hp > 0) tickCommander(world, p, u);
  }
}

// ------------------------------------------------------------------------------------------ commands
const clampAxis = (v: unknown): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0;
  return n < -1024 ? -1024 : n > 1024 ? 1024 : n;
};

defineCommand('cmdr', (world, pid, cmd) => {
  const c = world.players[pid].cmdr;
  c.fx = clampAxis(cmd.fx);
  c.fy = clampAxis(cmd.fy);
  c.boost = !!cmd.boost;
  if (cmd.priority !== undefined) c.priority = Number.isInteger(cmd.priority) && cmd.priority > 0 ? cmd.priority : 0;
  if (cmd.mineTile !== undefined) {
    const t = cmd.mineTile;
    c.mineTile = Number.isInteger(t) && t >= 0 && t < world.map.width * world.map.height ? t : -1;
  }
  if (cmd.fireX !== undefined || cmd.fireY !== undefined) {
    const ok = typeof cmd.fireX === 'number' && typeof cmd.fireY === 'number' && Number.isFinite(cmd.fireX) && Number.isFinite(cmd.fireY);
    c.fireX = ok ? Math.trunc(cmd.fireX!) : null;
    c.fireY = ok ? Math.trunc(cmd.fireY!) : null;
  }
  if (cmd.assist !== undefined) c.assist = !!cmd.assist;
});

defineCommand('cmdr_ability', (world, pid, cmd) => {
  const p = world.players[pid];
  const u = world.units.get(p.commanderId);
  if (!u || u.hp <= 0) return;
  if (cmd.slot !== 'Q' && cmd.slot !== 'E') return; // T, the payload of T3, is still to come (D-CMDR-6)
  const a = cmd.slot === 'E' ? COMMANDER_FLARE : factionDef(p.faction).commander.signature;
  const at = withinReach(u, a, cmd.x ?? u.x, cmd.y ?? u.y);
  castAbility(world, u, a, at.x, at.y, cmd.target ?? 0);
  if (cmd.slot === 'Q' && u.fx.channel) stopMoving(world, u);
});

defineCommand('respawn_at', (world, pid, cmd) => {
  const p = world.players[pid];
  if (!cmd.structure) {
    p.respawnAt = 0;
    return;
  }
  const s = world.structures.get(cmd.structure);
  if (s && s.owner === pid && s.state === 'active' && structureRole(s.def) === 'outpost_beacon') p.respawnAt = s.id;
});
