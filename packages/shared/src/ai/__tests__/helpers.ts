// Shared fixtures for bot tests: a test sandbox with one player run by a bot.
import type { BotLevel } from '../../data/ai';
import type { FactionId } from '../../data/types';
import { dist, SUB_PER_TILE } from '../../math/fixed';
import type { Command } from '../../sim/commands';
import type { Sim } from '../../sim/sim';
import type { Structure, Unit, World } from '../../sim/types';
import { spawnUnit } from '../../sim/world';
import { placeBuilt } from '../../sim/systems/construction';
import type { Player } from '../../sim/types';
import { benchCommander, core, placeUnit, PLAIN, rich, run, see, testSim, weaponsFree, wire, type TestSimOptions } from '../../sim/__tests__/helpers';
import type { Bot } from '../bot';
import { attachBots } from '../runner';

const S = SUB_PER_TILE;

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

export interface War extends BotSim {
  w: World;
  /** The two Cores, and the tiles of their middles. */
  home: Structure;
  far: Structure;
  hx: number;
  hy: number;
  fx: number;
  fy: number;
}

/** A bot at (60,60) and an enemy Core at (190,190), weapons free, both commanders out of the way. */
export function war(level: 'normal' | 'hard' = 'normal', factions?: FactionId[]): War {
  const b = botSim(level, 0, { factions });
  const w = b.sim.world;
  weaponsFree(w);
  benchCommander(w, 0);
  benchCommander(w, 1);
  const home = core(b.sim, 0);
  const far = core(b.sim, 1);
  return { ...b, w, home, far, hx: Math.floor(home.x / S), hy: Math.floor(home.y / S), fx: Math.floor(far.x / S), fy: Math.floor(far.y / S) };
}

export interface Base extends Omit<War, 'bot'> {
  /** The bot, with its internals. */
  bot: any;
  p: Player;
}

/** A rich bot with a base that builds everything of tier 1 (`lab`: and of tier 2), and two enemies far away. */
export function based(faction: FactionId, lab = true, others: FactionId[] = [PLAIN, PLAIN]): Base {
  const b = war('normal', [faction, ...others]);
  const { sim, w, hx, hy } = b;
  rich(w, 0);
  const p = w.players[0];
  for (const [i, id] of ['barracks', 'war_factory', ...(lab ? ['comms_array', 'tech_lab'] : [])].entries()) wire(w, placeBuilt(w, id, 0, hx - 12 + i * 6, hy + 8));
  run(sim, 1);
  p.supplyCap = 120;
  p.supplyUsed = 20;
  return { ...b, bot: peek(b.bot), p };
}

/** The next `n` units it would build in a category, each of them standing in the army when it picks the next one. */
export function picks({ sim, w, p, bot, hx, hy }: Base, cat: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = bot.pickUnit(w, p, cat) as string | null;
    if (!id) break;
    out.push(id);
    army(sim, 0, id, 1, hx - 34 + (i % 12), hy - 34 + Math.floor(i / 12));
  }
  return out;
}

/** Lay an ore patch (top-left tx, ty; w × h tiles) and tell the map it changed. Returns the tile indices. */
export function orePatch(w: World, ore: number, tx: number, ty: number, pw: number, ph: number, amount: number): number[] {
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

/** Let the bot know where the enemy Core is. */
export function scouted(sim: Sim, far: Structure): void {
  const eye = spawnUnit(sim.world, 'scout_bike', 0, 0, 0);
  placeUnit(eye, Math.floor(far.x / S) - 6, Math.floor(far.y / S));
  see(sim.world);
  run(sim, 1);
}

/** Send a wave out against player 1, whose base the bot has just seen. */
export function send(b: BotSim, units: Unit[]): void {
  const w = b.sim.world;
  scouted(b.sim, core(b.sim, 1));
  peek(b.bot).perceive(w, w.players[0]);
  peek(b.bot).launch(w, w.players[0], units);
  peek(b.bot).foe = 1;
}

/** Is everybody after this one structure: shooting at it, or on the way there without stopping for anything? */
export function after(units: readonly Unit[], s: Structure): boolean {
  return units.every((u) => {
    const o = u.order;
    if (u.hp <= 0 || (o?.k === 'attack' && o.target === s.id)) return true;
    return o?.k === 'move' && !o.attackMove && !o.force && dist(o.x, o.y, s.x, s.y) < 6 * S;
  });
}
