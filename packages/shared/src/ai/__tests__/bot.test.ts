// Bot AI (§24): attach/detach, the APM cap, reaction delays, fog fairness, base layout, attack waves.
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS, type BotLevel } from '../../data/ai';
import { structureDef, structureRole } from '../../data/registry';
import { SUB_PER_TILE } from '../../math/fixed';
import { validatePlacement } from '../../sim/buildarea';
import type { Command } from '../../sim/commands';
import type { Sim } from '../../sim/sim';
import type { Unit } from '../../sim/types';
import { spawnUnit } from '../../sim/world';
import { core, placeUnit, rich, run, see, testSim, weaponsFree } from '../../sim/__tests__/helpers';
import type { Bot } from '../bot';
import { attachBots } from '../runner';

const S = SUB_PER_TILE;
const T = 20;

/** A test sandbox with player `pid` as a bot of the given level. */
function botSim(level: BotLevel = 'normal', pid = 0): { sim: Sim; bot: Bot; sent: Command[]; detach: () => void } {
  const sim = testSim();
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

  it('reacts to a threat at its base after the level reaction delay', () => {
    const ticksToDefend = (level: BotLevel): number => {
      const { sim, bot } = botSim(level);
      weaponsFree(sim.world);
      const c = core(sim, 0);
      const tx = Math.floor(c.x / S) + 6;
      const ty = Math.floor(c.y / S) + 6;
      army(sim, 1, 'rifleman', 4, tx, ty);
      see(sim.world);
      const start = sim.world.tick;
      for (let i = 0; i < 200 && peek(bot).mode !== 'defend'; i++) sim.step();
      return sim.world.tick - start;
    };
    const easy = ticksToDefend('easy');
    const hard = ticksToDefend('hard');
    expect(easy).toBeGreaterThanOrEqual(BOT_LEVELS.easy.reactionSec * T);
    expect(hard).toBeLessThan(BOT_LEVELS.easy.reactionSec * T);
    expect(hard).toBeGreaterThanOrEqual(Math.round(BOT_LEVELS.hard.reactionSec * T));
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
    expect(peek(bot).bases.has(far.id)).toBe(true);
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
});
