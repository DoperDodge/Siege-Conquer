// Shared fixtures for bot tests: a test sandbox with one player run by a bot.
import type { BotLevel } from '../../data/ai';
import type { Command } from '../../sim/commands';
import type { Sim } from '../../sim/sim';
import type { Unit, World } from '../../sim/types';
import { spawnUnit } from '../../sim/world';
import { placeUnit, testSim, type TestSimOptions } from '../../sim/__tests__/helpers';
import type { Bot } from '../bot';
import { attachBots } from '../runner';

export interface BotSim {
  sim: Sim;
  bot: Bot;
  /** Every command the bot has sent. */
  sent: Command[];
  detach: () => void;
}

/** A test sandbox with player `pid` as a bot of the given level. `setup` runs before the bot is created. */
export function botSim(level: BotLevel = 'normal', pid = 0, opts: TestSimOptions & { setup?: (w: World) => void } = {}): BotSim {
  const sim = testSim(opts);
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
export const peek = (b: Bot): any => b as any;

/** `n` units of a player in rows of four, the first one on tile (tx, ty). */
export function army(sim: Sim, pid: number, def: string, n: number, tx: number, ty: number): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = spawnUnit(sim.world, def, pid, 0, 0);
    placeUnit(u, tx + (i % 4), ty + Math.floor(i / 4));
    out.push(u);
  }
  return out;
}
