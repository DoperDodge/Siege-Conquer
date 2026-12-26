// Spectating with a delay (§13.10, D-NET-25), through the runner: an eliminated player sees another player's screen exactly
// as it was the lobby's delay ago, while the match, the chat and everyone else's views go on.
import { beforeAll, describe, expect, it } from 'vitest';
import { CACHES, SPECTATE } from '@fallpoint/shared/data/constants';
import { NET } from '@fallpoint/shared/data/net';
import { TICK_MS, TICK_RATE, type Command } from '@fallpoint/shared';
import { Bot } from '@fallpoint/shared/ai/bot';
import { MSG } from '@fallpoint/shared/net/protocol';
import { SnapshotDecoder } from '@fallpoint/shared/net/snapshot';
import { buildView, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/view';
import type { MatchCore } from '../core';
import type { PastMatch } from '../past';
import { MatchRunner, type FromMatch, type MatchBoot, type RunnerClock } from '../runner';
import { humanMatchInit } from './harness';

const DELAY = 30 * TICK_RATE;
const HOLD = SPECTATE.holdSec * TICK_RATE;

class Clock implements RunnerClock {
  t = 0;
  now(): number {
    return this.t;
  }
  schedule(): () => void {
    return () => {}; // the test drives the ticks
  }
}

function boot(opts: { delay?: 0 | 30 | 120; humans?: number[]; spectators?: boolean } = {}): MatchBoot {
  const init = humanMatchInit(2024);
  init.settings.spectatorDelaySec = opts.delay ?? 30;
  init.settings.spectators = opts.spectators ?? true;
  return { kind: 'new', setup: { matchId: 'm-past', init, humans: opts.humans ?? [0, 1] } };
}

/** What a client has: the newest view, with the fog and the Build Area of the last frame that carried them. */
class Client {
  readonly decoder = new SnapshotDecoder();
  view!: ViewSnapshot;
  fog: Uint8Array | null = null;
  events: ViewEvent[] = [];
  you = -1;
}

class Match {
  readonly clock = new Clock();
  readonly posted: FromMatch[] = [];
  readonly clients = new Map<number, Client>();
  readonly runner = new MatchRunner((m) => this.receive(m), this.clock);
  /** Player 1's own full view and the match's checksum at every tick. */
  readonly truth = new Map<number, ViewSnapshot>();
  readonly sums = new Map<number, number>();
  /** Play the seats of the people, by connection. */
  private readonly minds = new Map<number, Bot>();

  constructor(b: MatchBoot, readonly persist = true) {
    this.runner.handle({ t: 'boot', boot: b, opts: { snapshotIntervalMs: 15_000, logFlushMs: 250, statsIntervalMs: 60_000, loadingMaxMs: 0, persist } });
  }

  get core(): MatchCore {
    return this.runner.match!;
  }

  get tick(): number {
    return this.core.tick;
  }

  get past(): PastMatch {
    return this.core.past!;
  }

  private receive(m: FromMatch): void {
    if (m.t === 'error') throw new Error(m.message);
    if (m.t !== 'frame') {
      this.posted.push(m);
      return;
    }
    if (m.bytes[0] === MSG.MATCH_INIT) {
      this.clients.set(m.conn, new Client());
      return;
    }
    const c = this.clients.get(m.conn)!;
    c.view = c.decoder.decode(m.bytes).view;
    if (c.view.fog) c.fog = c.view.fog;
    c.events.push(...c.view.events);
  }

  /** Connection ids are 10 × generation + player id. `plays`: a bot gives the player's orders. */
  attach(conn: number, plays = false): Client {
    this.runner.handle({ t: 'attach', conn, pid: conn % 10 });
    if (plays) this.minds.set(conn, new Bot(this.core.world, conn % 10, (c) => this.send(conn, c)));
    return this.clients.get(conn)!;
  }

  send(conn: number, ...cmds: Command[]): void {
    this.runner.handle({ t: 'cmds', conn, seq: 1, cmds, count: cmds.length });
  }

  async run(n: number, each?: () => void): Promise<void> {
    for (let i = 0; i < n; i++) {
      const w = this.core.world;
      for (const [conn, mind] of this.minds) if (w.players[conn % 10].alive) mind.tick(w);
      this.clock.t += TICK_MS;
      this.runner.runTicks(1);
      this.truth.set(w.tick, buildView(w, 1));
      this.sums.set(w.tick, this.core.sim.checksum());
      each?.();
      // Snapshots are compressed in another thread.
      if (i % 10 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  }

  /** Up to the next tick in which player 0 gets a frame. */
  async frame(): Promise<void> {
    await this.run(2 - (this.tick % 2));
  }
}

/** A view without what depends on the client: events, versions, deltas and the rates measured between its frames. */
function screen(v: ViewSnapshot): unknown {
  const { events: _e, tilePatches: _t, fog: _f, fogVersion: _v, you, ...rest } = v;
  const { cashRate: _c, materialRates: _m, buildable: _b, severed: _s, buildableVersion: _w, spectate: _p, ...mine } = you;
  return { ...rest, you: mine };
}

describe('an eliminated player who watches with the delay', () => {
  const m = new Match(boot());
  let me: Client;

  beforeAll(async () => {
    me = m.attach(0, true);
    m.attach(1, true);
    await m.run(900);
    expect(me.view.you).toMatchObject({ pid: 0, alive: true, spectate: null });
    expect(m.past.world).toBeNull();
    m.send(0, { t: 'surrender' });
    await m.run(20);
  }, 30_000);

  it('sees their own base go, then player 1 exactly as they were', async () => {
    // Nobody eliminated them, so nobody is live; the others come with the delay.
    const late = (player: number) => ({ player, behind: DELAY });
    expect(me.view.you).toMatchObject({ pid: 0, alive: false, placement: 4 });
    expect(me.view.you.spectate).toMatchObject({ placement: 4, behind: 0, options: [late(1), late(2), late(3)] });
    const until = me.view.you.spectate!.until;
    expect(until).toBe(m.core.world.players[0].eliminatedTick + HOLD);
    await m.run(until - m.tick - 1);
    expect(me.view.you.pid).toBe(0);
    // The copy used the time to catch up: no gap.
    expect(m.past.world).not.toBeNull();
    await m.frame();
    expect(me.view.you).toMatchObject({ pid: 1, alive: true, spectate: { placement: 4, behind: DELAY, until: 0 } });
    expect(me.view.fog).not.toBeNull();

    let frames = 0;
    const seen = new Set<string>();
    me.events = [];
    await m.run(500, () => {
      const past = m.past.world!;
      expect(past.tick).toBe(m.tick - DELAY);
      if (m.tick % 100 === 0) expect(m.past['run']!.sim.checksum()).toBe(m.sums.get(past.tick));
      if (m.tick % 2) return;
      frames++;
      const truth = m.truth.get(m.tick - DELAY)!;
      expect(screen(me.view)).toEqual(screen(truth));
      expect(me.fog).toEqual(truth.fog);
      for (const e of [...me.view.units, ...me.view.structures]) seen.add(e.def);
    });
    expect(frames).toBe(250);
    expect(seen.size).toBeGreaterThan(5); // their base was being built meanwhile
    // They hear player 1's world, not the present.
    expect(me.events.some((e) => e.t === 'fx' || e.t === 'vox')).toBe(true);
  }, 30_000);

  it('reads the chat of today, and another pick shows at once', async () => {
    me.events = [];
    m.send(1, { t: 'chat', text: 'gg', team: false });
    m.send(0, { t: 'spectate', player: 3 });
    await m.frame();
    expect(me.events).toContainEqual({ t: 'chat', from: 1, text: 'gg', team: false });
    expect(me.view).toMatchObject({ tick: m.tick - DELAY, you: { pid: 3 } });
    // The living don't hear from those who are out.
    const one = m.clients.get(1)!;
    one.events = [];
    m.send(0, { t: 'chat', text: 'they hide in the north', team: false });
    await m.frame();
    await m.run(1);
    expect(one.events.some((e) => e.t === 'chat')).toBe(false);
    expect(me.events.some((e) => e.t === 'chat' && e.from === 0)).toBe(true);
  });

  it('comes back to the same seat after a reconnect', async () => {
    m.runner.handle({ t: 'detach', conn: 0 });
    await m.run(3);
    me = m.attach(10);
    expect(me.view).toMatchObject({ tick: m.tick - DELAY, you: { pid: 3, spectate: { placement: 4, behind: DELAY } } });
    await m.frame();
    expect(me.view.tick).toBe(m.tick - DELAY);
  });

  it('keeps only what the delay needs, and drops the copy when nobody looks', async () => {
    expect(m.past['keys'].length).toBeLessThanOrEqual(DELAY / (15 * TICK_RATE) + 1);
    expect(m.past['log'][0].to).toBeGreaterThan(m.past['keys'][0].tick);
    m.runner.handle({ t: 'detach', conn: 10 });
    await m.run(NET.pastKeepSec * TICK_RATE);
    expect(m.past.world).not.toBeNull();
    await m.run(2);
    expect(m.past.world).toBeNull();
    // Somebody looks again: it is back within a few seconds, and right.
    me = m.attach(20);
    expect(me.view.you.pid).toBe(0);
    const from = m.tick;
    while (!m.past.world) await m.run(1);
    expect(m.tick - from).toBeLessThan(100);
    expect(m.past['run']!.sim.checksum()).toBe(m.sums.get(m.tick - DELAY));
    await m.frame();
    expect(me.view).toMatchObject({ tick: m.tick - DELAY, you: { pid: 3 } });
  }, 30_000);

  it('after a restore the others are offered once there is something to look back on', async () => {
    const snaps = m.posted.filter((p) => p.t === 'snap');
    const snap = snaps[snaps.length - 1];
    const log = m.posted.filter((p) => p.t === 'log').slice(snap.logBatches);
    const n = new Match({ kind: 'restore', snap: snap.blob, log: log.map((l) => l.batch) });
    const start = n.tick;
    expect(start).toBeGreaterThan(snap.tick);
    const c = n.attach(0);
    expect(c.view.you).toMatchObject({ pid: 0, spectate: { placement: 4, options: [], behind: 0, until: 0 } });
    await n.run(DELAY - 2);
    expect(c.view.you.spectate!.options).toEqual([]);
    await n.run(60);
    await n.frame();
    expect(c.view).toMatchObject({ tick: n.tick - DELAY, you: { pid: 3 } });
    expect(n.past['run']!.sim.checksum()).toBe(n.sums.get(n.tick - DELAY));
  }, 30_000);

  it('votes on where today\'s next cache lands (D-BR-34)', async () => {
    const w = m.core.world;
    expect(me.view.you.vote).toBeNull();
    // Not in the log, so the copy never sees this one.
    w.timers.cacheNext = w.tick + 1 + CACHES.vote.sec * TICK_RATE;
    await m.run(1);
    await m.frame();
    expect(me.view).toMatchObject({ tick: m.tick - DELAY, you: { pid: 3, vote: { mine: -1 } } });
    expect(me.view.you.vote!.until - me.view.tick).toBe(w.timers.cacheNext - w.tick);
    m.send(20, { t: 'vote', zone: 1 });
    m.send(1, { t: 'vote', zone: 0 }); // still in
    await m.frame();
    const votes = (c: Client) => [c.view.you.vote!.mine, c.view.you.vote!.zones.map((z) => z.votes).slice(0, 2)];
    expect(votes(me)).toEqual([1, [0, 1]]);
    expect(votes(m.clients.get(1)!)).toEqual([-1, [0, 1]]);
  });

  it('sees the present once only bots are left, and their own seat at the end', async () => {
    m.send(1, { t: 'surrender' });
    await m.frame();
    expect(m.core.world.players[1].alive).toBe(false);
    expect(me.view).toMatchObject({ tick: m.tick, you: { pid: 3, spectate: { behind: 0 } } });
    expect(me.view.you.spectate!.options.map((o) => o.behind)).toEqual([0, 0, 0]);
    const w = m.core.world;
    w.structures.get(w.players[2].coreId)!.hp = 0;
    w.players[2].exileUsed = true;
    await m.frame();
    expect(w.phase).toBe('ended');
    expect(me.view.you).toMatchObject({ pid: 0, placement: 4, spectate: null });
    expect(me.view.you.summary).not.toBeNull();
    expect(m.past['keys']).toEqual([]);
    expect(m.past.world).toBeNull();
  });
});

describe('matches without delayed spectators', () => {
  it('keep nothing: no delay, spectators off, or one person', () => {
    for (const o of [{ delay: 0 as const }, { spectators: false }, { humans: [0] }]) expect(new Match(boot(o), false).core.past).toBeNull();
    expect(new Match(boot({ delay: 120 }), false).core.past!.behind).toBe(120 * TICK_RATE);
  });

  it('with no store, the snapshots serve the spectators only', async () => {
    const m = new Match(boot(), false);
    m.attach(0);
    m.attach(1);
    await m.run(320);
    await new Promise((r) => setTimeout(r, 50));
    expect(m.past['keys'].map((k) => k.tick)).toEqual([0, 300]);
    expect(m.posted.map((p) => p.t)).toEqual(['ready', 'loading']);
  });
});
