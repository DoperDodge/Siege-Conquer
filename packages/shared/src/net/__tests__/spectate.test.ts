// Spectating (§13.10, §14.2, D-BR-28): whom an eliminated player may watch, and what their client is shown.
import { describe, expect, it } from 'vitest';
import { CACHES, SPECTATE } from '../../data/constants';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { watching, watchOptions, type Past } from '../../sim/royale/spectate';
import type { LobbySettings } from '../../sim/settings';
import type { Sim } from '../../sim/sim';
import { core, player, testSim } from '../../sim/__tests__/helpers';
import type { SimEvent, World } from '../../sim/types';
import { spawnUnit } from '../../sim/world';
import { SnapshotDecoder, SnapshotEncoder } from '../snapshot';
import { seatEvents, seatOf, seatView } from '../spectate';
import { createViewerState, filterEvents, UF, type ViewSnapshot } from '../view';

const HOLD = SPECTATE.holdSec * TICK_RATE;
const LAG = 120 * TICK_RATE;

/** Four players, everyone a person unless `bots` lists them; the match is past its first two minutes. */
function match(opts: { teams?: number[]; bots?: number[]; settings?: Partial<LobbySettings> } = {}): Sim {
  const sim = testSim({
    factions: ['bulwark', 'voltwrights', 'plunder', 'bulwark'],
    settings: { teams: opts.teams ? 'custom' : 'ffa', exileProtocol: false, ...opts.settings },
  });
  const w = sim.world;
  w.players.forEach((p) => {
    p.team = opts.teams?.[p.id] ?? p.id;
    p.isBot = !!opts.bots?.includes(p.id);
  });
  sim.step();
  w.touchdownTick = w.tick - LAG;
  return sim;
}

/** `by` destroys `pid`'s Core. */
function fell(sim: Sim, pid: number, by: number): void {
  const c = core(sim, pid);
  if (by >= 0) c.damageLog = [{ attacker: 0, owner: by, amount: c.hp, tick: sim.world.tick }];
  c.hp = 0;
  sim.step();
  expect(player(sim, pid).alive).toBe(false);
}

const wait = (sim: Sim, n: number) => {
  for (let i = 0; i < n; i++) sim.step();
};
/** There can be a copy that runs behind, but it doesn't run yet. */
const SOON: Past = { world: null };
/** "player" live, or "player-lag". */
const names = (w: World, you: number, past: Past | null = SOON) => watchOptions(w, you, past).map((o) => (o.behind ? `${o.player}-${o.behind / TICK_RATE}s` : `${o.player}`));
const seen = (w: World, you: number) => seatOf(w, you, SOON).pid;
const pick = (sim: Sim, you: number, p: number) => {
  sim.command(you, { t: 'spectate', player: p });
  sim.step();
};

describe('whom you may watch', () => {
  it('nobody while you play; in FFA your eliminator live and the rest with the delay', () => {
    const sim = match();
    const w = sim.world;
    expect(watchOptions(w, 0)).toEqual([]);
    expect(seatOf(w, 0)).toMatchObject({ pid: 0, spectate: null, wants: 0 });
    fell(sim, 0, 2);
    expect(names(w, 0)).toEqual(['2', '1-120s', '3-120s']);
    expect(names(w, 1)).toEqual([]);
  });

  it('follows the chain of eliminators, each after their view ran out, and ends with the match', () => {
    const sim = match();
    const w = sim.world;
    fell(sim, 0, 2);
    wait(sim, HOLD);
    expect(seen(w, 0)).toBe(2);
    fell(sim, 2, 3);
    // The falling base stays on the screen for the hold, for everyone who watched it.
    expect(seen(w, 0)).toBe(2);
    expect(names(w, 0)).toEqual(['2', '1-120s', '3-120s']);
    wait(sim, HOLD);
    expect(seen(w, 0)).toBe(3);
    expect(seen(w, 2)).toBe(3);
    expect(names(w, 0)).toEqual(['3', '1-120s']);
    fell(sim, 1, 3);
    expect(w.phase).toBe('ended');
    expect(seatOf(w, 0)).toMatchObject({ pid: 0, spectate: null });
    expect(watchOptions(w, 0)).toEqual([]);
  });

  it('survives eliminators who eliminated each other, and players nobody eliminated', () => {
    const sim = match();
    const w = sim.world;
    fell(sim, 0, 1);
    wait(sim, HOLD);
    fell(sim, 1, 0); // a turret that outlived its owner, say
    wait(sim, HOLD);
    expect(names(w, 0)).toEqual(['2-120s', '3-120s']);
    expect(names(w, 1)).toEqual(['2-120s', '3-120s']);
    // Nobody to follow live and the copy of the match doesn't run yet: your own last view.
    expect(seatOf(w, 0, SOON)).toMatchObject({ pid: 0, world: w, wants: LAG });
    expect(seatOf(w, 0, SOON).spectate).toMatchObject({ until: 0, behind: 0 });
  });

  it('team modes: living teammates live and nobody else; the FFA rules once the whole team is out', () => {
    const sim = match({ teams: [0, 0, 1, 1] });
    const w = sim.world;
    fell(sim, 0, 2);
    expect(names(w, 0)).toEqual(['1']);
    wait(sim, HOLD);
    expect(seen(w, 0)).toBe(1);
    pick(sim, 0, 3);
    expect(seen(w, 0)).toBe(1);
    // The match would be over here: keep a third team in it.
    w.players[3].team = 2;
    fell(sim, 1, 3);
    expect(names(w, 0)).toEqual(['1']);
    wait(sim, HOLD);
    expect(names(w, 0)).toEqual(['2', '3-120s']);
    expect(names(w, 1)).toEqual(['3', '2-120s']);
  });

  it('no delay when the lobby has none or only bots are left; "Off" leaves only the eliminator', () => {
    const none = match({ settings: { spectatorDelaySec: 0 } });
    fell(none, 0, 2);
    expect(names(none.world, 0)).toEqual(['2', '1', '3']);

    const bots = match({ bots: [1, 2, 3] });
    fell(bots, 0, 2);
    expect(names(bots.world, 0)).toEqual(['2', '1', '3']);

    // One person still plays, even if it is the one you follow; not if they abandoned their seat.
    const one = match({ bots: [1, 3] });
    fell(one, 0, 2);
    expect(names(one.world, 0)).toEqual(['2', '1-120s', '3-120s']);
    one.world.players[2].abandoned = true;
    expect(names(one.world, 0)).toEqual(['2', '1', '3']);

    const off = match({ settings: { spectators: false } });
    fell(off, 0, 2);
    expect(names(off.world, 0)).toEqual(['2']);
    fell(off, 1, -1);
    expect(names(off.world, 1)).toEqual([]);
    wait(off, HOLD);
    expect(seatOf(off.world, 1, SOON).spectate).toEqual({ placement: 3, behind: 0, until: 0, options: [] });
    expect(seen(off.world, 1)).toBe(1);
  });

  it('the delayed match says who is still in it, and nobody is shown before the landing', () => {
    const sim = match();
    const w = sim.world;
    fell(sim, 0, 2);
    const past = match(); // everyone is still in, two minutes ago
    fell(sim, 1, 2);
    wait(sim, HOLD);
    expect(names(w, 0)).toEqual(['2', '3-120s']);
    expect(names(w, 0, past)).toEqual(['2', '1-120s', '3-120s']);
    // No copy can be had (just restored from a snapshot, or offline): it isn't offered.
    expect(names(w, 0, null)).toEqual(['2']);
    w.touchdownTick = w.tick - LAG + 1;
    expect(names(w, 0, past)).toEqual(['2']);
  });
});

describe('choosing', () => {
  it('your own view first, then the default or your pick; a pick that falls hands over to its eliminator', () => {
    const sim = match({ settings: { spectatorDelaySec: 0 } });
    const w = sim.world;
    fell(sim, 0, 2);
    const at = player(sim, 0).eliminatedTick + HOLD;
    expect(seatOf(w, 0)).toMatchObject({ pid: 0, spectate: { placement: 4, until: at, behind: 0 } });
    while (w.tick < at) {
      expect(seen(w, 0)).toBe(0);
      sim.step();
    }
    expect(seatOf(w, 0)).toMatchObject({ pid: 2, spectate: { until: 0 } });
    pick(sim, 0, 1);
    expect(seen(w, 0)).toBe(1);
    fell(sim, 1, 3);
    wait(sim, HOLD);
    expect(seen(w, 0)).toBe(3); // not back to 2
    pick(sim, 0, -1);
    expect(seen(w, 0)).toBe(2);
    pick(sim, 0, 1); // out for good: the one who took over
    expect(seen(w, 0)).toBe(3);
  });

  it('a pick ends the hold at once; the living, unknown ids and yourself are no picks', () => {
    const sim = match({ settings: { spectatorDelaySec: 0 } });
    const w = sim.world;
    pick(sim, 0, 1);
    expect(player(sim, 0).watch).toBeNull();
    const apm = player(sim, 0).stats.commands;
    fell(sim, 0, 2);
    pick(sim, 0, 3);
    expect(seen(w, 0)).toBe(3);
    for (const bad of [9, 0, -7]) {
      pick(sim, 0, bad);
      expect(player(sim, 0).watch, String(bad)).toBe(-1);
      expect(seen(w, 0)).toBe(2);
    }
    expect(player(sim, 0).stats.commands).toBe(apm);
  });

  it('asks for the delayed match and stays with the live view until it is there', () => {
    const sim = match();
    const w = sim.world;
    fell(sim, 0, 2);
    expect(seatOf(w, 0, SOON).wants).toBe(0); // next is the eliminator, live
    pick(sim, 0, 1);
    expect(seatOf(w, 0, SOON)).toMatchObject({ pid: 2, world: w, wants: LAG, spectate: { behind: 0 } });
    expect(seatOf(w, 0)).toMatchObject({ pid: 2, wants: 0 });
    const past = match();
    const s = seatOf(w, 0, past);
    expect(s).toMatchObject({ pid: 1, wants: LAG, spectate: { behind: LAG, placement: 4 } });
    expect(s.world).toBe(past.world);
    // Your eliminator is always live, copy or not.
    pick(sim, 0, 2);
    expect(seatOf(w, 0, past)).toMatchObject({ pid: 2, wants: 0, spectate: { behind: 0 } });
    expect(seatOf(w, 0, past).world).toBe(w);
    expect(watching(w, 0, watchOptions(w, 0, past), past)).toEqual({ player: 2, behind: 0 });
  });

  it('asks while a view still runs on, so that the copy is ready when it ends', () => {
    const sim = match();
    const w = sim.world;
    fell(sim, 0, -1); // nobody to follow
    expect(seatOf(w, 0, SOON)).toMatchObject({ pid: 0, wants: LAG, spectate: { until: player(sim, 0).eliminatedTick + HOLD } });
    fell(sim, 1, 2);
    wait(sim, HOLD);
    expect(seatOf(w, 1, SOON)).toMatchObject({ pid: 2, wants: 0 });
    fell(sim, 2, -1);
    expect(w.phase).toBe('ended'); // one player left
    const other = match({ teams: [0, 1, 2, 3] });
    fell(other, 1, 2);
    wait(other, HOLD);
    fell(other, 2, -1);
    expect(seatOf(other.world, 1, SOON)).toMatchObject({ pid: 2, wants: LAG });
  });
});

describe('the Afterlife Vote (docs/IDEAS.md #2, D-BR-34)', () => {
  const VOTE = CACHES.vote.sec * TICK_RATE;
  const look = (w: World, you: number, past: Past | null = null) => seatView(w, you, seatOf(w, you, past), createViewerState(w, you));

  /** The vote on the next wave opens now. */
  function polls(sim: Sim): NonNullable<World['vote']> {
    sim.world.timers.cacheNext = sim.world.tick + 1 + VOTE;
    sim.step();
    return sim.world.vote!;
  }

  it('everybody sees the zones, how the vote stands and when it closes; which one is yours, only you', () => {
    const sim = match({ settings: { spectatorDelaySec: 0 } });
    const w = sim.world;
    fell(sim, 0, 2);
    fell(sim, 1, 2);
    expect(look(w, 0).you.vote).toBeNull();
    const v = polls(sim);
    sim.command(0, { t: 'vote', zone: 1 });
    sim.step();
    const zones = v.spots.map((s, i) => ({ ...s, votes: i === 1 ? 1 : 0 }));
    expect(look(w, 0).you.vote).toEqual({ until: v.until, zones, mine: 1 });
    for (const pid of [1, 2, 3]) expect(look(w, pid).you.vote, `${pid}`).toEqual({ until: v.until, zones, mine: -1 });
    // The spectator's own vote even while they look through the eyes of somebody else.
    wait(sim, HOLD);
    expect(look(w, 0).you).toMatchObject({ pid: 2, vote: { mine: 1 } });
    const bytes = new SnapshotEncoder().encode(look(w, 0), 0).bytes;
    expect(new SnapshotDecoder().decode(bytes).view.you.vote).toEqual({ until: v.until, zones, mine: 1 });
    fell(sim, 3, 2);
    expect(w.phase).toBe('ended');
    expect(look(w, 0).you.vote).toBeNull();
  });

  it('those who watch the match as it was take part in today\'s vote, on the clock of what they see', () => {
    const sim = match();
    const w = sim.world;
    fell(sim, 0, 2);
    wait(sim, 100);
    const past = match();
    fell(past, 1, 2);
    polls(past);
    pick(sim, 0, 3);
    const seat = seatOf(w, 0, past);
    expect(seat.world).toBe(past.world);
    expect(look(w, 0, past).you.vote).toBeNull(); // the one of two minutes ago is over
    const v = polls(sim);
    const got = look(w, 0, past);
    expect(got.tick).toBe(past.world.tick);
    expect(got.you.vote!.zones.map(({ x, y }) => ({ x, y }))).toEqual(v.spots);
    expect(got.you.vote!.until - got.tick).toBe(VOTE);
  });

  it('it opens and closes for everybody at the same time', () => {
    const sim = match();
    const w = sim.world;
    fell(sim, 0, 2);
    pick(sim, 0, 1);
    const past = match();
    const seat = seatOf(w, 0, past);
    past.world.events = [{ t: 'vote', zone: 2, votes: 1 }];
    w.events = [{ t: 'vote', zone: -1, votes: 0 }];
    expect(seatEvents(w, 0, seat)).toEqual([{ t: 'vote', zone: -1, votes: 0 }]);
    for (const pid of [1, 2, 3]) expect(seatEvents(w, pid, seatOf(w, pid))).toEqual(w.events);
  });
});

describe('the view of the player you watch', () => {
  it('is theirs: units, fog, cash and Build Area, complete at the switch; the ids and versions go on counting', () => {
    const sim = match({ settings: { spectatorDelaySec: 0 } });
    const w = sim.world;
    const c2 = core(sim, 2);
    const guard = spawnUnit(w, 'rifleman', 2, c2.x + 6 * SUB_PER_TILE, c2.y);
    const mine = spawnUnit(w, 'rifleman', 0, core(sim, 0).x + 6 * SUB_PER_TILE, core(sim, 0).y);
    for (const u of [guard, mine]) u.stance = 'hold_fire';
    player(sim, 2).cash = 123_456_000;
    const state = createViewerState(w, 0);
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    const send = (): ViewSnapshot => {
      const v = seatView(w, 0, seatOf(w, 0), state);
      expect(dec.decode(enc.encode(v, 0).bytes).view).toEqual(v);
      return v;
    };
    sim.step();
    const before = send();
    expect(before.you).toMatchObject({ pid: 0, spectate: null });
    expect(before.units.find((u) => u.id === mine.id)!.flags & UF.OWN).toBeTruthy();
    expect(before.units.some((u) => u.id === guard.id)).toBe(false);

    fell(sim, 0, 2);
    const own = send();
    expect(own.you).toMatchObject({ pid: 0, alive: false, placement: 4 });
    expect(own.you.spectate).toEqual({ placement: 4, behind: 0, until: player(sim, 0).eliminatedTick + HOLD, options: [{ player: 2, behind: 0 }, { player: 1, behind: 0 }, { player: 3, behind: 0 }] });
    wait(sim, HOLD);
    const theirs = send();
    expect(theirs.you).toMatchObject({ pid: 2, alive: true, placement: 0, coreId: c2.id });
    expect(theirs.you.cash).toBe(player(sim, 2).cash);
    expect(theirs.you.spectate).toMatchObject({ placement: 4, until: 0 });
    expect(theirs.units.find((u) => u.id === guard.id)!.flags & UF.OWN).toBeTruthy();
    expect(theirs.fog).not.toBeNull();
    expect(theirs.fogVersion).toBeGreaterThan(own.fogVersion);
    expect(theirs.you.buildable).toEqual(player(sim, 2).buildable);
    expect(theirs.you.buildableVersion).toBeGreaterThan(own.you.buildableVersion);
    expect(theirs.you.cashRate).toBe(0); // no jump from one purse to the other
    sim.step();
    expect(send().you.buildable).toBeNull();
    // Back in your own seat for the end.
    fell(sim, 1, 2);
    fell(sim, 3, 2);
    expect(w.phase).toBe('ended');
    const end = send();
    expect(end.you).toMatchObject({ pid: 0, placement: 4, spectate: null });
    expect(end.you.summary).not.toBeNull();
  });

  it('hears what they hear, but not that they have been eliminated, and reads the chat as itself', () => {
    const sim = match({ teams: [0, 0, 1, 2], settings: { spectatorDelaySec: 0 } });
    const w = sim.world;
    const text = (evs: SimEvent[]) => filterEvents(w, 1, 0, evs, 0).map((e) => ('line' in e ? e.line : 'text' in e ? e.text : e.t));
    fell(sim, 0, 2);
    const to1: SimEvent[] = [
      { t: 'vox', to: 1, line: 'Our base is under attack.' },
      { t: 'alert', to: 1, kind: 'base', x: 0, y: 0 },
      { t: 'banner', to: 1, text: 'SWEEP READY' },
      { t: 'vox', to: 0, line: 'mine' },
      { t: 'vox', to: -1, line: 'all' },
      { t: 'banner', to: -1, text: 'EXPOSURE' },
    ];
    expect(text(to1)).toEqual(['Our base is under attack.', 'alert', 'SWEEP READY', 'all', 'EXPOSURE']);
    player(sim, 1).alive = false;
    expect(text(to1)).toEqual(['all', 'EXPOSURE']);
    player(sim, 1).alive = true;

    // Chat: the reader's own team's, never the watched player's.
    const chats: SimEvent[] = [
      { t: 'chat', from: 1, text: 'team 0', team: true },
      { t: 'chat', from: 2, text: 'team 1', team: true },
      { t: 'chat', from: 2, text: 'everyone', team: false },
    ];
    expect(filterEvents(w, 2, 1, chats, 0).map((e) => (e as { text: string }).text)).toEqual(['team 0', 'everyone']);
  });

  it('a delayed match brings its own events and today\'s chat', () => {
    const sim = match();
    const w = sim.world;
    fell(sim, 0, 2);
    pick(sim, 0, 1);
    const past = match();
    const seat = seatOf(w, 0, past);
    past.world.events = [{ t: 'vox', to: 1, line: 'then' }, { t: 'chat', from: 3, text: 'old', team: false }];
    w.events = [{ t: 'vox', to: 1, line: 'now' }, { t: 'chat', from: 3, text: 'new', team: false }];
    const got = seatEvents(w, 0, seat).map((e) => ('line' in e ? e.line : 'text' in e ? e.text : e.t));
    expect(got).toEqual(['then', 'new']);
    const state = createViewerState(w, 0);
    seatView(w, 0, seatOf(w, 0), state);
    const v = seatView(w, 0, seat, state);
    expect(v.tick).toBe(past.world.tick);
    expect(v.fog).not.toBeNull();
    expect(v.events).toHaveLength(2);
    // The same player live instead of delayed is a new view too.
    const live = seatView(w, 0, { ...seat, world: w, spectate: { ...seat.spectate!, behind: 0 } }, state);
    expect(live.fog).not.toBeNull();
    expect(live.tick).toBe(w.tick);
  });

  it('chat: a team that is out can\'t talk to the living; someone whose team plays on can', () => {
    const sim = match({ teams: [0, 0, 1, 2] });
    const w = sim.world;
    const reach = (from: number, team = false) => w.players.filter((q) => filterEvents(w, q.id, q.team, [{ t: 'chat', from, text: 'x', team }]).length).map((q) => q.id);
    fell(sim, 0, 2);
    expect(reach(0)).toEqual([0, 1, 2, 3]);
    expect(reach(0, true)).toEqual([0, 1]);
    fell(sim, 1, 2);
    expect(reach(0)).toEqual([0, 1]);
    expect(reach(0, true)).toEqual([0, 1]);
    expect(reach(3)).toEqual([0, 1, 2, 3]);
  });
});
