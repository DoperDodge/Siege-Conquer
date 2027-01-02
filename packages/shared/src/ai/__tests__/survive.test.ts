// Bots that lose their base (§24 "Royale": Exile, Relaunch decisions; "Defense": Rebuild Ghosts).
import { describe, expect, it } from 'vitest';
import { AI } from '../../data/ai';
import { EXILE } from '../../data/constants';
import { structureDef } from '../../data/registry';
import { Ore } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { placeBuilt } from '../../sim/systems/construction';
import { NEUTRAL, type Structure, type Unit, type World } from '../../sim/types';
import { addStructure, removeStructure, spawnUnit } from '../../sim/world';
import { benchCommander, commander, core, moveCore, placeUnit, player, rich, run, see, weaponsFree, wire } from '../../sim/__tests__/helpers';
import type { Site } from '../errands';
import { relaunchSpot } from '../spots';
import { antiAir, refuge, wayAround } from '../survive';
import { army, botSim, peek, type BotSim } from './helpers';

const S = SUB_PER_TILE;
const T = TICK_RATE;

/**
 * A bot whose Core falls to player 1 on the next tick, on a map with its Derelict Cores. `setup` changes the map every
 * player starts with, `prepare` what happens until then.
 */
function exiled(prepare?: (b: BotSim, w: World) => void, setup?: (w: World) => void): BotSim & { w: World; sites: Structure[]; near: Structure } {
  const b = botSim('normal', 0, { keepNeutrals: true, setup });
  const w = b.sim.world;
  weaponsFree(w);
  run(b.sim, T); // it has looked around once
  prepare?.(b, w);
  const c = core(b.sim, 0);
  const sites = derelictCores(w).sort((p, q) => gap(p, c) - gap(q, c));
  killCore(w, 0, 1);
  run(b.sim, 1);
  expect(player(b.sim, 0).exile).not.toBeNull();
  return { ...b, w, sites, near: sites[0] };
}

function killCore(w: World, pid: number, by: number): void {
  const c = w.structures.get(w.players[pid].coreId)!;
  c.damageLog.push({ attacker: 0, owner: by, amount: 99_999, tick: w.tick });
  c.hp = 0;
}

const derelictCores = (w: World): Structure[] => [...w.structures.values()].filter((s) => s.site?.type === 'derelict_core');
const gap = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y) / S;

/** One more Derelict Core for the map (the sandbox has a single one, far away). */
function site(w: World, tx: number, ty: number): void {
  const s = addStructure(w, 'derelict_core', NEUTRAL, tx, ty, 0, 'active');
  s.site = { type: 'derelict_core' };
  w.sites.push({ type: 'derelict_core', structure: s.def, tx, ty, w: s.w, h: s.h });
}

/** A vein of 16 gold tiles. */
function gold(w: World, tx: number, ty: number): void {
  for (let i = 0; i < 16; i++) {
    const at = (ty + (i >> 2)) * w.map.width + tx + (i & 3);
    w.map.ore[at] = Ore.Gold;
    w.map.oreAmount[at] = 5_000_000;
  }
  w.map.version++;
}

describe('Exile (§13.5)', () => {
  it('flies to the nearest Derelict Core, reboots there and starts a new base', () => {
    const { sim, w, near, sent } = exiled();
    const p = player(sim, 0);
    const { tx, ty } = near;
    for (let i = 0; i < EXILE.durationSec && p.exile; i++) run(sim, T);
    expect(p.alive).toBe(true);
    expect(p.exile).toBeNull();
    const c = core(sim, 0);
    expect([c.tx, c.ty]).toEqual([tx, ty]);
    // It opens again from the first step on: nothing of the old base counts.
    rich(w, 0);
    sent.length = 0;
    run(sim, 40 * T);
    const mine = [...w.structures.values()].filter((s) => s.owner === 0 && s.id !== c.id);
    expect(mine.length).toBeGreaterThan(1);
    for (const s of mine) expect(gap(s, c)).toBeLessThan(40);
    expect(sent.some((k) => k.t === 'produce')).toBe(true);
  });

  it('takes everybody along who is not in the middle of an enemy base', () => {
    let home: Unit[] = [];
    let wave: Unit[] = [];
    let hv: Unit | undefined;
    const { sim, near, w } = exiled((b) => {
      const far = core(b.sim, 1);
      home = army(b.sim, 0, 'battle_tank', 3, 66, 72);
      hv = spawnUnit(b.sim.world, 'harvester', 0, 60 * S, 72 * S);
      wave = army(b.sim, 0, 'battle_tank', 6, Math.floor(far.x / S) - 14, Math.floor(far.y / S));
      see(b.sim.world);
      const k = peek(b.bot);
      k.perceive(b.sim.world, b.sim.world.players[0]);
      k.launch(b.sim.world, b.sim.world.players[0], wave);
    });
    run(sim, 2 * T);
    for (const u of [...home, hv!]) {
      expect(u.order?.k).toBe('move');
      expect(u.order?.k === 'move' && gap(u.order, near)).toBeLessThan(AI.gatherTiles);
    }
    for (const u of wave) if (w.units.has(u.id)) expect(u.order?.k === 'move' && gap(u.order, near) < AI.gatherTiles).toBe(false);
  });

  it('finds out that a Derelict Core is gone only when it gets there, and goes on to the next one', () => {
    const [ax, ay] = [100, 60];
    const [bx, by] = [100, 110];
    const { sim } = exiled(
      // Somebody took the nearest one long ago; nobody told the bot.
      (_, w) => removeStructure(w, w.structures.get(w.occ[ay * w.map.width + ax])!),
      (w) => {
        site(w, ax, ay);
        site(w, bx, by);
      },
    );
    const p = player(sim, 0);
    const u = commander(sim, 0);
    const dist = () => gap(u, { x: (ax + 2) * S, y: (ay + 2) * S });
    const before = dist();
    run(sim, 3 * T);
    expect(before - dist()).toBeGreaterThan(8); // it doesn't know: that way
    for (let i = 0; i < EXILE.durationSec && p.exile; i++) run(sim, T);
    expect(p.exile).toBeNull();
    expect([core(sim, 0)?.tx, core(sim, 0)?.ty]).toEqual([bx, by]);
  });

  it('prefers a Derelict Core without guns around it, and one it can still reach', () => {
    const at = { x: 100 * S, y: 100 * S, speed: Math.floor((4 * S) / T) };
    const known = (id: number, x: number, y: number): Site => ({ id, type: 'derelict_core', x: x * S, y: y * S, tx: x - 2, ty: y - 2, w: 4, h: 4 });
    const [a, b] = [known(1, 100, 60), known(2, 100, 160)];
    expect(refuge(at, [a, b], [], 90 * T)?.id).toBe(1);
    expect(refuge(at, [a, b], [{ x: 104 * S, y: 60 * S, r: 8 * S }], 90 * T)?.id).toBe(2);
    expect(refuge(at, [b], [{ x: 104 * S, y: 160 * S, r: 8 * S }], 90 * T)?.id).toBe(2); // there is no other
    // 60 tiles take 15 s, the channel 10 s: with 22 s left only the near one is in time, guns or not.
    expect(refuge(at, [a, b], [{ x: 104 * S, y: 60 * S, r: 8 * S }], 22 * T)?.id).toBe(1);
    expect(refuge(at, [{ ...a, type: 'relic_site' }], [], 90 * T)).toBeNull();
  });

  it('flies around anti-air it knows of', () => {
    const { sim } = botSim('normal', 0);
    const w = sim.world;
    const at = { x: 50 * S, y: 100 * S };
    const to = { x: 150 * S, y: 100 * S };
    expect(wayAround(w, at, to, [])).toEqual(to);
    const guns = { x: 100 * S, y: 103 * S, r: 10 * S };
    const p = wayAround(w, at, to, [guns]);
    // Past them on the short side (they are south of the line), out of their reach.
    expect(p.y).toBeLessThan(at.y);
    expect(gap(p, guns)).toBeGreaterThan(10);
    expect(gap(p, guns)).toBeLessThan(12);
    // Off the map on that side: the long way around.
    const edge = { x: 100 * S, y: 9 * S, r: 10 * S };
    const q = wayAround(w, { x: 50 * S, y: 6 * S }, { x: 150 * S, y: 6 * S }, [edge]);
    expect(q.y).toBeGreaterThan(edge.y);
    // Guns around the goal can't be avoided, those beside the way don't matter.
    expect(wayAround(w, at, to, [{ x: 150 * S, y: 104 * S, r: 10 * S }])).toEqual(to);
    expect(wayAround(w, at, to, [{ x: 100 * S, y: 120 * S, r: 10 * S }])).toEqual(to);
  });

  it('takes turrets and troops that hit air for anti-air, and nothing else', () => {
    const flak = { def: 'flak_array', x: 10 * S, y: 10 * S };
    const spark = { def: 'spark', x: 20 * S, y: 10 * S };
    const { sim } = botSim('normal', 0);
    const [rocket, tank] = [army(sim, 1, 'rocket_trooper', 1, 30, 30)[0], army(sim, 1, 'battle_tank', 1, 40, 30)[0]];
    const found = antiAir([flak, spark], [rocket, tank]);
    expect(found.map((c) => c.x)).toEqual([flak.x, rocket.x]);
    expect(found[0].r).toBe((structureDef('flak_array').turret!.range + AI.exile.clearTiles) * S);
  });
});

describe('a new home', () => {
  it('looks for gold around the new Core, and calls the Harvesters there', () => {
    let hv: Unit | undefined;
    const { sim, bot, w, sent } = exiled(
      ({ sim: s }) => {
        hv = spawnUnit(s.world, 'harvester', 0, 50 * S, 66 * S);
        run(s, T);
      },
      (world) => {
        site(world, 100, 60);
        gold(world, 46, 60);
        gold(world, 116, 60);
      },
    );
    const old = peek(bot).nearestGold();
    expect([old.tx, old.ty]).toEqual([49, 62]);
    const p = player(sim, 0);
    sent.length = 0;
    for (let i = 0; i < EXILE.durationSec && p.exile; i++) run(sim, T);
    expect(core(sim, 0).tx).toBe(100);
    run(sim, 4 * T);
    const v = peek(bot).nearestGold();
    expect([v.tx, v.ty]).toEqual([116, 62]);
    expect(sent.filter((k) => k.t === 'harvest')).toEqual([{ t: 'harvest', units: [hv!.id], tile: v.ty * w.map.width + v.tx }]);
    expect(hv!.order?.k).toBe('harvest');
  });
});

describe('after a raid', () => {
  /** A bot with a Barracks at the end of a line of two nodes, and an enemy that has just shot them down. */
  function raided() {
    const b = botSim('normal', 0);
    const w = b.sim.world;
    weaponsFree(w);
    benchCommander(w, 1);
    rich(w, 0);
    const c = core(b.sim, 0);
    return { ...b, w, c };
  }

  it('puts a building up again where it stood', () => {
    const { sim, bot, w, c } = raided();
    placeBuilt(w, 'power_node', 0, c.tx + 6, c.ty + 5);
    const bar = placeBuilt(w, 'barracks', 0, c.tx + 9, c.ty + 7);
    const { tx, ty } = bar;
    run(sim, 1);
    bar.hp = 0;
    run(sim, 2);
    expect(player(sim, 0).rebuildGhosts.map((g) => g.def)).toEqual(['barracks']);
    const spot = peek(bot).oldSpot(w, player(sim, 0), 'barracks');
    expect(spot).toMatchObject({ tx, ty });
    // Not while something else is in the way.
    placeBuilt(w, 'wind_turbine', 0, tx, ty);
    expect(peek(bot).oldSpot(w, player(sim, 0), 'barracks')).toBeNull();
  });

  it('restores all the lines a raid has cut at once, but not under fire', () => {
    const { sim, bot, w, c, sent } = raided();
    const nodes = [placeBuilt(w, 'power_node', 0, c.tx + 7, c.ty), placeBuilt(w, 'power_node', 0, c.tx + 12, c.ty)];
    const at = nodes.map((n) => [n.tx, n.ty]);
    run(sim, 1);
    for (const n of nodes) n.hp = 0;
    run(sim, 2);
    const b = peek(bot);
    const p = player(sim, 0);
    b.threat = { x: c.x + 12 * S, y: c.y };
    expect(b.restoreNodes(w, p)).toBe(false);
    b.threat = null;
    sent.length = 0;
    expect(b.restoreNodes(w, p)).toBe(true);
    const plans = sent.flatMap((k) => (k.t === 'plan_add' ? k.plans : []));
    expect(plans.map((g) => [g.tx, g.ty])).toEqual(at);
    run(sim, 1);
    expect(b.restoreNodes(w, p)).toBe(false); // they are plans now
  });

  it('sells what it has lost touch with when raiders come for it, and defends the rest', () => {
    const { sim, bot, w, c, sent } = raided();
    const lost = placeBuilt(w, 'refinery', 0, c.tx + 60, c.ty);
    const kept = wire(w, placeBuilt(w, 'barracks', 0, c.tx + 8, c.ty + 8));
    run(sim, 2 * T);
    expect([...peek(bot).cutOff]).toEqual([lost.id]);
    expect(peek(bot).countActive(w, 'refinery')).toBe(0);
    expect(sent.some((k) => k.t === 'sell')).toBe(false);
    const raider = army(sim, 1, 'battle_tank', 1, lost.tx - 6, lost.ty)[0];
    raider.stance = 'hold_fire';
    placeUnit(spawnUnit(w, 'scout_bike', 0, 0, 0), lost.tx + 4, lost.ty);
    run(sim, 2 * T);
    expect(sent.filter((k) => k.t === 'sell')).toEqual([{ t: 'sell', ids: [lost.id] }]);
    expect(peek(bot).threat).toBeNull();
    expect(kept.state).toBe('active');
  });
});

describe('Core Relaunch out of a lost base (§13.8)', () => {
  /** Gold near (100, 120), far from both bases: the only place worth moving to. */
  const vein = (w: World) => gold(w, 100, 118);

  /** `tanks` raiders of player 1 in front of the bot's Core, eleven minutes into the match, and the cash ($) it has. */
  function besieged(cash: number, opts: { tanks?: number; from?: number; min?: number; faction?: FactionId; setup?: (w: World) => void; prepare?: (b: BotSim, w: World) => void } = {}) {
    const b = botSim('normal', 0, { factions: [opts.faction ?? 'bulwark', 'voltwrights'], setup: opts.setup ?? vein });
    const w = b.sim.world;
    w.tick += (opts.min ?? 11) * 60 * T;
    weaponsFree(w);
    const p = player(b.sim, 0);
    p.cash = cash * 1000;
    benchCommander(w, 1);
    opts.prepare?.(b, w);
    const c = core(b.sim, 0);
    const raiders = army(b.sim, 1, 'battle_tank', opts.tanks ?? 8, c.tx + (opts.from ?? 12), c.ty);
    for (const u of raiders) u.stance = 'hold_fire';
    see(w);
    b.sent.length = 0;
    return { ...b, w, p, c, raiders };
  }
  const steel = ({ sim }: BotSim) => (player(sim, 0).materials.steel = 200_000);
  const jumps = (b: BotSim) => b.sent.filter((k) => k.t === 'relaunch');

  it('leaves with the Core, for ground far from the raiders and near gold, and starts over there', () => {
    const b = besieged(4000, { prepare: steel });
    const { sim, w, p, c } = b;
    const old = { x: c.x, y: c.y };
    run(sim, 3 * T);
    expect(jumps(b)).toHaveLength(1);
    expect(p.relaunch?.stage).toBe('prep');
    const to = { x: (p.relaunch!.tx + 2) * S, y: (p.relaunch!.ty + 2) * S };
    expect(gap(to, old)).toBeGreaterThan(AI.spots.fleeTiles - 1);
    expect(gap(to, { x: 102 * S, y: 120 * S })).toBeLessThan(AI.spots.gold[1].tiles + 3);
    run(sim, 32 * T);
    expect(p.relaunch).toBeNull();
    expect(gap(core(sim, 0), to)).toBeLessThan(1);
    b.sent.length = 0;
    rich(w, 0);
    run(sim, 20 * T);
    const mine = [...w.structures.values()].filter((s) => s.owner === 0 && s.id !== p.coreId);
    expect(mine.length).toBeGreaterThan(0);
    for (const s of mine) expect(gap(s, core(sim, 0))).toBeLessThan(40);
  });

  it('sells what has to stay behind when it is short of cash, but nothing that fights, nor the Exchange', () => {
    let keep: Structure[] = [];
    const b = besieged(600, {
      prepare: ({ sim }, w) => {
        const { tx, ty } = core(sim, 0);
        for (const [def, dx, dy] of [['war_factory', -8, 0], ['refinery', -8, 6], ['locator_array', 0, 8], ['comms_array', 6, 8], ['barracks', 10, 8]] as const) {
          const s = placeBuilt(w, def, 0, tx + dx, ty + dy);
          s.spentCash = (structureDef(def).cost.cash ?? 0) * 1000;
        }
        keep = [placeBuilt(w, 'exchange', 0, tx, ty - 6), placeBuilt(w, 'spark', 0, tx + 6, ty - 6), placeBuilt(w, 'wind_turbine', 0, tx - 6, ty - 6)];
        for (const s of keep) s.spentCash = 5_000_000;
      },
    });
    const { sim, w, p } = b;
    run(sim, 2 * T);
    // $2,500 and 150 steel at $7.50: $3,025 short, that is all of it but the Barracks ($250) and the Comms Array ($500) would leave $125 open.
    const sold = b.sent.flatMap((k) => (k.t === 'sell' ? k.ids : []));
    expect(sold.length).toBeGreaterThan(2);
    for (const s of keep) expect(sold).not.toContain(s.id);
    expect(new Set(sold).size).toBe(sold.length); // nothing twice
    expect(jumps(b)).toHaveLength(0);
    run(sim, 4 * T);
    expect(p.relaunch?.stage).toBe('prep');
    expect(b.sent.filter((k) => k.t === 'exchange')).toEqual([{ t: 'exchange', material: 'steel', amount: 150, buy: true }]);
    for (const s of keep) expect(w.structures.get(s.id)?.state).toBe('active');
    // It has left the ground: the rest goes too.
    run(sim, 22 * T);
    expect(p.relaunch?.stage).toBe('flight');
    run(sim, 4 * T);
    expect([...w.structures.values()].filter((s) => s.owner === 0 && s.id !== p.coreId)).toEqual([]);
  });

  it('fights on when even selling everything would not pay for it', () => {
    const b = besieged(600, { prepare: ({ sim }, w) => void (placeBuilt(w, 'barracks', 0, core(sim, 0).tx - 6, core(sim, 0).ty).spentCash = 500_000) });
    run(b.sim, 4 * T);
    expect(b.sent.filter((k) => k.t === 'sell' || k.t === 'relaunch')).toEqual([]);
  });

  it('stays while the base can still be held, or help is on its way', () => {
    // A match for them at home.
    const held = besieged(4000, { prepare: (b) => void [steel(b), army(b.sim, 0, 'battle_tank', 6, 62, 70)] });
    run(held.sim, 2 * T);
    expect(jumps(held)).toHaveLength(0);
    // The army is out, but it is bigger than the raid.
    const out = besieged(4000, { prepare: (b) => void [steel(b), army(b.sim, 0, 'battle_tank', 12, 62, 110)] });
    run(out.sim, 2 * T);
    expect(jumps(out)).toHaveLength(0);
    // They are at the edge of the base, not at the Core.
    const edge = besieged(4000, { from: 24, prepare: (b, w) => void [steel(b), placeBuilt(w, 'spark', 0, 80, 62)] });
    run(edge.sim, 2 * T);
    expect(peek(edge.bot).threat).not.toBeNull();
    expect(jumps(edge)).toHaveLength(0);
  });

  it('tries another place when the sim refuses one: an enemy Core is there that it does not know of', () => {
    const b = besieged(4000, {
      setup: (w) => {
        gold(w, 100, 118);
        gold(w, 60, 160);
      },
      prepare: (o) => {
        steel(o);
        moveCore(o.sim.world, 1, 110, 124);
      },
    });
    // (The bot is on its own here: nobody has told it where player 1 lives.)
    b.w.vision[0].ghosts.clear();
    b.w.vision[0].explored.fill(1);
    run(b.sim, 6 * T);
    expect(jumps(b).length).toBeGreaterThan(1);
    expect(b.p.relaunch).not.toBeNull();
    expect(gap({ x: (b.p.relaunch!.tx + 2) * S, y: (b.p.relaunch!.ty + 2) * S }, core(b.sim, 1))).toBeGreaterThan(29);
  });

  it('prefers a quiet place to one on the way between enemy bases, and keeps clear of troops it has seen', () => {
    const { w, p } = besieged(4000);
    // The same gold twice: halfway between two enemy bases, and off every road.
    const [road, quiet] = [{ x: 126 * S, y: 70 * S }, { x: 180 * S, y: 170 * S }];
    w.map.ore.fill(Ore.None);
    for (const a of [road, quiet]) gold(w, a.x / S - 2, a.y / S - 2);
    w.vision[0].explored.fill(1);
    const tiles = [...w.map.ore.keys()].filter((i) => w.map.ore[i] === Ore.Gold);
    const base = (x: number, y: number) => ({ x: x * S, y: y * S, r: 0 });
    const spot = (fixes: ReturnType<typeof base>[], troops: { x: number; y: number }[] = []) => relaunchSpot(w, p, { gold: tiles, from: base(60, 190), fixes, refused: [], troops })!;
    const by = (a: { x: number; y: number }, at: { x: number; y: number }) => gap(a, at) < AI.spots.gold[1].tiles + 3;
    const enemies = [base(60, 70), base(190, 70)];
    expect(by(spot([]), road)).toBe(true); // (with nothing to tell them apart, the first one)
    expect(by(spot(enemies), quiet)).toBe(true);
    // Troops on the one, troops on the other: whatever the roads say.
    expect(by(spot([], [quiet]), road)).toBe(true);
    expect(by(spot([], [road]), quiet)).toBe(true);
    expect(by(spot(enemies, [quiet]), road)).toBe(true);
  });

  it('lands somewhere else when enemies turn up where the Core was going to', () => {
    const b = besieged(4000, {
      setup: (w) => {
        gold(w, 100, 118);
        gold(w, 60, 124);
      },
      prepare: steel,
    });
    const { sim, w, p } = b;
    run(sim, 3 * T);
    const first = { x: (p.relaunch!.tx + 2) * S, y: (p.relaunch!.ty + 2) * S };
    expect(jumps(b)).toHaveLength(1);
    army(sim, 1, 'battle_tank', 3, Math.floor(first.x / S), Math.floor(first.y / S) + 5).forEach((u) => (u.stance = 'hold_fire'));
    spawnUnit(w, 'harvester', 0, first.x, first.y); // one of its own is there already and sees them
    run(sim, 3 * T);
    expect(jumps(b)).toHaveLength(2);
    const second = { x: (p.relaunch!.tx + 2) * S, y: (p.relaunch!.ty + 2) * S };
    expect(gap(first, second)).toBeGreaterThan(AI.spots.awayTiles);
    // It stays with that one.
    run(sim, 27 * T);
    expect(jumps(b)).toHaveLength(2);
    expect(p.relaunch).toBeNull();
    expect(gap(core(sim, 0), second)).toBeLessThan(1);
  });

  it('uses Emergency Thrusters at once, whatever the clock and the cash say; the Caravan can not leave at all', () => {
    const b = besieged(0, { min: 7, prepare: ({ sim }) => void (player(sim, 0).relics = ['gold_seeder', 'emergency_thrusters']) });
    run(b.sim, 3 * T);
    expect(b.p.relaunch).toMatchObject({ stage: 'prep', emergency: true });
    expect(b.p.relics).toEqual(['gold_seeder']);
    const early = besieged(4000, { min: 7, prepare: steel });
    run(early.sim, 3 * T);
    expect(jumps(early)).toHaveLength(0);
    const caravan = besieged(4000, { faction: 'iron_caravan', prepare: steel });
    run(caravan.sim, 3 * T);
    expect(jumps(caravan)).toHaveLength(0);
  });

  it('sends the Harvesters ahead; the fighters leave with the Core, or before it when it can take the raiders alone', () => {
    const go = (tanks: number) => {
      let hv: Unit | undefined;
      let squad: Unit[] = [];
      const b = besieged(4000, {
        tanks,
        prepare: (o, w) => {
          steel(o);
          hv = spawnUnit(w, 'harvester', 0, 50 * S, 66 * S);
          squad = army(o.sim, 0, 'rifleman', 3, 58, 58);
        },
      });
      run(b.sim, 4 * T);
      expect(b.p.relaunch?.stage).toBe('prep');
      const to = { x: (b.p.relaunch!.tx + 2) * S, y: (b.p.relaunch!.ty + 2) * S };
      const leaves = (u: Unit) => u.order?.k === 'move' && gap(u.order, to) < AI.gatherTiles;
      const grunts = squad.filter((u) => u.id !== peek(b.bot).scoutId);
      expect(grunts).toHaveLength(2);
      return { ...b, hv: hv!, grunts, leaves };
    };
    // 4 Battle Tanks need a minute for the Core, 16 of them a quarter of that.
    const few = go(4);
    expect([few.hv, ...few.grunts].map(few.leaves)).toEqual([true, true, true]);
    const many = go(16);
    expect([many.hv, ...many.grunts].map(many.leaves)).toEqual([true, false, false]);
    run(many.sim, 20 * T);
    expect(many.p.relaunch?.stage).toBe('flight');
    expect(many.grunts.map(many.leaves)).toEqual([true, true]);
    expect(peek(many.bot).threat).toBeNull();
  });
});
