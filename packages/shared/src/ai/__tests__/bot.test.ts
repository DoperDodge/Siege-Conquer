// Bot AI (§24): attach/detach, the APM cap, reaction delays, fog fairness, base layout, attack waves.
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS, type BotLevel } from '../../data/ai';
import { structureDef, structureRole } from '../../data/registry';
import { Ore } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { validatePlacement } from '../../sim/buildarea';
import type { Command } from '../../sim/commands';
import type { Sim } from '../../sim/sim';
import type { Unit, World } from '../../sim/types';
import { addStructure, spawnUnit } from '../../sim/world';
import { benchCommander, commander, core, placeUnit, rich, run, see, testSim, weaponsFree } from '../../sim/__tests__/helpers';
import type { Bot } from '../bot';
import { attachBots } from '../runner';

const S = SUB_PER_TILE;
const T = TICK_RATE;

/** A test sandbox with player `pid` as a bot of the given level. `setup` runs before the bot is created. */
function botSim(level: BotLevel = 'normal', pid = 0, opts: { factions?: FactionId[]; setup?: (w: World) => void } = {}): { sim: Sim; bot: Bot; sent: Command[]; detach: () => void } {
  const sim = testSim({ factions: opts.factions });
  opts.setup?.(sim.world);
  const p = sim.world.players[pid];
  p.isBot = true;
  p.botLevel = level;
  const sent: Command[] = [];
  const orig = sim.command.bind(sim);
  sim.command = (who: number, c: Command) => {
    if (who === pid) sent.push(c);
    orig(who, c);
  };
  const h = attachBots(sim);
  return { sim, bot: h.bots[0], sent, detach: h.detach };
}

/** Bot internals the tests inspect (state lives outside the world). */
const peek = (b: Bot): any => b as any;

/** Lay an ore patch (top-left tx, ty; w × h tiles) and tell the map it changed. Returns the tile indices. */
function orePatch(w: World, ore: number, tx: number, ty: number, pw: number, ph: number, amount: number): number[] {
  const out: number[] = [];
  for (let y = ty; y < ty + ph; y++) {
    for (let x = tx; x < tx + pw; x++) {
      const i = y * w.map.width + x;
      w.map.ore[i] = ore;
      w.map.oreAmount[i] = amount;
      out.push(i);
    }
  }
  w.map.version++;
  return out;
}

function army(sim: Sim, pid: number, def: string, n: number, tx: number, ty: number): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = spawnUnit(sim.world, def, pid, 0, 0);
    placeUnit(u, tx + (i % 4), ty + Math.floor(i / 4));
    out.push(u);
  }
  return out;
}

describe('bot runner', () => {
  it('attaches one bot per isBot player and detach stops it', () => {
    const { sim, sent, detach } = botSim('normal');
    run(sim, 200);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.some((c) => c.t === 'plan_add')).toBe(true);
    detach();
    const n = sent.length;
    run(sim, 400);
    expect(sent.length).toBe(n);
  });

  it('runs its hook before the tick, so a command lands the same tick', () => {
    const sim = testSim();
    const seen: number[] = [];
    const off = sim.onTick((w) => seen.push(w.tick));
    run(sim, 3);
    off();
    run(sim, 2);
    expect(seen).toEqual([0, 1, 2]);
  });

  it('ignores human players', () => {
    const sim = testSim();
    const h = attachBots(sim);
    expect(h.bots.length).toBe(0);
  });
});

describe('difficulty knobs', () => {
  it.each(['easy', 'normal', 'hard'] as BotLevel[])('%s stays within its APM cap', (level) => {
    const { sim, bot } = botSim(level);
    rich(sim.world, 0); // money is never the limit: the cap is
    weaponsFree(sim.world);
    const minutes = 3;
    run(sim, minutes * 60 * T);
    const apm = BOT_LEVELS[level].apm;
    const burst = Math.max(AI.minBurst, Math.floor((apm * AI.burstSec) / 60));
    expect(bot.actions).toBeLessThanOrEqual(apm * minutes + burst);
    expect(bot.actions).toBeGreaterThan(0);
  });

  it.each(['easy', 'normal', 'hard', 'brutal'] as BotLevel[])('%s reacts to a threat at its base exactly its reaction delay later', (level) => {
    // The delay runs on the tick clock: it is not rounded up to the level's think cadence.
    const { sim, bot, sent } = botSim(level);
    weaponsFree(sim.world);
    const c = core(sim, 0);
    const defenders = army(sim, 0, 'rifleman', 3, Math.floor(c.x / S) - 8, Math.floor(c.y / S) - 8);
    const enemies = army(sim, 1, 'rifleman', 4, Math.floor(c.x / S) + 6, Math.floor(c.y / S) + 6);
    see(sim.world);
    const start = sim.world.tick;
    for (let i = 0; i < 200 && peek(bot).mode !== 'defend'; i++) sim.step();
    const react = Math.round(BOT_LEVELS[level].reactionSec * T);
    const took = sim.world.tick - start;
    expect(took).toBeGreaterThanOrEqual(react);
    expect(took).toBeLessThanOrEqual(react + 2);
    // ...and the defend order goes out the same tick.
    const ids = new Set(defenders.map((u) => u.id));
    const order = sent.find((cmd) => cmd.t === 'move' && cmd.attackMove && cmd.units.some((id) => ids.has(id)));
    expect(order).toBeDefined();
    const o = order as { x: number; y: number };
    expect(Math.abs(o.x - enemies[0].x)).toBeLessThan(6 * S);
    expect(Math.abs(o.y - enemies[0].y)).toBeLessThan(6 * S);
  });
});

describe('fair play (own fog only)', () => {
  it('perceives only enemy units its team can see and structures it has seen', () => {
    const { sim, bot } = botSim('normal');
    const w = sim.world;
    const far = core(sim, 1);
    const hidden = army(sim, 1, 'battle_tank', 1, Math.floor(far.x / S) + 4, Math.floor(far.y / S) + 4)[0];
    const c = core(sim, 0);
    const near = army(sim, 1, 'rifleman', 1, Math.floor(c.x / S) + 5, Math.floor(c.y / S))[0];
    see(w);
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    const enemies: Unit[] = peek(bot).enemyUnits;
    expect(enemies.map((u) => u.id)).toContain(near.id);
    expect(enemies.map((u) => u.id)).not.toContain(hidden.id);
    expect(peek(bot).enemyStructs.some((k: { id: number }) => k.id === far.id)).toBe(false);
    // During grace a scout at the Grace Veil sees only its edge (§5.1): the bot learns where the base is,
    // not what's inside.
    const eye = spawnUnit(w, 'scout_bike', 0, 0, 0);
    placeUnit(eye, Math.floor(far.x / S) - 34, Math.floor(far.y / S));
    see(w);
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    expect(w.phase).toBe('grace');
    expect(peek(bot).enemyStructs.some((k: { id: number }) => k.id === far.id)).toBe(false);
    expect(peek(bot).intel.fixes.get(1)).toMatchObject({ x: far.x, y: far.y, r: 0 });
    // Weapons free: the veil drops and a look at the Core makes its ghost known.
    weaponsFree(w);
    placeUnit(eye, Math.floor(far.x / S) - 6, Math.floor(far.y / S));
    run(sim, 2);
    see(w);
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    expect(peek(bot).enemyStructs.some((k: { id: number }) => k.id === far.id)).toBe(true);
  });

  it('only issues commands the sim accepts as its own (plans pass the placement validator)', () => {
    const { sim, sent } = botSim('hard');
    rich(sim.world, 0);
    const w = sim.world;
    // Validate each plan against the world as the bot saw it, right before the tick applied it.
    let bad = 0;
    sim.onTick((world) => {
      for (const [pid, c] of world.pending) {
        if (pid !== 0 || c.t !== 'plan_add') continue;
        for (const pl of c.plans) if (!validatePlacement(world, 0, pl.def, pl.tx, pl.ty, pl.rot).ok) bad++;
      }
    });
    run(sim, 3 * 60 * T);
    expect(sent.filter((c) => c.t === 'plan_add').length).toBeGreaterThan(3);
    expect(bad).toBe(0);
    expect([...w.structures.values()].filter((s) => s.owner === 0 && s.state === 'active').length).toBeGreaterThan(3);
  });
});

describe('fair play: knowledge', () => {
  it('remembers fogged gold as last seen (no live ore amounts through the fog)', () => {
    let vein: number[] = [];
    const { sim, bot } = botSim('normal', 0, { setup: (w) => (vein = orePatch(w, Ore.Gold, 120, 120, 3, 3, 5000)) });
    const w = sim.world;
    benchCommander(w, 0); // nothing of player 0 comes near the vein
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    expect(peek(bot).gold).toEqual(vein); // explored: known from the public start map
    // Someone mines it out in the fog: the bot can't know that.
    for (const i of vein) w.map.oreAmount[i] = 0;
    run(sim, (AI.goldRescanSec + 1) * T);
    expect(peek(bot).gold).toEqual(vein);
    // A look at it updates the memory.
    const eye = spawnUnit(w, 'scout_bike', 0, 0, 0);
    placeUnit(eye, 121, 117);
    see(w);
    peek(bot).goldAt = -1_000_000; // rescan on the next think, while the eye is still there
    run(sim, BOT_LEVELS.normal.thinkTicks + 1);
    expect(peek(bot).gold).toEqual([]);
  });

  it('ends its grace scouting trip only for a real vein near its own base (not a lone tile, nor an ally\'s across the map)', () => {
    const trip = (vx: number, vy: number, side = 4): { home: boolean; found: number } => {
      const { sim, bot } = botSim('normal', 0, {
        setup: (w) => {
          const vein = orePatch(w, Ore.Gold, vx, vy, side, side, 5000);
          w.vision[0].explored.fill(0); // the commander has somewhere to scout...
          for (const i of vein) w.vision[0].explored[i] = 1; // ...and the vein is on the team's map already
        },
      });
      run(sim, (AI.cmdrLingerSec + 3) * T);
      return { home: peek(bot).cmdrMode === 'home', found: peek(bot).goldFoundAt };
    };
    const near = trip(70, 72);
    expect(near.found).toBeGreaterThanOrEqual(0);
    expect(near.home).toBe(true);
    const far = trip(200, 120);
    expect(far.found).toBe(-1);
    expect(far.home).toBe(false);
    const lone = trip(70, 72, 1);
    expect(lone.found).toBe(-1);
    expect(lone.home).toBe(false);
  });

  it('builds its Refineries before anything else, or its Barracks while the scout still looks for gold', () => {
    const first = (gold: boolean): string[] => {
      const { sim, sent } = botSim('normal', 0, { setup: (w) => void (gold && orePatch(w, Ore.Gold, 70, 72, 4, 4, 400_000)) });
      run(sim, 60 * T);
      return sent.flatMap((c) => (c.t === 'plan_add' ? c.plans : [])).map((pl) => structureRole(pl.def)).filter((r) => r !== 'power_node' && r !== 'wind_turbine');
    };
    expect(first(true)[0]).toBe('refinery');
    expect(first(false)).toEqual(['barracks']); // and it saves the rest for the Refinery
  });

  /** A bot that knows a good vein near home and nothing else of the map. */
  const settled = () => {
    let vein: number[] = [];
    const b = botSim('normal', 0, {
      setup: (w) => {
        vein = orePatch(w, Ore.Gold, 70, 72, 4, 4, 5_000_000);
        w.vision[0].explored.fill(0);
        for (const i of vein) w.vision[0].explored[i] = 1;
      },
    });
    return { ...b, w: b.sim.world, vein };
  };

  it('flies out again when the home veins run low', () => {
    const { sim, bot, w, vein } = settled();
    run(sim, (AI.cmdrLingerSec + 3) * T);
    expect(peek(bot).cmdrMode).toBe('home');
    // Mined out (and seen to be): there isn't enough known gold near home any more.
    for (const i of vein) w.map.oreAmount[i] = 0;
    for (const i of vein) peek(bot).goldMem.set(i, false);
    run(sim, (AI.goldTripEverySec + 5) * T);
    expect(peek(bot).cmdrMode).toBe('scout');
    expect(peek(bot).trip).toBe('gold');
  });

  it('looks for Grace Veils just before the grace period ends, and is home again by then', () => {
    const { sim, bot, w } = settled();
    let from = -1;
    let to = -1;
    while (w.phase === 'grace') {
      sim.step();
      if (peek(bot).cmdrMode !== 'scout' || peek(bot).trip !== 'veil') continue;
      if (from < 0) from = w.graceEndTick - w.tick;
      to = w.graceEndTick - w.tick;
    }
    expect(from).toBeGreaterThan(60 * T); // a big map: it needs a while
    expect(from).toBeLessThan(180 * T);
    expect(to).toBeLessThan(from);
    expect(peek(bot).intel.fixes.get(1)).toMatchObject({ x: core(sim, 1).x, y: core(sim, 1).y, r: 0 }); // it found the other player's base
    const c = core(sim, 0);
    const u = commander(sim, 0);
    expect(Math.hypot(u.x - c.x, u.y - c.y)).toBeLessThan(30 * S);
  });

  it('counts only enemy combat units toward its counters (commanders and Harvesters do not)', () => {
    const { sim, bot } = botSim('normal');
    const w = sim.world;
    weaponsFree(w);
    const c = core(sim, 0);
    const cx = Math.floor(c.x / S);
    const cy = Math.floor(c.y / S);
    placeUnit(commander(sim, 1), cx + 5, cy); // flies (air) over the base
    army(sim, 1, 'harvester', 1, cx + 5, cy + 3); // heavy armor, no weapons
    see(w);
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    expect(peek(bot).enemyUnits.length).toBeGreaterThanOrEqual(2);
    expect(peek(bot).seen).toEqual({ air: false, armor: false, infantry: false });
    army(sim, 1, 'gunship', 1, cx + 6, cy - 3);
    see(w);
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    expect(peek(bot).seen.air).toBe(true);
  });

  it('plans over a structure it cannot see (a hidden mine), and learns from the rejection', () => {
    const firstBarracks = (mine?: { tx: number; ty: number }) => {
      const b = botSim('hard', 0, { setup: (w) => rich(w, 0) });
      if (mine) addStructure(b.sim.world, 'landmine', 1, mine.tx, mine.ty, 0, 'active');
      see(b.sim.world);
      const plans = () => b.sent.flatMap((cmd) => (cmd.t === 'plan_add' ? cmd.plans : [])).filter((pl) => pl.def === 'barracks');
      for (let i = 0; i < 60 * T && !plans().length; i++) b.sim.step();
      return { ...b, plans };
    };
    // Where the bot puts its first Barracks on open ground (bot matches are deterministic)...
    const open = firstBarracks().plans()[0];
    expect(open).toBeDefined();
    // ...is where it plans it with an undetected enemy mine under the footprint: its planning can't see it.
    const mine = { tx: open.tx + 1, ty: open.ty + 1 };
    const b = firstBarracks(mine);
    const w = b.sim.world;
    expect(b.plans()[0]).toEqual(open);
    const tile = mine.ty * w.map.width + mine.tx;
    // The sim rejects the plan (as it would a human's); the bot takes the hint and builds elsewhere.
    run(b.sim, 3 * BOT_LEVELS.hard.thinkTicks);
    expect(peek(b.bot).blocked.has(tile)).toBe(true);
    run(b.sim, 30 * T);
    const covers = (pl: { tx: number; ty: number }) => mine.tx >= pl.tx && mine.tx < pl.tx + 2 && mine.ty >= pl.ty && mine.ty < pl.ty + 3;
    expect(b.plans().slice(1).some(covers)).toBe(false);
    expect([...w.structures.values()].some((s) => s.owner === 0 && structureRole(s.def) === 'barracks')).toBe(true);
  });
});

describe('opening', () => {
  it('puts up a Comms Array and then a Locator as soon as the match clock allows it', () => {
    const { sim, sent } = botSim('hard', 0, {
      setup: (w) => {
        rich(w, 0);
        orePatch(w, Ore.Gold, 70, 72, 4, 4, 5_000_000);
      },
    });
    const w = sim.world;
    const has = (role: string) => [...w.structures.values()].some((s) => s.owner === 0 && structureRole(s.def) === role && s.state === 'active');
    run(sim, 4 * 60 * T);
    expect(has('comms_array')).toBe(true);
    // The wait for the clock doesn't hold the rest of the opening up.
    expect(has('war_factory')).toBe(true);
    expect(sent.some((c) => c.t === 'plan_add' && c.plans.some((pl) => structureRole(pl.def) === 'locator_array'))).toBe(false);
    run(sim, 2 * 60 * T);
    expect(has('locator_array')).toBe(true);
    run(sim, 40 * T);
    expect(w.players[0].pings).toHaveLength(1);
  });
});

describe('build housekeeping', () => {
  it('cancels its plans stranded outside the Build Area', () => {
    const { sim, sent } = botSim('normal');
    const w = sim.world;
    const c = core(sim, 0);
    const lost = addStructure(w, 'barracks', 0, c.tx + 40, c.ty, 0, 'plan');
    run(sim, (AI.stuckPlanSec + 3) * T);
    expect(w.structures.has(lost.id)).toBe(false);
    expect(sent.some((cmd) => cmd.t === 'plan_remove' && cmd.ids.includes(lost.id))).toBe(true);
  });

  it('mines the copper it lacks with its commander when it has no Exchange', () => {
    const { sim, sent } = botSim('normal');
    const w = sim.world;
    weaponsFree(w); // the scouting trip is over
    const c = core(sim, 0);
    const patch = orePatch(w, Ore.Copper, c.tx, c.ty + 8, 3, 2, 500);
    const p = w.players[0];
    p.materials.copper = 0; // the Barracks needs 40; drills and the Exchange need copper too
    p.cash = 100_000_000;
    let most = 0;
    sim.onTick(() => (most = Math.max(most, p.materials.copper)));
    run(sim, 60 * T);
    const mine = sent.find((cmd) => cmd.t === 'cmdr' && (cmd.mineTile ?? -1) >= 0) as { mineTile: number } | undefined;
    expect(mine).toBeDefined();
    expect(patch).toContain(mine!.mineTile);
    expect(most).toBeGreaterThan(0); // a cargo got home
  });

  it('re-links a structure the Grid stopped reaching', () => {
    const { sim, bot, sent } = botSim('hard', 0, { setup: (w) => rich(w, 0) });
    const w = sim.world;
    run(sim, 3 * 60 * T);
    // Cut every node: whatever needed them is off the Grid now.
    const cut = [...w.structures.values()].filter((s) => s.owner === 0 && s.state === 'active' && structureRole(s.def) === 'power_node');
    expect(cut.length).toBeGreaterThan(0);
    const from = sent.length;
    for (const n of cut) n.hp = 0;
    peek(bot).relinkRetry = 0;
    run(sim, 20 * T);
    expect(sent.slice(from).some((cmd) => cmd.t === 'plan_add' && cmd.plans.some((pl) => structureRole(pl.def) === 'power_node'))).toBe(true);
  });
});

describe('base layout', () => {
  it('builds its opening with walkable gaps and keeps it on the Grid', () => {
    const { sim } = botSim('hard');
    rich(sim.world, 0);
    run(sim, 4 * 60 * T);
    const w = sim.world;
    const mine = [...w.structures.values()].filter((s) => s.owner === 0 && s.state !== 'selling');
    const roles = new Set(mine.map((s) => structureRole(s.def)));
    for (const r of ['barracks', 'refinery', 'war_factory', 'power_node']) expect(roles.has(r)).toBe(true);
    // Every pair of bot structures keeps at least a one-tile gap (units can always walk through).
    for (let i = 0; i < mine.length; i++) {
      for (let j = i + 1; j < mine.length; j++) {
        const a = mine[i];
        const b = mine[j];
        const gapX = Math.max(a.tx - (b.tx + b.w), b.tx - (a.tx + a.w));
        const gapY = Math.max(a.ty - (b.ty + b.h), b.ty - (a.ty + a.h));
        expect(Math.max(gapX, gapY), `${a.def}@${a.tx},${a.ty} vs ${b.def}@${b.tx},${b.ty}`).toBeGreaterThanOrEqual(1);
      }
    }
    // Everything that needs power got linked into the Grid.
    for (const s of mine) {
      if (s.state !== 'active' || structureRole(s.def) === 'core') continue;
      const d = structureDef(s.def);
      if (d.powerUse) expect(s.gridId, s.def).toBeGreaterThan(0);
    }
  });

  it('builds the opening for a faction whose reskins are not written yet (common fallback, D-016)', () => {
    const { sim, sent } = botSim('hard', 0, {
      factions: ['brood', 'voltwrights'],
      setup: (w) => {
        rich(w, 0);
        orePatch(w, Ore.Gold, 70, 72, 3, 3, 400_000);
      },
    });
    run(sim, 4 * 60 * T);
    const roles = new Set([...sim.world.structures.values()].filter((s) => s.owner === 0).map((s) => structureRole(s.def)));
    for (const r of ['barracks', 'refinery', 'war_factory']) expect(roles.has(r), r).toBe(true);
    expect(sent.some((cmd) => cmd.t === 'produce' && cmd.def === 'harvester')).toBe(true);
  });
});

describe('army', () => {
  it('launches an attack wave at the known enemy base once the army is big enough', () => {
    const { sim, bot } = botSim('normal');
    const w = sim.world;
    weaponsFree(w);
    const c = core(sim, 0);
    const tanks = army(sim, 0, 'battle_tank', 8, Math.floor(c.x / S) + 6, Math.floor(c.y / S) + 6); // $7,200
    const far = core(sim, 1);
    const eye = spawnUnit(w, 'scout_bike', 0, 0, 0);
    placeUnit(eye, Math.floor(far.x / S) - 6, Math.floor(far.y / S));
    see(w);
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    expect(peek(bot).mode).toBe('attack');
    for (const u of tanks) {
      expect(u.order?.k).toBe('move');
      const o = u.order as { k: 'move'; x: number; y: number; attackMove?: boolean };
      expect(o.attackMove).toBe(true);
      expect(Math.abs(o.x - far.x)).toBeLessThan(12 * S);
      expect(Math.abs(o.y - far.y)).toBeLessThan(12 * S);
    }
  });

  it('shoots at the Core itself once few defenders are left, and at the defenders before that', () => {
    const { sim, bot } = botSim('normal');
    const w = sim.world;
    weaponsFree(w);
    benchCommander(w, 1);
    const far = core(sim, 1);
    const [fx, fy] = [Math.floor(far.x / S), Math.floor(far.y / S)];
    const tanks = army(sim, 0, 'battle_tank', 8, fx - 9, fy);
    army(sim, 1, 'battle_tank', 6, fx - 3, fy + 5);
    see(w);
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    const onCore = () => tanks.filter((u) => u.hp > 0 && u.order?.k === 'attack' && u.order.target === far.id).length;
    expect(peek(bot).mode).toBe('attack');
    expect(onCore()).toBe(0);
    for (const u of w.units.values()) if (u.owner === 1 && !u.isCommander) u.hp = 0;
    run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
    expect(onCore()).toBe(8);
    run(sim, 60 * T);
    expect(w.structures.has(far.id)).toBe(false);
  });

  it('joins a fight between others as the third party, with a smaller wave than usual', () => {
    const wave = (smoke?: [number, number]) => {
      const { sim, bot } = botSim('normal');
      const w = sim.world;
      weaponsFree(w);
      benchCommander(w, 1);
      const c = core(sim, 0);
      army(sim, 0, 'battle_tank', 3, Math.floor(c.x / S) + 8, Math.floor(c.y / S) + 8); // $2,700 of the $4,000 a first wave takes
      if (smoke) w.smokeMarkers.push({ x: smoke[0] * S, y: smoke[1] * S, cx: 0, cy: 0, untilTick: w.tick + 20 * T });
      run(sim, 2 * BOT_LEVELS.normal.thinkTicks);
      return peek(bot);
    };
    expect(wave().mode).toBe('muster');
    expect(wave([100, 100])).toMatchObject({ mode: 'attack', target: { x: 100 * S, y: 100 * S } });
    expect(wave([150, 190]).mode).toBe('muster'); // too far to be there in time
    expect(wave([66, 70]).mode).toBe('muster'); // at its own base: that's its own fight
  });

  it('searches a ping circle for the Core it holds', () => {
    const { sim, bot } = botSim('normal');
    const w = sim.world;
    weaponsFree(w);
    benchCommander(w, 1);
    const c = core(sim, 0);
    const tanks = army(sim, 0, 'battle_tank', 8, Math.floor(c.x / S) + 6, Math.floor(c.y / S) + 6);
    const far = core(sim, 1);
    w.players[0].pings.push({ target: 1, x: far.x - 9 * S, y: far.y - 4 * S, r: 14 * S, tick: w.tick, kind: 'locator' });
    run(sim, 3 * BOT_LEVELS.normal.thinkTicks);
    expect(peek(bot).mode).toBe('attack');
    expect(peek(bot).foe).toBe(1);
    const goal = tanks[0].order as { x: number; y: number };
    expect(Math.hypot(goal.x - (far.x - 9 * S), goal.y - (far.y - 4 * S))).toBeLessThan(20 * S);
    // It gets there, finds the base and destroys the Core without anybody telling it where that is.
    for (let i = 0; i < 240 * T && w.structures.has(far.id); i++) sim.step();
    expect(w.structures.has(far.id)).toBe(false);
  });

  it('holds the army at home during grace', () => {
    const { sim, bot } = botSim('normal');
    const c = core(sim, 0);
    army(sim, 0, 'battle_tank', 10, Math.floor(c.x / S) + 6, Math.floor(c.y / S) + 6);
    run(sim, 10 * T);
    expect(sim.world.phase).toBe('grace');
    expect(peek(bot).mode).toBe('muster');
  });

  it('defends: the army turns on enemies at its base', () => {
    const { sim, bot } = botSim('hard');
    const w = sim.world;
    weaponsFree(w);
    const c = core(sim, 0);
    const mine = army(sim, 0, 'rifleman', 6, Math.floor(c.x / S) - 10, Math.floor(c.y / S) - 10);
    army(sim, 1, 'rifleman', 3, Math.floor(c.x / S) + 8, Math.floor(c.y / S) + 2);
    see(w);
    run(sim, 2 * T);
    expect(peek(bot).mode).toBe('defend');
    const moving = mine.filter((u) => u.order?.k === 'move' && (u.order as { attackMove?: boolean }).attackMove);
    expect(moving.length + mine.filter((u) => u.targetId).length).toBeGreaterThanOrEqual(mine.length - 1);
  });

  it('pulls badly hurt units out of a wave for good (micro), without reading it as losses', () => {
    const { sim, bot, sent } = botSim('hard');
    const w = sim.world;
    weaponsFree(w);
    const c = core(sim, 0);
    const tanks = army(sim, 0, 'battle_tank', 8, Math.floor(c.x / S) + 6, Math.floor(c.y / S) + 6);
    const far = core(sim, 1);
    const eye = spawnUnit(w, 'scout_bike', 0, 0, 0);
    placeUnit(eye, Math.floor(far.x / S) - 6, Math.floor(far.y / S));
    see(w);
    run(sim, 3 * BOT_LEVELS.hard.thinkTicks);
    expect(peek(bot).mode).toBe('attack');
    const hurt = tanks.slice(0, 3);
    for (const u of hurt) u.hp = Math.floor(u.maxHp / 10);
    const before: number = peek(bot).launchValue;
    const hurtValue: number = peek(bot).armyValue(w, w.players[0], hurt);
    const from = sent.length;
    run(sim, BOT_LEVELS.hard.thinkTicks + 1);
    expect(peek(bot).launchValue).toBe(before - hurtValue);
    run(sim, 30 * T); // the wave is still marching; the hurt tanks reach the muster point long before
    for (const u of hurt) expect(peek(bot).waveIds.has(u.id)).toBe(false);
    expect(peek(bot).mode).toBe('attack');
    // One pull, then they stay home: they never rejoin (and re-order) the wave.
    const ids = new Set(hurt.map((u) => u.id));
    const orders = sent.slice(from).filter((cmd) => cmd.t === 'move' && cmd.units.some((id) => ids.has(id)));
    expect(orders.length).toBe(1);
    expect((orders[0] as { force?: boolean }).force).toBe(true);
  });
});
