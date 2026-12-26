// Match flow (§3–§5): drop phase, landing, grace, weapons free, elimination, victory.
import {
  CORE_RADIUS,
  CORE_RADIUS_WORLDSCAR,
  CORE_SIZE,
  DROP_EDGE_MARGIN,
  DROP_ENEMY_SPACING,
  DROP_ENEMY_SPACING_WORLDSCAR,
  DROP_NEUTRAL_EXCLUSION,
  DROP_PHASE_SEC,
  DROP_RESOLVE_SEC,
  DROP_TEAMMATE_SPACING,
  GRACE_WARN_BEFORE_SEC,
  LOCATOR_UNLOCK_SEC,
  POD_DESCENT_TICKS,
  POD_STAGGER_TICKS,
} from '../../data/constants';
import { TERRAIN } from '../../data/terrain';
import { SUB_PER_TILE, isqrt } from '../../math/fixed';
import type { Player, Structure, World } from '../types';
import { NEUTRAL } from '../types';
import { netWorthMilli, worths } from '../royale/wanted';
import { addStructure, emit, markStructuresChanged, removeStructure, spawnUnit, vox, voxAll } from '../world';
import { defineCommand } from './apply';

// ------------------------------------------------------------------------------------------ radii
export function coreRadius(world: World): number {
  return world.mapDef.isWorldscar ? CORE_RADIUS_WORLDSCAR : CORE_RADIUS[world.mapDef.sizeClass];
}

export function enemySpacing(world: World): number {
  return world.mapDef.isWorldscar ? DROP_ENEMY_SPACING_WORLDSCAR : DROP_ENEMY_SPACING[world.mapDef.sizeClass];
}

// ------------------------------------------------------------------------------------------ landing validity (§4.2)
/**
 * True if a 4×4 core can land with its top-left at (tx, ty), ignoring spacing to other picks. `known` limits what is in
 * the way to the structures somebody knows of (bots plan with what their team has seen).
 */
export function isLandable(world: World, tx: number, ty: number, known?: (id: number) => boolean): boolean {
  const { width: W, height: H } = world.map;
  if (tx < DROP_EDGE_MARGIN || ty < DROP_EDGE_MARGIN || tx + CORE_SIZE > W - DROP_EDGE_MARGIN || ty + CORE_SIZE > H - DROP_EDGE_MARGIN) return false;
  for (let y = ty; y < ty + CORE_SIZE; y++) {
    for (let x = tx; x < tx + CORE_SIZE; x++) {
      const i = y * W + x;
      const t = TERRAIN[world.map.terrain[i]];
      if (!t.landable) return false;
      if (world.occ[i] && (!known || known(world.occ[i]))) return false;
    }
  }
  // Neutral exclusion (map sites + aetherite handled as sites; not Derelict bases) and no-drop zones.
  const cx = tx + CORE_SIZE / 2;
  const cy = ty + CORE_SIZE / 2;
  for (const s of world.structures.values()) {
    if (s.owner !== NEUTRAL || !s.site) continue;
    const dx = Math.max(s.tx - (tx + CORE_SIZE), tx - (s.tx + s.w), 0);
    const dy = Math.max(s.ty - (ty + CORE_SIZE), ty - (s.ty + s.h), 0);
    if (dx * dx + dy * dy < DROP_NEUTRAL_EXCLUSION * DROP_NEUTRAL_EXCLUSION) return false;
  }
  for (const ns of world.mapDef.neutralSites) {
    if (ns.type !== 'aetherite_node') continue;
    for (const at of Array.isArray(ns.at) ? ns.at : [ns.at]) {
      const dx = at.x + 1 - cx;
      const dy = at.y + 1 - cy;
      if (dx * dx + dy * dy < DROP_NEUTRAL_EXCLUSION * DROP_NEUTRAL_EXCLUSION) return false;
    }
  }
  for (const z of world.mapDef.noDropZones) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of z) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) return false;
  }
  return true;
}

function spacingOk(world: World, tx: number, ty: number, team: number, accepted: { tx: number; ty: number; team: number }[]): boolean {
  const enemy = enemySpacing(world);
  for (const a of accepted) {
    const dx = a.tx - tx;
    const dy = a.ty - ty;
    const need = a.team === team ? DROP_TEAMMATE_SPACING : enemy;
    if (dx * dx + dy * dy < need * need) return false;
  }
  return true;
}

/** Spiral search outward for the nearest valid spot (§4.3 rule 3). */
export function nearestValidSpot(world: World, tx: number, ty: number, team: number, accepted: { tx: number; ty: number; team: number }[]): { tx: number; ty: number } | null {
  const maxR = Math.max(world.map.width, world.map.height);
  for (let r = 0; r < maxR; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = tx + dx;
        const y = ty + dy;
        if (isLandable(world, x, y) && spacingOk(world, x, y, team, accepted)) return { tx: x, ty: y };
      }
    }
  }
  return null;
}

/** Farthest-point sampling (§4.3 rule 5): the valid spot farthest from all accepted picks. */
export function farthestValidSpot(world: World, team: number, accepted: { tx: number; ty: number; team: number }[]): { tx: number; ty: number } | null {
  const step = Math.max(2, Math.floor(world.map.width / 64));
  let best: { tx: number; ty: number } | null = null;
  let bestD = -1;
  const rng = world.rng.drop;
  const jx = rng.int(step);
  const jy = rng.int(step);
  for (let y = DROP_EDGE_MARGIN + jy; y < world.map.height - DROP_EDGE_MARGIN - CORE_SIZE; y += step) {
    for (let x = DROP_EDGE_MARGIN + jx; x < world.map.width - DROP_EDGE_MARGIN - CORE_SIZE; x += step) {
      if (!isLandable(world, x, y) || !spacingOk(world, x, y, team, accepted)) continue;
      let d = Infinity;
      for (const a of accepted) {
        // Teammates want to be near each other; enemies far.
        const dd = (a.tx - x) * (a.tx - x) + (a.ty - y) * (a.ty - y);
        d = Math.min(d, a.team === team ? 4 * isqrt(dd) : dd);
      }
      if (accepted.length === 0) {
        const cx = world.map.width / 2, cy = world.map.height / 2;
        d = (x - cx) * (x - cx) + (y - cy) * (y - cy) + rng.int(64);
      }
      if (d > bestD) {
        bestD = d;
        best = { tx: x, ty: y };
      }
    }
  }
  return best;
}

/**
 * Resolve all drop picks (§4.3): lock-in order first (earliest first), unlocked picks last in random order,
 * conflicts rerouted to the nearest valid spot, no pick → farthest-point sampling.
 */
export function resolveDrops(world: World): { player: number; tx: number; ty: number; rerouted: boolean }[] {
  const order = [...world.players].filter((p) => p.alive);
  const locked = order.filter((p) => p.dropPick && p.dropPick.lockTick >= 0).sort((a, b) => a.dropPick!.lockTick - b.dropPick!.lockTick || a.id - b.id);
  const unlocked = world.rng.drop.shuffle(order.filter((p) => !(p.dropPick && p.dropPick.lockTick >= 0)));
  const accepted: { tx: number; ty: number; team: number }[] = [];
  const out: { player: number; tx: number; ty: number; rerouted: boolean }[] = [];
  for (const p of [...locked, ...unlocked]) {
    let spot: { tx: number; ty: number } | null;
    let rerouted = false;
    if (p.dropPick) {
      const tx = p.dropPick.x - 2;
      const ty = p.dropPick.y - 2;
      if (isLandable(world, tx, ty) && spacingOk(world, tx, ty, p.team, accepted)) spot = { tx, ty };
      else {
        spot = nearestValidSpot(world, tx, ty, p.team, accepted);
        rerouted = true;
      }
    } else {
      spot = farthestValidSpot(world, p.team, accepted);
    }
    if (!spot) spot = farthestValidSpot(world, p.team, []) ?? { tx: DROP_EDGE_MARGIN, ty: DROP_EDGE_MARGIN };
    accepted.push({ tx: spot.tx, ty: spot.ty, team: p.team });
    out.push({ player: p.id, tx: spot.tx, ty: spot.ty, rerouted });
  }
  return out.sort((a, b) => a.player - b.player);
}

/** Land a player's core at a tile position; the commander launches with it unless `commander` is false (§4.4: it waits for touchdown). */
export function landCore(world: World, p: Player, tx: number, ty: number, commander = true): void {
  // Flatten trees/rubble in the footprint (§4.2).
  for (let y = ty; y < ty + CORE_SIZE; y++) for (let x = tx; x < tx + CORE_SIZE; x++) {
    const i = y * world.map.width + x;
    if (TERRAIN[world.map.terrain[i]].clearable) world.map.terrain[i] = 1; // dirt
  }
  const core = addStructure(world, 'core', p.id, tx, ty, 0, 'active');
  p.coreId = core.id;
  p.stats.dropX = tx + 2;
  p.stats.dropY = ty + 2;
  p.cameraX = core.x;
  p.cameraY = core.y;
  if (commander) spawnCommander(world, p);
}

export function spawnCommander(world: World, p: Player): void {
  const core = world.structures.get(p.coreId);
  let x = core ? core.x : p.cameraX;
  let y = core ? core.y + 3 * SUB_PER_TILE : p.cameraY;
  if (p.respawnAt) {
    const b = world.structures.get(p.respawnAt);
    if (b && b.owner === p.id && b.state === 'active') {
      x = b.x;
      y = b.y + 2 * SUB_PER_TILE;
    }
  }
  const u = spawnUnit(world, `commander_t${p.coreTier}`, p.id, x, y);
  p.commanderId = u.id;
  p.commanderRespawnTick = -1;
}

// ------------------------------------------------------------------------------------------ phases
function touchdown(world: World): void {
  world.phase = 'grace';
  world.touchdownTick = world.tick;
  world.graceEndTick = world.tick + world.settings.graceSec * 20;
  world.timers.graceWarn = world.graceEndTick - GRACE_WARN_BEFORE_SEC * 20;
  world.timers.locatorUnlock = world.tick + LOCATOR_UNLOCK_SEC * 20;
  for (const p of world.players) vox(world, p.id, 'Landing confirmed. Establish your base.');
}

export function matchflow(world: World): void {
  // Initial setup on construction (tick 0).
  if (world.tick === 0 && !world.timers.setup) {
    world.timers.setup = 1;
    if (world.settings.skipDrop) {
      for (const r of resolveDrops(world)) landCore(world, world.players[r.player], r.tx, r.ty);
      touchdown(world);
    } else {
      world.phase = 'drop';
      world.dropStartTick = 0;
      world.timers.dropEnd = DROP_PHASE_SEC * 20;
      voxAll(world, 'Select landing zone.');
    }
    return;
  }
  settleEliminations(world);
  switch (world.phase) {
    case 'drop':
      if (world.tick >= world.timers.dropEnd) {
        const res = resolveDrops(world);
        world.timers.landingStart = world.tick;
        world.timers.landing = world.tick + DROP_RESOLVE_SEC * 20;
        for (const r of res) {
          const p = world.players[r.player];
          // §3.1 "±0.3 s stagger for drama": each pod hits the ground at its own tick, all before touchdown.
          const stagger = world.rng.drop.int(2 * POD_STAGGER_TICKS + 1) - POD_STAGGER_TICKS;
          p.dropLand = { tx: r.tx, ty: r.ty, impactTick: world.tick + POD_DESCENT_TICKS + stagger };
          p.dropRerouted = r.rerouted;
          p.cameraX = (r.tx + 2) * SUB_PER_TILE;
          p.cameraY = (r.ty + 2) * SUB_PER_TILE;
          if (r.rerouted) vox(world, p.id, 'Contested drop. Rerouting.');
          else vox(world, p.id, 'Drop confirmed.');
          emit(world, { t: 'fx', id: 'pod_fall', x: (r.tx + 2) * SUB_PER_TILE, y: (r.ty + 2) * SUB_PER_TILE, owner: p.id });
        }
        world.phase = 'landing';
      }
      break;
    case 'landing':
      // §4.4: impact at 2.5 s (the Core is down and unfolds), commanders launch at touchdown (4.0 s = match clock 0:00).
      for (const p of world.players) {
        const at = p.dropLand;
        if (!p.alive || !at || p.coreId || world.tick < at.impactTick) continue;
        landCore(world, p, at.tx, at.ty, false);
        emit(world, { t: 'fx', id: 'pod_impact', x: (at.tx + 2) * SUB_PER_TILE, y: (at.ty + 2) * SUB_PER_TILE, owner: p.id });
      }
      if (world.tick >= world.timers.landing) {
        for (const p of world.players) {
          if (!p.alive || !p.coreId || p.commanderId) continue;
          spawnCommander(world, p);
          const cm = world.units.get(p.commanderId);
          if (cm) emit(world, { t: 'fx', id: 'boost', x: cm.x, y: cm.y, owner: p.id });
        }
        touchdown(world);
      }
      break;
    case 'grace':
      if (world.tick === world.timers.graceWarn) voxAll(world, 'Thirty seconds to weapons free.');
      if (world.tick >= world.graceEndTick) {
        world.phase = 'live';
        voxAll(world, 'Weapons free.');
        emit(world, { t: 'banner', to: -1, text: 'WEAPONS FREE' });
        emit(world, { t: 'fx', id: 'veil_shatter', x: 0, y: 0 });
      }
      checkVictory(world);
      break;
    case 'live':
      checkVictory(world);
      break;
    default:
      break;
  }
}

// ------------------------------------------------------------------------------------------ elimination & victory
export function aliveTeams(world: World): Set<number> {
  const t = new Set<number>();
  for (const p of world.players) if (p.alive) t.add(p.team);
  return t;
}

/** A captured site of the map is nobody's again, for whoever sends the next Engineer. */
export function freeSite(world: World, s: Structure): void {
  const old = s.owner;
  s.owner = NEUTRAL;
  s.capture = null;
  s.targetId = 0;
  s.repairing = false;
  s.damageLog = [];
  markStructuresChanged(world, old);
}

/**
 * The player's base goes down with their Core (§13.4, §13.5): plans and unfinished construction vanish, finished
 * structures turn Derelict (neutral; commanders salvage them, Engineers capture them), captured sites go back to the map.
 */
export function abandonBase(world: World, pid: number): void {
  const p = world.players[pid];
  const doomed: Structure[] = [];
  for (const s of world.structures.values()) if (s.owner === pid && (s.state === 'plan' || s.state === 'building')) doomed.push(s);
  for (const s of doomed) removeStructure(world, s);
  p.coreUpgrade = null;
  for (const s of world.structures.values()) {
    if (s.owner === pid && s.site) freeSite(world, s);
    else if (s.owner === pid && s.def !== 'core') {
      s.owner = NEUTRAL;
      s.derelict = true;
      s.linked = true;
      s.capture = null;
    }
  }
  markStructuresChanged(world, pid);
}

/** Net worth in milli-$ (the placement tie-break, §3.3). */
function netWorthOf(world: World, pid: number): number {
  return netWorthMilli(worths(world)[pid]);
}

/**
 * Eliminate a player (§13.4): the Core fell without Exile, an Exile ran out, or a surrender. `worth` = their net
 * worth for the tie-break (deaths passes it from before the Core's payouts). Placement, the `eliminated` event and
 * the victory check wait for the end of the tick, so everyone who falls in the same tick is ranked together.
 */
export function eliminate(world: World, pid: number, by: number, worth?: number): void {
  const p = world.players[pid];
  if (!p.alive) return;
  p.fx.deathWorth = worth ?? netWorthOf(world, pid);
  p.fx.eliminatedBy = by;
  p.alive = false;
  p.exile = null;
  p.relaunch = null;
  p.eliminatedTick = world.tick;
  p.placement = 0;
  emit(world, { t: 'kill', killer: by, victim: pid, what: 'core', big: true });
  vox(world, pid, 'You have been eliminated.');
  for (const q of world.players) if (q.id !== pid) vox(world, q.id, 'Player eliminated.');
  // Units self-destruct after 10 s (deaths); structures turn Derelict now.
  world.timers[`selfDestruct:${pid}`] = world.tick + 200;
  abandonBase(world, pid);
}

/**
 * End of tick: rank this tick's eliminations behind everyone still alive, richer first (ties: lower id), announce
 * them, and check for a winner.
 */
export function settleEliminations(world: World): void {
  const fallen = world.players.filter((q) => !q.alive && q.placement === 0 && q.eliminatedTick === world.tick);
  if (!fallen.length) return;
  const alive = world.players.filter((q) => q.alive).length;
  fallen.sort((a, b) => (b.fx.deathWorth ?? 0) - (a.fx.deathWorth ?? 0) || a.id - b.id);
  fallen.forEach((q, i) => {
    q.placement = alive + 1 + i;
    emit(world, { t: 'eliminated', player: q.id, by: q.fx.eliminatedBy ?? -1, placement: q.placement });
    emit(world, { t: 'banner', to: q.id, text: `#${q.placement} OF ${world.players.length}`, sub: 'ELIMINATED' });
  });
  checkVictory(world);
}

/**
 * Last core (team) standing wins (§3.3). If the last teams all fall in the same tick, the best-placed of them
 * (net worth) takes the win.
 */
export function checkVictory(world: World): void {
  if (world.phase === 'ended') return;
  const teams = aliveTeams(world);
  if (teams.size > 1 || world.players.length <= 1) return;
  world.phase = 'ended';
  world.endedTick = world.tick;
  if (teams.size === 1) world.winnerTeam = [...teams][0];
  else {
    const first = world.players.find((q) => q.placement === 1);
    world.winnerTeam = first ? first.team : -1;
  }
  for (const p of world.players) {
    if (p.alive) p.placement = 1;
    if (p.team === world.winnerTeam) vox(world, p.id, 'Victory.');
  }
  voxAll(world, 'Last core standing.');
  emit(world, { t: 'banner', to: -1, text: 'LAST CORE STANDING' });
}

// ------------------------------------------------------------------------------------------ commands
defineCommand('drop_pick', (world, pid, cmd) => {
  if (world.phase !== 'drop') return;
  const p = world.players[pid];
  if (p.dropPick && p.dropPick.lockTick >= 0) return; // locked in
  const x = Math.max(0, Math.min(world.map.width - 1, Math.floor(cmd.x)));
  const y = Math.max(0, Math.min(world.map.height - 1, Math.floor(cmd.y)));
  p.dropPick = { x, y, lockTick: -1 };
});

defineCommand('drop_lock', (world, pid) => {
  if (world.phase !== 'drop') return;
  const p = world.players[pid];
  if (!p.dropPick) return;
  if (p.dropPick.lockTick < 0) p.dropPick.lockTick = world.tick;
});

defineCommand('surrender', (world, pid) => {
  const p = world.players[pid];
  p.exileUsed = true; // surrendering forfeits the Exile comeback (§13.5)
  const core = world.structures.get(p.coreId);
  if (core) core.hp = 0;
  else eliminate(world, pid, -1);
});
