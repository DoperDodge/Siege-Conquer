// World construction + entity helpers shared by every system.
import { CORE_TIERS, MATERIALS, STARTING_RESOURCES, STATS, SUPPLY_CAP, CORE_WATER_STORAGE } from '../data/constants';
import { structureDef, unitDef, factionDef, mapDef as getMapDef } from '../data/registry';
import type { FactionId, MaterialId, StructureDef } from '../data/types';
import { MILLI, SUB_PER_TILE, tilesToSub, tpsToSubPerTick } from '../math/fixed';
import { Rng } from '../math/prng';
import type { LobbySettings } from './settings';
import type {
  Player,
  QueueCategory,
  SimEvent,
  Structure,
  StructureState,
  TeamVision,
  Unit,
  World,
  Entity,
} from './types';
import { NEUTRAL, QUEUE_CATEGORIES } from './types';
import { generateMap } from '../mapgen/generate';
import { modifyStat } from './traits';

export interface PlayerInit {
  id: number;
  name: string;
  faction: FactionId;
  team: number;
  color: number;
  isBot?: boolean;
  botLevel?: Player['botLevel'];
}

export interface MatchInit {
  seed: number;
  mapId: string;
  settings: LobbySettings;
  players: PlayerInit[];
}

export const RNG_STREAMS = ['mapgen', 'drop', 'locator', 'combat', 'caches', 'relics', 'events', 'ai', 'misc'];

/**
 * Shape version of a serialized World (server match snapshots, §22.4). Bump it whenever a change to World,
 * its entities, caches or the bots' state would make an older snapshot restore wrongly: the server then
 * refuses to restore matches saved by an older build instead of running them on a mismatched state.
 */
export const WORLD_FORMAT = 13;

export function emptyMaterials(): Record<MaterialId, number> {
  const m = {} as Record<MaterialId, number>;
  for (const k of MATERIALS) m[k] = 0;
  return m;
}

function createPlayer(p: PlayerInit, settings: LobbySettings): Player {
  const start = STARTING_RESOURCES[settings.startingResources];
  const materials = emptyMaterials();
  materials.copper = start.copper * MILLI;
  materials.iron = start.iron * MILLI;
  materials.coal = start.coal * MILLI;
  materials.sand = start.sand * MILLI;
  const queues = {} as Player['queues'];
  const primary = {} as Player['primary'];
  for (const c of QUEUE_CATEGORIES) {
    queues[c] = { items: [] };
    primary[c] = 0;
  }
  return {
    id: p.id,
    team: p.team,
    name: p.name,
    faction: p.faction,
    color: p.color,
    isBot: !!p.isBot,
    botLevel: p.botLevel ?? 'normal',
    connected: true,
    disconnectedTick: -1,
    abandoned: false,
    caretaker: false,
    alive: true,
    eliminatedTick: -1,
    placement: 0,
    cash: start.cash * MILLI,
    materials,
    storageCap: CORE_TIERS[1]!.storage * MILLI,
    waterCap: CORE_WATER_STORAGE * MILLI,
    autoBuy: false,
    coreId: 0,
    coreTier: 1,
    coreUpgrade: null,
    commanderId: 0,
    commanderDeaths: 0,
    commanderRespawnTick: -1,
    respawnAt: 0,
    cmdr: { fx: 0, fy: 0, boost: false, priority: 0, mineTile: -1, fireX: null, fireY: null, assist: true },
    supplyUsed: 0,
    supplyCap: Math.floor((SUPPLY_CAP[1] * settings.unitCapPct) / 100),
    harvesters: 0,
    queues,
    primary,
    tech: new Set(),
    upgrades: new Set(),
    abilityReady: {},
    relics: [],
    contraband: [],
    pings: [],
    locatorNextTick: -1,
    locatorOfflineUntil: 0,
    phaseScannerArmed: false,
    buildable: null,
    severed: null,
    buildAreaDirty: true,
    rebuildGhosts: [],
    controlGroups: Array.from({ length: 10 }, () => []),
    cameraX: 0,
    cameraY: 0,
    watch: null,
    dropPick: null,
    dropLand: null,
    dropRerouted: false,
    lastVoxTick: {},
    relaunch: null,
    relaunchReadyTick: 0,
    exile: null,
    exileUsed: false,
    mostWantedUntil: 0,
    coreRevealUntil: 0,
    superweapon: null,
    stats: {
      kills: 0,
      unitsLost: 0,
      structuresKilled: 0,
      structuresLost: 0,
      damageDealt: 0,
      damageTaken: 0,
      cashEarned: 0,
      materialsEarned: 0,
      commands: 0,
      history: [],
      coreKills: [],
      medals: [],
      territory: [],
    },
    fx: {},
  };
}

/** The conquest timelapse's cell grid: square cells, at most STATS.timelapseMaxCells a side. */
function timelapseGrid(W: number, H: number): World['timelapse'] {
  const cell = Math.max(1, Math.ceil(Math.max(W, H) / STATS.timelapseMaxCells));
  return { cell, w: Math.ceil(W / cell), h: Math.ceil(H / cell), frames: [] };
}

export function createWorld(init: MatchInit): World {
  const def = getMapDef(init.mapId);
  const rng: Record<string, Rng> = {};
  for (const s of RNG_STREAMS) rng[s] = Rng.stream(init.seed, s);
  const { map, sites } = generateMap(def, init.seed);
  const n = map.width * map.height;
  const teams = new Set(init.players.map((p) => p.team));
  const teamCount = Math.max(...teams) + 1;
  const vision: TeamVision[] = [];
  for (let t = 0; t < teamCount; t++) {
    vision.push({ team: t, visCount: new Uint16Array(n), explored: new Uint8Array(n), detect: new Uint16Array(n), ghosts: new Map() });
  }
  const world: World = {
    tick: 0,
    seed: init.seed,
    phase: init.settings.skipDrop ? 'grace' : 'drop',
    touchdownTick: 0,
    dropStartTick: 0,
    graceEndTick: 0,
    endedTick: -1,
    winnerTeam: -1,
    map,
    mapDef: def,
    settings: init.settings,
    players: init.players.map((p) => createPlayer(p, init.settings)),
    teamCount,
    vision,
    nextId: 1,
    units: new Map(),
    structures: new Map(),
    projectiles: [],
    pickups: new Map(),
    occ: new Int32Array(n),
    rng,
    events: [],
    pending: [],
    cache: {},
    timers: {},
    night: false,
    mapEvents: {},
    damageSamples: [],
    smokeMarkers: [],
    exposure: false,
    surge: null,
    vote: null,
    timelapse: timelapseGrid(map.width, map.height),
    sites: [],
  };
  // Neutral sites become neutral structures.
  for (const site of sites) {
    const s = addStructure(world, site.structure, NEUTRAL, site.tx, site.ty, 0, 'active');
    s.site = { type: site.type };
    world.sites.push({ type: site.type, structure: site.structure, tx: site.tx, ty: site.ty, w: s.w, h: s.h });
  }
  if (init.settings.fog === 'explored' || init.settings.fog === 'off') {
    for (const v of vision) v.explored.fill(1);
  }
  return world;
}

// ------------------------------------------------------------------------------------------ ids & events
export function newId(world: World): number {
  return world.nextId++;
}

export function emit(world: World, ev: SimEvent): void {
  world.events.push(ev);
}

/** VOX line to one player, rate-limited per line (cooldownSec). */
export function vox(world: World, player: number, line: string, cooldownSec = 0, args?: string[]): void {
  const p = world.players[player];
  if (!p) return;
  if (cooldownSec > 0) {
    const last = p.lastVoxTick[line] ?? -1e9;
    if (world.tick - last < cooldownSec * 20) return;
    p.lastVoxTick[line] = world.tick;
  }
  emit(world, { t: 'vox', to: player, line, args });
}

export function voxAll(world: World, line: string, args?: string[]): void {
  emit(world, { t: 'vox', to: -1, line, args });
}

// ------------------------------------------------------------------------------------------ tiles
export function tileIdx(world: World, tx: number, ty: number): number {
  return ty * world.map.width + tx;
}

export function inBounds(world: World, tx: number, ty: number): boolean {
  return tx >= 0 && ty >= 0 && tx < world.map.width && ty < world.map.height;
}

/** Match clock in seconds since touchdown (negative during drop). */
export function matchSec(world: World): number {
  return Math.floor((world.tick - world.touchdownTick) / 20);
}

export function matchTicks(world: World): number {
  return world.tick - world.touchdownTick;
}

// ------------------------------------------------------------------------------------------ teams
export function teamOf(world: World, owner: number): number {
  return owner < 0 ? -1 : world.players[owner].team;
}

/** True if a and b are hostile. Neutral (−1) is hostile to players; players on one team are allies. */
export function areEnemies(world: World, a: number, b: number): boolean {
  if (a === b) return false;
  if (a < 0 && b < 0) return false;
  if (a < 0 || b < 0) return true;
  return world.players[a].team !== world.players[b].team;
}

/** Players can hurt each other: from the end of the Grace Period on (§5.1). */
export function weaponsHot(world: World): boolean {
  return world.phase === 'live' || world.phase === 'ended';
}

/** PvP damage is disabled during the drop/grace period (§5.1). Neutral damage is always allowed. */
export function pvpAllowed(world: World, attackerOwner: number, targetOwner: number): boolean {
  if (attackerOwner < 0 || targetOwner < 0) return true;
  if (!areEnemies(world, attackerOwner, targetOwner)) return true; // force-fire on allies is allowed
  return weaponsHot(world);
}

// ------------------------------------------------------------------------------------------ units
export function unitSpeed(defId: string, owner: number, world: World): number {
  const d = unitDef(defId);
  let speed = d.speed;
  if (owner >= 0 && d.flags?.includes('commander')) {
    const mods = factionDef(world.players[owner].faction).commander.statMods;
    if (mods.speed) speed *= mods.speed;
  }
  return tpsToSubPerTick(modifyStat(world, world.players[owner], 'unit', d, 'speed', speed));
}

/** Max HP of a unit def for an owner (the faction's traits and its commander's stat mods, §15). */
export function unitMaxHp(world: World, defId: string, owner: number): number {
  const d = unitDef(defId);
  let hp = d.hp;
  if (owner >= 0 && d.flags?.includes('commander')) {
    const mods = factionDef(world.players[owner].faction).commander.statMods;
    if (mods.hp) hp *= mods.hp;
  }
  return Math.max(1, Math.round(modifyStat(world, world.players[owner], 'unit', d, 'hp', hp)));
}

export function spawnUnit(world: World, defId: string, owner: number, x: number, y: number, facing = 256): Unit {
  const d = unitDef(defId);
  const hp = unitMaxHp(world, defId, owner);
  const u: Unit = {
    id: newId(world),
    kind: 'unit',
    def: defId,
    owner,
    x,
    y,
    vx: 0,
    vy: 0,
    facing,
    turretFacing: facing,
    hp,
    maxHp: hp,
    speed: unitSpeed(defId, owner, world),
    order: null,
    queue: [],
    stance: d.stealth === 'permanent' || d.stealth === 'stationary' ? 'hold_fire' : 'guard',
    path: null,
    pathI: 0,
    goalX: x,
    goalY: y,
    pathPending: false,
    stuckTicks: 0,
    subcell: 0,
    targetId: 0,
    cooldowns: d.weapons.map(() => 0),
    chargeTicks: 0,
    lastFiredTick: -1000,
    lastDamagedTick: -1000,
    lastMovedTick: world.tick,
    idleSinceTick: world.tick,
    xp: 0,
    rank: 0,
    damageLog: [],
    statuses: [],
    gold: 0,
    cargo: {},
    inside: 0,
    passengers: [],
    burrowed: false,
    deployed: false,
    abilityReady: {},
    expiresTick: 0,
    kills: 0,
    fx: {},
    isCommander: !!d.flags?.includes('commander'),
    boostUntil: 0,
    boostReadyTick: 0,
    noInputTicks: 0,
    buildTarget: 0,
    mineTile: -1,
  };
  world.units.set(u.id, u);
  if (owner >= 0) {
    const p = world.players[owner];
    p.supplyUsed += supplyCost(world, owner, defId);
    if (d.flags?.includes('harvester')) p.harvesters++;
  }
  return u;
}

/** Supply cost for a unit def for this owner (faction hooks may halve infantry, §15.4). */
export function supplyCost(world: World, owner: number, defId: string): number {
  const d = unitDef(defId);
  let s = d.supply;
  if (owner >= 0) {
    const f = world.players[owner].faction;
    if (f === 'brood' && d.armor === 'infantry') s = Math.ceil(s / 2);
  }
  return s;
}

export function removeUnit(world: World, u: Unit): void {
  if (!world.units.has(u.id)) return;
  world.units.delete(u.id);
  if (u.owner >= 0) {
    const p = world.players[u.owner];
    p.supplyUsed = Math.max(0, p.supplyUsed - supplyCost(world, u.owner, u.def));
    if (unitDef(u.def).flags?.includes('harvester')) p.harvesters = Math.max(0, p.harvesters - 1);
    if (p.commanderId === u.id) p.commanderId = 0;
  }
  for (const pid of u.passengers) {
    const pu = world.units.get(pid);
    if (pu) pu.inside = 0;
  }
}

// ------------------------------------------------------------------------------------------ structures
/** Footprint after rotation (rot 1/3 swap w and h). */
export function footprint(def: StructureDef, rot: number): [number, number] {
  const [w, h] = def.size;
  return rot % 2 === 1 ? [h, w] : [w, h];
}

export function structureMaxHp(world: World, defId: string, owner: number): number {
  const d = structureDef(defId);
  let hp = d.hp;
  if (defId === 'core' && owner >= 0) hp = CORE_TIERS[world.players[owner].coreTier]!.hp;
  if (owner >= 0) hp = Math.max(1, Math.round(modifyStat(world, world.players[owner], 'structure', d, 'hp', hp)));
  return hp;
}

export function addStructure(world: World, defId: string, owner: number, tx: number, ty: number, rot: number, state: StructureState): Structure {
  const d = structureDef(defId);
  const [w, h] = footprint(d, rot);
  const maxHp = structureMaxHp(world, defId, owner);
  const s: Structure = {
    id: newId(world),
    kind: 'structure',
    def: defId,
    owner,
    tx,
    ty,
    w,
    h,
    rot,
    x: tx * SUB_PER_TILE + (w * SUB_PER_TILE) / 2,
    y: ty * SUB_PER_TILE + (h * SUB_PER_TILE) / 2,
    state,
    progress: state === 'active' ? 1_000_000 : 0,
    spentCash: 0,
    spentMat: {},
    hp: state === 'active' ? maxHp : Math.max(1, Math.floor(maxHp / 10)),
    maxHp,
    gridId: 0,
    links: [],
    satisfaction: 1_000_000,
    on: true,
    priority: 1,
    coolant: false,
    waterBoost: false,
    targeting: 'nearest',
    rallyX: tx * SUB_PER_TILE + (w * SUB_PER_TILE) / 2,
    rallyY: (ty + h + 1) * SUB_PER_TILE,
    rallyTarget: 0,
    repairing: false,
    craftTicks: 0,
    acc: 0,
    buffer: {},
    targetId: 0,
    cooldown: 0,
    chargeTicks: 0,
    shieldHp: d.shield ? d.shield.hp : 0,
    shieldRebootTick: 0,
    batteryStored: 0,
    garrison: [],
    lastDamagedTick: -1000,
    damageLog: [],
    statuses: [],
    linked: true,
    capture: null,
    site: null,
    derelict: false,
    upgrades: [],
    fx: {},
  };
  world.structures.set(s.id, s);
  if (state !== 'plan') occupy(world, s, true);
  else indexPlan(world, s, true);
  markStructuresChanged(world, owner);
  return s;
}

/** Mark/unmark structure tiles in the occupancy grid. */
export function occupy(world: World, s: Structure, on: boolean): void {
  const W = world.map.width;
  for (let y = s.ty; y < s.ty + s.h; y++) {
    for (let x = s.tx; x < s.tx + s.w; x++) {
      if (x < 0 || y < 0 || x >= W || y >= world.map.height) continue;
      const i = y * W + x;
      if (on) world.occ[i] = s.id;
      else if (world.occ[i] === s.id) world.occ[i] = 0;
    }
  }
  world.cache.navVersion = (world.cache.navVersion ?? 0) + 1;
  world.cache.dirtyRects = world.cache.dirtyRects ?? [];
  world.cache.dirtyRects.push([s.tx, s.ty, s.w, s.h]);
}

/** Transition a structure's state, keeping occupancy in sync (plans don't occupy). */
export function setStructureState(world: World, s: Structure, state: StructureState): void {
  const wasOcc = s.state !== 'plan' && s.state !== 'packed';
  const isOcc = state !== 'plan' && state !== 'packed';
  if (s.state === 'plan' && state !== 'plan') indexPlan(world, s, false);
  s.state = state;
  if (state === 'plan') indexPlan(world, s, true);
  if (wasOcc !== isOcc) occupy(world, s, isOcc);
  markStructuresChanged(world, s.owner);
}

export function removeStructure(world: World, s: Structure): void {
  if (!world.structures.has(s.id)) return;
  if (s.state === 'plan') indexPlan(world, s, false);
  if (s.state !== 'plan' && s.state !== 'packed') occupy(world, s, false);
  world.structures.delete(s.id);
  for (const id of s.links) {
    const o = world.structures.get(id);
    if (o) o.links = o.links.filter((l) => l !== s.id);
  }
  for (const uid of s.garrison) {
    const u = world.units.get(uid);
    if (u) u.inside = 0;
  }
  markStructuresChanged(world, s.owner);
}

// ------------------------------------------------------------------------------------------ plan index
// Plans don't occupy world.occ (D-007). Placement still has to reject overlap with your team's plans
// (§9.1 "footprints can't overlap"), so each team keeps a tile → plan id index. Enemy plans never
// block you (they're invisible to you; contested ground goes to whoever starts building first).
// The index lives in world.cache (rebuilt lazily from world.structures if the cache was dropped).

/** Team's plan footprint index: tile → plan structure id. */
export function teamPlanTiles(world: World, team: number): Map<number, number> {
  const all = planIndex(world);
  let m = all[team];
  if (!m) all[team] = m = new Map();
  return m;
}

function planIndex(world: World): Map<number, number>[] {
  let all = world.cache.planTiles as Map<number, number>[] | undefined;
  if (!all) {
    all = [];
    world.cache.planTiles = all;
    for (const s of world.structures.values()) if (s.state === 'plan' && s.owner >= 0) writePlan(world, all, s, true);
  }
  return all;
}

function writePlan(world: World, all: Map<number, number>[], s: Structure, on: boolean): void {
  const team = world.players[s.owner].team;
  let m = all[team];
  if (!m) all[team] = m = new Map();
  const W = world.map.width;
  for (let y = s.ty; y < s.ty + s.h; y++) {
    for (let x = s.tx; x < s.tx + s.w; x++) {
      if (x < 0 || y < 0 || x >= W || y >= world.map.height) continue;
      const i = y * W + x;
      if (on) m.set(i, s.id);
      else if (m.get(i) === s.id) m.delete(i);
    }
  }
}

/** Add/remove a plan's footprint in the team plan index (no-op until the index is first built). */
export function indexPlan(world: World, s: Structure, on: boolean): void {
  const all = world.cache.planTiles as Map<number, number>[] | undefined;
  if (all && s.owner >= 0) writePlan(world, all, s, on);
}

/** Signals grids, build areas and tech to recompute for an owner. */
export function markStructuresChanged(world: World, owner: number): void {
  world.cache.gridsDirty = true;
  if (owner >= 0) {
    world.players[owner].buildAreaDirty = true;
    world.cache.techDirty = true;
  }
}

export function getEntity(world: World, id: number): Entity | undefined {
  return world.units.get(id) ?? world.structures.get(id);
}

export function isActive(s: Structure): boolean {
  return s.state === 'active';
}

export function coreOf(world: World, player: number): Structure | undefined {
  const p = world.players[player];
  return p.coreId ? world.structures.get(p.coreId) : undefined;
}

/** Player's structures in id order (cached per tick would be an optimization). */
export function* structuresOf(world: World, owner: number): Iterable<Structure> {
  for (const s of world.structures.values()) if (s.owner === owner) yield s;
}

export function* unitsOf(world: World, owner: number): Iterable<Unit> {
  for (const u of world.units.values()) if (u.owner === owner) yield u;
}

// ------------------------------------------------------------------------------------------ queue helpers
export function queueCategoryFor(defId: string): QueueCategory {
  const d = unitDef(defId);
  switch (d.producedAt) {
    case 'barracks':
      return 'infantry';
    case 'war_factory':
      return 'vehicles';
    case 'airpad':
      return 'aircraft';
    case 'guardian_bay':
      return 'guardians';
    default:
      return 'drones';
  }
}

export function rangeSub(tiles: number): number {
  return tilesToSub(tiles);
}
