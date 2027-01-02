// One AI player (§24). Managers run on a fixed tick schedule, read only what the bot's team can see
// (own entities, visible enemies, last-known structure ghosts, explored ore as last seen) and act through
// ordinary commands that go through the same validation as a human's. Bot state lives here, outside the world,
// and every decision is a pure function of that state plus the world, so bot matches are deterministic.
//
// Managers (M1 scope, common units only):
//   threat     — every tick: enemies its team sees near its structures; defends exactly `reactionSec` later.
//   commander  — trips for gold (at the start, and when the home veins run low) and for Grace Veils (just before
//                the grace period ends); otherwise parks by the work and assists. Mines copper/iron itself when
//                the bot is starved of a material and has no Exchange, and gold when there is nothing to build.
//   economy    — power headroom, constructor drones, Harvesters, drills, Exchange top-ups, Grid re-links.
//   build      — the faction's data-driven opening (data/ai.ts), then its growth list (more producers, tech, turrets);
//                cancels plans stranded outside the Build Area and learns from rejected plans.
//   production — keeps factories busy with a composition target countered against what it has seen.
//   intel      — where the enemies' Cores are (ai/intel.ts): seen Cores and veils, Locator pings, Battle Smoke.
//   errands    — squads for caches and Relics, Relic Sites, Engineers for Derricks, the commander for Core Vaults
//                (ai/errands.ts).
//   relics     — one of the two it holds, when its moment has come (ai/relics.ts).
//   survival   — out of a base that can't be held with the Core (Relaunch), sold for what it still brings; without a Core,
//                to a Derelict Core and a fresh start there; what a raid brought down goes up again at the same spots
//                (ai/survive.ts, ai/spots.ts).
//   army       — muster → attack waves by army value (sooner when others fight nearby) → retreat when the odds or the
//                losses say so; goes for the best located enemy, searches its ping circle, shoots at the Core once
//                the defenders are few; reserves follow as groups. Raiders at home are the guard's job, and the
//                wave's only if that is too weak. Hurt units go to a Repair Depot.
//   scout      — after grace, one fast unit looks for the next target's exact spot: inside its ping circle, near
//                Battle Smoke, else over unexplored waypoints.
import { AI, type ArmyCategory, ARMY_COUNTERS, ARMY_MIX, type ArmyMix, BOT_LEVELS, BUILD_ORDERS, DENSE_ARMY, FACTION_BUILD_ORDER, FACTION_MIX, GROWTH, type BotLevelDef, type BuildCondition, type BuildStep, type GrowthStep } from '../data/ai';
import { entityIs } from '../data/classes';
import { COMMANDER, CORE_SIZE, DEFENSES, HEAL_HP_COUNTED } from '../data/constants';
import { factionDef, factionStructureId, factionUnitId, hasStructureDef, rosterFor, structureDef, structureRole, structuresFor, unitDef, unitRole } from '../data/registry';
import { Ore } from '../data/terrain';
import type { MaterialId } from '../data/types';
import { isqrt, SUB_PER_TILE, TICK_RATE } from '../math/fixed';
import { abilityCooldownLeft } from '../sim/abilities';
import { coreBuildRadius, footprintInArea } from '../sim/buildarea';
import { relaunchClosed, relaunchCost, relaunchDescending } from '../sim/royale/relaunch';
import type { Command } from '../sim/commands';
import { staysPut } from '../sim/deploy';
import { mainGridPower, nodeRangeOf, onMainGrid } from '../sim/grid';
import { footprintOf, needsGrid, nodeReaches } from '../sim/placerules';
import { exchangePrice, marketOf } from '../sim/exchange';
import { coreUpgradeBlocked, coreUpgradeCost } from '../sim/systems/construction';
import { goldTiles } from '../sim/systems/harvest';
import { coreRadius } from '../sim/systems/matchflow';
import { costFor } from '../sim/resources';
import { produceBlocked, producersOf } from '../sim/systems/production';
import { missingRequirement } from '../sim/tech';
import { modifyStat, traitParams } from '../sim/traits';
import { dist2ToTarget } from '../sim/targeting';
import type { Entity, Player, QueueCategory, Structure, Unit, World } from '../sim/types';
import { seenVeils, tileExplored, tileVisible } from '../sim/visibility';
import { teamSeesUnit } from '../sim/vision/query';
import { areEnemies, queueCategoryFor } from '../sim/world';
import { antiAirOf, armyValue, canHit, costOf, dpsOf, fightLossPct, groundRange, inReach, isArmyDef, isEscort, isGuardDef, onlyHitsAir, rangeOn, type Sight, strength, strengthOn, turretDpsOn, turretWorth } from './army';
import { coreTile, findSpot, nodeSpotToward, type Spot, spotOpen, type SpotQuery, type TileSet, withMargin } from './base';
import { newErrands, pickJob, runErrands, updateKnown, wantsEngineer, type Crew, type Errands, type KnownPickup } from './errands';
import { billFor, type Bill } from './growth';
import { type Circle, type Fix, isExact, nearestSmoke, newIntel, pickFoe, searchPoint, updateIntel } from './intel';
import { relicUse } from './relics';
import { dropSpot, dropTimes, relaunchSpot } from './spots';
import { reaches, setUps } from './setups';
import { antiAir, fireSale, followers, refuge, wayAround, within } from './survive';

const T = TICK_RATE;
const S = SUB_PER_TILE;

type ArmyMode = 'muster' | 'attack' | 'defend';

interface Known {
  id: number;
  def: string;
  owner: number;
  x: number;
  y: number;
}

const ARMY_CATEGORIES = Object.keys(ARMY_MIX) as ArmyCategory[];

/** Known gold tiles that belong together. */
interface Vein {
  n: number;
  /** Its tile nearest the Core, and that tile's squared distance (tiles) to it. */
  tx: number;
  ty: number;
  d2: number;
}

/** Why the commander is out: gold for the Harvesters, or the enemies' Grace Veils. */
type Trip = 'gold' | 'veil';

/** A plan_add the bot sent; checked on the next build pass (a rejected one teaches it those tiles are taken). */
interface SentPlan {
  def: string;
  tx: number;
  ty: number;
  rot: number;
}

/** Enemies in one place: their fighters, and what their turrets are worth against the group in question ($). */
interface Force {
  foes: Sight[];
  turrets: number;
}

/** What a wave does in an enemy base: `siegePlan`. */
interface SiegePlan {
  to: Known;
  race: boolean;
  fight: boolean;
  foes: Sight[];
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

/** Materials the commander can fall back to mining when the bot has no other source. */
const MINE_ORE: Record<string, number> = { copper: Ore.Copper, iron: Ore.Iron };

/** Attack goals that aren't a structure (`target.id`): a place to look, and a fight between others. */
const PLACE = 0;
const SMOKE = -1;

export class Bot {
  readonly pid: number;
  readonly level: BotLevelDef;
  private readonly push: (c: Command) => void;
  private readonly stagger: number;
  private readonly order: BuildStep[];
  /** Structure ids this faction may build (registry rules, incl. faction exclusions). */
  private readonly canBuild: ReadonlySet<string>;

  // APM bucket, in milli-actions.
  private tokens: number;
  private readonly tokenCap: number;
  private readonly refill: number;
  actions = 0;

  // Perception.
  private enemyUnits: Unit[] = [];
  private enemyStructs: Known[] = [];
  private gold: number[] = [];
  /** The same tiles as veins, nearest the Core first. */
  private veins: Vein[] = [];
  private goldAt = -1_000_000;
  /** Gold tiles as the team last saw them (true = had gold); unseen-since-start tiles use the public start map. */
  private readonly goldMem = new Map<number, boolean>();
  private readonly goldAtStart: ReadonlySet<number>;
  private copperOre: number[] = [];
  private ironOre: number[] = [];
  private oreAt = -1_000_000;
  /** Copper / iron ore tiles of the whole map (ore types are public map data), cached per map version. */
  private oreTiles: { version: number; copper: number[]; iron: number[] } | null = null;
  private seen = { air: false, armor: false, infantry: false };
  /** Own non-plan structure centers (x, y pairs), refreshed each think for the per-tick threat scan, and their
   *  bounding box grown by the defend radius (enemies outside it can't be a threat). */
  private ownPos: number[] = [];
  private ownBox = { x0: 0, y0: 0, x1: -1, y1: -1 };

  // Home.
  /** Where the Core stands (its tile) and since when: after a reboot everything around it is new. */
  private homeTile = -1;
  private homeSince = 0;
  /** Own structures the base has lost touch with: outside the Build Area and off the Main Grid. */
  private readonly cutOff = new Set<number>();
  /** The Harvesters still work a vein of the old base. */
  private oldVein = false;
  /** The base is lost (§13.8): whatever cash there is goes into the way out. */
  private leaving = false;
  /** Where the Core was told to fly, until that has begun, the spots the sim has refused, and what it runs from. */
  private jump: { x: number; y: number } | null = null;
  private refused: { x: number; y: number }[] = [];
  private fled: { x: number; y: number } | null = null;

  // Build.
  private step = 0;
  private failures = new Map<string, number>();
  /** def id → tick until which the def is skipped after repeated failed searches. */
  private skipped = new Map<string, number>();
  private drillRetry = 0;
  private relinkRetry = 0;
  /** Cash put aside for the growth list (milli-$), and the bot's earnings when it last put some there. */
  private fund = 0;
  private earnedAt = 0;
  private sentPlans: SentPlan[] = [];
  /** Tiles where the bot's plans were rejected (something it couldn't see is there) → tick the lesson expires. */
  private readonly blocked = new Map<number, number>();
  /** Own plan id → tick it was first seen outside the Build Area. */
  private readonly stranded = new Map<number, number>();

  // Commander.
  private cmdrMode: 'scout' | 'home' = 'scout';
  private trip: Trip = 'gold';
  private veilTripDone = false;
  private tripEnd = -1_000_000;
  private cmdrTarget: { x: number; y: number } | null = null;
  private lastSteer = { fx: 0, fy: 0, at: -1_000_000 };
  private scoutVisited = new Set<number>();
  private tripStart = -1;
  private goldFoundAt = -1;
  /** Ore the commander should mine (material starvation without an Exchange, or gold with nothing to build); 0 = none. */
  private mineOre = 0;
  /** Tile the commander was told to mine (−1 = none) and tiles that turned out empty or blocked. */
  private minedTile = -1;
  private readonly mineTried = new Set<number>();

  // Army.
  private mode: ArmyMode = 'muster';
  private resumeAttack = false;
  private wave = 0;
  private launchValue = 0;
  private target: { x: number; y: number; id: number } | null = null;
  /** When the current goal was picked, and the player being attacked (−1 = nobody in particular). */
  private targetAt = 0;
  private foe = -1;
  private lastOrder = new Map<number, number>();
  /** Units that can set themselves up: when each last had something to fight there, and until when one that was sent away won't. */
  private dugIn = new Map<number, number>();
  private recalled = new Map<number, number>();
  private threatSince = -1;
  private threatSeen = -1_000_000;
  private threat: { x: number; y: number } | null = null;
  private sweepVisited = new Set<number>();
  private waveIds = new Set<number>();
  /** On their way to the wave. */
  private reserves = new Set<number>();
  /** What the wave is shooting at in an enemy base (a structure id). */
  private siege = 0;
  /** Where the wave gathers (since `tick`) before it goes into the base of `foe`, and whether it has gone in. */
  private stage: { foe: number; x: number; y: number; tick: number; over: boolean } | null = null;
  /** What the last wave was beaten by ($), whose it was, and when. */
  private grudge: { foe: number; worth: number; tick: number } | null = null;
  /** Enemy fighters as they were last seen, when the bot looked last, and what each enemy has lost before its eyes. */
  private sightings = new Map<number, Sight & { tick: number }>();
  private lookedAt = -1;
  /** Armed enemy aircraft it has seen and hasn't seen fall: whose, their price ($), and when it saw them last. */
  private aircraft = new Map<number, { owner: number; price: number; tick: number }>();
  /** No Relic before this tick. */
  private relicRetry = 0;
  private fallen = new Map<number, { worth: number; tick: number }>();
  /** Tick since which the army at home has been big enough to leave (−1 = it isn't). */
  private readyAt = -1;
  private readonly intel = newIntel();
  private readonly errands: Errands;
  /** Units out on errands. */
  private away = new Set<number>();
  private scoutTarget: { x: number; y: number } | null = null;
  private goalKey = -1;
  private scoutId = 0;
  private scoutAfter = -1;
  private rallied = new Map<number, number>();

  /** Point the bot's commands at a sim (restore); `null` detaches it so the bot can be serialized. */
  rebind(push: ((c: Command) => void) | null): void {
    (this as unknown as { push: ((c: Command) => void) | undefined }).push = push ?? undefined;
  }

  constructor(world: World, pid: number, push: (c: Command) => void) {
    this.pid = pid;
    const p = world.players[pid];
    this.level = BOT_LEVELS[p.botLevel] ?? BOT_LEVELS.normal;
    this.push = push;
    this.stagger = (pid * AI.staggerTicks) % this.level.thinkTicks;
    this.order = BUILD_ORDERS[FACTION_BUILD_ORDER[p.faction] ?? 'standard'] ?? BUILD_ORDERS.standard;
    this.canBuild = new Set(structuresFor(p.faction));
    this.tokenCap = Math.max(AI.minBurst, Math.floor((this.level.apm * AI.burstSec) / 60)) * 1000;
    this.tokens = this.tokenCap;
    this.refill = Math.floor((this.level.apm * 1000) / (60 * T));
    // The starting ore map is public (every client gets it in MATCH_INIT); later changes need to be seen.
    const start = new Set<number>();
    for (const i of goldTiles(world)) if (world.map.oreAmount[i] > 0) start.add(i);
    this.goldAtStart = start;
    this.errands = newErrands(world);
  }

  get debug(): BotDebug {
    return { mode: this.mode, wave: this.wave, step: this.step, goldKnown: this.gold.length > 0, enemyBase: this.enemyStructs.length > 0 || this.exactFixes() > 0, actions: this.actions };
  }

  // ---------------------------------------------------------------------------------------- schedule
  tick(world: World): void {
    const p = world.players[this.pid];
    if (world.phase === 'drop') this.drop(world, p);
    if (!p.alive || (world.phase !== 'grace' && world.phase !== 'live')) return;
    this.tokens = Math.min(this.tokenCap, this.tokens + this.refill);
    const t = world.tick + this.stagger;
    const think = this.level.thinkTicks;
    const thinking = t % think === 0;
    if (thinking) this.perceive(world, p);
    const core = world.structures.get(p.coreId);
    if (!core) {
      // Nothing to run a base from: an Exile, or it is over.
      if (p.exile && t % AI.steerTicks === 0) this.exile(world, p, thinking);
      return;
    }
    const tile = core.ty * world.map.width + core.tx;
    if (tile !== this.homeTile) this.settle(world, p, tile);
    if (world.tick % AI.threatScanTicks === 0) this.senseThreat(world, p);
    if (thinking) this.leaving = this.escape(world, p);
    if (t % AI.steerTicks === 0) this.commander(world, p);
    // The reaction delay runs on the tick clock, not the think clock (§24 difficulty knob): a defend switch
    // that comes due between thinks runs the army manager right away.
    if (thinking) this.errandManager(world, p);
    if (thinking && p.relics.length) this.relicManager(world, p);
    if (thinking && this.cutOff.size) this.sellOff(world, p);
    if (thinking || this.alarmDue(world)) this.armyManager(world, p);
    if (t % (think * 2) === 0 && !this.leaving) {
      this.reviewPlans(world);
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

  /** The drop (§4.1): a pin first, and after a second look at where its squad has gone it is locked in. */
  private drop(world: World, p: Player): void {
    const at = dropTimes(world, this.pid, this.level);
    const t = world.tick - world.dropStartTick;
    if (t !== at.pick && t !== at.lock) return;
    const to = dropSpot(world, p);
    if (!to) return; // the ship finds a place for it (§4.3)
    if (p.dropPick?.x !== to.x || p.dropPick.y !== to.y) this.push({ t: 'drop_pick', x: to.x, y: to.y });
    if (t === at.lock) this.push({ t: 'drop_lock' });
  }

  // ---------------------------------------------------------------------------------------- survival
  /** Without a Core (§13.5) the commander goes for a Derelict Core, and everybody else comes along to start over there. */
  private exile(world: World, p: Player, thinking: boolean): void {
    const u = world.units.get(p.commanderId);
    if (!u || u.hp <= 0) return;
    const danger = antiAir(this.enemyStructs, this.sightings.values());
    const site = refuge(u, this.errands.sites, danger, p.exile!.untilTick - world.tick);
    if (!site) return;
    this.steer(world, u, wayAround(world, u, site, danger), AI.exile.arriveTiles, dist2(u.x, u.y, site.x, site.y) > (AI.cmdrBoostTiles * S) ** 2);
    if (thinking) this.moveOut(world, site, (o) => !(this.waveIds.has(o.id) && this.inBase(o)));
  }

  /** The units `who` picks (never the commander or Guardians) go where the new base will be, without stopping to fight. */
  private moveOut(world: World, to: { x: number; y: number }, who: (u: Unit) => boolean): void {
    const near = (AI.gatherTiles * S) ** 2;
    const send = followers(world, this.pid).filter((u) => {
      const goal = u.order?.k === 'move' && !u.order.attackMove ? u.order : u;
      return dist2(goal.x, goal.y, to.x, to.y) > near && who(u);
    });
    this.sendOff(world, send, { t: 'move', units: send.map((u) => u.id), x: to.x, y: to.y });
  }

  /**
   * Raiders at the Core whom nobody here can stop, not even with everybody back home: out of 51 bases in this state
   * 48 fell, half of them within a minute (D-AI-27).
   */
  private baseLost(world: World, p: Player): boolean {
    if (!this.alarm(world)) return false;
    const at = this.threat!;
    const h = this.home(world)!;
    if (dist2(at.x, at.y, h.x, h.y) > (AI.escape.tiles * S) ** 2) return false;
    const foes = this.fightersAt(at, AI.defendTiles);
    const raiders = strength(world, p, foes);
    const army = this.armyUnits(world);
    const near = [...army, ...this.guards(world)].filter((u) => dist2(u.x, u.y, h.x, h.y) <= (AI.escape.guardTiles * S) ** 2);
    const guard = strengthOn(world, p, near, foes) + this.turretsAt(world, at, AI.defendTiles, foes);
    return raiders >= AI.fightMin && !this.few(world, p, raiders, army) && raiders * 100 >= guard * AI.escape.oddsPct && raiders >= strengthOn(world, p, army, foes);
  }

  /**
   * The base is lost: the Core leaves while it still stands (§13.8), and the buildings that have to stay behind pay for
   * it if need be. True while there is a way out, until the landing.
   */
  private escape(world: World, p: Player): boolean {
    const at = this.landing(p);
    // Asked for, but that's not where it goes: an enemy Core the bot can't see must be near that spot.
    if (this.jump && (at?.x !== this.jump.x || at.y !== this.jump.y)) this.refused.push(this.jump);
    this.jump = null;
    if (at) {
      this.divert(world, p, at);
      return true;
    }
    if (!this.baseLost(world, p)) {
      this.refused = [];
      return false;
    }
    this.fled = this.threat;
    const slot = p.relics.indexOf('emergency_thrusters');
    const emergency = slot >= 0 && !relaunchClosed(world, p, { emergency: true });
    // Late on nobody backs down any more, or the last two could go on like that for ever.
    if (!emergency && (relaunchClosed(world, p) || !this.patience(world, 100))) return false;
    const bill = emergency ? null : billFor(relaunchCost(p), p.materials, marketOf(p));
    if (!emergency && !bill) return false;
    const to = this.safeSpot(world, p);
    if (!to) return false;
    if (emergency) {
      if (this.cmd({ t: 'relic_use', slot: slot as 0 | 1, x: to.x, y: to.y })) this.jump = to;
      return true;
    }
    if (bill!.cash > p.cash) {
      // What is in production is called off as well: it would go on eating the cash.
      const queued = Object.values(p.queues).flatMap((q) => q.items);
      const sale = fireSale(world, p, queued.reduce((v, i) => v - i.paidCash, bill!.cash - p.cash));
      if (!sale) return false;
      if (sale.length) this.cmd({ t: 'sell', ids: sale });
      for (const def of new Set(queued.map((i) => i.def))) this.cmd({ t: 'produce_cancel', def, count: queued.filter((i) => i.def === def).length });
      return true;
    }
    for (const [material, amount] of bill!.buy) this.cmd({ t: 'exchange', material, amount, buy: true });
    if (this.cmd({ t: 'relaunch', x: to.x, y: to.y })) this.jump = to;
    return true;
  }

  /** Where to move the Core to, as far as the bot knows. */
  private safeSpot(world: World, p: Player): { x: number; y: number } | null {
    return relaunchSpot(world, p, { gold: this.gold, from: this.fled!, fixes: this.intel.fixes.values(), refused: this.refused, troops: this.sightings.values() });
  }

  /** Enemy troops have turned up where the Core is going to land: somewhere else, as long as it can still turn (§13.8). */
  private divert(world: World, p: Player, at: { x: number; y: number }): void {
    if (!this.fled || relaunchDescending(p.relaunch!, world.tick) || !this.fightersAt(at, AI.spots.awayTiles).length) return;
    const to = this.safeSpot(world, p);
    if (!to || this.fightersAt(to, AI.spots.awayTiles).length) return;
    if (this.cmd({ t: 'relaunch', x: to.x, y: to.y })) this.jump = to;
  }

  /** Where the Core is about to land. */
  private landing(p: Player): { x: number; y: number } | null {
    const r = p.relaunch;
    return r && { x: (r.tx + CORE_SIZE / 2) * S, y: (r.ty + CORE_SIZE / 2) * S };
  }

  /**
   * Everybody goes where the Core will land. The fighters at home keep the raiders off it until it has left, unless it can
   * take them that long without help; a wave goes on with its attack. Returns who the army manager still has a say over.
   */
  private clearOut(world: World, p: Player, units: Unit[]): Unit[] {
    const r = p.relaunch!;
    const core = world.structures.get(p.coreId)!;
    const left = Math.ceil((r.untilTick - world.tick) / T);
    const dps = this.threat ? dpsOf(this.fightersAt(this.threat, AI.defendTiles), 'structure') : 0;
    const go = r.stage === 'flight' || core.hp * 100 >= dps * left * AI.escape.holdPct;
    if (go && this.mode === 'defend') {
      this.mode = 'muster';
      this.waveIds.clear();
      this.reserves.clear();
      this.lastOrder.clear();
    }
    const busy = (u: Unit) => this.waveIds.has(u.id) || this.reserves.has(u.id) || this.away.has(u.id) || u.id === this.scoutId;
    this.moveOut(world, this.landing(p)!, (u) => !busy(u) && (go || !isArmyDef(unitDef(u.def))));
    return go ? units.filter(busy) : units;
  }

  /** Is this one in the middle of an enemy base? */
  private inBase(at: { x: number; y: number }): boolean {
    return this.enemyStructs.some((k) => dist2(at.x, at.y, k.x, k.y) <= (AI.raidTiles * S) ** 2);
  }

  /** The Core stands somewhere new, or is on its way there: what the bot had worked out about its home no longer holds. */
  private settle(world: World, p: Player, tile: number): void {
    const first = this.homeTile < 0;
    this.homeTile = tile;
    this.homeSince = first ? world.touchdownTick : world.tick;
    if (first) return;
    this.goldAt = this.oreAt = -1_000_000;
    this.threat = null;
    this.threatSince = -1;
    this.failures.clear();
    this.skipped.clear();
    this.blocked.clear();
    this.stranded.clear();
    this.sentPlans = [];
    this.drillRetry = this.relinkRetry = 0;
    this.fund = 0;
    this.cmdrMode = 'home';
    this.cmdrTarget = null;
    this.tripEnd = -1_000_000; // off for gold right away, unless it knows some here
    this.minedTile = -1;
    this.mineTried.clear();
    this.goalKey = -1;
    this.lastOrder.clear();
    this.oldVein = true;
    this.perceive(world, p);
  }

  /** The Harvesters stay on the vein they last worked, however far from the new Core: to the one next to it. */
  private callHarvesters(world: World): void {
    const v = this.nearestGold()!;
    const units: number[] = [];
    for (const u of world.units.values()) if (u.owner === this.pid && u.hp > 0 && unitRole(u.def) === 'harvester') units.push(u.id);
    if (!units.length || this.cmd({ t: 'harvest', units, tile: v.ty * world.map.width + v.tx })) this.oldVein = false;
  }

  /**
   * What the base has lost touch with is sold when enemies come for it: half its price is better than nothing (§8.9).
   * Once the Core has lifted off, all of it is: that pays for the new base.
   */
  private sellOff(world: World, p: Player): void {
    const near = (AI.sellTiles * S) ** 2;
    const foes = [...this.sightings.values()].filter((u) => u.tick === this.lookedAt && !isGuardDef(unitDef(u.def)));
    const ids = [...this.cutOff].filter((id) => {
      const s = world.structures.get(id);
      return s && s.state !== 'selling' && (p.relaunch !== null || foes.some((u) => dist2(u.x, u.y, s.x, s.y) <= near));
    });
    if (ids.length) this.cmd({ t: 'sell', ids });
  }

  // ---------------------------------------------------------------------------------------- perception
  private perceive(world: World, p: Player): void {
    const team = p.team;
    this.enemyUnits = [];
    for (const [id, s] of this.sightings) {
      const guard = isGuardDef(unitDef(s.def));
      const died = s.tick === this.lookedAt && !world.units.has(id);
      if (died) this.aircraft.delete(id);
      if (died && !guard) this.fallen.set(s.owner, { worth: this.lost(world, s.owner) + Math.floor(costOf(world, p, s.def) / 1000), tick: world.tick });
      const old = world.tick - s.tick > (guard ? AI.guardMemorySec : AI.sightMemorySec) * T;
      if (died || old || !world.players[s.owner].alive || tileVisible(world, team, Math.floor(s.y / S) * world.map.width + Math.floor(s.x / S))) this.sightings.delete(id);
    }
    this.lookedAt = world.tick;
    for (const u of world.units.values()) {
      if (u.owner < 0 || u.hp <= 0 || u.inside || !areEnemies(world, this.pid, u.owner)) continue;
      if (!teamSeesUnit(world, team, u, p.faction)) continue;
      this.enemyUnits.push(u);
      // Composition flags count combat units only: commanders fly and Harvesters are heavy, but neither is
      // a reason for Flak or anti-armor.
      const d = unitDef(u.def);
      if (u.isCommander || !(isArmyDef(d) || isGuardDef(d))) continue;
      this.sightings.set(u.id, { id: u.id, def: u.def, owner: u.owner, x: u.x, y: u.y, hp: u.hp, maxHp: u.maxHp, tick: world.tick });
      if (!isArmyDef(d)) continue;
      if (d.move === 'air') {
        this.seen.air = true;
        this.aircraft.set(u.id, { owner: u.owner, price: Math.floor(costOf(world, p, u.def) / 1000), tick: world.tick });
      } else if (d.armor === 'heavy') this.seen.armor = true;
      else if (d.armor === 'infantry') this.seen.infantry = true;
    }
    this.enemyStructs = [];
    for (const [id, g] of world.vision[team].ghosts) {
      if (g.owner < 0 || !areEnemies(world, this.pid, g.owner) || g.state === 'plan') continue;
      const w = g.w ?? 1;
      const h = g.h ?? 1;
      this.enemyStructs.push({ id, def: g.def, owner: g.owner, x: g.tx * S + (w * S) / 2, y: g.ty * S + (h * S) / 2 });
    }
    updateIntel(world, p, this.intel, this.level.narrowPings);
    updateKnown(world, p, this.errands);
    this.ownPos = [];
    this.cutOff.clear();
    // With the Core in the air there is no base: the old one is done for, the new one isn't there yet.
    const flying = p.relaunch?.stage === 'flight';
    if (flying) this.threat = null;
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const s of world.structures.values()) {
      // A captured Derrick across the map isn't home.
      if (s.owner !== this.pid || s.site || (s.state === 'plan' && !flying)) continue;
      if (s.id === p.coreId ? flying : flying || (!onMainGrid(world, s) && !footprintInArea(world, s))) {
        if (s.id !== p.coreId) this.cutOff.add(s.id);
        continue;
      }
      this.ownPos.push(s.x, s.y);
      box.x0 = Math.min(box.x0, s.x);
      box.y0 = Math.min(box.y0, s.y);
      box.x1 = Math.max(box.x1, s.x);
      box.y1 = Math.max(box.y1, s.y);
    }
    const r = AI.defendTiles * S;
    this.ownBox = this.ownPos.length ? { x0: box.x0 - r, y0: box.y0 - r, x1: box.x1 + r, y1: box.y1 + r } : { x0: 0, y0: 0, x1: -1, y1: -1 };
    if (world.tick - this.goldAt >= AI.goldRescanSec * T) this.scanGold(world, team);
    if (world.tick - this.oreAt >= AI.oreRescanSec * T) this.scanOre(world, p);
  }

  /**
   * Explored gold as last seen (§12.1 "fogged terrain as last seen"): a tile's amount is read only while the
   * team sees it; otherwise the remembered value (or the public start map) stands.
   */
  private scanGold(world: World, team: number): void {
    this.goldAt = world.tick;
    const out: number[] = [];
    const amount = world.map.oreAmount;
    for (const i of goldTiles(world)) {
      if (!tileExplored(world, team, i)) continue;
      let has: boolean;
      if (tileVisible(world, team, i)) {
        has = amount[i] > 0;
        this.goldMem.set(i, has);
      } else has = this.goldMem.get(i) ?? this.goldAtStart.has(i);
      if (has) out.push(i);
    }
    this.gold = out;
    this.veins = this.groupVeins(world, out);
  }

  /** Known gold tiles as veins (tiles up to `veinGapTiles` apart), nearest the Core first. */
  private groupVeins(world: World, tiles: number[]): Vein[] {
    const h = coreTile(world, this.pid);
    if (!h) return [];
    const W = world.map.width;
    const gap = AI.veinGapTiles;
    const left = new Set(tiles);
    const out: Vein[] = [];
    for (const first of tiles) {
      if (!left.delete(first)) continue;
      const v: Vein = { n: 0, tx: 0, ty: 0, d2: Infinity };
      const stack = [first];
      while (stack.length) {
        const i = stack.pop()!;
        const x = i % W;
        const y = Math.floor(i / W);
        const d = dist2(x, y, h.tx, h.ty);
        v.n++;
        if (d < v.d2) {
          v.d2 = d;
          v.tx = x;
          v.ty = y;
        }
        for (let ny = y - gap; ny <= y + gap; ny++) {
          for (let nx = Math.max(0, x - gap); nx <= Math.min(W - 1, x + gap); nx++) {
            const k = ny * W + nx;
            if (left.delete(k)) stack.push(k);
          }
        }
      }
      out.push(v);
    }
    return out.sort((a, b) => a.d2 - b.d2 || a.ty - b.ty || a.tx - b.tx);
  }

  private ore(world: World): { copper: number[]; iron: number[] } {
    const v = world.map.version;
    if (!this.oreTiles || this.oreTiles.version !== v) {
      const copper: number[] = [];
      const iron: number[] = [];
      const { ore } = world.map;
      for (let i = 0; i < ore.length; i++) {
        if (ore[i] === Ore.Copper) copper.push(i);
        else if (ore[i] === Ore.Iron) iron.push(i);
      }
      this.oreTiles = { version: v, copper, iron };
    }
    return this.oreTiles;
  }

  private scanOre(world: World, p: Player): void {
    this.oreAt = world.tick;
    this.copperOre = [];
    this.ironOre = [];
    const area = p.buildable;
    if (!area) return;
    const all = this.ore(world);
    for (const i of all.copper) if (area[i] && tileExplored(world, p.team, i)) this.copperOre.push(i);
    for (const i of all.iron) if (area[i] && tileExplored(world, p.team, i)) this.ironOre.push(i);
  }

  /** Where the Core stands, or where it will once it has taken off. */
  private home(world: World): { x: number; y: number } | null {
    const p = world.players[this.pid];
    if (p.relaunch?.stage === 'flight') return this.landing(p);
    const c = world.structures.get(p.coreId);
    return c ? { x: c.x, y: c.y } : null;
  }

  /** Enemy Cores whose spot is known. */
  private exactFixes(): number {
    let n = 0;
    for (const f of this.intel.fixes.values()) if (isExact(f)) n++;
    return n;
  }

  /** Where the fight is likely to come from: the nearest known enemy structure, else the best located enemy, else the map center. */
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
    return best ?? pickFoe(world, this.intel, { ...h, current: this.foe }) ?? { x: (world.map.width * S) / 2, y: (world.map.height * S) / 2 };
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

  // ---------------------------------------------------------------------------------------- threat
  /**
   * Every tick: the enemy its team sees nearest the Core among those within `defendTiles` of any own structure.
   * Stamps when a threat first appeared so the defend switch lands exactly `reactionSec` later. During grace nobody
   * can shoot (§5.1): visitors count from the thirty-second warning on.
   */
  private senseThreat(world: World, p: Player): void {
    if (world.phase === 'grace' && world.tick < world.timers.graceWarn) return;
    const h = this.home(world)!;
    const r2 = (AI.defendTiles * S) ** 2;
    const pos = this.ownPos;
    const box = this.ownBox;
    let best: Unit | null = null;
    let bd = Infinity;
    for (const e of world.units.values()) {
      if (e.x < box.x0 || e.x > box.x1 || e.y < box.y0 || e.y > box.y1) continue;
      if (e.owner < 0 || e.hp <= 0 || e.inside || !areEnemies(world, this.pid, e.owner)) continue;
      if (!teamSeesUnit(world, p.team, e, p.faction)) continue;
      let near = false;
      for (let i = 0; i < pos.length; i += 2) {
        if (dist2(e.x, e.y, pos[i], pos[i + 1]) <= r2) {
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
    if (best) {
      if (this.threatSince < 0) this.threatSince = world.tick;
      this.threatSeen = world.tick;
      this.threat = { x: best.x, y: best.y };
    } else if (world.tick - this.threatSeen > AI.calmSec * T) {
      this.threatSince = -1;
      this.threat = null;
    }
  }

  /** A threat has been there for the level's reaction delay: the bot knows about it. */
  private alarm(world: World): boolean {
    return this.threat !== null && this.threatSince >= 0 && world.tick - this.threatSince >= Math.round(this.level.reactionSec * T);
  }

  /** Is this the tick it finds out? */
  private alarmDue(world: World): boolean {
    return this.mode !== 'defend' && this.alarm(world) && world.tick - this.threatSince === Math.round(this.level.reactionSec * T);
  }

  // ---------------------------------------------------------------------------------------- commander
  private commander(world: World, p: Player): void {
    const u = world.units.get(p.commanderId);
    if (!u || u.hp <= 0) return;
    this.overcharge(world, p, u);
    if (this.tripStart < 0) this.tripStart = world.tick;
    const job = this.job();
    if (job) {
      this.stopMining(world);
      this.steer(world, u, job, AI.cmdrClaimTiles, dist2(u.x, u.y, job.x, job.y) > (AI.cmdrBoostTiles * S) ** 2);
      return;
    }
    if (this.cmdrMode === 'scout' && this.tripOver(world, u)) this.endTrip(world);
    if (this.cmdrMode === 'home') {
      const why = this.wantTrip(world, u);
      if (why) this.startTrip(world, why);
    }
    if (this.cmdrMode === 'home' && this.mineStep(world, p)) return;
    let target: { x: number; y: number } | null = null;
    if (this.cmdrMode === 'scout') {
      const veils = this.veils(world, p);
      const at = this.cmdrTarget;
      if (!at || dist2(u.x, u.y, at.x, at.y) <= (AI.cmdrArriveTiles * S) ** 2 || this.explored(world, p, at) || within(at, veils)) {
        if (at) this.scoutVisited.add(this.waypointKey(at, this.trip));
        this.cmdrTarget = this.nextWaypoint(world, p, u.x, u.y, this.scoutVisited, this.trip, veils);
        if (!this.cmdrTarget) this.endTrip(world);
      }
      if (this.cmdrTarget) target = wayAround(world, u, this.cmdrTarget, veils);
    }
    this.steer(world, u, target ?? this.workPoint(world));
  }

  /** What speeds up something of its own (Overcharge), as soon as it is ready: the Harvester at the gold that has the most room, else its dearest factory at work. */
  private overcharge(world: World, p: Player, u: Unit): void {
    const a = factionDef(p.faction).commander.signature;
    if (a.id !== 'overcharge' || abilityCooldownLeft(world, u, a) > 0) return;
    const near = (e: Entity) => dist2ToTarget(u.x, u.y, e) <= (a.range! * S) ** 2;
    let best = 0;
    let most = AI.overchargeRoom * 1000 - 1;
    for (const o of world.units.values()) {
      if (o.owner !== this.pid || o.hp <= 0 || o.fx.hv?.s !== 'mine' || !near(o)) continue;
      const room = unitDef(o.def).harvest!.capacity * 1000 - o.gold;
      if (room <= most) continue;
      most = room;
      best = o.id;
    }
    if (!best) {
      most = 0;
      for (const s of world.structures.values()) {
        if (s.owner !== this.pid || s.state !== 'active' || !near(s)) continue;
        for (const cat of structureDef(s.def).produces ?? []) {
          const it = p.queues[cat as QueueCategory].items[0];
          const d = it && unitDef(it.def);
          if (!d || (d.cost.cash ?? 0) / d.buildTimeSec <= most) continue;
          most = (d.cost.cash ?? 0) / d.buildTimeSec;
          best = s.id;
        }
      }
    }
    if (best) this.cmd({ t: 'cmdr_ability', slot: 'Q', target: best });
  }

  /** The Grace Veils it has seen the edge of (§5.1): whatever flies into one is pushed out again. */
  private veils(world: World, p: Player): Circle[] {
    return seenVeils(world, p.team).map((v) => ({ x: v.x, y: v.y, r: v.radius * S }));
  }

  /** Why the commander should leave home now, if at all. */
  private wantTrip(world: World, u: Unit): Trip | null {
    if (this.threat || u.hp * 100 < u.maxHp * AI.tripMinHpPct) return null;
    if (world.phase === 'grace' && !this.veilTripDone) {
      const side = Math.max(world.map.width, world.map.height) * S;
      if (world.graceEndTick - world.tick <= Math.floor((side * AI.veilTripMapSides) / u.speed)) return 'veil';
    }
    if (world.tick - this.tripEnd >= AI.goldTripEverySec * T && this.homeGoldKnown() < AI.homeGoldMinTiles) return 'gold';
    return null;
  }

  private startTrip(world: World, why: Trip): void {
    this.cmdrMode = 'scout';
    this.trip = why;
    this.tripStart = world.tick;
    this.goldFoundAt = -1;
    this.cmdrTarget = null;
    this.scoutVisited.clear();
  }

  private endTrip(world: World): void {
    this.cmdrMode = 'home';
    this.cmdrTarget = null;
    this.tripEnd = world.tick;
    if (this.trip === 'veil') this.veilTripDone = true;
  }

  /**
   * A trip for gold is over once enough of it near home is known (plus a short look around) or the time is up; gold
   * an ally found across the map doesn't count (team-explored tiles are shared). A trip for veils is over once every
   * enemy base is known, or when it is time to be home before the grace period ends.
   */
  private tripOver(world: World, u: Unit): boolean {
    if (this.threat) return true;
    if (this.trip === 'veil') {
      const h = this.home(world)!;
      const back = isqrt(dist2(u.x, u.y, h.x, h.y)) / u.speed;
      return world.phase !== 'grace' || world.graceEndTick - world.tick <= back || this.enemiesLeft(world) <= this.exactFixes();
    }
    if (this.goldFoundAt < 0 && this.homeGoldKnown() >= AI.homeGoldMinTiles) this.goldFoundAt = world.tick;
    const lingered = this.goldFoundAt >= 0 && world.tick - this.goldFoundAt >= AI.cmdrLingerSec * T;
    return lingered || world.tick - this.tripStart >= AI.cmdrScoutSec * T;
  }

  private enemiesLeft(world: World): number {
    let n = 0;
    for (const q of world.players) if (q.alive && areEnemies(world, this.pid, q.id)) n++;
    return n;
  }

  /**
   * Material starvation without an Exchange (§7 commanders mine): park the stick and mine the nearest
   * explored tile of the missing ore; the commander flies its cargo home by itself. Returns true while mining.
   */
  private mineStep(world: World, p: Player): boolean {
    if (!this.mineOre) {
      this.stopMining(world);
      return false;
    }
    // The sim drops a tile that ran dry or got built over: try the next one.
    if (this.minedTile >= 0 && p.cmdr.mineTile !== this.minedTile) {
      this.mineTried.add(this.minedTile);
      this.minedTile = -1;
    }
    if (this.minedTile < 0) {
      const tile = this.nearestOreTile(world, p, this.mineOre);
      if (tile < 0) return false;
      this.minedTile = tile;
      this.cmd({ t: 'cmdr', fx: 0, fy: 0, boost: false, mineTile: tile, assist: true }, true);
      this.lastSteer = { fx: 0, fy: 0, at: world.tick };
    }
    return true;
  }

  private stopMining(world: World): void {
    if (this.minedTile < 0) return;
    this.minedTile = -1;
    this.cmd({ t: 'cmdr', fx: 0, fy: 0, boost: false, mineTile: -1, assist: true }, true);
    this.lastSteer = { fx: 0, fy: 0, at: world.tick };
  }

  /** Nearest explored tile of an ore type to the Core that hasn't failed before (ore types are public). */
  private nearestOreTile(world: World, p: Player, ore: number): number {
    const h = coreTile(world, this.pid)!;
    const all = this.ore(world);
    const list = ore === Ore.Gold ? this.gold : ore === Ore.Copper ? all.copper : all.iron;
    const W = world.map.width;
    let best = -1;
    let bd = Infinity;
    for (const i of list) {
      if (this.mineTried.has(i) || !tileExplored(world, p.team, i)) continue;
      const d = dist2(i % W, Math.floor(i / W), h.tx, h.ty);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best;
  }

  /** Commander rest point: the nearest outstanding plan to the Core (assist builds within 20 tiles), else the Core. */
  private workPoint(world: World): { x: number; y: number } {
    const h = this.home(world)!;
    const off = AI.cmdrStandOffTiles * S;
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
    if (!best) return this.restPoint(world, h, off);
    // Stand between the Core and the plan, a few tiles short of it.
    const dx = best.x - h.x;
    const dy = best.y - h.y;
    const len = isqrt(dx * dx + dy * dy) || 1;
    const k = Math.max(0, len - off);
    return { x: h.x + Math.trunc((dx * k) / len), y: h.y + Math.trunc((dy * k) / len) };
  }

  /** Where the ship waits with nothing to build: by the Core, or where it reaches the nearest gold with its Overcharge. */
  private restPoint(world: World, h: { x: number; y: number }, off: number): { x: number; y: number } {
    const a = factionDef(world.players[this.pid].faction).commander.signature;
    const g = a.id === 'overcharge' && !this.threat ? this.nearestGold() : null;
    if (g) {
      const dx = (g.tx + 0.5) * S - h.x;
      const dy = (g.ty + 0.5) * S - h.y;
      const len = isqrt(dx * dx + dy * dy) || 1;
      const k = len - (a.range! - AI.overchargeSlack) * S;
      if (k > off) return { x: h.x + Math.trunc((dx * k) / len), y: h.y + Math.trunc((dy * k) / len) };
    }
    return { x: h.x, y: h.y + off };
  }

  private steer(world: World, u: Unit, to: { x: number; y: number }, arriveTiles: number = AI.cmdrArriveTiles, boost = this.cmdrMode === 'scout'): void {
    const dx = to.x - u.x;
    const dy = to.y - u.y;
    const arrive = arriveTiles * S;
    let fx = 0;
    let fy = 0;
    if (dx * dx + dy * dy > arrive * arrive) {
      const m = Math.max(Math.abs(dx), Math.abs(dy)) || 1;
      fx = Math.trunc((dx * 1024) / m);
      fy = Math.trunc((dy * 1024) / m);
    }
    // Re-send only on a real change of direction (or to stop).
    const db = AI.steerDeadband;
    const same = Math.abs(fx - this.lastSteer.fx) < db && Math.abs(fy - this.lastSteer.fy) < db && (fx !== 0 || fy !== 0) === (this.lastSteer.fx !== 0 || this.lastSteer.fy !== 0);
    if (same && world.tick - this.lastSteer.at < AI.steerResendSec * T) return;
    if (same && fx === 0 && fy === 0) return;
    this.lastSteer = { fx, fy, at: world.tick };
    this.cmd({ t: 'cmdr', fx, fy, boost: boost && (fx !== 0 || fy !== 0), assist: true }, true);
  }

  // ---------------------------------------------------------------------------------------- waypoints
  private waypointKey(pt: { x: number; y: number }, why: Trip | 'search' = 'search'): number {
    const g = (why === 'gold' ? AI.goldGridTiles : AI.scoutGridTiles) * S;
    return Math.floor(pt.x / g) * 1024 + Math.floor(pt.y / g);
  }

  private explored(world: World, p: Player, pt: { x: number; y: number }): boolean {
    const tx = Math.floor(pt.x / S);
    const ty = Math.floor(pt.y / S);
    return tileExplored(world, p.team, ty * world.map.width + tx);
  }

  /**
   * Next waypoint on the scouting grid: not visited, scored by closeness to `from` and by distance from our own Core
   * (gold: near home first; veils and a search: far from it first). The commander maps unexplored ground, nothing
   * inside the `closed` circles; a search skips only what it can see right now. Null when nothing is left.
   */
  private nextWaypoint(world: World, p: Player, fx: number, fy: number, visited: Set<number>, why: Trip | 'search', closed: readonly Circle[] = []): { x: number; y: number } | null {
    const h = this.home(world);
    if (!h) return null;
    const g = why === 'gold' ? AI.goldGridTiles : AI.scoutGridTiles;
    const W = world.map.width;
    const H = world.map.height;
    let best: { x: number; y: number } | null = null;
    let bs = Infinity;
    for (let gy = 0; gy * g < H; gy++) {
      for (let gx = 0; gx * g < W; gx++) {
        const tx = Math.min(W - 3, Math.max(2, gx * g + (g >> 1)));
        const ty = Math.min(H - 3, Math.max(2, gy * g + (g >> 1)));
        const pt = { x: tx * S + S / 2, y: ty * S + S / 2 };
        if (visited.has(this.waypointKey(pt, why)) || within(pt, closed)) continue;
        if (why === 'search' ? tileVisible(world, p.team, ty * W + tx) : tileExplored(world, p.team, ty * W + tx)) continue;
        const dFrom = isqrt(dist2(fx, fy, pt.x, pt.y));
        const dHome = isqrt(dist2(h.x, h.y, pt.x, pt.y));
        // Gold: the nearest next, in widening rings around home. Veils and search: far from home first (that's where
        // enemies are), then nearest.
        const score = why === 'gold' ? dFrom + dHome : (dFrom >> 1) - dHome;
        if (score < bs) {
          bs = score;
          best = pt;
        }
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------------------- spending
  /** Cash and materials already promised to plans, queued items and a Core upgrade (paid as they progress). */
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
    const up = p.coreUpgrade;
    if (up) {
      const c = coreUpgradeCost(up.toTier);
      cash += Math.max(0, c.cash - up.paidCash);
      for (const [m, v] of Object.entries(c.mats)) mats[m] = (mats[m] ?? 0) + Math.max(0, (v as number) - ((up.paidMat as Record<string, number>)[m] ?? 0));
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

  // Plans sent this pass aren't in the world until the sim applies them next tick, so the counts below
  // include them (sentPlans only ever holds this pass's plans: reviewPlans empties it first).

  /** Plans and buildings in progress that can still progress (stranded ones don't hold a plan slot). */
  private plansOut(world: World): number {
    let n = this.sentPlans.length;
    for (const s of world.structures.values()) if (s.owner === this.pid && (s.state === 'plan' || s.state === 'building') && !this.stranded.has(s.id)) n++;
    return n;
  }

  private countStructs(world: World, role: string): number {
    let n = 0;
    for (const sp of this.sentPlans) if (structureRole(sp.def) === role) n++;
    for (const s of world.structures.values()) if (s.owner === this.pid && s.state !== 'selling' && !this.stranded.has(s.id) && !this.cutOff.has(s.id) && structureRole(s.def) === role) n++;
    return n;
  }

  private pendingRole(world: World, role: string): boolean {
    for (const sp of this.sentPlans) if (structureRole(sp.def) === role) return true;
    for (const s of world.structures.values()) if (s.owner === this.pid && (s.state === 'plan' || s.state === 'building') && !this.stranded.has(s.id) && structureRole(s.def) === role) return true;
    return false;
  }

  private countActive(world: World, role: string): number {
    let n = 0;
    for (const s of world.structures.values()) if (s.owner === this.pid && s.state === 'active' && !this.cutOff.has(s.id) && structureRole(s.def) === role) n++;
    return n;
  }

  private countUnits(world: World, p: Player, role: string): number {
    let n = 0;
    for (const u of world.units.values()) if (u.owner === this.pid && u.hp > 0 && unitRole(u.def) === role) n++;
    for (const cat of Object.keys(p.queues) as QueueCategory[]) for (const it of p.queues[cat].items) if (unitRole(it.def) === role) n++;
    return n;
  }

  private isSkipped(world: World, id: string): boolean {
    const until = this.skipped.get(id);
    if (until === undefined) return false;
    if (world.tick < until) return true;
    this.skipped.delete(id);
    this.failures.delete(id);
    return false;
  }

  /** Can the bot place this structure at all (faction roster, not given up on, def exists)? */
  private buildable(world: World, id: string): boolean {
    return hasStructureDef(id) && this.canBuild.has(id) && !this.isSkipped(world, id);
  }

  // ---------------------------------------------------------------------------------------- economy
  /** What its Main Grid makes and needs (milli-PU/s) once everything stands that is planned. */
  private powerAhead(world: World): { gen: number; demand: number } {
    let { gen, demand } = mainGridPower(world, this.pid);
    for (const s of world.structures.values()) {
      if (s.owner !== this.pid || (s.state !== 'plan' && s.state !== 'building')) continue;
      const d = structureDef(s.def);
      demand += (d.powerUse ?? 0) * 1000;
      if (typeof d.powerGen === 'number') gen += Math.floor((d.powerGen * 1000 * AI.plannedGenPct) / 100);
    }
    return { gen, demand };
  }

  private economy(world: World, p: Player): void {
    // Material starvation: no Exchange and short of what the next structure needs → the commander mines it.
    const short = this.shortMaterial(world, p);
    const market = marketOf(p);
    this.mineOre = short && !market ? MINE_ORE[short] : 0;
    // Nothing to build and little cash: the commander earns some itself.
    const near = this.nearestGold();
    const idle = this.plansOut(world) === 0 && !this.threat;
    if (!this.mineOre && idle && near && p.cash < AI.cmdrGoldCash * 1000 && near.d2 <= AI.cmdrGoldTiles * AI.cmdrGoldTiles) this.mineOre = Ore.Gold;
    // Power headroom: current + planned demand (and the next opening structure) vs. generation.
    const { gen, demand } = this.powerAhead(world);
    const next = this.nextStructureStep(world, p);
    const more = next ? (structureDef(next).powerUse ?? 0) * 1000 : 0;
    if (demand + more + AI.powerHeadroom * 1000 > gen && this.plansOut(world) < this.level.maxPlans + 1) {
      const wind = factionStructureId(p.faction, 'wind_turbine');
      const comb = factionStructureId(p.faction, 'combustion_generator');
      const pick =
        this.buildable(world, wind) && this.affordable(world, p, 'structure', wind)
          ? wind
          : this.buildable(world, comb) && p.materials.coal > AI.combustionMinCoal * 1000 && this.affordable(world, p, 'structure', comb)
            ? comb
            : null;
      if (pick && this.place(world, p, pick, 'core')) return;
    }
    // Re-link: own structures the Grid no longer reaches (their nodes died) get a node chain back, the old one if it can.
    if (this.restoreNodes(world, p)) return;
    if (world.tick >= this.relinkRetry && this.relink(world, p)) return;
    // Constructor drones (the first is a step of the opening).
    const drone = factionUnitId(p.faction, 'constructor_drone');
    const refinery = this.countStructs(world, 'refinery') > 0;
    if (refinery && this.countUnits(world, p, 'constructor_drone') < AI.drones && !produceBlocked(world, p, drone) && this.affordable(world, p, 'unit', drone, this.reserve(world, p))) {
      this.cmd({ t: 'produce', def: drone, count: 1 });
    }
    // An Engineer for the Derrick near home (it pays for itself in about a minute), or for the squad at one that surges.
    const eng = factionUnitId(p.faction, 'engineer');
    if (this.countUnits(world, p, 'engineer') === 0 && !produceBlocked(world, p, eng) && this.affordable(world, p, 'unit', eng) && wantsEngineer(this.crew(world, p), this.errands)) {
      this.cmd({ t: 'produce', def: eng, count: 1 });
    }
    if (this.oldVein && this.homeVein()) this.callHarvesters(world);
    // Harvesters: per Refinery, once gold is known.
    const hv = factionUnitId(p.faction, 'harvester');
    if (this.wantHarvester(world, p) && this.affordable(world, p, 'unit', hv)) this.cmd({ t: 'produce', def: hv, count: 1 });
    // Drills on copper (and iron) ore inside the Build Area.
    const drill = factionStructureId(p.faction, 'mechanical_drill');
    if (world.tick >= this.drillRetry && this.buildable(world, drill) && this.countStructs(world, 'mechanical_drill') < AI.maxDrills && this.plansOut(world) < this.level.maxPlans && this.affordable(world, p, 'structure', drill, refinery ? 0 : this.reserve(world, p))) {
      const ore =
        this.copperOre.length && p.materials.copper < AI.drillStop.copper * 1000 ? Ore.Copper : this.ironOre.length && p.materials.iron < AI.drillStop.iron * 1000 ? Ore.Iron : 0;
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
        if (!this.placeAt(world, p, drill, { ax: bi % world.map.width, ay: Math.floor(bi / world.map.width), maxR: AI.drillSearchTiles, ore, minOre: AI.drillMinOre }) && !this.pendingRole(world, 'power_node')) {
          this.drillRetry = world.tick + AI.drillRetrySec * T;
        }
      }
    }
    // Exchange top-ups: materials to their stock targets (plus what plans still need), if cash floats. Buys
    // come in lots so a few units of copper don't cost an action each.
    if (market) {
      const com = this.committed(world, p);
      const free = p.cash - com.cash;
      const stock = { ...AI.stockTargets };
      for (const [mat, n] of Object.entries(this.guardMaterials(world, p))) stock[mat] = (stock[mat] ?? 0) + n;
      for (const [mat, target] of Object.entries(stock)) {
        if (free <= AI.exchangeMinCash * 1000) break;
        const have = (p.materials as Record<string, number>)[mat] - (com.mats[mat] ?? 0);
        const want = Math.floor((target * 1000 - have) / 1000);
        if (want <= 0) continue;
        const price = exchangePrice(market, mat as MaterialId, true);
        if (price === null) continue;
        const n = Math.min(want, Math.floor((free - AI.exchangeMinCash * 1000) / price));
        if (n > 0 && n >= Math.min(want, AI.exchangeMinLot) && this.cmd({ t: 'exchange', material: mat as MaterialId, amount: n, buy: true })) break;
      }
    }
  }

  /**
   * The first mineable material (copper, iron) the bot lacks for its next opening structure, counting what
   * plans already owe; after the opening, a small copper floor for nodes and drills. Null when none is short.
   */
  private shortMaterial(world: World, p: Player): 'copper' | 'iron' | null {
    const next = this.nextStructureStep(world, p);
    const need: Record<string, number> = next ? { ...costFor(world, p, 'structure', structureDef(next)).mats } : { copper: AI.mineFloorCopper * 1000 };
    const com = this.committed(world, p);
    for (const m of ['copper', 'iron'] as const) {
      const n = need[m] ?? 0;
      if (n > 0 && (p.materials as Record<string, number>)[m] - (com.mats[m] ?? 0) < n) return m;
    }
    return null;
  }

  /** Extend a node toward the own structure nearest the Core that needs the Grid but isn't on it. */
  private relink(world: World, p: Player): boolean {
    if (this.pendingRole(world, 'power_node')) return false;
    const node = factionStructureId(p.faction, 'power_node');
    if (!this.buildable(world, node) || !this.affordable(world, p, 'structure', node)) return false;
    const h = coreTile(world, this.pid)!;
    let best: Structure | null = null;
    let bd = Infinity;
    for (const s of world.structures.values()) {
      if (s.owner !== this.pid || s.state !== 'active' || !needsGrid(structureDef(s.def)) || onMainGrid(world, s) || this.cutOff.has(s.id)) continue;
      const d = dist2(s.tx, s.ty, h.tx, h.ty);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    if (!best) return false;
    const reach = isqrt(bd) + Math.floor(coreBuildRadius(world, this.pid));
    const n = nodeSpotToward(world, this.pid, node, best, reach, this.blockedTiles(world));
    if (!n) {
      this.relinkRetry = world.tick + AI.relinkRetrySec * T;
      return false;
    }
    return this.sendPlan(node, n.tx, n.ty, 0);
  }

  /**
   * Cash held back for the next opening structure, the next Harvester and the growth list, so army production doesn't
   * starve them.
   * A weak army may spend it when the base is under threat, and in the live phase on anything but economy
   * (Refinery, power, Exchange..., and the War Factory while it is the way to more Harvesters).
   */
  private reserve(world: World, p: Player): number {
    const weak = (this.threat || world.phase === 'live') && armyValue(world, p, this.armyUnits(world)) < AI.minDefenseValue;
    if (weak && this.threat) return 0;
    let cash = 0;
    const next = this.nextStructureStep(world, p);
    if (next) {
      const role = structureRole(next);
      const economy = AI.economyRoles.includes(role) || (role === 'war_factory' && this.countUnits(world, p, 'harvester') < AI.harvestersPerRefinery);
      if (economy || !weak) cash += costFor(world, p, 'structure', structureDef(next)).cash;
    }
    if (this.wantHarvester(world, p)) cash += costOf(world, p, factionUnitId(p.faction, 'harvester'));
    return cash + this.fund;
  }

  /** Room for another Harvester: a Refinery for it, known gold, and a factory that can build it. */
  private wantHarvester(world: World, p: Player): boolean {
    const refineries = this.countActive(world, 'refinery');
    if (!refineries || !this.gold.length) return false;
    const want = Math.min(AI.maxHarvesters, refineries * AI.harvestersPerRefinery);
    return this.countUnits(world, p, 'harvester') < want && !produceBlocked(world, p, factionUnitId(p.faction, 'harvester'));
  }

  // ---------------------------------------------------------------------------------------- build
  private condition(world: World, p: Player, c: BuildCondition): boolean {
    if (c === 'gold_far') return this.goldFar(world, p);
    if (c === 'own_aircraft') return this.flies(world, p);
    if (c === 'vehicles_wait') {
      const own = this.mix(p).vehicles.map(([id]) => factionUnitId(p.faction, id)).filter((id) => rosterFor(p.faction).includes(id));
      return own.length > 0 && own.every((id) => !!missingRequirement(world, p, unitDef(id), 'unit'));
    }
    if (c === 'enemy_air_seen') return this.seen.air;
    if (c === 'enemy_armor_seen') return this.seen.armor;
    return this.copperOre.length === 0;
  }

  /** Too early on the match clock for this structure (the Locator, §3.1), even with the cash saved up on the way? */
  private tooEarly(world: World, id: string): boolean {
    const from = structureDef(id).minMatchTimeSec ?? 0;
    return world.tick - world.touchdownTick < (from - AI.timedStepLeadSec) * T;
  }

  /** Flatten the opening at the current knowledge (branches resolve when their condition holds). */
  private steps(world: World, p: Player): BuildStep[] {
    const out: BuildStep[] = [];
    const walk = (list: BuildStep[]) => {
      for (const s of list) {
        if ('when' in s) {
          if (this.condition(world, p, s.when)) walk(s.then);
        } else if (!('s' in s) || !this.tooEarly(world, factionStructureId(p.faction, s.s))) out.push(s);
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
      if (!this.buildable(world, id)) continue;
      if (this.countStructs(world, structureRole(id)) < (s.n ?? 1)) return id;
    }
    return null;
  }

  /**
   * Housekeeping before building: plans the sim rejected teach the bot their tiles are taken (it can't see
   * why, like a human getting "Blocked by a structure"); plans stranded outside the Build Area (their Core
   * Tower died) are cancelled after a grace period so they stop holding a plan slot and a build step.
   */
  private reviewPlans(world: World): void {
    for (const [i, until] of [...this.blocked]) if (world.tick >= until) this.blocked.delete(i);
    if (this.sentPlans.length) {
      const until = world.tick + AI.blockedForgetSec * T;
      for (const sp of this.sentPlans) {
        let found = false;
        for (const s of world.structures.values()) {
          if (s.owner === this.pid && s.def === sp.def && s.tx === sp.tx && s.ty === sp.ty) {
            found = true;
            break;
          }
        }
        if (found) continue;
        const [w, h] = footprintOf(structureDef(sp.def), sp.rot);
        for (let y = sp.ty; y < sp.ty + h; y++) for (let x = sp.tx; x < sp.tx + w; x++) this.blocked.set(y * world.map.width + x, until);
        this.fail(world, sp.def);
      }
      this.sentPlans = [];
    }
    const cancel: number[] = [];
    for (const s of world.structures.values()) {
      if (s.owner !== this.pid || (s.state !== 'plan' && s.state !== 'building')) continue;
      if (footprintInArea(world, s)) {
        this.stranded.delete(s.id);
        continue;
      }
      const since = this.stranded.get(s.id);
      if (since === undefined) this.stranded.set(s.id, world.tick);
      else if (world.tick - since >= AI.stuckPlanSec * T) cancel.push(s.id);
    }
    for (const id of this.stranded.keys()) if (!world.structures.has(id)) this.stranded.delete(id);
    if (cancel.length) this.cmd({ t: 'plan_remove', ids: cancel });
  }

  private build(world: World, p: Player): void {
    // Short of a material with no Exchange: put the Exchange up ahead of the opening if it can be afforded.
    const ex = factionStructureId(p.faction, 'exchange');
    if (
      this.mineOre &&
      this.mineOre !== Ore.Gold &&
      this.buildable(world, ex) &&
      this.countStructs(world, 'exchange') === 0 &&
      this.plansOut(world) < this.level.maxPlans &&
      !missingRequirement(world, p, structureDef(ex), 'structure') &&
      this.affordable(world, p, 'structure', ex) &&
      this.place(world, p, ex, 'core')
    ) {
      return;
    }
    const steps = this.steps(world, p);
    /** The Refineries wait for the scout to find gold; the one step after them may go up meanwhile. */
    let waiting = false;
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
      if (!this.buildable(world, id)) continue;
      if (this.countStructs(world, structureRole(id)) >= (s.n ?? 1)) {
        if (waiting) break;
        continue;
      }
      // Let the scout find gold near home first (an ally's gold across the map isn't a reason to stop waiting).
      const early = world.tick - this.homeSince;
      if (s.s === 'refinery' && !this.homeVein() && early < AI.refineryWaitSec * T) {
        if (early < AI.scoutPatienceSec * T) break;
        waiting = true;
        continue;
      }
      if (this.plansOut(world) >= this.level.maxPlans) break;
      if (missingRequirement(world, p, structureDef(id), 'structure')) break; // wait for its prerequisite
      if (!this.affordable(world, p, 'structure', id)) break;
      if (s.near === 'gold' && this.pendingRole(world, 'core_tower')) break; // the tower's area isn't there yet
      this.place(world, p, id, s.near ?? 'core');
      break;
    }
    this.step = i;
    const earned = p.stats.cashEarned - this.earnedAt;
    this.earnedAt = p.stats.cashEarned;
    if (i < steps.length) return;
    this.fund += Math.floor((earned * this.level.growthPct) / 100);
    this.grow(world, p);
  }

  /** The steps of the growth list that are still to be taken and could be, in order, with what each costs. */
  private growthSteps(world: World, p: Player): { g: GrowthStep; bill: Bill }[] {
    const out: { g: GrowthStep; bill: Bill }[] = [];
    for (const g of GROWTH) {
      if ('core' in g) {
        if (p.coreTier >= g.core || p.coreUpgrade) continue;
        // Worth waiting for while its Tech Lab goes up.
        if (coreUpgradeBlocked(world, p) && !this.pendingRole(world, g.core === 2 ? 'tech_lab' : 'advanced_lab')) continue;
      } else {
        if (g.when && !this.condition(world, p, g.when)) continue;
        const id = factionStructureId(p.faction, g.s);
        if (!this.buildable(world, id) || this.countStructs(world, structureRole(id)) >= (g.n ?? 1)) continue;
        const d = structureDef(id);
        if (missingRequirement(world, p, d, 'structure')) continue;
        if (d.turret && !this.patience(world, 100)) continue; // late on, everything goes into the army
      }
      const bill = this.growthBill(world, p, g);
      if (bill) out.push({ g, bill });
    }
    return out;
  }

  /** What a growth step takes out of the cash, or null when a material for it can't be had. */
  private growthBill(world: World, p: Player, g: GrowthStep): Bill | null {
    const cost = 'core' in g ? coreUpgradeCost(g.core) : costFor(world, p, 'structure', structureDef(factionStructureId(p.faction, g.s)));
    const owed = this.committed(world, p).mats;
    const stock: Record<string, number> = {};
    for (const m of Object.keys(cost.mats)) stock[m] = (p.materials as Record<string, number>)[m] - (owed[m] ?? 0);
    return billFor(cost, stock, marketOf(p));
  }

  /**
   * After the opening: the next growth step as soon as its whole price is free, missing materials first. The savings are
   * for the first step (or a dearer one behind it). Under attack only what helps in the fight goes up, more producers
   * and turrets, and out of what's left beside the savings when it isn't their turn.
   */
  private grow(world: World, p: Player): void {
    const steps = this.growthSteps(world, p);
    this.fund = Math.min(this.fund, Math.max(0, ...steps.map((s) => s.bill.cash)));
    const helps = (g: GrowthStep) => {
      const d = 'core' in g ? null : structureDef(factionStructureId(p.faction, g.s));
      return !!d && !!(d.turret || d.produces);
    };
    const next = this.threat ? steps.find((s) => helps(s.g)) : steps[0];
    if (!next) return this.sellPower(world, p);
    const { g, bill } = next;
    const saved = next === steps[0] ? this.fund : 0;
    const spare = p.cash - this.committed(world, p).cash - (this.fund - saved);
    if (spare < bill.cash + (saved < bill.cash ? this.level.cushion * 1000 : 0)) return this.sellPower(world, p);
    if (!('core' in g) && this.plansOut(world) >= this.level.maxPlans) return;
    if (bill.buy.length) {
      // They're in the Bank by the next pass.
      for (const [material, amount] of bill.buy) this.cmd({ t: 'exchange', material, amount, buy: true });
      return;
    }
    if ('core' in g) {
      if (coreUpgradeBlocked(world, p) || !this.cmd({ t: 'upgrade', upgrade: 'core' })) return;
    } else {
      const id = factionStructureId(p.faction, g.s);
      // (It may have to bring the Grid there first: then only a node goes up.)
      if (!this.place(world, p, id, g.near ?? 'core') || !this.sentPlans.some((sp) => sp.def === id)) return;
    }
    this.fund -= Math.min(saved, bill.cash);
  }

  /**
   * Whoever is paid for the power it has left over (§15.5) puts up one turbine after the other, behind its Core, as long
   * as they pay: a job for the builders while nothing else is planned, out of what it has in store.
   */
  private sellPower(world: World, p: Player): void {
    const q = traitParams(p.faction, 'sell_surplus') as { pu: number; max: number } | undefined;
    if (!q || this.threat || this.plansOut(world) > 0) return;
    const { gen, demand } = this.powerAhead(world);
    const wind = factionStructureId(p.faction, 'wind_turbine');
    if (gen - demand >= q.pu * q.max * 1000 || !this.buildable(world, wind) || !this.affordable(world, p, 'structure', wind)) return;
    this.place(world, p, wind, 'back');
  }

  /** Place a structure near an anchor kind, extending the node chain when the Grid doesn't reach. */
  private place(world: World, p: Player, defId: string, near: 'gold' | 'core' | 'front' | 'back'): boolean {
    const h = coreTile(world, this.pid);
    if (!h) return false;
    const old = this.oldSpot(world, p, defId);
    if (old) return this.sendPlan(defId, old.tx, old.ty, old.rot);
    const radius = Math.max(AI.minPlaceTiles, Math.floor(coreBuildRadius(world, this.pid)) - AI.placeInsetTiles);
    const g = near === 'gold' ? this.nearestGold() : null;
    if (g) {
      // Search from the Build Area tile nearest the vein along the line to the Core (the vein itself when it
      // is buildable), so far gold doesn't cost a search across the whole map.
      const a = this.areaToward(world, p, g, h);
      return this.placeAt(world, p, defId, { ax: a.tx, ay: a.ty, maxR: radius, detour: AI.goldDetourTiles });
    }
    let ax = h.tx;
    let ay = h.ty;
    if (near !== 'core') {
      const f = this.toward(world, AI.frontTiles);
      ax = Math.floor(f.x / S);
      ay = Math.floor(f.y / S);
    }
    let maxR = radius;
    if (near === 'back') {
      ax = 2 * h.tx - ax;
      ay = 2 * h.ty - ay;
      maxR += AI.frontTiles; // room in front of the Core will do as well
    }
    // (A node comes to the generators' block, and not the next one to where a node has links to give.)
    return this.placeAt(world, p, defId, { ax, ay, maxR, detour: structureDef(defId).powerGen ? 0 : undefined });
  }

  /** Where one of these stood until a raid took it down, if it can go up there again (Rebuild Ghosts, §10.4). */
  private oldSpot(world: World, p: Player, defId: string): Spot | null {
    const blocked = this.blockedTiles(world);
    return p.rebuildGhosts.find((g) => g.def === defId && spotOpen(world, this.pid, defId, g, blocked)) ?? null;
  }

  /** The raid is over: the lines it cut go up again, all at once, before anything that hangs on them. */
  private restoreNodes(world: World, p: Player): boolean {
    if (this.threat || !p.rebuildGhosts.length) return false;
    const node = factionStructureId(p.faction, 'power_node');
    const cost = costFor(world, p, 'structure', structureDef(node)).mats;
    const owed = this.committed(world, p).mats;
    const blocked = this.blockedTiles(world);
    const plans: SentPlan[] = [];
    for (const g of p.rebuildGhosts) {
      const n = plans.length + 1;
      if (Object.entries(cost).some(([m, v]) => (p.materials as Record<string, number>)[m] - (owed[m] ?? 0) < n * (v as number))) break;
      if (g.def === node && spotOpen(world, this.pid, node, g, blocked)) plans.push({ def: node, tx: g.tx, ty: g.ty, rot: g.rot });
    }
    if (!plans.length || !this.cmd({ t: 'plan_add', plans })) return false;
    this.sentPlans.push(...plans);
    return true;
  }

  /** First Build Area tile walking from `from` toward `to` (tiles; integer line steps), else `to`. */
  private areaToward(world: World, p: Player, from: { tx: number; ty: number }, to: { tx: number; ty: number }): { tx: number; ty: number } {
    const area = p.buildable;
    if (!area) return to;
    const W = world.map.width;
    const dx = to.tx - from.tx;
    const dy = to.ty - from.ty;
    const n = Math.max(Math.abs(dx), Math.abs(dy));
    for (let k = 0; k <= n; k++) {
      const x = from.tx + (n ? Math.trunc((dx * k) / n) : 0);
      const y = from.ty + (n ? Math.trunc((dy * k) / n) : 0);
      if (area[y * W + x]) return { tx: x, ty: y };
    }
    return to;
  }

  /** The vein to work: the nearest real one, else whatever gold is known. */
  private nearestGold(): Vein | null {
    return this.veins.find((v) => v.n >= AI.veinMinTiles) ?? this.veins[0] ?? null;
  }

  /** Is a real vein known within `homeGoldTiles` of the Core (the bot's own find)? */
  private homeVein(): boolean {
    return this.veins.some((v) => v.n >= AI.veinMinTiles && v.d2 <= AI.homeGoldTiles * AI.homeGoldTiles);
  }

  /** Known gold tiles in veins within `homeGoldTiles` of the Core. */
  private homeGoldKnown(): number {
    let n = 0;
    for (const v of this.veins) if (v.d2 <= AI.homeGoldTiles * AI.homeGoldTiles) n += v.n;
    return n;
  }

  /** Is the nearest known gold out of the Build Area's reach (no buildable tile within goldReachTiles)? */
  private goldFar(world: World, p: Player): boolean {
    const g = this.nearestGold();
    if (!g || !p.buildable) return false;
    const r = AI.goldReachTiles;
    const W = world.map.width;
    const H = world.map.height;
    for (let y = Math.max(0, g.ty - r); y <= Math.min(H - 1, g.ty + r); y++) {
      for (let x = Math.max(0, g.tx - r); x <= Math.min(W - 1, g.tx + r); x++) if (p.buildable[y * W + x]) return false;
    }
    return true;
  }

  private sendPlan(def: string, tx: number, ty: number, rot: number): boolean {
    if (!this.cmd({ t: 'plan_add', plans: [{ def, tx, ty, rot }] })) return false;
    this.sentPlans.push({ def, tx, ty, rot });
    return true;
  }

  /**
   * Learned-taken tiles plus the plans sent this pass (not in the world until the sim applies them), each
   * with the walkable margin around it, like the plans findSpot already sees.
   */
  private blockedTiles(world: World): TileSet {
    if (!this.sentPlans.length) return this.blocked;
    const pending = new Set<number>();
    for (const sp of this.sentPlans) {
      const [w, h] = footprintOf(structureDef(sp.def), sp.rot);
      withMargin(world, { tx: sp.tx, ty: sp.ty, w, h }, pending);
    }
    return { has: (i) => pending.has(i) || this.blocked.has(i) };
  }

  private fail(world: World, defId: string): void {
    const f = (this.failures.get(defId) ?? 0) + 1;
    this.failures.set(defId, f);
    if (f >= AI.placeFailLimit) this.skipped.set(defId, world.tick + AI.skipRetrySec * T);
  }

  private placeAt(world: World, p: Player, defId: string, q: SpotQuery): boolean {
    const blocked = this.blockedTiles(world);
    const r = findSpot(world, this.pid, defId, { ...q, blocked });
    if (r.spot) {
      this.failures.delete(defId);
      return this.sendPlan(defId, r.spot.tx, r.spot.ty, r.spot.rot);
    }
    if (r.want) {
      // One node at a time: a chain already growing (in the world or sent this pass) may bring the Grid here.
      if (this.pendingRole(world, 'power_node')) return false;
      const node = factionStructureId(p.faction, 'power_node');
      const [w, h] = footprintOf(structureDef(defId), r.want.rot);
      const site = { tx: r.want.tx, ty: r.want.ty, w, h };
      // The chain grows from the existing Grid toward the site, so search out to the base; the site itself stays free.
      const c = coreTile(world, this.pid)!;
      const reach = isqrt(dist2(site.tx, site.ty, c.tx, c.ty)) + Math.floor(coreBuildRadius(world, this.pid));
      const kept = withMargin(world, site);
      const taken: TileSet = { has: (i) => kept.has(i) || blocked.has(i) };
      const n = this.buildable(world, node) ? nodeSpotToward(world, this.pid, node, site, reach, taken) : null;
      if (n && this.affordable(world, p, 'structure', node)) {
        if (!this.sendPlan(node, n.tx, n.ty, 0)) return false;
        // The last one of the chain: the building goes up at the same time.
        const nd = structureDef(node);
        if (nodeReaches(n.tx, n.ty, nd.size[0], nd.size[1], nodeRangeOf(world, this.pid, nd), site.tx, site.ty, w, h)) this.sendPlan(defId, site.tx, site.ty, r.want.rot);
        return true;
      }
      // No way to get it there: then where there is power, however far off.
      if (q.detour !== undefined) return this.placeAt(world, p, defId, { ...q, detour: undefined });
    }
    this.fail(world, defId);
    return false;
  }

  // ---------------------------------------------------------------------------------------- production
  private production(world: World, p: Player): void {
    const muster = this.muster(world);
    for (const id of [...this.rallied.keys()]) if (!world.structures.has(id)) this.rallied.delete(id);
    for (const cat of ARMY_CATEGORIES) {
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
    // The Guardian Bay keeps its own numbers up, as long as there are materials (§9.6 "Maintain N").
    const bays = producersOf(world, this.pid, 'guardians');
    if (!bays.length) return;
    const post = this.guardPost(world);
    for (const s of bays) {
      const key = this.waypointKey(post);
      if (this.rallied.get(s.id) !== key && this.cmd({ t: 'rally', ids: [s.id], x: post.x, y: post.y })) this.rallied.set(s.id, key);
    }
    for (const [def, n] of this.guardList(world, p)) {
      if ((p.queues.guardians.maintain?.[def] ?? 0) !== n && !produceBlocked(world, p, def)) this.cmd({ t: 'maintain', def, count: n });
    }
  }

  /** The Guardians this level keeps up, faction ids and numbers: fewer and fewer once the match should be over. */
  private guardList(world: World, p: Player): [string, number][] {
    return Object.entries(this.level.guards).map(([id, n]) => [factionUnitId(p.faction, id), Math.ceil((n * this.patience(world, 100)) / 100)]);
  }

  /** Materials (whole units) the Guardians that are still missing take. */
  private guardMaterials(world: World, p: Player): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [def, n] of this.guardList(world, p)) {
      if (!p.queues.guardians.maintain?.[def]) continue;
      let have = 0;
      for (const u of world.units.values()) if (u.owner === this.pid && u.hp > 0 && u.def === def) have++;
      if (have >= n) continue;
      for (const [m, v] of Object.entries(costFor(world, p, 'unit', unitDef(def)).mats)) out[m] = (out[m] ?? 0) + Math.ceil(((v as number) * (n - have)) / 1000);
    }
    return out;
  }

  /** Supply taken by the bot's units from one production category. */
  private supplyIn(world: World, cat: ArmyCategory): number {
    let n = 0;
    for (const u of world.units.values()) if (u.owner === this.pid && u.hp > 0 && !u.isCommander && queueCategoryFor(u.def) === cat) n += unitDef(u.def).supply;
    return n;
  }

  private mix(p: Player): ArmyMix {
    return FACTION_MIX[p.faction] ?? ARMY_MIX;
  }

  /** Are the aircraft of its mix worth it: can it build them, and is nobody against it who shoots them down too easily? */
  private flies(world: World, p: Player): boolean {
    const { aircraft, airUpTo = Infinity } = this.mix(p);
    return (
      aircraft.some(([id]) => rosterFor(p.faction).includes(factionUnitId(p.faction, id))) &&
      world.players.every((q) => !q.alive || !areEnemies(world, p.id, q.id) || antiAirOf(q.faction) <= airUpTo)
    );
  }

  /** The price ($) of the strongest enemy's aircraft, as far as the bot knows. */
  private airForce(world: World): number {
    const by = new Map<number, number>();
    for (const [id, a] of this.aircraft) {
      if (world.tick - a.tick > AI.antiAir.memorySec * T || !world.players[a.owner].alive) this.aircraft.delete(id);
      else by.set(a.owner, (by.get(a.owner) ?? 0) + a.price);
    }
    return Math.max(0, ...by.values());
  }

  /** The unit of its roster that hits nothing but aircraft, as long as it has too few of them for those it has seen. */
  private antiAirPick(world: World, p: Player, cat: ArmyCategory): string | null {
    const id = rosterFor(p.faction).find((u) => queueCategoryFor(u) === cat && onlyHitsAir(unitDef(u)));
    if (!id || produceBlocked(world, p, id)) return null;
    const n = this.countUnits(world, p, unitRole(id));
    const price = Math.floor(costOf(world, p, id) / 1000);
    if (n * price * 100 >= this.airForce(world) * AI.antiAir.pct) return null;
    return n < AI.antiAir.pair || n * price < this.waveValue(world, p, this.armyUnits(world)) ? id : null;
  }

  /** The unit of its roster that mends others (a Linesman), as long as it has too few of them for those they can mend. */
  private menderPick(world: World, p: Player, cat: ArmyCategory): string | null {
    const id = rosterFor(p.faction).find((u) => queueCategoryFor(u) === cat && !!unitDef(u).mends);
    if (!id || produceBlocked(world, p, id)) return null;
    const rides = this.armyUnits(world).filter((u) => entityIs(u, unitDef(id).mends!.on)).length;
    return (this.countUnits(world, p, unitRole(id)) + 1) * AI.mender.per <= rides ? id : null;
  }

  /** Its answer to enemy aircraft first, and whoever mends the rest; then the unit (faction id) whose share of the army is furthest below its composition weight. */
  private pickUnit(world: World, p: Player, cat: ArmyCategory): string | null {
    const first = this.antiAirPick(world, p, cat) ?? this.menderPick(world, p, cat);
    if (first) return first;
    if (cat === 'aircraft' && !this.flies(world, p)) return null;
    const mix = this.mix(p);
    const weights = new Map<string, number>(mix[cat]);
    for (const c of mix === ARMY_MIX ? ARMY_COUNTERS : []) {
      if (!this.seen[c.seen]) continue;
      for (const [id, w] of c.add) if (queueCategoryFor(factionUnitId(p.faction, id)) === cat) weights.set(id, (weights.get(id) ?? 0) + w);
    }
    const dense = p.supplyUsed * 100 >= p.supplyCap * DENSE_ARMY.fromPct;
    if (dense && cat === 'infantry' && this.supplyIn(world, 'infantry') * 100 >= p.supplyCap * DENSE_ARMY.infantryPct) return null;
    for (const id of [...weights.keys()]) {
      const def = factionUnitId(p.faction, id);
      const cheap = costOf(world, p, def) < DENSE_ARMY.minValue * 1000 * Math.max(1, unitDef(def).supply);
      if ((dense && cheap) || produceBlocked(world, p, def)) weights.delete(id);
    }
    let total = 0;
    let wsum = 0;
    const counts = new Map<string, number>();
    for (const id of weights.keys()) {
      const n = this.countUnits(world, p, unitRole(factionUnitId(p.faction, id)));
      counts.set(id, n);
      total += n;
      wsum += weights.get(id)!;
    }
    let best: string | null = null;
    let bestDeficit = -Infinity;
    for (const [id, w] of weights) {
      const deficit = w * (total + 1) - counts.get(id)! * wsum;
      if (deficit > bestDeficit) {
        bestDeficit = deficit;
        best = factionUnitId(p.faction, id);
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------------------- errands
  private crew(world: World, p: Player): Crew {
    const fit = this.forGround(this.armyUnits(world)).filter((u) => u.hp * 100 >= u.maxHp * AI.errandHpPct && !staysPut(u));
    const home = fit.filter((u) => !this.waveIds.has(u.id) && !this.reserves.has(u.id));
    const worth = (units: readonly Sight[]) => armyValue(world, p, units);
    const at = this.threat;
    const engineers: Unit[] = [];
    for (const u of world.units.values()) if (u.owner === this.pid && u.hp > 0 && !u.inside && unitRole(u.def) === 'engineer') engineers.push(u);
    return {
      world,
      p,
      level: this.level,
      home,
      wave: fit.filter((u) => this.waveIds.has(u.id)),
      engineers,
      foes: this.enemyUnits,
      turrets: this.enemyStructs.filter((k) => structureDef(k.def).turret),
      base: this.home(world)!,
      rally: this.muster(world),
      raid: at ? worth(this.fightersAt(at, AI.defendTiles)) : 0,
      idle: this.mode === 'muster' && !at && (world.phase === 'grace' || worth(home) * 100 < this.waveNeed(world) * AI.siteWaitPct),
      send: (c) => this.cmd(c),
      worth,
    };
  }

  private errandManager(world: World, p: Player): void {
    const st = this.errands;
    const c = this.crew(world, p);
    const before = st.list;
    runErrands(c, st);
    // Units detached from the wave aren't its losses; they rejoin it afterwards.
    for (const e of st.list) {
      if (!e.wave || before.includes(e)) continue;
      for (const id of e.units) this.waveIds.delete(id);
      this.launchValue = Math.max(0, this.launchValue - e.value);
    }
    for (const e of before) {
      if (!e.wave || st.list.includes(e) || !(this.mode === 'attack' || (this.mode === 'defend' && this.resumeAttack))) continue;
      const back = e.units.map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0);
      for (const u of back) this.waveIds.add(u.id);
      this.launchValue += armyValue(world, p, back);
    }
    this.away = new Set(st.list.flatMap((e) => e.units));
    const u = world.units.get(p.commanderId);
    st.job = (u && u.hp > 0 && pickJob(c, st, u, !this.threat)?.id) || 0;
  }

  /** Use a Relic when its moment has come. One that was refused (somebody was quicker, a target is gone) waits a little. */
  private relicManager(world: World, p: Player): void {
    if (world.tick < this.relicRetry) return;
    const at = this.alarm(world) ? this.threat : null;
    const raiders = at ? this.fightersAt(at, AI.defendTiles) : [];
    const home = this.armyUnits(world).filter((u) => !this.waveIds.has(u.id) && !this.reserves.has(u.id));
    const use = relicUse({
      ...this.crew(world, p),
      structs: this.enemyStructs,
      threat: at,
      raiders: strength(world, p, raiders),
      guard: at ? strengthOn(world, p, [...home, ...this.guards(world)], raiders) + this.turretsAt(world, at, AI.defendTiles, raiders) : 0,
      fixes: this.intel.fixes,
      foe: this.foe,
      short: this.mode === 'muster' ? this.waveNeed(world) - armyValue(world, p, home) : Infinity,
    });
    if (use && this.cmd(use)) this.relicRetry = world.tick + AI.relicRetrySec * T;
  }

  /** The pickup the commander is after. */
  private job(): KnownPickup | undefined {
    return this.errands.job ? this.errands.pickups.get(this.errands.job) : undefined;
  }

  // ---------------------------------------------------------------------------------------- army
  private armyUnits(world: World): Unit[] {
    const out: Unit[] = [];
    for (const u of world.units.values()) {
      if (u.owner !== this.pid || u.hp <= 0 || u.inside || u.isCommander || u.id === this.scoutId || this.away.has(u.id)) continue;
      const d = unitDef(u.def);
      if (isArmyDef(d) || isEscort(d)) out.push(u);
    }
    return out;
  }

  /** Army value ($) that launches the next wave: more after every one, and enough to beat whoever beat the last one. */
  private waveNeed(world: World): number {
    const cap = Math.max(AI.waveSupply, world.players[this.pid].supplyCap);
    const need = Math.floor((Math.min(this.level.maxWave, this.level.firstWave + this.wave * this.level.waveStep) * cap) / AI.waveSupply);
    const g = this.grudge;
    if (!g || world.tick - g.tick > AI.grudgeSec * T || !world.players[g.foe].alive) return need;
    return Math.max(need, Math.floor((g.worth * AI.grudgePct) / 100));
  }

  /** Fighters ($) an enemy has lost in the bot's sight lately; the longer ago, the less it still matters. */
  private lost(world: World, player: number): number {
    const f = this.fallen.get(player);
    if (!f) return 0;
    return Math.floor((f.worth * Math.max(0, AI.counterSec * T - (world.tick - f.tick))) / (AI.counterSec * T));
  }

  /** Enemies whose army just fell: the time to strike back is now, before they have a new one. */
  private weak(world: World): Set<number> {
    const out = new Set<number>();
    for (const id of this.fallen.keys()) if (world.players[id].alive && this.lost(world, id) >= AI.counterMin) out.add(id);
    return out;
  }

  /** Army value ($) that is enough to go for an enemy without an army: more than its turrets and what it can rebuild until then. */
  private counterNeed(world: World, p: Player, f: Fix, from: { x: number; y: number }, group: readonly Unit[]): number {
    const played = Math.max(60, Math.floor((world.tick - world.touchdownTick) / T));
    const march = Math.floor((isqrt(dist2(from.x, from.y, f.x, f.y)) * AI.marchPct) / (S * 100));
    const since = Math.floor((world.tick - this.fallen.get(f.player)!.tick) / T);
    let v = Math.floor((Math.floor(p.stats.cashEarned / 1000) * (march + since)) / played) + strength(world, p, this.fightersAt(f, AI.raidTiles));
    for (const k of this.enemyStructs) if (k.owner === f.player) v += turretWorth(k.def, false, group);
    return Math.floor((v * AI.counterPct) / 100);
  }

  /** The army of the enemy it is after fell with most of the wave: is what is left of the wave enough for the rest of them? */
  private wayOpen(world: World, p: Player, wave: readonly Unit[], now: number, at: { x: number; y: number }): boolean {
    const f = this.foe >= 0 ? this.intel.fixes.get(this.foe) : undefined;
    return !!f && isExact(f) && this.weak(world).has(this.foe) && now >= this.counterNeed(world, p, f, at, wave);
  }

  private centroid(units: readonly { x: number; y: number }[]): { x: number; y: number } {
    let x = 0;
    let y = 0;
    for (const u of units) {
      x += u.x;
      y += u.y;
    }
    return { x: Math.trunc(x / units.length), y: Math.trunc(y / units.length) };
  }

  /** Micro levels keep badly hurt units out of waves. */
  private hurt(u: Unit): boolean {
    return this.level.micro && u.hp * 100 < u.maxHp * AI.pullBackPct;
  }

  /** Enemy fighters around a point, Guardians included: those in sight, and those that were there a moment ago. */
  private fightersAt(at: { x: number; y: number }, tiles: number): Sight[] {
    const r2 = (tiles * S) ** 2;
    return [...this.sightings.values()].filter((u) => dist2(u.x, u.y, at.x, at.y) <= r2);
  }

  /**
   * What the bot knows of the base its wave has come to: the odds count it all, not just what is in sight from the gates.
   * Nobody = the wave isn't there, or only knows roughly where that is.
   */
  private garrison(c: { x: number; y: number }, group: readonly Unit[]): Force {
    const f = this.foe >= 0 ? this.intel.fixes.get(this.foe) : undefined;
    if (!f || f.r > AI.stageFixTiles * S || dist2(c.x, c.y, f.x, f.y) > ((AI.stageTiles + AI.onGoalTiles) * S) ** 2) return { foes: [], turrets: 0 };
    const foes = new Set([...this.fightersAt(c, AI.fightTiles), ...this.fightersAt(f, AI.raidTiles)]);
    return { foes: [...foes], turrets: this.theirTurretsAt(f, AI.raidTiles, group) };
  }

  /** What they are worth in a fight ($). */
  private worth(world: World, p: Player, f: Force): number {
    return strength(world, p, f.foes) + f.turrets;
  }

  /** Are enemies worth this much ($) too few to change a group's plans? Even if nobody in it can hit them: they do little harm in time. */
  private few(world: World, p: Player, worth: number, units: readonly Unit[]): boolean {
    return worth * 100 <= strength(world, p, units) * AI.fewPct;
  }

  /** Is a group worth at least `pct` % of them, as far as it can hit them, or are they too few to matter? */
  private matches(world: World, p: Player, units: readonly Unit[], f: Force, pct: number): boolean {
    const theirs = this.worth(world, p, f);
    return this.few(world, p, theirs, units) || strengthOn(world, p, units, f.foes, f.turrets) * 100 >= theirs * pct;
  }

  /** Those of a group that can do something against a base: anti-air can't, nor whoever only mends. */
  private forGround(units: readonly Unit[]): Unit[] {
    return units.filter((u) => !isEscort(unitDef(u.def)));
  }

  /** The value ($) a wave is measured by, when it sets out and by what it has lost: that of those who take the base. */
  private waveValue(world: World, p: Player, units: readonly Unit[]): number {
    return armyValue(world, p, this.forGround(units));
  }

  /** The bot's own Guardians (§10.3). */
  private guards(world: World): Unit[] {
    const out: Unit[] = [];
    for (const u of world.units.values()) if (u.owner === this.pid && u.hp > 0 && isGuardDef(unitDef(u.def))) out.push(u);
    return out;
  }

  /** Where they wait for raiders: in front of the Core. */
  private guardPost(world: World): { x: number; y: number } {
    return this.toward(world, AI.frontTiles);
  }

  /** Guardians go for raiders as soon as the bot knows of them, and back to their post when it is quiet again. */
  private guardManager(world: World): void {
    const guards = this.guards(world);
    if (guards.length) this.orderGroup(world, guards, this.alarm(world) ? this.threat! : this.guardPost(world), false);
  }

  /** The enemies around a point against a group: fighters in sight and the turrets the bot knows of. */
  private foesAt(at: { x: number; y: number }, tiles: number, group: readonly Unit[]): Force {
    return { foes: this.fightersAt(at, tiles), turrets: this.theirTurretsAt(at, tiles, group) };
  }

  /** Strength ($) of the enemy turrets the bot knows of around a point, against a group. */
  private theirTurretsAt(at: { x: number; y: number }, tiles: number, group: readonly Unit[]): number {
    const r2 = (tiles * S) ** 2;
    let v = 0;
    for (const k of this.enemyStructs) if (dist2(k.x, k.y, at.x, at.y) <= r2) v += turretWorth(k.def, false, group);
    return v;
  }

  /** Strength ($) of the bot's own working turrets around a point, against raiders. */
  private turretsAt(world: World, at: { x: number; y: number }, tiles: number, raiders: readonly Sight[]): number {
    const r2 = (tiles * S) ** 2;
    let v = 0;
    for (const s of world.structures.values()) if (s.owner === this.pid && s.state === 'active' && s.on && dist2(s.x, s.y, at.x, at.y) <= r2) v += turretWorth(s.def, false, raiders);
    return v;
  }

  /** A percentage that falls to nothing as the match runs past its expected length: late on, nobody backs down. */
  private patience(world: World, pct: number): number {
    const [from, to] = AI.patienceMin[world.mapDef.sizeClass];
    const left = to * 60 * T - (world.tick - world.touchdownTick);
    const span = (to - from) * 60 * T;
    return left >= span ? pct : Math.max(0, Math.floor((pct * left) / span));
  }

  /**
   * Do the raiders at home need the wave as well? Not while the guard there is a match for them, and not when the wave
   * can't hit any of them, is in an enemy base (then it is a race) or too far away to be back in time.
   */
  private recall(world: World, p: Player, guard: readonly Unit[], wave: readonly Unit[]): boolean {
    if (!wave.length) return true;
    const at = this.threat!;
    const raiders = this.fightersAt(at, AI.defendTiles);
    if ((strengthOn(world, p, [...guard, ...this.guards(world)], raiders) + this.turretsAt(world, at, AI.defendTiles, raiders)) * 100 >= strength(world, p, raiders) * AI.guardPct) return false;
    if (!strengthOn(world, p, wave, raiders)) return false;
    const h = this.home(world)!;
    const c = this.centroid(wave);
    if (dist2(c.x, c.y, h.x, h.y) > (AI.recallTiles * S) ** 2) return false;
    return !this.inBase(c);
  }

  /** Where the defenders meet raiders: right there, or close to the Core while they are clearly outnumbered. */
  private standAt(world: World, p: Player, units: readonly Unit[]): { x: number; y: number } {
    const at = this.threat!;
    const h = this.home(world)!;
    const near = [...units, ...this.guards(world)].filter((u) => dist2(u.x, u.y, h.x, h.y) <= (AI.recallTiles * S) ** 2);
    const raiders = this.fightersAt(at, AI.defendTiles);
    const ours = strengthOn(world, p, near, raiders) + this.turretsAt(world, at, AI.defendTiles, raiders);
    return ours * 100 < strength(world, p, raiders) * AI.standPct ? this.toward(world, AI.standTiles, at) : at;
  }

  /** The Repair Depot (§9.2) nearest the muster point, if there is one and the bot can pay for repairs. */
  private depot(world: World, p: Player): Structure | null {
    if (p.cash < AI.mendCash * 1000) return null;
    const m = this.muster(world);
    let best: Structure | null = null;
    let bd = Infinity;
    for (const s of world.structures.values()) {
      if (s.owner !== this.pid || s.state !== 'active' || !s.on || this.cutOff.has(s.id)) continue;
      const r = structureDef(s.def).repair;
      if (!r || r.airOnly) continue;
      const d = dist2(s.x, s.y, m.x, m.y);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  /** Units at home: hurt ones go to a Repair Depot until they are whole, the others gather at the muster point. */
  private keepHome(world: World, p: Player, units: Unit[], m: { x: number; y: number }): void {
    const depot = this.depot(world, p);
    if (depot) {
      const send: number[] = [];
      for (const u of units) {
        if (staysPut(u) || u.order?.k === 'repair' || u.hp * 100 >= u.maxHp * AI.mendPct || world.tick - (this.lastOrder.get(u.id) ?? -1_000_000) < AI.reorderSec * T) continue;
        send.push(u.id);
      }
      if (send.length && this.cmd({ t: 'repair', units: send, target: depot.id })) for (const id of send) this.lastOrder.set(id, world.tick);
    }
    this.orderGroup(world, units.filter((u) => u.order?.k !== 'repair' && !(depot && u.hp * 100 < u.maxHp * AI.mendPct)), m, false);
  }

  /** Units that can set themselves up do so where they fight, and pack up when it is over. */
  private digIn(world: World, p: Player, units: readonly Unit[]): void {
    const fighters = [...this.sightings.values()].filter((f) => f.tick === this.lookedAt);
    for (const [id, until] of [...this.recalled]) if (until <= world.tick) this.recalled.delete(id);
    const { up, down } = setUps(world, p, units.filter((u) => !this.recalled.has(u.id)), { fighters, structs: this.enemyStructs, target: this.siege }, this.dugIn);
    // Whoever has got an errand to run can't stay.
    for (const id of this.away) {
      const u = world.units.get(id);
      if (u && staysPut(u)) down.push(id);
    }
    if (up.length) this.cmd({ t: 'deploy', units: up });
    if (down.length) this.cmd({ t: 'deploy', units: down });
  }

  /**
   * Order a group away from where it is. Whoever has set itself up packs up first and goes along as soon as that is done;
   * whoever has only just been told to do so doesn't begin with it. None of them does it again for a while.
   */
  private sendOff(world: World, units: readonly Unit[], c: Command): boolean {
    if (!units.length || this.tokens < 1000) return false;
    const put = units.filter((u) => staysPut(u) || this.dugIn.get(u.id) === world.tick).map((u) => u.id);
    for (const u of units) this.recalled.set(u.id, world.tick + AI.setUp.recallSec * T);
    if (put.length) this.push({ t: 'deploy', units: put });
    return this.cmd(c);
  }

  private armyManager(world: World, p: Player): void {
    let units = this.armyUnits(world);
    this.digIn(world, p, units);
    for (const ids of [this.waveIds, this.reserves]) {
      for (const id of [...ids]) {
        const u = world.units.get(id);
        if (!u || u.hp <= 0 || u.owner !== this.pid) ids.delete(id);
      }
    }
    for (const id of [...this.lastOrder.keys()]) if (!world.units.has(id)) this.lastOrder.delete(id);
    this.guardManager(world);
    if (p.relaunch) units = this.clearOut(world, p, units);
    const alarm = this.alarm(world);
    const raiders = alarm ? this.fightersAt(this.threat!, AI.defendTiles) : [];
    const small = this.few(world, p, strength(world, p, raiders), units);
    if (alarm && this.mode !== 'defend') {
      const out = units.filter((u) => this.waveIds.has(u.id) || this.reserves.has(u.id));
      if (!small && (this.mode === 'muster' || (!p.relaunch && this.recall(world, p, units.filter((u) => !out.includes(u)), out)))) {
        this.resumeAttack = this.mode === 'attack';
        this.mode = 'defend';
        this.lastOrder.clear();
      }
    }
    if (this.mode === 'defend' && !this.threat) {
      this.mode = this.resumeAttack && this.waveIds.size ? 'attack' : 'muster';
      this.goalKey = -1;
      this.lastOrder.clear();
    }
    if (!units.length) {
      this.waveIds.clear();
      this.reserves.clear();
      this.lastOrder.clear();
      return;
    }
    const m = this.muster(world);
    if (this.mode === 'defend') {
      this.orderGroup(world, units, this.standAt(world, p, units), false);
      return;
    }
    if (this.mode === 'muster') {
      // Launch with those who are here and fit: whoever is still on the way back from the last one isn't.
      const fit = units.filter((u) => !this.hurt(u) && u.order?.k !== 'repair' && dist2(u.x, u.y, m.x, m.y) <= (AI.gatherTiles * S) ** 2);
      const value = this.waveValue(world, p, fit);
      const together = value * 100 >= this.waveValue(world, p, units) * AI.togetherPct;
      const maxed = p.supplyUsed * 100 >= p.supplyCap * AI.maxedSupplyPct && together;
      const weak = this.weak(world);
      const prey = weak.size ? pickFoe(world, this.intel, { ...m, current: this.foe, weak }) : null;
      const counter = prey !== null && weak.has(prey.player) && isExact(prey) && value >= this.counterNeed(world, p, prey, m, fit);
      if (value < this.waveNeed(world)) this.readyAt = -1;
      else if (this.readyAt < 0) this.readyAt = world.tick;
      const ready = this.readyAt >= 0 && (together || world.tick - this.readyAt >= AI.launchWaitSec * T);
      const fight = world.phase === 'live' ? this.othersFight(world, m) : null;
      const third = fight !== null && value * 100 >= this.waveNeed(world) * AI.smokeWavePct;
      if (world.phase !== 'live' || !value || !(ready || maxed || third || counter)) {
        const detail = alarm ? this.detail(world, p, units, raiders, this.threat!) : [];
        this.orderGroup(world, detail, this.threat ?? m, false);
        this.keepHome(world, p, units.filter((u) => !detail.includes(u)), m);
        return;
      }
      this.launch(world, p, fit);
      if (counter) this.foe = prey.player;
      else if (fight) this.aim(world, fight, SMOKE);
    }
    this.attack(world, p, units, m, alarm);
  }

  /** One think of an attack: stay or give up, where to, who comes along. */
  private attack(world: World, p: Player, units: Unit[], m: { x: number; y: number }, alarm: boolean): void {
    let wave = units.filter((u) => this.waveIds.has(u.id));
    const c = wave.length ? this.centroid(this.body(wave)) : m;
    if (this.foe >= 0) this.track(world, this.foe, c);
    // The base it was sent for has fallen: from here on it is a new attack, if there is enough left for one.
    const won = this.foe >= 0 && this.fallenBase(world, this.foe);
    if (won) {
      this.foe = -1;
      this.launchValue = this.waveValue(world, p, wave);
    }
    const fighters = this.forGround(wave);
    const now = strength(world, p, fighters);
    const coming = units.filter((u) => this.reserves.has(u.id));
    const total = now + strength(world, p, this.forGround(coming));
    const tired = won && total * 100 < this.waveNeed(world) * this.patience(world, AI.goOnPct);
    // The odds where it stands: everybody of its own around, against every enemy it knows of there.
    const around = units.filter((u) => dist2(u.x, u.y, c.x, c.y) <= (AI.fightTiles * S) ** 2);
    const met = this.foesAt(c, AI.fightTiles, around);
    const theirs = this.worth(world, p, met);
    // At the gates of a base: everybody who is on the way there, against all that waits inside.
    const inside = this.garrison(c, wave);
    const all = [...wave, ...coming];
    const flee = this.patience(world, AI.fleePct);
    const beaten = theirs >= AI.fightMin && !this.matches(world, p, around, met, flee);
    const outmatched = (beaten && !this.matches(world, p, all, met, flee)) || !this.matches(world, p, all, inside, flee);
    const siege = this.siegePlan(world, p, wave);
    const winning = this.inBase(c) && this.matches(world, p, around, met, AI.upperHandPct) && this.matches(world, p, around, inside, AI.upperHandPct);
    const worn = this.launchValue * this.patience(world, this.level.retreatPct);
    const spent = !winning && total * 100 < worn && !this.wayOpen(world, p, wave, total, c);
    // A Core that is about to fall is worth more than the wave (§13.4): it stays for that, whatever the odds.
    if (!fighters.length || (!siege?.race && (tired || outmatched || spent))) {
      const back = units.filter((u) => this.waveIds.has(u.id) || this.reserves.has(u.id));
      if (back.length && !won && this.tokens < 1000) return; // out of breath: they turn back as soon as it can tell them to
      if (!won) this.wave = Math.min(AI.maxWaves, this.wave + 1);
      const worth = Math.max(theirs, this.worth(world, p, inside));
      if (this.foe >= 0 && worth >= AI.fightMin) this.grudge = { foe: this.foe, worth, tick: world.tick };
      this.mode = 'muster';
      this.target = null;
      this.lastOrder.clear();
      this.waveIds.clear();
      this.reserves.clear();
      if (this.sendOff(world, back, { t: 'move', units: back.map((u) => u.id), x: m.x, y: m.y, formation: true })) for (const u of back) this.lastOrder.set(u.id, world.tick);
      return;
    }
    const goal = this.attackGoal(world, p, wave);
    // Micro: pull badly hurt units back home, to the Repair Depot if there is one. They leave the wave and its launch
    // value, so pulling them never reads as losses. In a race for the Core every gun counts.
    if (this.level.micro && !siege?.race) {
      const hurt = wave.filter((u) => this.hurt(u));
      const ids = hurt.map((u) => u.id);
      const depot = hurt.length ? this.depot(world, p) : null;
      if (this.sendOff(world, hurt, depot ? { t: 'repair', units: ids, target: depot.id } : { t: 'move', units: ids, x: m.x, y: m.y, force: true })) {
        for (const id of ids) {
          this.waveIds.delete(id);
          this.lastOrder.set(id, world.tick);
        }
        this.launchValue = Math.max(0, this.launchValue - this.waveValue(world, p, hurt));
      }
    }
    // Reserves that have caught up are part of the wave now, and of what it can lose. Once it has gone in they gather
    // where it did, and follow as a group.
    const near = (u: Unit, at: { x: number; y: number }, tiles: number) => dist2(u.x, u.y, at.x, at.y) <= (tiles * S) ** 2;
    const st = this.stage;
    const camp = st?.over ? units.filter((u) => this.reserves.has(u.id) && near(u, st, AI.gatherTiles)) : [];
    const strong = camp.length > 0 && this.waveValue(world, p, camp) >= Math.max(AI.reinforceValue, Math.floor((now * AI.reservePct) / 100));
    for (const u of units) {
      if (!this.reserves.has(u.id) || !(near(u, c, AI.joinTiles) || (strong && camp.includes(u)))) continue;
      this.reserves.delete(u.id);
      this.waveIds.add(u.id);
      this.launchValue += this.waveValue(world, p, [u]);
    }
    wave = units.filter((u) => this.waveIds.has(u.id));
    // New ones set out as a group, unless home needs them or the wave is about finished: then they wait for the next one.
    if (!alarm && (winning || now * 100 >= this.launchValue * this.level.retreatPct)) {
      const gathered = units.filter((u) => !this.waveIds.has(u.id) && !this.reserves.has(u.id) && !this.hurt(u) && u.order?.k !== 'repair' && dist2(u.x, u.y, m.x, m.y) <= (AI.gatherTiles * S) ** 2);
      const close = dist2(c.x, c.y, m.x, m.y) <= (AI.reserveTiles * S) ** 2;
      const need = close ? Math.max(AI.reinforceValue, Math.floor((now * AI.reservePct) / 100)) : this.waveNeed(world);
      const at = this.stage ?? goal;
      if (gathered.length && this.waveValue(world, p, gathered) >= need && this.cmd({ t: 'move', units: gathered.map((u) => u.id), x: at.x, y: at.y, attackMove: true, formation: true })) {
        for (const u of gathered) {
          this.reserves.add(u.id);
          this.lastOrder.set(u.id, world.tick);
        }
      }
    }
    // Too weak alone, but not with those on their way: it falls back to them, and they go on together.
    const meet = coming.length && !siege?.race && (beaten || (!winning && now * 100 < worn)) ? this.centroid(this.body(coming)) : null;
    const wait = siege?.race || meet ? null : this.gather(world, p, units, c);
    if (meet) this.fallBack(world, wave, meet);
    else if (wait) this.orderGroup(world, wave, wait, true);
    else if (siege) this.besiege(world, p, wave, siege);
    else this.orderGroup(world, wave, goal, true);
    this.orderGroup(world, units.filter((u) => this.reserves.has(u.id)), this.stage ?? goal, false);
    const guard = units.filter((u) => !this.waveIds.has(u.id) && !this.reserves.has(u.id));
    if (alarm) this.orderGroup(world, guard, this.standAt(world, p, guard), false);
    else this.keepHome(world, p, guard, m);
  }

  /** What a wave at `c` learns about the place of the Core it is after, as long as it hasn't seen it. */
  private track(world: World, player: number, c: { x: number; y: number }): void {
    if (this.enemyStructs.some((k) => k.id === world.players[player].coreId)) return;
    const f = this.intel.fixes.get(player);
    if (!f) {
      // No ping, but it knows their buildings: they stand in its Build Area.
      const base = this.enemyStructs.filter((k) => k.owner === player && dist2(k.x, k.y, c.x, c.y) <= (AI.raidTiles * S) ** 2);
      if (base.length < AI.huntBuildings) return;
      const area = { ...this.centroid(base), r: coreRadius(world) * S };
      if (searchPoint(world, this.intel, area, area)) this.intel.fixes.set(player, { player, tick: world.tick, ...area });
    } else if (dist2(c.x, c.y, f.x, f.y) <= Math.max(AI.baseForgetTiles * S, f.r) ** 2) {
      // Standing where it should be: then it is somewhere around, or gone once all of that was looked at.
      if (isExact(f)) f.r = (AI.exactTiles + 1) * S;
      else if (!searchPoint(world, this.intel, f, f)) this.intel.fixes.delete(player);
    }
  }

  /** Everybody of the group goes to a point without stopping to fight. */
  private fallBack(world: World, units: readonly Unit[], to: { x: number; y: number }): void {
    const near = (AI.gatherTiles * S) ** 2;
    const send = units.filter((u) => {
      const o = u.order;
      if (dist2(u.x, u.y, to.x, to.y) <= near || world.tick - (this.lastOrder.get(u.id) ?? -1_000_000) < AI.reorderSec * T) return false;
      return o?.k !== 'move' || o.attackMove || dist2(o.x, o.y, to.x, to.y) > near;
    });
    if (this.sendOff(world, send, { t: 'move', units: send.map((u) => u.id), x: to.x, y: to.y })) for (const u of send) this.lastOrder.set(u.id, world.tick);
    this.goalKey = -1; // afterwards it is a new attack
  }

  /** Enough to deal with a few enemies: of those who can hit them whoever has set itself up near them, then the nearest. */
  private detail(world: World, p: Player, units: readonly Unit[], foes: readonly Sight[], at: { x: number; y: number }): Unit[] {
    const need = Math.max(1, Math.floor((strength(world, p, foes) * AI.detailPct) / 100));
    const out: Unit[] = [];
    let worth = 0;
    const rank = (u: Unit) => (staysPut(u) ? 0 : 1);
    for (const u of [...units].sort((a, b) => rank(a) - rank(b) || dist2(a.x, a.y, at.x, at.y) - dist2(b.x, b.y, at.x, at.y) || a.id - b.id)) {
      if (worth >= need) break;
      const able = strengthOn(world, p, [u], foes);
      if (!able) continue;
      out.push(u);
      worth += able;
    }
    return out;
  }

  /** The main body of a wave: whoever is around the unit with the most of it around. The others are stragglers. */
  private body(wave: readonly Unit[]): Unit[] {
    const r2 = (AI.fightTiles * S) ** 2;
    let best: Unit[] = [];
    let bv = -1;
    for (const u of wave) {
      const g = wave.filter((o) => dist2(o.x, o.y, u.x, u.y) <= r2);
      const v = g.reduce((n, o) => n + o.hp, 0);
      if (v <= bv) continue;
      bv = v;
      best = g;
      if (g.length === wave.length) break;
    }
    return best;
  }

  /**
   * One by one, the units of a wave would only feed the defenders of a base: outside it they wait for each other and for
   * the reserves. Returns the place while they do.
   */
  private gather(world: World, p: Player, units: readonly Unit[], c: { x: number; y: number }): { x: number; y: number } | null {
    const f = this.foe >= 0 ? this.intel.fixes.get(this.foe) : undefined;
    if (!f || f.r > AI.stageFixTiles * S) return null;
    if (this.stage?.foe !== this.foe) {
      this.stage = null;
      if (dist2(c.x, c.y, f.x, f.y) > (AI.stageTiles * S) ** 2) return null;
      this.stage = { foe: this.foe, x: c.x, y: c.y, tick: world.tick, over: false };
    }
    const st = this.stage!;
    if (st.over) return null;
    const all = units.filter((u) => this.waveIds.has(u.id) || this.reserves.has(u.id));
    const here = all.filter((u) => dist2(u.x, u.y, st.x, st.y) <= (AI.gatherTiles * S) ** 2);
    st.over = strength(world, p, here) * 100 >= strength(world, p, all) * AI.togetherPct || world.tick - st.tick >= AI.stageWaitSec * T;
    return st.over ? null : st;
  }

  /** Battle Smoke near enough to join in, that isn't the bot's own fight. */
  private othersFight(world: World, from: { x: number; y: number }): { x: number; y: number } | null {
    const f = nearestSmoke(world, this.intel, from.x, from.y, AI.smokeTiles);
    if (!f) return null;
    const own = (AI.smokeOwnTiles * S) ** 2;
    for (let i = 0; i < this.ownPos.length; i += 2) if (dist2(this.ownPos[i], this.ownPos[i + 1], f.x, f.y) <= own) return null;
    return f;
  }

  /**
   * What a wave does in the base it was sent for. A Core that falls before the wave does ends it all, §13.4 pays half of
   * everything they own: `race`, unless beating the defenders first costs less. Else an army that is a match for it comes
   * first: `fight`. With neither of the two everybody goes for one thing, `to`, instead of stopping for every Harvester
   * and Refinery under the guns of the turrets: the turret that hurts most for the time it takes to silence, then the
   * Core. Only the few it takes to deal with `foes` do that meanwhile.
   */
  private siegePlan(world: World, p: Player, wave: readonly Unit[]): SiegePlan | null {
    if (this.foe < 0 || !wave.length) return null;
    const c = this.centroid(this.body(wave));
    const known = this.coreOf(world, this.foe);
    const core = known ?? this.hunt(world, this.foe);
    if (!core || dist2(c.x, c.y, core.x, core.y) > (AI.siegeTiles * S) ** 2) return null;
    const here = wave.filter((u) => dist2(u.x, u.y, c.x, c.y) <= (AI.fightTiles * S) ** 2);
    // Their army may be waiting at the Core instead of coming out to meet the wave.
    const foes = [...new Set([...this.fightersAt(c, AI.focusTiles), ...this.fightersAt(core, AI.focusTiles)])];
    const army = strength(world, p, foes);
    const turrets = this.theirTurretsAt(core, AI.focusTiles, here);
    const first = fightLossPct(Math.floor(((army + turrets) * 100) / Math.max(1, strengthOn(world, p, here, foes, turrets))));
    // One it has never seen is taken to be like its own.
    const hp = core.id === PLACE ? world.structures.get(p.coreId)!.maxHp : (world.vision[p.team].ghosts.get(core.id)?.hp ?? 0);
    const race = known !== null && this.raceLossPct(world, here, foes, core, hp) <= Math.min(AI.racePct, first + AI.raceEdgePct);
    return { to: (race ? null : this.worstTurret(here)) ?? core, race, fight: !race && army * 100 >= strength(world, p, here) * AI.focusPct, foes: race ? [] : foes };
  }

  /** An enemy's Core where the bot has seen it, or where pings have pinned it down (`PLACE`: nobody can take aim at it yet). */
  private coreOf(world: World, player: number): Known | null {
    const id = world.players[player].coreId;
    const f = this.intel.fixes.get(player);
    return this.enemyStructs.find((k) => k.id === id) ?? (f && isExact(f) ? { id: PLACE, def: 'core', owner: player, x: f.x, y: f.y } : null);
  }

  /**
   * Where a wave looks for a Core that is only roughly known: in the middle of what the pings leave, then all around that.
   * Taking the outskirts apart instead, one building after the other, it would stand under the guns of the base until
   * nothing is left of it.
   */
  private hunt(world: World, player: number): Known | null {
    const f = this.intel.fixes.get(player);
    const at = f && searchPoint(world, this.intel, f, f);
    return at ? { id: PLACE, def: 'core', owner: player, x: at.x, y: at.y } : null;
  }

  /**
   * At the enemy's fighters: whoever has one in sight or in range fights, the others go where the nearest of them is,
   * firing at what they pass. Attack-moving there, they would stop for every building in sight, while the enemy puts up
   * new troops.
   */
  private engage(world: World, units: readonly Unit[], foes: readonly Sight[]): void {
    const c = this.centroid(units);
    const at = foes.reduce((a, f) => (dist2(f.x, f.y, c.x, c.y) < dist2(a.x, a.y, c.x, c.y) ? f : a));
    for (const attackMove of [true, false]) {
      const send = units.filter((u) => {
        const sight = unitDef(u.def).vision;
        const met = foes.some((f) => {
          const range = rangeOn(u, f);
          return range > 0 && dist2(u.x, u.y, f.x, f.y) <= (Math.max(sight, range) * S) ** 2;
        });
        if (met !== attackMove) return false;
        const o = u.order;
        return o?.k !== 'move' || !!o.attackMove !== attackMove || dist2(o.x, o.y, at.x, at.y) > (AI.onGoalTiles * S) ** 2;
      });
      if (send.length && this.cmd({ t: 'move', units: send.map((u) => u.id), x: at.x, y: at.y, attackMove })) for (const u of send) this.lastOrder.set(u.id, world.tick);
    }
  }

  /**
   * The defenders in sight first, if they are a match for the wave; else a detail keeps the last of them off its back.
   * Everybody else goes for one structure: whoever has it in reach shoots at it; the others move in, firing at what they
   * pass (told to attack it from afar, they would walk there without a shot).
   */
  private besiege(world: World, p: Player, wave: Unit[], plan: SiegePlan): void {
    const to = plan.to;
    this.siege = to.id;
    const foes = plan.foes.filter((f) => this.sightings.get(f.id)?.tick === this.lookedAt); // no chasing of memories
    const able = wave.filter((u) => foes.some((f) => (staysPut(u) ? reaches(world, u, f) : canHit(u, f))));
    if (able.length) {
      const detail = plan.fight ? able : this.detail(world, p, able, foes, this.centroid(foes));
      // Whoever has set itself up shoots at them by itself, once it isn't told to shoot at something else.
      const sent = detail.filter((u) => !staysPut(u));
      const freed = detail.filter((u) => staysPut(u) && u.order?.k === 'attack');
      if (freed.length) this.cmd({ t: 'stop', units: freed.map((u) => u.id) });
      if (sent.length) this.engage(world, sent, foes);
      wave = wave.filter((u) => !detail.includes(u));
    }
    // Anti-air and Linesmen attack-move there: that way they stay with those who shoot, and mend them (D-BEHAV-18).
    this.orderGroup(world, wave.filter((u) => isEscort(unitDef(u.def))), to, false);
    wave = this.forGround(wave);
    const [bw, bh] = structureDef(to.def).size;
    const shoot: number[] = [];
    const close: number[] = [];
    for (const u of wave) {
      const o = u.order;
      const put = staysPut(u);
      const near = put ? inReach(world, u, to) : isqrt(dist2(u.x, u.y, to.x, to.y)) <= (groundRange(u) + AI.siegeStepTiles) * S + ((Math.max(bw, bh) * S) >> 1);
      if (to.id !== PLACE && near) {
        if (o?.k !== 'attack' || o.target !== to.id) shoot.push(u.id);
      } else if (!put && (o?.k !== 'move' || o.attackMove || dist2(o.x, o.y, to.x, to.y) > (AI.onGoalTiles * S) ** 2)) close.push(u.id);
    }
    if (shoot.length && this.cmd({ t: 'attack', units: shoot, target: to.id })) for (const id of shoot) this.lastOrder.set(id, world.tick);
    if (close.length && this.cmd({ t: 'move', units: close, x: to.x, y: to.y })) for (const id of close) this.lastOrder.set(id, world.tick);
    this.goalKey = -1; // outside a base it goes on as a group
  }

  /**
   * The enemy turret within reach of the group that costs it most for the time it takes to get there and shoot it down.
   * It sticks to the one it is at, unless another one is clearly worse.
   */
  private worstTurret(units: readonly Unit[]): Known | null {
    const dps = dpsOf(units, 'structure');
    if (dps <= 0) return null;
    const c = this.centroid(units);
    let best: Known | null = null;
    let bs = 0;
    for (const k of this.enemyStructs) {
      const d = structureDef(k.def);
      const hurts = turretDpsOn(k.def, units, true);
      const away = isqrt(dist2(c.x, c.y, k.x, k.y));
      if (!hurts || away > (d.turret!.range + AI.turretSlackTiles) * S) continue;
      let score = Math.floor((hurts * 100_000) / (100 + Math.floor((away * 100) / S) + Math.floor((d.hp * 100) / dps)));
      if (k.id === this.siege) score = Math.floor((score * AI.siegeStickPct) / 100);
      if (score > bs) {
        bs = score;
        best = k;
      }
    }
    return best;
  }

  /** What is put back into a Core per second while it is being shot at: by its owner's commander, and by a Mender beside it. */
  private mendedPerSec(world: World, core: Known): number {
    const reach = ((DEFENSES.menderRadius + CORE_SIZE / 2) * S) ** 2;
    const mender = this.enemyStructs.some((k) => k.owner === core.owner && structureRole(k.def) === 'mender' && dist2(k.x, k.y, core.x, core.y) <= reach);
    const pct = COMMANDER.repairPctPerSec + (mender ? DEFENSES.menderHealPct / DEFENSES.menderIntervalSec : 0);
    return Math.floor((HEAL_HP_COUNTED * pct * modifyStat(world, world.players[core.owner], 'structure', structureDef(core.def), 'repairPct', 100)) / 10_000);
  }

  /** How much of the group (% of its HP) the defenders and turrets shoot down until the Core has fallen, while it is being mended. */
  private raceLossPct(world: World, here: readonly Unit[], foes: readonly Sight[], at: Known, coreHp: number): number {
    const near = (AI.focusTiles * S) ** 2;
    const dps = dpsOf(here, 'structure') - this.mendedPerSec(world, at);
    if (dps <= 0) return Infinity;
    let theirs = dpsOf(foes, 'heavy');
    for (const k of this.enemyStructs) if (dist2(k.x, k.y, at.x, at.y) <= near) theirs += turretDpsOn(k.def, here, true);
    let hp = 0;
    for (const u of here) hp += u.hp;
    // Getting into range counts as well.
    const c = this.centroid(here);
    const walk = Math.max(0, isqrt(dist2(c.x, c.y, at.x, at.y)) - AI.raceReachTiles * S);
    const sec = Math.floor(coreHp / dps) + Math.ceil(walk / S);
    return Math.floor((sec * theirs * 100) / Math.max(1, hp));
  }

  private aim(world: World, at: { x: number; y: number }, id: number): { x: number; y: number } {
    this.target = { x: at.x, y: at.y, id };
    this.targetAt = world.tick;
    return this.target;
  }

  /** Has this player lost their Core (out of the match, or an Exile)? */
  private fallenBase(world: World, player: number): boolean {
    return !world.players[player].alive || world.players[player].exile !== null;
  }

  /** Launch an attack wave with the given (healthy) army units. */
  private launch(world: World, p: Player, units: Unit[]): void {
    this.mode = 'attack';
    this.waveIds = new Set(units.map((u) => u.id));
    this.reserves.clear();
    this.readyAt = -1;
    this.launchValue = this.waveValue(world, p, units);
    if (this.foe >= 0 && this.fallenBase(world, this.foe)) this.foe = -1; // a new enemy, not the one that is gone
    this.target = null;
    this.siege = 0;
    this.stage = null;
    this.goalKey = -1;
    this.lastOrder.clear();
  }

  /**
   * Point a group at `goal` with attack-move. A new goal goes to the whole group as one formation order
   * (it marches at its slowest unit's speed); afterwards only units that went idle away from it are re-sent.
   */
  private orderGroup(world: World, units: Unit[], goal: { x: number; y: number }, group: boolean): void {
    units = units.filter((u) => !staysPut(u)); // they'd stay where they are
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
    const slack = (group ? AI.groupSlackTiles : AI.gatherTiles) * S;
    const onGoal2 = (AI.onGoalTiles * S) ** 2;
    const send: number[] = [];
    for (const u of units) {
      const last = this.lastOrder.get(u.id) ?? -1_000_000;
      if (world.tick - last < reorder) continue;
      const idle = !u.order && u.queue.length === 0;
      const far = dist2(u.x, u.y, goal.x, goal.y) > slack * slack;
      const onGoal = u.order?.k === 'move' && dist2(u.order.x, u.order.y, goal.x, goal.y) <= onGoal2;
      if (far && (idle || (!onGoal && !u.targetId && u.order?.k !== 'attack'))) send.push(u.id);
    }
    if (send.length && this.cmd({ t: 'move', units: send, x: goal.x, y: goal.y, attackMove: true })) {
      for (const id of send) this.lastOrder.set(id, world.tick);
    }
  }

  /**
   * Where the wave goes: a structure picked earlier while it stands; a fight between others (as the third party); a
   * base it is in (the Core if it is known, else the nearest building); visible enemies close by; the best located
   * enemy (searching its ping circle when that is all there is); any other known structure; else a search sweep.
   */
  private attackGoal(world: World, p: Player, units: Unit[]): { x: number; y: number } {
    const c = this.centroid(units);
    const t = this.target;
    const there = t !== null && dist2(c.x, c.y, t.x, t.y) <= (AI.sweepArriveTiles * S) ** 2;
    if (t && t.id > 0 && this.enemyStructs.some((k) => k.id === t.id)) return t;
    if (t && t.id === SMOKE && !there && world.tick - this.targetAt < AI.smokeChaseSec * T) return t;
    let best: Known | null = null;
    let bd = Infinity;
    for (const k of this.enemyStructs) {
      const d = dist2(c.x, c.y, k.x, k.y);
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    const raid = (AI.raidTiles * S) ** 2;
    // Hold the ground around a Core Vault until the commander has it.
    const prize = this.job();
    if (prize?.kind === 'vault' && dist2(c.x, c.y, prize.x, prize.y) <= raid) return { x: prize.x, y: prize.y };
    if (best && bd <= raid) return this.goFor(world, best);
    // Enemy units close to the wave.
    let eu: Unit | null = null;
    let ud = (AI.engageTiles * S) ** 2;
    for (const e of this.enemyUnits) {
      const d = dist2(c.x, c.y, e.x, e.y);
      if (d < ud) {
        ud = d;
        eu = e;
      }
    }
    if (eu) {
      this.target = null;
      return { x: eu.x, y: eu.y };
    }
    const foe = pickFoe(world, this.intel, { ...c, current: this.foe, weak: this.weak(world) });
    if (foe) {
      this.foe = foe.player;
      if (isExact(foe)) return this.aim(world, foe, world.players[foe.player].coreId === best?.id ? best.id : PLACE);
      const at = searchPoint(world, this.intel, foe, c);
      if (at) return this.aim(world, at, PLACE);
      this.intel.fixes.delete(foe.player); // searched all of it: they have moved
    }
    if (best) return this.goFor(world, best);
    // Sweep: keep the current sweep point until the army gets there. Battle Smoke is the best lead there is.
    if (t && t.id === PLACE && !there) return t;
    if (t && t.id === PLACE) this.sweepVisited.add(this.waypointKey(t));
    return this.aim(world, this.lead(world, c) ?? this.nextWaypoint(world, p, c.x, c.y, this.sweepVisited, 'search') ?? this.staleWaypoint(world, c), PLACE);
  }

  /** Attack a base through one of its known structures: at the Core if its spot is known, or where it may be. */
  private goFor(world: World, k: Known): { x: number; y: number } {
    this.foe = k.owner;
    const at = this.coreOf(world, k.owner) ?? this.hunt(world, k.owner) ?? k;
    return this.aim(world, at, at.id);
  }

  /** The latest Battle Smoke nobody has looked at since: somebody's base is probably near it. */
  private lead(world: World, from: { x: number; y: number }): { x: number; y: number } | null {
    for (let i = this.intel.smoke.length - 1; i >= 0; i--) {
      const at = searchPoint(world, this.intel, { ...this.intel.smoke[i], r: AI.smokeNearTiles * S }, from);
      if (at) return at;
    }
    return null;
  }

  /** Every waypoint explored and still no enemy: revisit, farthest from home first. */
  private staleWaypoint(world: World, from: { x: number; y: number }): { x: number; y: number } {
    this.sweepVisited.clear();
    const h = this.home(world)!;
    const W = world.map.width * S;
    const H = world.map.height * S;
    const e = AI.edgeMarginTiles * S;
    const corners = [
      { x: e, y: e },
      { x: W - e, y: e },
      { x: e, y: H - e },
      { x: W - e, y: H - e },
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
    const h = this.home(world)!;
    const foe = pickFoe(world, this.intel, { ...h, current: this.foe });
    if (foe ? isExact(foe) : this.enemyStructs.length > 0) {
      this.scoutId = 0; // the next target's base is known: the scout rejoins the army
      return;
    }
    if (!u || u.hp <= 0) {
      // The last one died out there: the next one waits a while.
      if (this.scoutId) {
        this.scoutId = 0;
        this.scoutAfter = world.tick + AI.scoutRetrySec * T;
      }
      if (world.tick < this.scoutAfter) return;
      // Fastest idle army unit becomes the scout, but no anti-air, and nobody who is a wall or a fortress in a fight.
      let best: Unit | undefined;
      for (const o of this.forGround(this.armyUnits(world)).filter((v) => !unitDef(v.def).deploy)) if (!best || o.speed > best.speed || (o.speed === best.speed && o.id < best.id)) best = o;
      if (!best) return;
      this.scoutId = best.id;
      u = best;
    }
    // A ping came in since the last order: chase it.
    const st = this.scoutTarget;
    const chase = foe && (!st || dist2(st.x, st.y, foe.x, foe.y) > (foe.r + AI.searchCellTiles * S) ** 2);
    if (u.order && !chase) return;
    if (st) this.sweepVisited.add(this.waypointKey(st));
    const wp = (foe ? searchPoint(world, this.intel, foe, u) : this.lead(world, u)) ?? this.nextWaypoint(world, p, u.x, u.y, this.sweepVisited, 'search') ?? this.staleWaypoint(world, u);
    if (this.cmd({ t: 'move', units: [u.id], x: wp.x, y: wp.y })) this.scoutTarget = wp;
  }
}
