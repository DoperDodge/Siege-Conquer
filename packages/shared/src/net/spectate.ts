// What a player's client is shown: their own view, or once they are out of the match (§13.10) that of the player they
// watch, live or as it was the lobby's delay ago (sim/royale/spectate.ts has the rules). The offline match and the server
// take every view from here.
import { looksBack, viewEndsAt, watching, watchOptions, type Past } from '../sim/royale/spectate';
import type { SimEvent, World } from '../sim/types';
import { aimViewer, buildView, filterEvents, voteView, type SpectateView, type ViewerState, type ViewEvent, type ViewSnapshot } from './view';

/** Whose eyes a client looks through, and the match they see: the live one, or the copy that runs behind it. */
export interface Seat {
  world: World;
  pid: number;
  /** Null while the player is in (or the match over): the view is their own. */
  spectate: SpectateView | null;
  /** They look, or are about to look, at the match as it was this many ticks ago (0 = no copy needed). */
  wants: number;
}

/**
 * The seat of player `you` in `world`. `past` = the copy of the match that runs behind, if there can be one. Until it runs,
 * those who asked for it see whoever they may watch live, else their own last view.
 */
export function seatOf(world: World, you: number, past: Past | null = null): Seat {
  const p = world.players[you];
  if (p.alive || world.phase === 'ended') return { world, pid: you, spectate: null, wants: 0 };
  const options = watchOptions(world, you, past);
  const want = watching(world, you, options, past);
  const then = past?.world ?? null;
  const now = want && want.behind > 0 && !then ? options.find((o) => o.behind === 0) ?? null : want;
  return {
    world: now && now.behind > 0 && then ? then : world,
    pid: now ? now.player : you,
    spectate: { placement: p.placement, behind: now?.behind ?? 0, until: !want && options.length ? viewEndsAt(world, you) : 0, options },
    wants: past ? looksBack(world, you, want, past) : 0,
  };
}

/** The view from a seat. Pass the same `state` for one client every time (see buildView). */
export function seatView(world: World, you: number, seat: Seat, state: ViewerState): ViewSnapshot {
  aimViewer(state, seat.world, seat.pid, seat.spectate?.behind ?? 0);
  const view = buildView(seat.world, seat.pid, state, you);
  if (seat.world !== world) {
    view.events = seatEvents(world, you, seat);
    view.you.vote = voteView(world, you, world.tick - seat.world.tick);
  }
  view.you.spectate = seat.spectate;
  return view;
}

/** What people who are out take part in: the chat, and the vote on the next cache. */
const isNow = (e: SimEvent): boolean => e.t === 'chat' || e.t === 'vote';

/** What the last tick brought for a seat. In a match seen with a delay the chat and the votes are still today's. */
export function seatEvents(world: World, you: number, seat: Seat): ViewEvent[] {
  const { world: seen, pid } = seat;
  const team = seen.players[pid].team;
  if (seen === world) return seen.events.length ? filterEvents(seen, pid, team, seen.events, you) : [];
  const out = filterEvents(seen, pid, team, seen.events.filter((e) => !isNow(e)), you);
  if (world.events.some(isNow)) out.push(...filterEvents(world, you, world.players[you].team, world.events.filter(isNow)));
  return out;
}
