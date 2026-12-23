// System 1 (§21.3): apply validated commands. Modules register handlers with defineCommand(); this
// system dispatches world.pending in arrival order. Validation common to all commands lives here;
// command-specific validation (cost, tech, placement, cooldowns, visibility) lives in each handler.

import type { Command, CommandType } from '../commands';
import type { Unit, World } from '../types';

type Handler<K extends CommandType> = (world: World, pid: number, cmd: Extract<Command, { t: K }>) => void;
const handlers: Partial<Record<CommandType, Handler<any>>> = {};

/** Commands a dead / eliminated player may still send (spectating, chat). */
const ALLOWED_WHEN_ELIMINATED = new Set<CommandType>(['chat', 'camera', 'spectate', 'vote', 'ping_mark', 'presence']);
/**
 * Commands that don't count as actions for APM (§3.3): link state, camera reports, what you do once you're out, the
 * commander stick (sent on every change while flying), control-group mirroring, a setting the client passes on by itself
 * (auto-buy) and chat (D-BR-23).
 */
const PASSIVE_COMMANDS = new Set<CommandType>(['presence', 'camera', 'spectate', 'vote', 'cmdr', 'control_group', 'auto_buy', 'chat']);

export function defineCommand<K extends CommandType>(t: K, h: Handler<K>): void {
  handlers[t] = h as Handler<any>;
}

export function hasCommand(t: CommandType): boolean {
  return !!handlers[t];
}

export function applyCommands(world: World): void {
  const pending = world.pending;
  world.pending = [];
  for (const [pid, cmd] of pending) {
    const p = world.players[pid];
    if (!p) continue;
    if (!p.alive && !ALLOWED_WHEN_ELIMINATED.has(cmd.t)) continue; // an Exile is still alive (§13.5)
    const h = handlers[cmd.t];
    if (!h) continue;
    if (!PASSIVE_COMMANDS.has(cmd.t)) p.stats.commands++;
    try {
      h(world, pid, cmd as never);
    } catch (e) {
      // A bad command must never crash a match. Log once per type in dev.
      if (!world.cache.cmdErrors) world.cache.cmdErrors = {};
      world.cache.cmdErrors[cmd.t] = String(e);
    }
  }
}

/** Filter a list of unit ids to living units owned by pid, in id order, deduplicated. */
export function ownedUnits(world: World, pid: number, ids: number[]): Unit[] {
  const out: Unit[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const u = world.units.get(id);
    if (u && u.owner === pid && u.hp > 0 && !(u.fx.hackedBy !== undefined && u.fx.hackedBy !== pid)) out.push(u);
  }
  out.sort((a, b) => a.id - b.id);
  return out;
}
