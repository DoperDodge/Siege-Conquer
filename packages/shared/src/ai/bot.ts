// One AI player (§24). Managers run on a fixed tick schedule, read only what the bot's team can see
// (own entities, visible enemies, last-known structure ghosts, explored ore) and act through ordinary
// commands that go through the same validation as a human's. Bot state lives here, outside the world, and
// every decision is a pure function of that state plus the world, so bot matches are deterministic.
//
// Managers (M1 scope, common units only):
//   commander  — one scouting trip during grace (finds gold and enemies), then parks by the work and assists.
//   economy    — power headroom, constructor drones, Harvesters, copper drills, Exchange top-ups.
//   build      — the faction's data-driven opening (data/ai.ts), then macro rules (more producers, turrets).
//   production — keeps factories busy with a composition target countered against what it has seen.
//   army       — muster → attack waves by army value → retreat; defends the base on threats.
//   scout      — after grace, one fast unit sweeps unexplored waypoints until an enemy base is known.
import { AI, ARMY_COUNTERS, ARMY_MIX, BOT_LEVELS, BUILD_ORDERS, FACTION_BUILD_ORDER, type BotLevelDef, type BuildCondition, type BuildStep } from '../data/ai';
import { factionStructureId, factionUnitId, hasStructureDef, structureDef, structureRole, unitDef, unitRole } from '../data/registry';
import { Ore } from '../data/terrain';
import type { MaterialId, UnitDef } from '../data/types';
import { isqrt, SUB_PER_TILE } from '../math/fixed';
import { coreBuildRadius } from '../sim/buildarea';
import type { Command } from '../sim/commands';
import { mainGridPower } from '../sim/grid';
import { exchangePrice } from '../sim/systems/economy';
import { costFor } from '../sim/resources';
import { produceBlocked, producersOf } from '../sim/systems/production';
import { missingRequirement } from '../sim/tech';
import type { Player, QueueCategory, Structure, Unit, World } from '../sim/types';
import { seenVeils, tileExplored, tileVisible } from '../sim/visibility';
import { teamSeesUnit } from '../sim/vision/query';
import { areEnemies, queueCategoryFor } from '../sim/world';
import { coreTile, findSpot, nodeSpotToward, type SpotQuery } from './base';

const T = 20; // ticks per second
const S = SUB_PER_TILE;

type ArmyMode = 'muster' | 'attack' | 'defend';

interface Known {
  id: number;
  def: string;
  owner: number;
  x: number;
  y: number;
}

export interface BotDebug {
  mode: ArmyMode;
  wave: number;
  step: number;
  goldKnown: boolean;
  enemyBase: boolean;
  actions: number;
}

const dist2 = (ax: number, ay: number, bx: number, by: number): number => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);

function isArmyDef(d: UnitDef): boolean {
  return d.weapons.length > 0 && !d.buildSpeed && !d.flags?.includes('harvester') && !d.flags?.includes('guardian') && !d.flags?.includes('commander');
}

function costOf(world: World, p: Player, defId: string): number {
  return costFor(world, p, 'unit', unitDef(defId)).cash;
}

export class Bot {
  readonly pid: number;
  readonly level: BotLevelDef;
  private readonly push: (c: Command) => void;
  private readonly stagger: number;
  private readonly order: BuildStep[];

  // APM bucket, in milli-actions.
  private tokens: number;
  private readonly tokenCap: number;
  private readonly refill: number;
  actions = 0;

  // Perception.
  private enemyUnits: Unit[] = [];
  private enemyStructs: Known[] = [];
  private gold: number[] = [];
  private goldAt = -1_000_000;
  private copperOre: number[] = [];
  private ironOre: number[] = [];
  private oreAt = -1_000_000;
  private seen = { air: false, armor: false, infantry: false };

  // Build.
  private step = 0;
  private failures = new Map<string, number>();
  private skipped = new Set<string>();
  private drillRetry = 0;

  // Commander.
  private cmdrMode: 'scout' | 'home' = 'scout';
  private cmdrTarget: { x: number; y: number } | null = null;
  private lastSteer = { fx: 0, fy: 0, at: -1_000_000 };
  private scoutVisited = new Set<number>();
  private tripStart = -1;
  private goldFoundAt = -1;

  // Army.
  private mode: ArmyMode = 'muster';
  private resumeAttack = false;
  private wave = 0;
  private launchValue = 0;
  private target: { x: number; y: number; id: number } | null = null;
  private lastOrder = new Map<number, number>();
  private threatSince = -1;
  private threatSeen = -1_000_000;
  private threat: { x: number; y: number } | null = null;
  private sweepVisited = new Set<number>();
  private waveIds = new Set<number>();
  /** Remembered enemy base positions (Core id → center), from veil edges and Core sightings. */
  private bases = new Map<number, { x: number; y: number }>();
  private scoutTarget: { x: number; y: number } | null = null;
  private goalKey = -1;
  private scoutId = 0;
  private rallied = new Map<number, number>();

  constructor(world: World, pid: number, push: (c: Command) => void) {
    this.pid = pid;
    const p = world.players[pid];
    this.level = BOT_LEVELS[p.botLevel] ?? BOT_LEVELS.normal;
    this.push = push;
    this.stagger = (pid * AI.staggerTicks) % this.level.thinkTicks;
    this.order = BUILD_ORDERS[FACTION_BUILD_ORDER[p.faction] ?? 'standard'] ?? BUILD_ORDERS.standard;
    this.tokenCap = Math.max(AI.minBurst, Math.floor((this.level.apm * AI.burstSec) / 60)) * 1000;
    this.tokens = this.tokenCap;
    this.refill = Math.floor((this.level.apm * 1000) / (60 * T));
  }

  get debug(): BotDebug {
    return { mode: this.mode, wave: this.wave, step: this.step, goldKnown: this.gold.length > 0, enemyBase: this.enemyStructs.length > 0 || this.bases.size > 0, actions: this.actions };
  }

  // ---------------------------------------------------------------------------------------- schedule
  tick(world: World): void {
    const p = world.players[this.pid];
    if (!p.alive || (world.phase !== 'grace' && world.phase !== 'live')) return;
    this.tokens = Math.min(this.tokenCap, this.tokens + this.refill);
    const t = world.tick + this.stagger;
    const think = this.level.thinkTicks;
    if (t % AI.steerTicks === 0) this.commander(world, p);
    if (t % think === 0) {
      this.perceive(world, p);
      this.armyManager(world, p);
    }
    if (t % (think * 2) === 0) {
      this.economy(world, p);
      this.build(world, p);
      this.production(world, p);
      this.scout(world, p);
    }
  }

  /** Issue a command if the APM budget allows (free: continuous inputs like commander flight). */
  private cmd(c: Command, free = false): boolean {
    if (!free) {
      if (this.tokens < 1000) return false;
      this.tokens -= 1000;
      this.actions++;
    }
    this.push(c);
    return true;
  }

  // ---------------------------------------------------------------------------------------- perception
  private perceive(world: World, p: Player): void {
    const team = p.team;
    this.enemyUnits = [];
    for (const u of world.units.values()) {
      if (u.owner < 0 || u.hp <= 0 || u.inside || !areEnemies(world, this.pid, u.owner)) continue;
      if (!teamSeesUnit(world, team, u, p.faction)) continue;
      this.enemyUnits.push(u);
      const d = unitDef(u.def);
      if (d.move === 'air' && d.weapons.length) this.seen.air = true;
      else if (d.armor === 'heavy') this.seen.armor = true;
      else if (d.armor === 'infantry' && d.weapons.length) this.seen.infantry = true;
    }
    this.enemyStructs = [];
    for (const [id, g] of world.vision[team].ghosts) {
      if (g.owner < 0 || !areEnemies(world, this.pid, g.owner) || g.state === 'plan') continue;
      const w = g.w ?? 1;
      const h = g.h ?? 1;
      this.enemyStructs.push({ id, def: g.def, owner: g.owner, x: g.tx * S + (w * S) / 2, y: g.ty * S + (h * S) / 2 });
    }
    // A Grace Veil edge gives a base away (§5.1): remember where it was once the veil drops.
    if (world.phase === 'grace') for (const v of seenVeils(world, team)) this.bases.set(v.coreId, { x: v.x, y: v.y });
    for (const k of this.enemyStructs) if (k.id === world.players[k.owner]?.coreId) this.bases.set(k.id, { x: k.x, y: k.y });
    if (world.tick - this.goldAt >= 5 * T) this.scanGold(world, team);
    if (world.tick - this.oreAt >= 10 * T) this.scanOre(world, p);
  }

  private scanGold(world: World, team: number): void {
    this.goldAt = world.tick;
    const out: number[] = [];
    const { ore, oreAmount } = world.map;
    for (let i = 0; i < ore.length; i++) if (ore[i] === Ore.Gold && oreAmount[i] > 0 && tileExplored(world, team, i)) out.push(i);
    this.gold = out;
  }

  private scanOre(world: World, p: Player): void {
    this.oreAt = world.tick;
    this.copperOre = [];
    this.ironOre = [];
    const area = p.buildable;
    if (!area) return;
    const { ore } = world.map;
    for (let i = 0; i < ore.length; i++) {
      if (!area[i] || !tileExplored(world, p.team, i)) continue;
      if (ore[i] === Ore.Copper) this.copperOre.push(i);
      else if (ore[i] === Ore.Iron) this.ironOre.push(i);
    }
  }

  private home(world: World): { x: number; y: number } | null {
    const c = world.structures.get(world.players[this.pid].coreId);
    return c ? { x: c.x, y: c.y } : null;
  }

  /** Where the fight is likely to come from: the nearest known enemy structure, else the map center. */
  private frontDir(world: World): { x: number; y: number } {
    const h = this.home(world)!;
    let best: Known | null = null;
    let bd = Infinity;
    for (const k of this.enemyStructs) {
      const d = dist2(h.x, h.y, k.x, k.y);
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    return best ? { x: best.x, y: best.y } : { x: (world.map.width * S) / 2, y: (world.map.height * S) / 2 };
  }

  /** Point `tiles` from the Core toward the front. */
  private toward(world: World, tiles: number, to = this.frontDir(world)): { x: number; y: number } {
    const h = this.home(world)!;
    const dx = to.x - h.x;
    const dy = to.y - h.y;
    const len = isqrt(dx * dx + dy * dy) || 1;
    const k = Math.min(len, tiles * S);
    return { x: h.x + Math.trunc((dx * k) / len), y: h.y + Math.trunc((dy * k) / len) };
  }

  private muster(world: World): { x: number; y: number } {
    return this.toward(world, AI.musterTiles);
  }

  // ---------------------------------------------------------------------------------------- commander
  private commander(world: World, p: Player): void {
    const u = world.units.get(p.commanderId);
    if (!u || u.hp <= 0) return;
    if (this.tripStart < 0) this.tripStart = world.tick;
    if (this.cmdrMode === 'scout') {
      // One trip during grace: out until gold is known (plus a short look around), or the time is up.
      const elapsed = world.tick - this.tripStart;
      if (this.gold.length > 0 && this.goldFoundAt < 0) this.goldFoundAt = world.tick;
      const lingered = this.goldFoundAt >= 0 && world.tick - this.goldFoundAt >= AI.cmdrLingerSec * T;
      if (world.phase !== 'grace' || elapsed >= AI.cmdrScoutSec * T || lingered) this.cmdrMode = 'home';
    }
    let target: { x: number; y: number } | null;
    if (this.cmdrMode === 'scout') {
      if (!this.cmdrTarget || dist2(u.x, u.y, this.cmdrTarget.x, this.cmdrTarget.y) <= (AI.cmdrArriveTiles * S) ** 2 || this.explored(world, p, this.cmdrTarget)) {
        if (this.cmdrTarget) this.scoutVisited.add(this.waypointKey(this.cmdrTarget));
        this.cmdrTarget = this.nextWaypoint(world, p, u.x, u.y, this.scoutVisited, true);
        if (!this.cmdrTarget) this.cmdrMode = 'home';
      }
      target = this.cmdrMode === 'scout' ? this.cmdrTarget : null;
    } else target = null;
    if (!target) target = this.workPoint(world, p);
    this.steer(world, u, target);
  }

  /** Commander rest point: the nearest outstanding plan to the Core (assist builds within 20 tiles), else the Core. */
  private workPoint(world: World, p: Player): { x: number; y: number } {
    const h = this.home(world)!;
    let best: Structure | null = null;
    let bd = Infinity;
    for (const s of world.structures.values()) {
      if (s.owner !== this.pid || (s.state !== 'plan' && s.state !== 'building')) continue;
      const d = dist2(h.x, h.y, s.x, s.y);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    if (!best) return { x: h.x, y: h.y + 4 * S };
    // Stand between the Core and the plan, 4 tiles short of it.
    const dx = best.x - h.x;
    const dy = best.y - h.y;
    const len = isqrt(dx * dx + dy * dy) || 1;
    const k = Math.max(0, len - 4 * S);
    void p;
    return { x: h.x + Math.trunc((dx * k) / len), y: h.y + Math.trunc((dy * k) / len) };
  }

  private steer(world: World, u: Unit, to: { x: number; y: number }): void {
    const dx = to.x - u.x;
    const dy = to.y - u.y;
    const arrive = AI.cmdrArriveTiles * S;
    let fx = 0;
    let fy = 0;
    if (dx * dx + dy * dy > arrive * arrive) {
      const m = Math.max(Math.abs(dx), Math.abs(dy)) || 1;
      fx = Math.trunc((dx * 1024) / m);
      fy = Math.trunc((dy * 1024) / m);
    }
    // Re-send only on a real change of direction (or to stop).
    const same = Math.abs(fx - this.lastSteer.fx) < 96 && Math.abs(fy - this.lastSteer.fy) < 96 && (fx !== 0 || fy !== 0) === (this.lastSteer.fx !== 0 || this.lastSteer.fy !== 0);
    if (same && world.tick - this.lastSteer.at < 2 * T) return;
    if (same && fx === 0 && fy === 0) return;
    this.lastSteer = { fx, fy, at: world.tick };
    this.cmd({ t: 'cmdr', fx, fy, boost: fx !== 0 && this.cmdrMode === 'scout', assist: true }, true);
  }

  // ---------------------------------------------------------------------------------------- waypoints
  private waypointKey(pt: { x: number; y: number }): number {
    const g = AI.scoutGridTiles * S;
    return Math.floor(pt.x / g) * 1024 + Math.floor(pt.y / g);
  }

  private explored(world: World, p: Player, pt: { x: number; y: number }): boolean {
    const tx = Math.floor(pt.x / S);
    const ty = Math.floor(pt.y / S);
    return tileExplored(world, p.team, ty * world.map.width + tx);
  }

  /**
   * Next waypoint on the scouting grid: unexplored, not visited, scored by closeness to `from` and (for a
   * search) distance from our own Core. Null when everything is explored.
   */
  private nextWaypoint(world: World, p: Player, fx: number, fy: number, visited: Set<number>, nearHomeFirst: boolean): { x: number; y: number } | null {
    const h = this.home(world);
    if (!h) return null;
    const g = AI.scoutGridTiles;
    const W = world.map.width;
    const H = world.map.height;
    const cx = (W * S) >> 1;
    const cy = (H * S) >> 1;
    let best: { x: number; y: number } | null = null;
    let bs = Infinity;
    for (let gy = 0; gy * g < H; gy++) {
      for (let gx = 0; gx * g < W; gx++) {
        const tx = Math.min(W - 3, Math.max(2, gx * g + (g >> 1)));
        const ty = Math.min(H - 3, Math.max(2, gy * g + (g >> 1)));
        const pt = { x: tx * S + S / 2, y: ty * S + S / 2 };
        if (visited.has(this.waypointKey(pt))) continue;
        // The commander maps unexplored ground; a search skips only what it can see right now.
        if (nearHomeFirst ? tileExplored(world, p.team, ty * W + tx) : tileVisible(world, p.team, ty * W + tx)) continue;
        const dFrom = isqrt(dist2(fx, fy, pt.x, pt.y));
        const dHome = isqrt(dist2(h.x, h.y, pt.x, pt.y));
        // Commander: nearest next, drifting toward the map center (resources and fights gather there).
        // Search: far from home first (that's where enemies are), then nearest.
        const score = nearHomeFirst ? dFrom + (isqrt(dist2(cx, cy, pt.x, pt.y)) >> 1) : (dFrom >> 1) - dHome;
        if (score < bs) {
          bs = score;
          best = pt;
        }
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------------------- spending
  /** Cash and materials already promised to plans and queued items (paid as they progress). */
  private committed(world: World, p: Player): { cash: number; mats: Record<string, number> } {
    let cash = 0;
    const mats: Record<string, number> = {};
    for (const s of world.structures.values()) {
      if (s.owner !== this.pid || (s.state !== 'plan' && s.state !== 'building')) continue;
      const c = costFor(world, p, 'structure', structureDef(s.def));
      cash += Math.max(0, c.cash - s.spentCash);
      for (const [m, v] of Object.entries(c.mats)) mats[m] = (mats[m] ?? 0) + Math.max(0, (v as number) - ((s.spentMat as Record<string, number>)[m] ?? 0));
    }
    for (const cat of Object.keys(p.queues) as QueueCategory[]) {
      for (const it of p.queues[cat].items) {
        const c = costFor(world, p, 'unit', unitDef(it.def));
        cash += Math.max(0, c.cash - it.paidCash);
      }
    }
    return { cash, mats };
  }

  /** Can we start something costing `defId` now without starving what's already promised? */
  private affordable(world: World, p: Player, kind: 'unit' | 'structure', defId: string, reserve = 0): boolean {
    const c = costFor(world, p, kind, kind === 'unit' ? unitDef(defId) : structureDef(defId));
    const com = this.committed(world, p);
    if (p.cash - com.cash - reserve < c.cash) return false;
    for (const [m, v] of Object.entries(c.mats)) {
      if ((p.materials as Record<string, number>)[m] - (com.mats[m] ?? 0) < (v as number)) return false;
    }
    return true;
  }

  private plansOut(world: World): number {
    let n = 0;
    for (const s of world.structures.values()) if (s.owner === this.pid && (s.state === 'plan' || s.state === 'building')) n++;
    return n;
  }

  private countStructs(world: World, role: string): number {
    let n = 0;
    for (const s of world.structures.values()) if (s.owner === this.pid && s.state !== 'selling' && structureRole(s.def) === role) n++;
    return n;
  }

  private pendingRole(world: World, role: string): boolean {
    for (const s of world.structures.values()) if (s.owner === this.pid && (s.state === 'plan' || s.state === 'building') && structureRole(s.def) === role) return true;
    return false;
  }

  private countActive(world: World, role: string): number {
    let n = 0;
    for (const s of world.structures.values()) if (s.owner === this.pid && s.state === 'active' && structureRole(s.def) === role) n++;
    return n;
  }

  private countUnits(world: World, p: Player, role: string): number {
    let n = 0;
    for (const u of world.units.values()) if (u.owner === this.pid && u.hp > 0 && unitRole(u.def) === role) n++;
    for (const cat of Object.keys(p.queues) as QueueCategory[]) for (const it of p.queues[cat].items) if (unitRole(it.def) === role) n++;
    return n;
  }

  // ---------------------------------------------------------------------------------------- economy
  private economy(world: World, p: Player): void {
    // Power headroom: current + planned demand (and the next opening structure) vs. generation.
    const pw = mainGridPower(world, this.pid);
    let demand = pw.demand;
    let gen = pw.gen;
    for (const s of world.structures.values()) {
      if (s.owner !== this.pid || (s.state !== 'plan' && s.state !== 'building')) continue;
      const d = structureDef(s.def);
      demand += (d.powerUse ?? 0) * 1000;
      if (typeof d.powerGen === 'number') gen += Math.floor((d.powerGen * 1000 * AI.plannedGenPct) / 100);
    }
    const next = this.nextStructureStep(world, p);
    if (next) demand += (structureDef(next).powerUse ?? 0) * 1000;
    if (demand + AI.powerHeadroom * 1000 > gen && this.plansOut(world) < this.level.maxPlans + 1) {
      const wind = factionStructureId(p.faction, 'wind_turbine');
      const comb = factionStructureId(p.faction, 'combustion_generator');
      const pick = this.affordable(world, p, 'structure', wind) ? wind : p.materials.coal > 40_000 && this.affordable(world, p, 'structure', comb) ? comb : null;
      if (pick && this.place(world, p, pick, 'core')) return;
    }
    // Constructor drones.
    const drone = factionUnitId(p.faction, 'constructor_drone');
    if (this.step > 1 && this.countUnits(world, p, 'constructor_drone') < AI.drones && !produceBlocked(world, p, drone) && this.affordable(world, p, 'unit', drone, this.reserve(world, p))) {
      this.cmd({ t: 'produce', def: drone, count: 1 });
    }
    // Harvesters: per Refinery, once gold is known.
    const refineries = this.countActive(world, 'refinery');
    if (refineries > 0 && this.gold.length > 0) {
      const want = Math.min(AI.maxHarvesters, refineries * AI.harvestersPerRefinery);
      const hv = factionUnitId(p.faction, 'harvester');
      if (this.countUnits(world, p, 'harvester') < want && !produceBlocked(world, p, hv) && this.affordable(world, p, 'unit', hv)) this.cmd({ t: 'produce', def: hv, count: 1 });
    }
    // Drills on copper (and iron) ore inside the Build Area.
    const drill = factionStructureId(p.faction, 'mechanical_drill');
    if (world.tick >= this.drillRetry && this.countStructs(world, 'mechanical_drill') < AI.maxDrills && this.plansOut(world) < this.level.maxPlans && this.affordable(world, p, 'structure', drill)) {
      const ore = this.copperOre.length && p.materials.copper < 400_000 ? Ore.Copper : this.ironOre.length && p.materials.iron < 200_000 ? Ore.Iron : 0;
      if (ore) {
        const tiles = ore === Ore.Copper ? this.copperOre : this.ironOre;
        const h = coreTile(world, this.pid)!;
        let bi = tiles[0];
        let bd = Infinity;
        for (const i of tiles) {
          const d = dist2(i % world.map.width, Math.floor(i / world.map.width), h.tx, h.ty);
          if (d < bd) {
            bd = d;
            bi = i;
          }
        }
        if (!this.placeAt(world, p, drill, { ax: bi % world.map.width, ay: Math.floor(bi / world.map.width), maxR: 6, ore, minOre: AI.drillMinOre }) && !this.pendingRole(world, 'power_node')) {
          this.drillRetry = world.tick + AI.drillRetrySec * T;
        }
      }
    }
    // Exchange top-ups: materials to their stock targets (plus what plans still need), if cash floats.
    if (this.countActive(world, 'exchange') > 0) {
      const com = this.committed(world, p);
      const free = p.cash - com.cash;
      for (const [mat, target] of Object.entries(AI.stockTargets)) {
        if (free <= AI.exchangeMinCash * 1000) break;
        const have = (p.materials as Record<string, number>)[mat] - (com.mats[mat] ?? 0);
        const want = Math.floor((target * 1000 - have) / 1000);
        if (want <= 0) continue;
        const price = exchangePrice(mat as MaterialId, true);
        if (price === null) continue;
        const n = Math.min(want, Math.floor((free - AI.exchangeMinCash * 1000) / price));
        if (n > 0 && this.cmd({ t: 'exchange', material: mat as MaterialId, amount: n, buy: true })) break;
      }
    }
  }

  /**
   * Cash held back for the next opening structure, so army production doesn't starve the build order.
   * In the live phase the bot first keeps a minimum army at home.
   */
  private reserve(world: World, p: Player): number {
    const next = this.nextStructureStep(world, p);
    if (!next) return 0;
    if (world.phase === 'live' && this.armyValue(world, p, this.armyUnits(world)) < AI.minDefenseValue) return 0;
    return costFor(world, p, 'structure', structureDef(next)).cash;
  }

  // ---------------------------------------------------------------------------------------- build
  private condition(world: World, p: Player, c: BuildCondition): boolean {
    if (c === 'gold_far') return this.goldFar(world, p);
    if (c === 'enemy_air_seen') return this.seen.air;
    if (c === 'enemy_armor_seen') return this.seen.armor;
    return this.copperOre.length === 0;
  }

  /** Flatten the opening at the current knowledge (branches resolve when their condition holds). */
  private steps(world: World, p: Player): BuildStep[] {
    const out: BuildStep[] = [];
    const walk = (list: BuildStep[]) => {
      for (const s of list) {
        if ('when' in s) {
          if (this.condition(world, p, s.when)) walk(s.then);
        } else out.push(s);
      }
    };
    walk(this.order);
    return out;
  }

  /** The first unmet structure step of the opening (faction def id), or null. */
  private nextStructureStep(world: World, p: Player): string | null {
    for (const s of this.steps(world, p)) {
      if (!('s' in s)) continue;
      const id = factionStructureId(p.faction, s.s);
      if (this.skipped.has(id) || !hasStructureDef(id)) continue;
      if (this.countStructs(world, structureRole(id)) < (s.n ?? 1)) return id;
    }
    return null;
  }

  private build(world: World, p: Player): void {
    const steps = this.steps(world, p);
    let i = 0;
    for (; i < steps.length; i++) {
      const s = steps[i];
      if ('u' in s) {
        const id = factionUnitId(p.faction, s.u);
        if (this.countUnits(world, p, unitRole(id)) < (s.n ?? 1) && !produceBlocked(world, p, id) && this.affordable(world, p, 'unit', id)) this.cmd({ t: 'produce', def: id, count: 1 });
        continue; // unit steps never block the opening
      }
      if (!('s' in s)) continue;
      const id = factionStructureId(p.faction, s.s);
      if (this.skipped.has(id) || !hasStructureDef(id)) continue;
      if (this.countStructs(world, structureRole(id)) >= (s.n ?? 1)) continue;
      if (this.plansOut(world) >= this.level.maxPlans) break;
      if (missingRequirement(world, p, structureDef(id), 'structure')) break; // wait for its prerequisite
      if (!this.affordable(world, p, 'structure', id)) break;
      if (s.s === 'refinery' && this.gold.length === 0 && world.tick - world.touchdownTick < AI.refineryWaitSec * T) break; // let the scout find gold first
      if (s.near === 'gold' && this.pendingRole(world, 'core_tower')) break; // the tower's area isn't there yet
      this.place(world, p, id, s.near ?? 'core');
      break;
    }
    this.step = i;
    if (i < steps.length) return;
    this.macro(world, p);
  }

  /** After the opening: spend floating cash on more producers and turrets. */
  private macro(world: World, p: Player): void {
    if (this.plansOut(world) >= this.level.maxPlans) return;
    const free = p.cash - this.committed(world, p).cash;
    if (free < AI.floatCash * 1000) return;
    const wf = factionStructureId(p.faction, 'war_factory');
    const rax = factionStructureId(p.faction, 'barracks');
    const spark = factionStructureId(p.faction, 'spark');
    if (this.countStructs(world, 'war_factory') < AI.maxFactories && this.affordable(world, p, 'structure', wf)) this.place(world, p, wf, 'core');
    else if (this.countStructs(world, 'barracks') < AI.maxBarracks && this.affordable(world, p, 'structure', rax)) this.place(world, p, rax, 'core');
    else if (hasStructureDef(spark) && this.countStructs(world, 'spark') < AI.turrets && this.affordable(world, p, 'structure', spark)) this.place(world, p, spark, 'front');
  }

  /** Place a structure near an anchor kind, extending the node chain when the Grid doesn't reach. */
  private place(world: World, p: Player, defId: string, near: 'gold' | 'core' | 'front'): boolean {
    const h = coreTile(world, this.pid);
    if (!h) return false;
    const radius = Math.max(4, Math.floor(coreBuildRadius(world, this.pid)) - 1);
    const g = near === 'gold' ? this.nearestGold(world) : null;
    if (g) {
      // Spiral out from the vein itself: the first valid spot is the one closest to the gold that the
      // Build Area (Core or Core Towers) allows.
      const reach = isqrt(dist2(g.tx, g.ty, h.tx, h.ty)) + 4;
      return this.placeAt(world, p, defId, { ax: g.tx, ay: g.ty, maxR: Math.max(radius, reach) });
    }
    let ax = h.tx;
    let ay = h.ty;
    if (near !== 'core') {
      const f = this.toward(world, AI.frontTiles);
      ax = Math.floor(f.x / S);
      ay = Math.floor(f.y / S);
    }
    return this.placeAt(world, p, defId, { ax, ay, maxR: radius });
  }

  /** The known gold tile nearest the Core. */
  private nearestGold(world: World): { tx: number; ty: number } | null {
    const h = coreTile(world, this.pid);
    if (!h || !this.gold.length) return null;
    const W = world.map.width;
    let bi = this.gold[0];
    let bd = Infinity;
    for (const i of this.gold) {
      const d = dist2(i % W, Math.floor(i / W), h.tx, h.ty);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    return { tx: bi % W, ty: Math.floor(bi / W) };
  }

  /** Is the nearest known gold out of the Build Area's reach (no buildable tile within goldReachTiles)? */
  private goldFar(world: World, p: Player): boolean {
    const g = this.nearestGold(world);
    if (!g || !p.buildable) return false;
    const r = AI.goldReachTiles;
    const W = world.map.width;
    const H = world.map.height;
    for (let y = Math.max(0, g.ty - r); y <= Math.min(H - 1, g.ty + r); y++) {
      for (let x = Math.max(0, g.tx - r); x <= Math.min(W - 1, g.tx + r); x++) if (p.buildable[y * W + x]) return false;
    }
    return true;
  }

  private placeAt(world: World, p: Player, defId: string, q: SpotQuery): boolean {
    const r = findSpot(world, this.pid, defId, q);
    if (r.spot) {
      this.failures.delete(defId);
      return this.cmd({ t: 'plan_add', plans: [{ def: defId, tx: r.spot.tx, ty: r.spot.ty, rot: r.spot.rot }] });
    }
    if (r.why === 'grid') {
      const node = factionStructureId(p.faction, 'power_node');
      // The chain grows from the existing Grid toward the anchor, so search out to the base.
      const h = coreTile(world, this.pid)!;
      const reach = isqrt(dist2(q.ax, q.ay, h.tx, h.ty)) + Math.floor(coreBuildRadius(world, this.pid));
      const n = nodeSpotToward(world, this.pid, node, q.ax, q.ay, Math.max(q.maxR, reach));
      if (n && this.affordable(world, p, 'structure', node)) return this.cmd({ t: 'plan_add', plans: [{ def: node, tx: n.tx, ty: n.ty, rot: 0 }] });
    }
    const f = (this.failures.get(defId) ?? 0) + 1;
    this.failures.set(defId, f);
    if (f >= AI.placeFailLimit) this.skipped.add(defId);
    return false;
  }

  // ---------------------------------------------------------------------------------------- production
  private production(world: World, p: Player): void {
    const muster = this.muster(world);
    for (const cat of ['infantry', 'vehicles'] as const) {
      const producers = producersOf(world, this.pid, cat);
      if (!producers.length) continue;
      // Rally new factories (and all of them when the muster point moves) to the muster point.
      for (const s of producers) {
        const key = this.waypointKey(muster);
        if (this.rallied.get(s.id) !== key && this.cmd({ t: 'rally', ids: [s.id], x: muster.x, y: muster.y })) this.rallied.set(s.id, key);
      }
      if (p.queues[cat].items.length >= this.level.queueDepth * producers.length) continue;
      const pick = this.pickUnit(world, p, cat);
      if (!pick) continue;
      if (p.supplyUsed + (unitDef(pick).supply ?? 0) > p.supplyCap) continue;
      if (!this.affordable(world, p, 'unit', pick, this.reserve(world, p))) continue;
      this.cmd({ t: 'produce', def: pick, count: 1 });
    }
  }

  /** The unit (faction id) whose share of the army is furthest below its composition weight. */
  private pickUnit(world: World, p: Player, cat: 'infantry' | 'vehicles'): string | null {
    const weights = new Map<string, number>();
    for (const [id, w] of ARMY_MIX[cat]) weights.set(id, w);
    for (const c of ARMY_COUNTERS) {
      if (!this.seen[c.seen]) continue;
      for (const [id, w] of c.add) if (queueCategoryFor(factionUnitId(p.faction, id)) === cat) weights.set(id, (weights.get(id) ?? 0) + w);
    }
    let total = 0;
    let wsum = 0;
    const counts = new Map<string, number>();
    for (const id of weights.keys()) {
      const n = this.countUnits(world, p, id);
      counts.set(id, n);
      total += n;
      wsum += weights.get(id)!;
    }
    let best: string | null = null;
    let bestDeficit = -Infinity;
    for (const [id, w] of weights) {
      const fid = factionUnitId(p.faction, id);
      if (produceBlocked(world, p, fid)) continue;
      const deficit = w * (total + 1) - counts.get(id)! * wsum;
      if (deficit > bestDeficit) {
        bestDeficit = deficit;
        best = fid;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------------------- army
  private armyUnits(world: World): Unit[] {
    const out: Unit[] = [];
    for (const u of world.units.values()) {
      if (u.owner !== this.pid || u.hp <= 0 || u.inside || u.isCommander || u.id === this.scoutId) continue;
      if (isArmyDef(unitDef(u.def))) out.push(u);
    }
    return out;
  }

  private armyValue(world: World, p: Player, units: Unit[]): number {
    let v = 0;
    for (const u of units) v += costOf(world, p, u.def);
    return Math.floor(v / 1000);
  }

  private centroid(units: Unit[]): { x: number; y: number } {
    let x = 0;
    let y = 0;
    for (const u of units) {
      x += u.x;
      y += u.y;
    }
    return { x: Math.trunc(x / units.length), y: Math.trunc(y / units.length) };
  }

  private nearestThreat(world: World): { x: number; y: number } | null {
    const r2 = (AI.defendTiles * S) ** 2;
    let best: Unit | null = null;
    let bd = Infinity;
    const h = this.home(world)!;
    for (const e of this.enemyUnits) {
      let near = false;
      for (const s of world.structures.values()) {
        if (s.owner !== this.pid || s.state === 'plan') continue;
        if (dist2(e.x, e.y, s.x, s.y) <= r2) {
          near = true;
          break;
        }
      }
      if (!near) continue;
      const d = dist2(e.x, e.y, h.x, h.y);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best ? { x: best.x, y: best.y } : null;
  }

  private armyManager(world: World, p: Player): void {
    const units = this.armyUnits(world);
    // Threat detection with the level's reaction delay.
    const threat = this.nearestThreat(world);
    if (threat) {
      if (this.threatSince < 0) this.threatSince = world.tick;
      this.threatSeen = world.tick;
      this.threat = threat;
    } else if (world.tick - this.threatSeen > AI.calmSec * T) {
      this.threatSince = -1;
      this.threat = null;
    }
    const react = Math.round(this.level.reactionSec * T);
    if (this.threat && this.threatSince >= 0 && world.tick - this.threatSince >= react && this.mode !== 'defend') {
      this.resumeAttack = this.mode === 'attack';
      this.mode = 'defend';
      this.lastOrder.clear();
    }
    if (this.mode === 'defend' && !this.threat) {
      this.mode = this.resumeAttack && this.waveIds.size ? 'attack' : 'muster';
      this.goalKey = -1;
      this.lastOrder.clear();
    }
    if (!units.length) {
      this.waveIds.clear();
      return;
    }
    // The wave: units sent together; units built during an attack gather at the muster point and join as a
    // reinforcement group once there are enough of them (so nothing trickles into the enemy one by one).
    for (const id of [...this.waveIds]) {
      const u = world.units.get(id);
      if (!u || u.hp <= 0 || u.owner !== this.pid) this.waveIds.delete(id);
    }
    const wave = units.filter((u) => this.waveIds.has(u.id));
    const home = units.filter((u) => !this.waveIds.has(u.id));
    const m = this.muster(world);

    if (this.mode === 'muster') {
      const value = this.armyValue(world, p, units);
      const need = Math.min(this.level.maxWave, this.level.firstWave + this.wave * this.level.waveStep);
      const maxed = p.supplyUsed * 100 >= p.supplyCap * AI.maxedSupplyPct;
      if (world.phase === 'live' && (value >= need || maxed)) this.launch(world, p, units);
    } else if (this.mode === 'attack') {
      const value = this.armyValue(world, p, wave);
      if (!wave.length || value * 100 < this.launchValue * this.level.retreatPct) {
        this.mode = 'muster';
        this.wave = Math.min(AI.maxWaves, this.wave + 1);
        this.target = null;
        this.lastOrder.clear();
        this.waveIds.clear();
        if (wave.length) this.cmd({ t: 'move', units: wave.map((u) => u.id), x: m.x, y: m.y, formation: true });
        return;
      }
      // Reinforcements: a gathered group at the muster point joins the wave.
      const gathered = home.filter((u) => dist2(u.x, u.y, m.x, m.y) <= (AI.gatherTiles * S) ** 2);
      if (gathered.length && this.armyValue(world, p, gathered) >= AI.reinforceValue) {
        for (const u of gathered) this.waveIds.add(u.id);
        this.launchValue += this.armyValue(world, p, gathered);
        this.goalKey = -1; // send the group with a fresh order
      }
    }

    if (this.mode === 'defend') {
      this.orderGroup(world, units, this.threat!, false);
      return;
    }
    if (this.mode === 'attack') {
      const attackers = units.filter((u) => this.waveIds.has(u.id));
      const goal = this.attackGoal(world, p, attackers);
      // Micro: pull badly hurt units back to the muster point (they rejoin with the next group).
      if (this.level.micro) {
        const hurt = attackers.filter((u) => u.hp * 100 < u.maxHp * AI.pullBackPct);
        if (hurt.length && this.cmd({ t: 'move', units: hurt.map((u) => u.id), x: m.x, y: m.y, force: true })) {
          for (const u of hurt) this.waveIds.delete(u.id);
        }
      }
      this.orderGroup(world, attackers.filter((u) => this.waveIds.has(u.id)), goal, true);
      this.orderGroup(world, units.filter((u) => !this.waveIds.has(u.id)), m, false);
      return;
    }
    this.orderGroup(world, units, m, false);
  }

  /** Launch an attack wave with every army unit. */
  private launch(world: World, p: Player, units: Unit[]): void {
    this.mode = 'attack';
    this.waveIds = new Set(units.map((u) => u.id));
    this.launchValue = this.armyValue(world, p, units);
    this.target = null;
    this.goalKey = -1;
    this.lastOrder.clear();
  }

  /**
   * Point a group at `goal` with attack-move. A new goal goes to the whole group as one formation order
   * (it marches at its slowest unit's speed); afterwards only units that went idle away from it are re-sent.
   */
  private orderGroup(world: World, units: Unit[], goal: { x: number; y: number }, group: boolean): void {
    if (!units.length) return;
    const key = this.waypointKey(goal) * 4 + (group ? 1 : 0);
    if (group && key !== this.goalKey) {
      if (this.cmd({ t: 'move', units: units.map((u) => u.id), x: goal.x, y: goal.y, attackMove: true, formation: true })) {
        this.goalKey = key;
        for (const u of units) this.lastOrder.set(u.id, world.tick);
      }
      return;
    }
    const reorder = AI.reorderSec * T;
    const slack = (group ? 3 : AI.gatherTiles) * S;
    const send: number[] = [];
    for (const u of units) {
      const last = this.lastOrder.get(u.id) ?? -1_000_000;
      if (world.tick - last < reorder) continue;
      const idle = !u.order && u.queue.length === 0;
      const far = dist2(u.x, u.y, goal.x, goal.y) > slack * slack;
      const onGoal = u.order?.k === 'move' && dist2(u.order.x, u.order.y, goal.x, goal.y) <= (6 * S) ** 2;
      if (far && (idle || (!onGoal && !u.targetId && u.order?.k !== 'attack'))) send.push(u.id);
    }
    if (send.length && this.cmd({ t: 'move', units: send, x: goal.x, y: goal.y, attackMove: true })) {
      for (const id of send) this.lastOrder.set(id, world.tick);
    }
  }

  /** Attack goal: the known enemy structure nearest the army; else visible enemies; else a search sweep. */
  private attackGoal(world: World, p: Player, units: Unit[]): { x: number; y: number } {
    const c = this.centroid(units);
    if (this.target && this.enemyStructs.some((k) => k.id === this.target!.id)) return this.target;
    let best: Known | null = null;
    let bd = Infinity;
    for (const k of this.enemyStructs) {
      const d = dist2(c.x, c.y, k.x, k.y);
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    if (best) {
      this.target = { x: best.x, y: best.y, id: best.id };
      return this.target;
    }
    // Enemy units close to the wave.
    let eu: Unit | null = null;
    bd = (AI.engageTiles * S) ** 2;
    for (const e of this.enemyUnits) {
      const d = dist2(c.x, c.y, e.x, e.y);
      if (d < bd) {
        bd = d;
        eu = e;
      }
    }
    if (eu) {
      this.target = null;
      return { x: eu.x, y: eu.y };
    }
    // Remembered bases: go there; forget one the wave reached without finding anything.
    let base: { x: number; y: number } | null = null;
    bd = Infinity;
    for (const [id, b] of [...this.bases]) {
      const d = dist2(c.x, c.y, b.x, b.y);
      if (d <= (AI.baseForgetTiles * S) ** 2) {
        this.bases.delete(id);
        continue;
      }
      if (d < bd) {
        bd = d;
        base = b;
      }
    }
    if (base) {
      this.target = { x: base.x, y: base.y, id: -1 };
      return this.target;
    }
    // Sweep: keep the current sweep point until the army gets there.
    if (this.target && this.target.id === 0 && dist2(c.x, c.y, this.target.x, this.target.y) > (8 * S) ** 2) return this.target;
    if (this.target && this.target.id === 0) this.sweepVisited.add(this.waypointKey(this.target));
    const wp = this.nextWaypoint(world, p, c.x, c.y, this.sweepVisited, false) ?? this.staleWaypoint(world, c);
    this.target = { x: wp.x, y: wp.y, id: 0 };
    return this.target;
  }

  /** Every waypoint explored and still no enemy: revisit, farthest from home first. */
  private staleWaypoint(world: World, from: { x: number; y: number }): { x: number; y: number } {
    this.sweepVisited.clear();
    const h = this.home(world)!;
    const W = world.map.width * S;
    const H = world.map.height * S;
    const corners = [
      { x: 8 * S, y: 8 * S },
      { x: W - 8 * S, y: 8 * S },
      { x: 8 * S, y: H - 8 * S },
      { x: W - 8 * S, y: H - 8 * S },
      { x: W / 2, y: H / 2 },
    ];
    let best = corners[0];
    let bs = -Infinity;
    for (const pt of corners) {
      const s = dist2(h.x, h.y, pt.x, pt.y) - dist2(from.x, from.y, pt.x, pt.y);
      if (s > bs) {
        bs = s;
        best = pt;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------------------- scout
  private scout(world: World, p: Player): void {
    if (world.phase !== 'live') return;
    let u = this.scoutId ? world.units.get(this.scoutId) : undefined;
    if (this.enemyStructs.length || this.bases.size) {
      this.scoutId = 0; // a base is known: the scout rejoins the army
      return;
    }
    if (!u || u.hp <= 0) {
      // Fastest idle army unit becomes the scout.
      let best: Unit | undefined;
      for (const o of this.armyUnits(world)) if (!best || o.speed > best.speed || (o.speed === best.speed && o.id < best.id)) best = o;
      if (!best) return;
      this.scoutId = best.id;
      u = best;
    }
    if (u.order) return;
    if (this.scoutTarget) this.sweepVisited.add(this.waypointKey(this.scoutTarget));
    const wp = this.nextWaypoint(world, p, u.x, u.y, this.sweepVisited, false) ?? this.staleWaypoint(world, u);
    if (this.cmd({ t: 'move', units: [u.id], x: wp.x, y: wp.y })) this.scoutTarget = wp;
  }
}

export function botDefFor(world: World, pid: number): BotLevelDef {
  return BOT_LEVELS[world.players[pid].botLevel] ?? BOT_LEVELS.normal;
}
