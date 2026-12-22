// Bots that lose their base (§24 "Royale": Exile, Relaunch decisions; "Defense": Rebuild Ghosts).
import { describe, expect, it } from 'vitest';
import { AI } from '../../data/ai';
import { EXILE } from '../../data/constants';
import { structureDef } from '../../data/registry';
import { Ore } from '../../data/terrain';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { placeBuilt } from '../../sim/systems/construction';
import { NEUTRAL, type Structure, type Unit, type World } from '../../sim/types';
import { addStructure, removeStructure, spawnUnit } from '../../sim/world';
import { benchCommander, commander, core, placeUnit, player, rich, run, see, weaponsFree, wire } from '../../sim/__tests__/helpers';
import type { Site } from '../errands';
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
    const vein = (w: World, x: number, y: number) => {
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 4; dx++) {
          const i = (y + dy) * w.map.width + x + dx;
          w.map.ore[i] = Ore.Gold;
          w.map.oreAmount[i] = 5_000_000;
        }
      }
      w.map.version++;
    };
    let hv: Unit | undefined;
    const { sim, bot, w, sent } = exiled(
      ({ sim: s }) => {
        hv = spawnUnit(s.world, 'harvester', 0, 50 * S, 66 * S);
        run(s, T);
      },
      (world) => {
        site(world, 100, 60);
        vein(world, 46, 60);
        vein(world, 116, 60);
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
