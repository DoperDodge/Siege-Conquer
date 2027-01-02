// Spectating (§13.10, §14.2, D-BR-28): whom a player who is out may watch while the match goes on. Pure rules, shared by
// the offline match and the server; net/spectate.ts turns the answer into a view.
//
//  - A teammate still plays: you watch your teammates, live, and nobody else.
//  - Otherwise (always in FFA): whoever eliminated you, live. When that player falls, whoever eliminated them, and so on.
//    Everyone else comes with the lobby's delay, so nothing you see helps a friend who is still in. Once only bots
//    are left there is nobody to help, and no delay. With "Spectators: Off" there is only the first.
//
// A Core that falls doesn't cut the picture: the fallen player's own view runs on for SPECTATE.holdSec, for them and for
// everyone watching them.
import { SPECTATE } from '../../data/constants';
import { TICK_RATE } from '../../math/fixed';
import { defineCommand } from '../systems/apply';
import type { World } from '../types';

/** Someone to watch, and how many ticks behind the match (0 = live). */
export interface WatchOption {
  player: number;
  behind: number;
}

/** The match as it was the lobby's delay ago, where there can be a copy of it; `world` is null until it runs. */
export interface Past {
  readonly world: World | null;
}

const HOLD = SPECTATE.holdSec * TICK_RATE;

defineCommand('spectate', (world, pid, cmd) => {
  const p = world.players[pid];
  if (p.alive) return;
  p.watch = world.players[cmd.player] && cmd.player !== pid ? cmd.player : -1;
});

/** Tick a player's own view ends: while it runs, their falling base is still on the screen. */
export function viewEndsAt(world: World, pid: number, hold = HOLD): number {
  return world.players[pid].eliminatedTick + hold;
}

/** Still in the match, or out for so short a time that their view runs on. */
function onAir(world: World, pid: number, hold: number): boolean {
  return world.players[pid].alive || world.tick < viewEndsAt(world, pid, hold);
}

/** Whoever eliminated `pid`; if they are out too, whoever eliminated them, and so on. −1 = that leads to nobody. */
function successor(world: World, pid: number, hold: number): number {
  const seen = new Set<number>([pid]);
  let q: number = world.players[pid].fx.eliminatedBy ?? -1;
  while (q >= 0 && !seen.has(q)) {
    if (onAir(world, q, hold)) return q;
    seen.add(q);
    q = world.players[q].fx.eliminatedBy ?? -1;
  }
  return -1;
}

/** Players still in who could be told something. */
function peopleLeft(world: World): boolean {
  return world.players.some((q) => q.alive && !q.isBot && !q.abandoned);
}

/**
 * Whom `you` may watch now, the default first; nobody while you are in, or once the match is over. Without a `past` nobody
 * is offered with a delay; once it runs, it says who is still in the match there.
 */
export function watchOptions(world: World, you: number, past: Past | null = null, hold = HOLD): WatchOption[] {
  const { players, settings } = world;
  const me = players[you];
  if (me.alive || world.phase === 'ended') return [];
  const mates = players.filter((q) => q.id !== you && q.team === me.team && onAir(world, q.id, hold));
  if (mates.length) return mates.map((q) => ({ player: q.id, behind: 0 }));
  const out: WatchOption[] = [];
  const first = successor(world, you, hold);
  if (first >= 0) out.push({ player: first, behind: 0 });
  if (!settings.spectators) return out;
  const behind = peopleLeft(world) ? settings.spectatorDelaySec * TICK_RATE : 0;
  // Nobody has a view to watch before the Cores are down.
  if (behind && (!past || world.tick - behind < world.touchdownTick)) return out;
  const then = (behind && past?.world) || world;
  for (const q of then.players) if (q.id !== you && q.id !== first && onAir(then, q.id, hold)) out.push({ player: q.id, behind });
  return out;
}

/**
 * Whom `you` watch now: the player you picked (or whoever took over from them), else the first option. Null = your own
 * view: you're still in, your base is just going down, or there is nobody.
 */
export function watching(world: World, you: number, options: readonly WatchOption[], past: Past | null = null, hold = HOLD): WatchOption | null {
  const { watch } = world.players[you];
  if (watch === null && onAir(world, you, hold)) return null;
  const find = (pid: number) => options.find((o) => o.player === pid);
  const picked = watch !== null && watch >= 0 ? find(watch) ?? find(successor(past?.world ?? world, watch, hold)) : undefined;
  return picked ?? options[0] ?? null;
}

/** How far back `you` look now, or will as soon as no view runs on any more: the copy has until then to catch up. */
export function looksBack(world: World, you: number, now: WatchOption | null, past: Past | null = null): number {
  const next = watching(world, you, watchOptions(world, you, past, 0), past, 0);
  return Math.max(now?.behind ?? 0, next?.behind ?? 0);
}
