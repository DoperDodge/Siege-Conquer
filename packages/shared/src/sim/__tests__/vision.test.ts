// Fog of war & vision (§12, §5.1 veils, §11.8 stealth & detection, §21.6 incremental vision).
import { describe, expect, it } from 'vitest';
import '../../index';
import { registerFaction, structureDef, unitDef } from '../../data/registry';
import { T } from '../../data/terrain';
import { SUB_PER_TILE } from '../../math/fixed';
import { defaultSettings } from '../settings';
import { Sim } from '../sim';
import { rebuildSpatial } from '../spatial';
import { coreRadius } from '../systems/matchflow';
import { computeLos, inDisc } from '../vision/los';
import { resetVisionCache, vision } from '../systems/vision';
import type { Structure, Unit, World } from '../types';
import {
  addRevealer,
  addSmoke,
  canSee,
  fogChanges,
  isStealthed,
  registerShroudProvider,
  seenVeils,
  shownVeils,
  teamFogStates,
  tileExplored,
  tileVisible,
  unregisterShroudProvider,
  veilsSeen,
  visibleEntities,
  visibleTeamCount,
  type ShroudMask,
} from '../visibility';
import { addStructure, removeStructure, removeUnit, spawnUnit } from '../world';
import { PLAIN } from './helpers';

// The shared package compiles without DOM/node libs; wall-clock timing is test-only (perf measurement).
declare const performance: { now(): number };
declare const console: { log(...args: unknown[]): void };

// Test-only stealth defs (§11.8): copies of the Rifleman with each stealth mode; and a wall that hides what is behind it
// (§15.6) but sees nothing itself.
registerFaction({
  faction: PLAIN,
  units: [
    { ...unitDef('rifleman'), id: 'vtest_cloak', stealth: 'permanent' },
    { ...unitDef('rifleman'), id: 'vtest_lurker', stealth: 'stationary' },
    { ...unitDef('rifleman'), id: 'vtest_burrower', stealth: 'burrow' },
  ],
  structures: [{ ...structureDef('copper_wall'), id: 'vtest_bastion', vision: 0, flags: ['wall', 'blocksVision'] }],
});

type Fog = 'standard' | 'explored' | 'off';

function makeSim(opts: { seed?: number; mapId?: string; fog?: Fog; live?: boolean } = {}): Sim {
  const mapId = opts.mapId ?? 'sandbox';
  const settings = defaultSettings({ skipDrop: true, mapId });
  if (opts.fog) settings.fog = opts.fog;
  const sim = new Sim({
    seed: opts.seed ?? 1,
    mapId,
    settings,
    players: [
      { id: 0, name: 'A', faction: PLAIN, team: 0, color: 0 },
      { id: 1, name: 'B', faction: PLAIN, team: 1, color: 1 },
    ],
  });
  if (opts.live !== false) goLive(sim.world);
  return sim;
}

function goLive(w: World): void {
  w.phase = 'live';
  w.graceEndTick = 0;
}

/** Sub-unit coordinate of a tile center. */
const tc = (t: number): number => t * SUB_PER_TILE + SUB_PER_TILE / 2;
const idx = (w: World, x: number, y: number): number => y * w.map.width + x;
const vis = (w: World, team: number, x: number, y: number): boolean => tileVisible(w, team, idx(w, x, y));

function setTerrain(w: World, x0: number, y0: number, x1: number, y1: number, t: T, elev = 0): void {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      w.map.terrain[idx(w, x, y)] = t;
      w.map.elevation[idx(w, x, y)] = elev;
    }
  }
  w.map.version++;
}

/** Flat open grass test field (sandbox: far from both cores and every neutral site). */
function field(w: World): void {
  setTerrain(w, 52, 52, 108, 108, T.Grass);
}

function unitAt(w: World, def: string, owner: number, x: number, y: number): Unit {
  const u = spawnUnit(w, def, owner, tc(x), tc(y));
  u.lastFiredTick = -100000;
  return u;
}

function moveTo(u: Unit, x: number, y: number): void {
  u.x = tc(x);
  u.y = tc(y);
}

function snapshot(w: World): string[] {
  return w.vision.map((tv) => `${hashArr(tv.visCount)}:${hashArr(tv.explored)}:${hashArr(tv.detect)}`);
}

function hashArr(a: ArrayLike<number>): number {
  let h = 2166136261;
  for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i], 16777619) >>> 0;
  return h;
}

/** Small deterministic LCG for test layouts. */
function lcg(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
}

// ------------------------------------------------------------------------------------------ radius & LOS
describe('vision radius & line of sight (§12.2–§12.3)', () => {
  it('reveals a disc of the unit vision radius for its team only', () => {
    const w = makeSim().world;
    field(w);
    vision(w);
    expect(vis(w, 0, 80, 80)).toBe(false);
    const before = visibleTeamCount(w, 0);
    unitAt(w, 'rifleman', 0, 80, 80); // vision 7
    vision(w);
    expect(vis(w, 0, 80, 80)).toBe(true);
    expect(vis(w, 0, 87, 80)).toBe(true);
    expect(vis(w, 0, 88, 80)).toBe(false);
    expect(vis(w, 0, 85, 85)).toBe(true);
    expect(vis(w, 0, 86, 85)).toBe(false);
    expect(vis(w, 0, 80, 73)).toBe(true);
    expect(tileExplored(w, 0, idx(w, 87, 80))).toBe(true);
    expect(vis(w, 1, 80, 80)).toBe(false);
    expect(tileExplored(w, 1, idx(w, 80, 80))).toBe(false);
    expect(visibleTeamCount(w, 0) - before).toBeGreaterThan(140); // ≈ π·7² + rim
    const ch = fogChanges(w, 0);
    expect(ch.full || ch.tiles.includes(idx(w, 87, 80))).toBe(true);
  });

  it('forests block LOS; units inside a forest see 2 tiles; air sees over trees', () => {
    const w = makeSim().world;
    field(w);
    setTerrain(w, 84, 70, 84, 90, T.Forest);
    const u = unitAt(w, 'rifleman', 0, 80, 80);
    vision(w);
    expect(vis(w, 0, 84, 80)).toBe(true); // the tree line itself
    expect(vis(w, 0, 85, 80)).toBe(false);
    expect(vis(w, 0, 86, 80)).toBe(false);
    expect(vis(w, 0, 80, 86)).toBe(true);

    // Clearing the trees (map.version bump) invalidates the cached footprint (§21.6).
    setTerrain(w, 84, 70, 84, 90, T.Grass);
    vision(w);
    expect(vis(w, 0, 86, 80)).toBe(true);
    // ...and trees appearing next to a stationary source (painted as an open-ground disc) block again.
    setTerrain(w, 83, 70, 83, 90, T.RubberTree);
    vision(w);
    expect(vis(w, 0, 83, 80)).toBe(true);
    expect(vis(w, 0, 85, 80)).toBe(false);
    setTerrain(w, 83, 70, 83, 90, T.Grass);

    // Inside a forest block: radius 2, sees through the trees around it.
    setTerrain(w, 83, 74, 91, 86, T.Forest);
    moveTo(u, 86, 80);
    vision(w);
    expect(vis(w, 0, 88, 80)).toBe(true);
    expect(vis(w, 0, 86, 82)).toBe(true);
    expect(vis(w, 0, 89, 80)).toBe(false);
    expect(vis(w, 0, 86, 84)).toBe(false);

    // Air units ignore LOS blockers.
    removeUnit(w, u);
    unitAt(w, 'strike_jet', 0, 80, 80); // vision 10
    vision(w);
    expect(vis(w, 0, 89, 80)).toBe(true);
    expect(vis(w, 0, 90, 80)).toBe(true);
  });

  it('shadowcasting on open ground reveals exactly the radius disc (open-ground fast path)', () => {
    const W = 64;
    const cls = new Uint8Array(W * W);
    const depth = new Uint8Array(W * W);
    for (const origin of [32 * W + 32, 2 * W + 3, 0]) {
      for (let r = 1; r <= 20; r++) {
        const fp = new Set(computeLos(cls, depth, W, W, origin, r));
        const ox = origin % W;
        const oy = Math.floor(origin / W);
        let n = 0;
        for (let y = 0; y < W; y++) {
          for (let x = 0; x < W; x++) {
            if (!inDisc(x - ox, y - oy, r)) continue;
            n++;
            expect(fp.has(y * W + x)).toBe(true);
          }
        }
        expect(fp.size).toBe(n);
      }
    }
  });

  it('ruins and smoke block LOS', () => {
    const w = makeSim().world;
    field(w);
    setTerrain(w, 84, 70, 84, 90, T.Ruins);
    unitAt(w, 'rifleman', 0, 80, 80);
    vision(w);
    expect(vis(w, 0, 86, 80)).toBe(false);
    setTerrain(w, 84, 70, 84, 90, T.Grass);
    vision(w);
    expect(vis(w, 0, 86, 80)).toBe(true);

    addSmoke(w, tc(84), tc(80), 1, 40);
    vision(w);
    expect(vis(w, 0, 83, 80)).toBe(true); // the near edge of the cloud is seen
    expect(vis(w, 0, 85, 80)).toBe(false);
    expect(vis(w, 0, 87, 80)).toBe(false);
    w.tick += 41;
    vision(w);
    expect(vis(w, 0, 87, 80)).toBe(true);
  });

  it('low ground sees only 1 tile past the cliff edge; high ground and air see everything', () => {
    const w = makeSim().world;
    field(w);
    // Plateau x 90..104 (elevation 1) with a cliff rim at x = 90.
    setTerrain(w, 90, 60, 104, 100, T.Grass, 1);
    setTerrain(w, 90, 60, 90, 100, T.Cliff, 1);
    const low = unitAt(w, 'rifleman', 0, 86, 80);
    vision(w);
    expect(vis(w, 0, 83, 80)).toBe(true);
    expect(vis(w, 0, 90, 80)).toBe(true); // cliff edge
    expect(vis(w, 0, 91, 80)).toBe(true); // 1 tile past it
    expect(vis(w, 0, 92, 80)).toBe(false);
    expect(vis(w, 0, 93, 80)).toBe(false);

    // A unit on high ground looks down over the rim.
    moveTo(low, 94, 80);
    vision(w);
    expect(vis(w, 0, 88, 80)).toBe(true);
    expect(vis(w, 0, 87, 80)).toBe(true);
    expect(vis(w, 0, 100, 80)).toBe(true);

    // Air units see onto high ground from anywhere.
    removeUnit(w, low);
    unitAt(w, 'strike_jet', 1, 86, 80);
    vision(w);
    expect(vis(w, 1, 92, 80)).toBe(true);
    expect(vis(w, 1, 95, 80)).toBe(true);
    expect(vis(w, 0, 92, 80)).toBe(false);
  });

  it('explored tiles persist after the source leaves', () => {
    const w = makeSim().world;
    field(w);
    const u = unitAt(w, 'rifleman', 0, 80, 80);
    vision(w);
    expect(vis(w, 0, 87, 80)).toBe(true);
    moveTo(u, 60, 60);
    vision(w);
    expect(vis(w, 0, 87, 80)).toBe(false);
    expect(tileExplored(w, 0, idx(w, 87, 80))).toBe(true);
    expect(vis(w, 0, 60, 60)).toBe(true);
    removeUnit(w, u);
    vision(w);
    expect(vis(w, 0, 60, 60)).toBe(false);
    expect(tileExplored(w, 0, idx(w, 60, 60))).toBe(true);
  });

  it('night: vision −2, never below 3 (§12.7)', () => {
    const w = makeSim().world;
    field(w);
    unitAt(w, 'rifleman', 0, 80, 80);
    const site = addStructure(w, 'spark', 0, 70, 70, 0, 'building'); // under construction: vision 2
    w.night = true;
    vision(w);
    expect(vis(w, 0, 85, 80)).toBe(true);
    expect(vis(w, 0, 86, 80)).toBe(false);
    expect(vis(w, 0, 72, 70)).toBe(true); // radius 2 stays 2
    w.night = false;
    vision(w);
    expect(vis(w, 0, 86, 80)).toBe(true);
    expect(vis(w, 0, 87, 80)).toBe(true);
    expect(site.state).toBe('building');
  });
});

describe('Bastion Walls (§15.6)', () => {
  /** 20 units of either side, two and two on the same spot, among 200 walls: player 0's, player 1's and nobody's. */
  function scatter(wall: (w: World, side: number, x: number, y: number) => void): World {
    const w = makeSim().world;
    field(w);
    const rnd = lcg(5);
    const taken = new Set<number>();
    for (let k = 0; k < 200; k++) {
      const [side, x, y] = [rnd(3) - 1, 54 + rnd(50), 54 + rnd(50)];
      if (taken.has(idx(w, x, y))) continue;
      taken.add(idx(w, x, y));
      wall(w, side, x, y);
    }
    for (let k = 0; k < 20; k++) {
      const [def, x, y] = [['rifleman', 'scout_bike', 'strike_jet'][rnd(3)], 54 + rnd(50), 54 + rnd(50)];
      for (const pid of [0, 1]) unitAt(w, def, pid, x, y);
    }
    vision(w);
    return w;
  }

  it('are to everybody else what ruins are, and nothing at all to their own side', () => {
    const real = scatter((w, side, x, y) => addStructure(w, 'vtest_bastion', side, x, y, 0, 'active'));
    const open = scatter(() => {});
    for (const me of [0, 1]) {
      const ruins = scatter((w, side, x, y) => {
        if (side !== me) setTerrain(w, x, y, x, y, T.Ruins);
      });
      expect(hashArr(real.vision[me].visCount)).toBe(hashArr(ruins.vision[me].visCount));
      expect(hashArr(real.vision[me].visCount)).not.toBe(hashArr(open.vision[me].visCount));
    }
  });
});

// ------------------------------------------------------------------------------------------ structures
describe('structure vision & detection sources', () => {
  it('turrets see range + 1; under construction 2; plans nothing', () => {
    const w = makeSim().world;
    field(w);
    const s = addStructure(w, 'spark', 0, 80, 80, 0, 'plan'); // range 5 → vision 6
    vision(w);
    expect(vis(w, 0, 80, 80)).toBe(false);
    s.state = 'building';
    vision(w);
    expect(vis(w, 0, 82, 80)).toBe(true);
    expect(vis(w, 0, 83, 80)).toBe(false);
    s.state = 'active';
    vision(w);
    expect(vis(w, 0, 86, 80)).toBe(true);
    expect(vis(w, 0, 87, 80)).toBe(false);
  });

  it('a captured comms tower gives its new owner vision 20', () => {
    const w = makeSim().world;
    const tower = [...w.structures.values()].find((s) => s.def === 'comms_tower')!;
    const cx = Math.floor(tower.x / SUB_PER_TILE);
    const cy = Math.floor(tower.y / SUB_PER_TILE);
    vision(w);
    expect(vis(w, 0, cx + 15, cy)).toBe(false); // neutral sites see nothing
    tower.owner = 0;
    vision(w);
    expect(vis(w, 0, cx + 15, cy)).toBe(true);
    expect(vis(w, 0, cx, cy + 15)).toBe(true);
    expect(vis(w, 1, cx + 15, cy)).toBe(false);
  });

  it('detection: Sensor Tower 10, Comms Array + Detection Suite 8, commander T2 4', () => {
    const w = makeSim().world;
    field(w);
    const det = (x: number, y: number): number => w.vision[0].detect[idx(w, x, y)];
    const comms = addStructure(w, 'comms_array', 0, 60, 60, 0, 'active');
    vision(w);
    expect(det(61, 61)).toBe(0);
    w.players[0].upgrades.add('detection_suite');
    vision(w);
    expect(det(61, 61)).toBeGreaterThan(0);
    expect(det(61 + 8, 61)).toBeGreaterThan(0);
    expect(det(61 + 10, 61)).toBe(0);
    removeStructure(w, comms);
    addStructure(w, 'sensor_tower', 0, 90, 60, 0, 'active');
    vision(w);
    expect(det(61, 61)).toBe(0);
    expect(det(91 + 10, 61)).toBeGreaterThan(0);
    const cmd = spawnUnit(w, 'commander_t2', 0, tc(80), tc(95));
    vision(w);
    expect(det(84, 95)).toBeGreaterThan(0);
    expect(det(85, 95)).toBe(0);
    removeUnit(w, cmd);
    vision(w);
    expect(det(84, 95)).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------ ghosts
describe('ghosts of enemy structures (§12.4)', () => {
  it('ghost persists out of vision with last-known state; clears when the dead structure’s tiles are seen again', () => {
    const w = makeSim().world;
    field(w);
    const eye = unitAt(w, 'rifleman', 0, 80, 80);
    const s = addStructure(w, 'barracks', 1, 84, 78, 0, 'active');
    vision(w);
    expect(canSee(w, 0, s)).toBe(true);
    const g = w.vision[0].ghosts.get(s.id)!;
    expect(g).toBeTruthy();
    expect(g.def).toBe('barracks');
    expect(g.hp).toBe(s.hp);
    expect(w.vision[1].ghosts.has(s.id)).toBe(false); // no ghosts of your own

    moveTo(eye, 60, 60);
    vision(w);
    expect(canSee(w, 0, s)).toBe(false);
    const hpSeen = s.hp;
    s.hp -= 100;
    vision(w);
    expect(w.vision[0].ghosts.get(s.id)!.hp).toBe(hpSeen);

    removeStructure(w, s); // dies unseen
    for (let k = 0; k < 3; k++) vision(w);
    expect(w.vision[0].ghosts.has(s.id)).toBe(true);
    moveTo(eye, 80, 80);
    vision(w);
    expect(w.vision[0].ghosts.has(s.id)).toBe(false);
  });

  it('a structure destroyed while visible leaves no ghost; plans and fx.noGhost never leave ghosts', () => {
    const w = makeSim().world;
    field(w);
    const eye = unitAt(w, 'rifleman', 0, 80, 80);
    const s = addStructure(w, 'spark', 1, 84, 80, 0, 'active');
    const plan = addStructure(w, 'barracks', 1, 78, 84, 0, 'plan');
    const hidden = addStructure(w, 'spark', 1, 76, 80, 0, 'active');
    hidden.fx.noGhost = true;
    vision(w);
    expect(w.vision[0].ghosts.has(s.id)).toBe(true);
    expect(canSee(w, 0, plan)).toBe(true); // plans are visible while in vision
    expect(w.vision[0].ghosts.has(plan.id)).toBe(false);
    expect(canSee(w, 0, hidden)).toBe(true);
    expect(w.vision[0].ghosts.has(hidden.id)).toBe(false);

    removeStructure(w, s);
    vision(w);
    expect(w.vision[0].ghosts.has(s.id)).toBe(false);

    moveTo(eye, 60, 60);
    vision(w);
    expect(canSee(w, 0, plan)).toBe(false);
    expect(visibleEntities(w, 0).structures.includes(plan)).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------ stealth
describe('stealth & detection (§11.8)', () => {
  function setup(def: string): { w: World; eye: Unit; target: Unit } {
    const w = makeSim().world;
    field(w);
    const eye = unitAt(w, 'rifleman', 0, 80, 80);
    const target = unitAt(w, def, 1, 84, 80);
    vision(w);
    rebuildSpatial(w);
    return { w, eye, target };
  }

  it('permanent stealth: hidden unless detected, adjacent, recently fired or revealed', () => {
    const { w, eye, target } = setup('vtest_cloak');
    expect(isStealthed(w, target)).toBe(true);
    expect(vis(w, 0, 84, 80)).toBe(true);
    expect(canSee(w, 0, target)).toBe(false);
    expect(canSee(w, 1, target)).toBe(true); // own units

    target.lastFiredTick = w.tick;
    expect(canSee(w, 0, target)).toBe(true);
    w.tick += 41; // 2 s later
    expect(canSee(w, 0, target)).toBe(false);

    target.statuses.push({ id: 'revealed', stacks: 1, untilTick: w.tick + 100, magnitude: 0, source: 0 });
    expect(canSee(w, 0, target)).toBe(true);
    target.statuses.length = 0;

    moveTo(eye, 83, 80); // 1 tile away (≤ 1.5)
    rebuildSpatial(w);
    vision(w);
    expect(canSee(w, 0, target)).toBe(true);
    moveTo(eye, 82, 80); // 2 tiles away
    rebuildSpatial(w);
    vision(w);
    expect(canSee(w, 0, target)).toBe(false);

    addStructure(w, 'sensor_tower', 0, 76, 76, 0, 'active');
    vision(w);
    expect(canSee(w, 0, target)).toBe(true);
    expect(isStealthed(w, target)).toBe(true);
    expect(visibleEntities(w, 0).units.includes(target)).toBe(true);
  });

  it('stationary stealth: kicks in after 1 s without moving or 2 s without firing', () => {
    const { w, target } = setup('vtest_lurker');
    target.lastMovedTick = w.tick;
    expect(isStealthed(w, target)).toBe(false);
    expect(canSee(w, 0, target)).toBe(true);
    w.tick += 20;
    expect(isStealthed(w, target)).toBe(true);
    expect(canSee(w, 0, target)).toBe(false);
    target.lastFiredTick = w.tick - 10;
    expect(isStealthed(w, target)).toBe(false);
    w.tick += 40;
    expect(isStealthed(w, target)).toBe(true);
  });

  it('burrowed units ignore the proximity rule; only detection reveals them', () => {
    const { w, eye, target } = setup('vtest_burrower');
    expect(isStealthed(w, target)).toBe(false);
    target.burrowed = true;
    expect(isStealthed(w, target)).toBe(true);
    moveTo(eye, 83, 80);
    rebuildSpatial(w);
    vision(w);
    expect(canSee(w, 0, target)).toBe(false);
    addRevealer(w, 0, tc(84), tc(80), 3, 20, true); // a Flare/Sweep detects
    vision(w);
    expect(canSee(w, 0, target)).toBe(true);
  });

  it('infantry in tall grass is hidden from viewers more than 2 tiles away', () => {
    const w = makeSim().world;
    field(w);
    setTerrain(w, 82, 76, 90, 84, T.TallGrass);
    const eye = unitAt(w, 'rifleman', 0, 79, 80);
    const inf = unitAt(w, 'rifleman', 1, 84, 80);
    const car = unitAt(w, 'gun_buggy', 1, 84, 82);
    vision(w);
    rebuildSpatial(w);
    expect(canSee(w, 0, inf)).toBe(false);
    expect(canSee(w, 0, car)).toBe(true); // vehicles aren't hidden by grass
    moveTo(eye, 82, 80);
    rebuildSpatial(w);
    vision(w);
    expect(canSee(w, 0, inf)).toBe(true);
  });

  it('units inside transports/garrisons are never visible to enemies', () => {
    const { w, target } = setup('rifleman');
    expect(canSee(w, 0, target)).toBe(true);
    target.inside = 999;
    expect(canSee(w, 0, target)).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------ veils
describe('Grace Veils (§5.1)', () => {
  it('hides an enemy base during grace and stops hiding at weapons free', () => {
    const sim = makeSim({ live: false });
    const w = sim.world;
    expect(w.phase).toBe('grace');
    const core = w.structures.get(w.players[1].coreId)!;
    const cx = Math.floor(core.x / SUB_PER_TILE);
    const cy = Math.floor(core.y / SUB_PER_TILE);
    const R = coreRadius(w);
    const ex = cx + R + 4;
    const jet = unitAt(w, 'strike_jet', 0, ex, cy); // vision 10, sees ~6 tiles into the veil
    const intruder = unitAt(w, 'rifleman', 1, cx + R - 3, cy);
    vision(w);
    expect(vis(w, 0, ex - 3, cy)).toBe(true); // outside the veil
    expect(vis(w, 0, cx + R - 3, cy)).toBe(false);
    expect(tileExplored(w, 0, idx(w, cx + R - 3, cy))).toBe(false);
    expect(canSee(w, 0, intruder)).toBe(false);
    expect(canSee(w, 0, core)).toBe(false);
    expect(vis(w, 1, cx, cy)).toBe(true); // the owner sees inside its own veil
    expect(veilsSeen(w, 0).has(core.id)).toBe(true);
    expect((w.cache.veilSeen as Set<number>[])[0].has(core.id)).toBe(true);
    expect(veilsSeen(w, 1).has(core.id)).toBe(false);
    expect(seenVeils(w, 0)).toEqual([{ coreId: core.id, owner: 1, x: core.x, y: core.y, radius: R }]);
    expect(seenVeils(w, 1)).toEqual([]);
    // What the players are shown: their own veil, and the enemy's once they have seen its edge.
    const own = w.structures.get(w.players[0].coreId)!;
    expect(shownVeils(w, 0)).toEqual([{ owner: 0, x: own.x, y: own.y }, { owner: 1, x: core.x, y: core.y }]);
    expect(shownVeils(w, 1)).toEqual([{ owner: 1, x: core.x, y: core.y }]);
    expect(visibleEntities(w, 0).units.includes(intruder)).toBe(false);

    goLive(w);
    vision(w);
    expect(vis(w, 0, cx + R - 3, cy)).toBe(true);
    expect(tileExplored(w, 0, idx(w, cx + R - 3, cy))).toBe(true);
    expect(canSee(w, 0, intruder)).toBe(true);
    expect(jet.owner).toBe(0);
  });

  it('veils hide even with fog off', () => {
    const w = makeSim({ fog: 'off', live: false }).world;
    const core = w.structures.get(w.players[1].coreId)!;
    vision(w);
    expect(canSee(w, 0, core)).toBe(false);
    goLive(w);
    vision(w);
    expect(canSee(w, 0, core)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------ settings & revealers
describe('fog settings, revealers & masks', () => {
  it("fog 'off': everything visible except stealth; 'explored': explored from the start", () => {
    const w = makeSim({ fog: 'off' }).world;
    field(w);
    const enemy = unitAt(w, 'rifleman', 1, 200, 30);
    const cloak = unitAt(w, 'vtest_cloak', 1, 200, 32);
    vision(w);
    expect(vis(w, 0, 200, 30)).toBe(true);
    expect(canSee(w, 0, enemy)).toBe(true);
    expect(canSee(w, 0, cloak)).toBe(false);
    expect(visibleTeamCount(w, 0)).toBe(w.map.width * w.map.height);

    const w2 = makeSim({ fog: 'explored' }).world;
    vision(w2);
    expect(tileExplored(w2, 0, idx(w2, 128, 128))).toBe(true);
    expect(vis(w2, 0, 128, 128)).toBe(false);
  });

  it('addRevealer lights an area (with detection) and expires', () => {
    const sim = makeSim();
    const w = sim.world;
    field(w);
    const cloak = unitAt(w, 'vtest_cloak', 1, 81, 80);
    addRevealer(w, 0, tc(80), tc(80), 5, 10, true);
    sim.step();
    sim.step();
    expect(vis(w, 0, 80, 80)).toBe(true);
    expect(vis(w, 0, 85, 80)).toBe(true);
    expect(w.vision[0].detect[idx(w, 80, 80)]).toBeGreaterThan(0);
    expect(canSee(w, 0, cloak)).toBe(true);
    for (let k = 0; k < 12; k++) sim.step();
    expect(vis(w, 0, 80, 80)).toBe(false);
    expect(w.vision[0].detect[idx(w, 80, 80)]).toBe(0);
    expect(tileExplored(w, 0, idx(w, 80, 80))).toBe(true);
    expect(canSee(w, 0, cloak)).toBe(false);
  });

  it('shroud-mask providers (§15.2 hook): masked tiles need a source inside, capped at insideCap', () => {
    const w = makeSim().world;
    field(w);
    const tiles = new Uint8Array(w.map.width * w.map.height);
    for (let y = 76; y <= 84; y++) for (let x = 82; x <= 90; x++) tiles[idx(w, x, y)] = 1;
    const mask: ShroudMask = { tiles, version: 1, insideCap: 3 };
    registerShroudProvider('vtest_mist', (_w, team) => (team === 0 ? mask : null));
    try {
      const eye = unitAt(w, 'rifleman', 0, 78, 80);
      vision(w);
      expect(vis(w, 0, 80, 80)).toBe(true);
      expect(vis(w, 0, 83, 80)).toBe(false);
      expect(vis(w, 1, 83, 80)).toBe(false);
      moveTo(eye, 86, 80); // inside the mist: Fog Blind radius 3
      vision(w);
      expect(vis(w, 0, 88, 80)).toBe(true);
      expect(vis(w, 0, 90, 80)).toBe(false);
      expect(tileExplored(w, 0, idx(w, 88, 80))).toBe(false); // no terrain memory in mist
    } finally {
      unregisterShroudProvider('vtest_mist');
    }
    vision(w);
    expect(vis(w, 0, 90, 80)).toBe(true); // mask gone → full rebuild with radius 7
  });
});

// ------------------------------------------------------------------------------------------ determinism & perf
function populate(w: World, n: number, seed: number): { u: Unit; vx: number; vy: number }[] {
  const rnd = lcg(seed);
  const defs = ['rifleman', 'gun_buggy', 'battle_tank', 'scout_bike', 'strike_jet', 'rocket_trooper'];
  const out: { u: Unit; vx: number; vy: number }[] = [];
  for (let k = 0; k < n; k++) {
    const u = unitAt(w, defs[k % defs.length], k & 1, 20 + rnd(216), 20 + rnd(216));
    const speed = 200 + rnd(400); // 1–3 tiles/s in sub-units per tick
    const vx = rnd(2) ? speed : -speed;
    const vy = rnd(3) - 1 ? (rnd(2) ? speed : -speed) : 0;
    out.push({ u, vx, vy });
  }
  return out;
}

function stepMovers(w: World, movers: { u: Unit; vx: number; vy: number }[]): void {
  const max = w.map.width * SUB_PER_TILE - 1;
  for (const m of movers) {
    m.u.x += m.vx;
    m.u.y += m.vy;
    if (m.u.x < 0 || m.u.x > max) {
      m.vx = -m.vx;
      m.u.x = Math.min(max, Math.max(0, m.u.x));
    }
    if (m.u.y < 0 || m.u.y > max) {
      m.vy = -m.vy;
      m.u.y = Math.min(max, Math.max(0, m.u.y));
    }
    m.u.lastMovedTick = w.tick;
  }
}

describe('determinism & incremental correctness (§21.3, §21.6)', () => {
  it('incremental updates equal a from-scratch rebuild, and runs are reproducible', () => {
    const run = (): { w: World; snaps: string[][] } => {
      const w = makeSim({ seed: 9 }).world;
      const movers = populate(w, 120, 77);
      addStructure(w, 'sensor_tower', 0, 120, 60, 0, 'active');
      const snaps: string[][] = [];
      for (let t = 0; t < 200; t++) {
        w.tick++;
        stepMovers(w, movers);
        if (t === 50) w.night = true;
        if (t === 120) w.night = false;
        if (t === 80) setTerrain(w, 100, 100, 104, 104, T.Forest);
        if (t % 2 === 0) vision(w);
        if (t % 40 === 0) snaps.push(snapshot(w));
      }
      return { w, snaps };
    };
    const a = run();
    const b = run();
    expect(a.snaps).toEqual(b.snaps);

    const w = a.w;
    vision(w);
    const counts = w.vision.map((tv) => Array.from(tv.visCount));
    const dets = w.vision.map((tv) => Array.from(tv.detect));
    resetVisionCache(w);
    vision(w);
    for (let t = 0; t < w.vision.length; t++) {
      expect(hashArr(w.vision[t].visCount)).toBe(hashArr(counts[t]));
      expect(hashArr(w.vision[t].detect)).toBe(hashArr(dets[t]));
    }
  });

  it('the same with Bastion Walls going up, changing sides and coming down', () => {
    const w = makeSim({ seed: 9 }).world;
    const movers = populate(w, 120, 77);
    const rnd = lcg(11);
    const walls: Structure[] = [];
    for (let t = 0; t < 300; t++) {
      w.tick++;
      stepMovers(w, movers);
      for (let k = 0; k < 3; k++) {
        const [x, y] = [100 + rnd(40), 100 + rnd(40)];
        if (!w.occ[idx(w, x, y)]) walls.push(addStructure(w, 'vtest_bastion', rnd(3) - 1, x, y, 0, rnd(4) ? 'active' : 'building'));
      }
      const s = walls[rnd(walls.length)];
      if (rnd(3) === 0) s.owner = rnd(3) - 1;
      else if (rnd(2) === 0) s.state = 'active';
      else {
        removeStructure(w, s);
        walls.splice(walls.indexOf(s), 1);
      }
      if (t % 2 === 0) vision(w);
      if (t % 50 !== 48) continue;
      const kept = snapshot(w);
      resetVisionCache(w);
      vision(w);
      expect(w.vision.map((tv) => hashArr(tv.visCount)), `tick ${t}`).toEqual(kept.map((line) => Number(line.split(':')[0])));
    }
    expect(walls.length).toBeGreaterThan(100);
  });

  it('full sim runs give identical fog for the same seed', () => {
    const a = makeSim({ seed: 21, live: false });
    const b = makeSim({ seed: 21, live: false });
    for (const sim of [a, b]) {
      const w = sim.world;
      const ids: number[] = [];
      for (let k = 0; k < 6; k++) ids.push(unitAt(w, 'scout_bike', 0, 60 + k, 60).id);
      sim.command(0, { t: 'move', units: ids, x: tc(128), y: tc(100) });
    }
    for (let t = 0; t < 200; t++) {
      a.step();
      b.step();
    }
    expect(snapshot(a.world)).toEqual(snapshot(b.world));
    expect(a.checksum()).toBe(b.checksum());
  });
});

describe('vision performance (§21.4)', () => {
  it('500 moving units on the 256² sandbox: < 2 ms per vision update on average', () => {
    const w = makeSim({ seed: 3 }).world;
    const movers = populate(w, 500, 1234);
    // A base's worth of structures for ghosts/detection.
    for (let k = 0; k < 40; k++) addStructure(w, k % 5 === 0 ? 'sensor_tower' : 'spark', k & 1, 30 + (k % 10) * 20, 30 + Math.floor(k / 10) * 50, 0, 'active');
    for (let t = 0; t < 40; t++) {
      w.tick++;
      stepMovers(w, movers);
      if (t % 2 === 0) vision(w);
    }
    let total = 0;
    let calls = 0;
    let worst = 0;
    for (let t = 0; t < 400; t++) {
      w.tick++;
      stepMovers(w, movers);
      if (t % 2 !== 0) continue;
      const t0 = performance.now();
      vision(w);
      const dt = performance.now() - t0;
      total += dt;
      worst = Math.max(worst, dt);
      calls++;
    }
    const avg = total / calls;
    console.log(`[vision perf] 500 units, sandbox 256²: avg ${avg.toFixed(3)} ms / update, worst ${worst.toFixed(3)} ms (${calls} updates)`);
    expect(avg).toBeLessThan(2);
  });
});

// ------------------------------------------------------------------------------------------ whole-map form
describe('teamFogStates (whole-map tileVisible / tileExplored)', () => {
  it('matches the per-tile queries for every tile, fog setting and team, veils included', () => {
    for (const fog of ['standard', 'explored', 'off'] as const) {
      for (const live of [false, true]) {
        const w = makeSim({ fog, live }).world;
        unitAt(w, 'rifleman', 0, 40, 40);
        unitAt(w, 'strike_jet', 1, 120, 60);
        vision(w);
        const n = w.map.width * w.map.height;
        for (const team of [-1, 0, 1, 7]) {
          const out = new Uint8Array(n).fill(9);
          teamFogStates(w, team, out);
          let mismatches = 0;
          for (let i = 0; i < n; i++) {
            const want = tileVisible(w, team, i) ? 2 : tileExplored(w, team, i) ? 1 : 0;
            if (out[i] !== want) mismatches++;
          }
          expect(mismatches, `fog ${fog}, live ${live}, team ${team}`).toBe(0);
        }
      }
    }
  });
});

// Keep the Structure type referenced for readers of the ghost tests.
export type { Structure };
