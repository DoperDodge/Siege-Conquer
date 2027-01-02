// LOADING (§3): the clock of a new match stands still until every player's client has built its view of it, or
// until the slowest one had its time. So everybody gets the whole 30 s of the drop.
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { NET } from '@fallpoint/shared/data/net';
import { compressMatch } from '../persistence';
import { DEFAULT_RUNNER_CONFIG, MatchRunner, type FromMatch, type MatchBoot, type RunnerClock } from '../runner';
import { humanMatchInit } from './harness';

/** Runs what was scheduled as its time passes. */
class Clock implements RunnerClock {
  private t = 0;
  private due: { at: number; fn: () => void }[] = [];

  now(): number {
    return this.t;
  }

  schedule(fn: () => void, ms: number): () => void {
    const entry = { at: this.t + ms, fn };
    this.due.push(entry);
    return () => void (this.due = this.due.filter((e) => e !== entry));
  }

  pass(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const next = this.due.filter((e) => e.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.due = this.due.filter((e) => e !== next);
      this.t = Math.max(this.t, next.at);
      next.fn();
    }
    this.t = end;
  }
}

function boot(from: MatchBoot = { kind: 'new', setup: { matchId: 'm', init: humanMatchInit(5, { drop: true }), humans: [0, 1] } }) {
  const clock = new Clock();
  const out: FromMatch[] = [];
  const runner = new MatchRunner((m) => out.push(m), clock);
  runner.handle({ t: 'boot', boot: from, opts: { ...DEFAULT_RUNNER_CONFIG, persist: false } });
  return {
    runner,
    clock,
    tick: () => runner.match!.tick,
    /** What the match last said about who is still missing. */
    waiting: () => out.flatMap((m) => (m.t === 'loading' ? [m.waiting] : [])).at(-1),
    said: () => out.filter((m) => m.t === 'loading').length,
  };
}

describe('LOADING (§3)', () => {
  it('starts the clock once everybody has loaded, with the whole drop ahead of them', () => {
    const m = boot();
    m.runner.handle({ t: 'attach', conn: 1, pid: 0 });
    expect(m.waiting()).toEqual([0, 1]);
    m.clock.pass(2000);
    m.runner.handle({ t: 'attach', conn: 2, pid: 1 });
    m.clock.pass(1000);
    m.runner.handle({ t: 'loaded', conn: 1 });
    expect(m.waiting()).toEqual([1]);
    m.clock.pass(4000);
    expect(m.tick()).toBe(0);

    m.runner.handle({ t: 'loaded', conn: 2 });
    m.clock.pass(1000);
    expect(m.waiting()).toEqual([]);
    // One second later it is one second in: the time it waited isn't caught up on.
    expect(m.tick()).toBeGreaterThanOrEqual(18);
    expect(m.tick()).toBeLessThanOrEqual(20);
    expect(m.runner.match!.world.phase).toBe('drop');
  });

  it('waits for nobody longer than the slowest may take', () => {
    const m = boot();
    m.runner.handle({ t: 'attach', conn: 1, pid: 0 });
    m.runner.handle({ t: 'loaded', conn: 1 });
    m.clock.pass(NET.loadingMaxMs - 100);
    expect(m.tick()).toBe(0);
    expect(m.waiting()).toEqual([1]);
    m.clock.pass(1100);
    expect(m.waiting()).toEqual([]);
    expect(m.tick()).toBeGreaterThanOrEqual(18);
    expect(m.tick()).toBeLessThanOrEqual(20);
  });

  it('counts a player once, wherever they connect from, and nobody without a seat', () => {
    const m = boot();
    m.runner.handle({ t: 'attach', conn: 1, pid: 0 });
    m.runner.handle({ t: 'attach', conn: 2, pid: 1 });
    m.runner.handle({ t: 'loaded', conn: 77 });
    expect(m.waiting()).toEqual([0, 1]);
    m.runner.handle({ t: 'loaded', conn: 1 });
    m.runner.handle({ t: 'detach', conn: 1 });
    // Back on a new connection: told how it stands, and nobody has to wait for them again.
    const before = m.said();
    m.runner.handle({ t: 'attach', conn: 3, pid: 0 });
    expect(m.said()).toBe(before + 1);
    expect(m.waiting()).toEqual([1]);
    m.runner.handle({ t: 'loaded', conn: 2 });
    m.clock.pass(500);
    expect(m.tick()).toBeGreaterThan(0);

    // Under way, there is nothing more to say.
    const after = m.said();
    m.runner.handle({ t: 'loaded', conn: 3 });
    m.runner.handle({ t: 'attach', conn: 4, pid: 1 });
    m.clock.pass(500);
    expect(m.said()).toBe(after);
  });

  it('never waits in a match that comes back from the store', async () => {
    const first = boot();
    const snap = await compressMatch(first.runner.match!.save(1));
    const m = boot({ kind: 'restore', snap, log: [] });
    m.clock.pass(1000);
    expect(m.tick()).toBeGreaterThanOrEqual(18);
    expect(m.said()).toBe(0);
  });
});
