// MatchHost: the redeploy drill (§25.2) at host level — two instances share one store; a match moves from
// one to the other by a SIGTERM drain or by a crash, and continues exactly like an uninterrupted reference
// fed the same command stream. Plus seats, token rotation, retiring matches and the worker-thread path.
import '@fallpoint/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TICK_MS, type Command } from '@fallpoint/shared';
import { Bot } from '@fallpoint/shared/ai/bot';
import { attachBots } from '@fallpoint/shared/ai/runner';
import { CLOSE, MSG } from '@fallpoint/shared/net/protocol';
import { SnapshotDecoder } from '@fallpoint/shared/net/snapshot';
import { Sim } from '@fallpoint/shared/sim/sim';
import { keys, MemoryStore } from '../../persist/store';
import type { LogEntry } from '../core';
import { hashToken, IDLE_MS, MatchHost, type MatchMeta } from '../host';
import { decodeLogBatch, type RunnerClock, type RunnerConfig } from '../runner';
import { humanMatchInit } from './harness';

const ID = 'm-drill';
const HUMANS = [0, 1];

class ManualClock implements RunnerClock {
  t = 0;
  now(): number {
    return this.t;
  }
  schedule(): () => void {
    return () => {}; // the test drives the ticks
  }
}

interface Client {
  pid: number;
  conn: number;
  bot: Bot | null;
  pending: Command[];
  seq: number;
  decoder: SnapshotDecoder;
  inits: number;
  fulls: number;
  deltas: number;
  lastTick: number;
  dropped: { code: number; reason: string } | null;
}

/** Players and their connections across instances (conn ids are global, like a load balancer's). */
class World2 {
  readonly clients: Client[] = HUMANS.map((pid) => ({
    pid,
    conn: 0,
    bot: null,
    pending: [],
    seq: 1,
    decoder: new SnapshotDecoder(),
    inits: 0,
    fulls: 0,
    deltas: 0,
    lastTick: -1,
    dropped: null,
  }));
  private nextConn = 100;
  readonly entries: LogEntry[] = [];
  readonly store: MemoryStore;
  storeNow = 1_000_000;
  hostNow = 1_000_000;

  constructor() {
    this.store = new MemoryStore(() => this.storeNow);
    // Capture every flushed log batch: the command stream the reference replays.
    const rpush = this.store.rpush.bind(this.store);
    this.store.rpush = async (key, value) => {
      if (key === keys.matchLog(ID)) this.entries.push(...decodeLogBatch(value as Uint8Array).e);
      return rpush(key, value);
    };
  }

  client(conn: number): Client | undefined {
    return this.clients.find((c) => c.conn === conn);
  }

  instance(name: string, cfg: Partial<RunnerConfig> = {}) {
    const clock = new ManualClock();
    const events: string[] = [];
    const host = new MatchHost({
      store: this.store,
      instanceId: name,
      mode: 'inline',
      maxMatches: 4,
      runner: { snapshotIntervalMs: 10_000, logFlushMs: 250, statsIntervalMs: 5_000, persist: true, ...cfg },
      clock,
      now: () => this.hostNow,
      sendFrame: (conn, bytes) => {
        const c = this.client(conn);
        if (!c) throw new Error(`frame for unknown connection ${conn}`);
        if (bytes[0] === MSG.MATCH_INIT) {
          c.inits++;
          c.decoder = new SnapshotDecoder();
          return;
        }
        const { view, full } = c.decoder.decode(bytes);
        if (full) c.fulls++;
        else c.deltas++;
        c.lastTick = view.tick;
      },
      dropConn: (conn, code, reason) => {
        const c = this.client(conn);
        if (c) c.dropped = { code, reason };
      },
      log: (e) => events.push(e),
    });
    return { host, clock, events, name };
  }

  /** A client (re)connects to `host`: a fresh connection id and a fresh mind for its bot. */
  async join(inst: Inst, pid: number): Promise<string> {
    const c = this.clients[HUMANS.indexOf(pid)];
    const meta = await inst.host.open(ID);
    if (!meta) throw new Error('match not available');
    const token = await inst.host.rotateToken(ID, pid);
    c.conn = this.nextConn++;
    c.seq = 1;
    c.dropped = null;
    c.pending = [];
    inst.host.attach(ID, c.conn, pid);
    const world = inst.host.runnerOf(ID)!.match!.world;
    c.bot = new Bot(world, pid, (cmd) => c.pending.push(cmd));
    return token;
  }

  /** Run `n` ticks on `inst`: clients think on the instance's world and send their commands first. */
  drive(inst: Inst, n: number): void {
    const runner = inst.host.runnerOf(ID)!;
    for (let i = 0; i < n; i++) {
      const w = runner.match!.world;
      for (const c of this.clients) {
        if (!c.bot || c.dropped || inst.host.seatOf(c.conn) === null) continue;
        c.bot.tick(w);
        if (!c.pending.length) continue;
        const cmds = c.pending.splice(0);
        inst.host.commands(c.conn, c.seq, cmds);
        c.seq += cmds.length;
      }
      inst.clock.t += TICK_MS;
      runner.runTicks(1);
    }
  }

  /** An uninterrupted run of the same match fed the logged command stream, up to `tick`. */
  reference(tick: number): Sim {
    const sim = new Sim(humanMatchInit(77));
    attachBots(sim, [2, 3]);
    const e = this.entries;
    let k = 0;
    while (sim.world.tick < tick) {
      const t = sim.world.tick;
      while (k < e.length && e[k][0] < t) throw new Error(`log out of order at ${k}: ${e[k][0]} < ${t}`);
      while (k < e.length && e[k][0] === t) {
        const [, pid, cmd] = e[k++];
        sim.command(pid, cmd);
      }
      sim.step();
    }
    return sim;
  }
}

type Inst = ReturnType<World2['instance']>;

function meta(): MatchMeta {
  return {
    matchId: ID,
    createdAt: 1,
    init: humanMatchInit(77),
    lobbyId: null,
    endedAt: null,
    seats: HUMANS.map((pid) => ({ pid, name: `P${pid}`, sessionKey: `s${pid}`, tokenHash: '' })),
  };
}

async function waitFor(what: string, cond: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const checksumOf = (inst: Inst) => inst.host.runnerOf(ID)!.match!.sim.checksum();
const tickOf = (inst: Inst) => inst.host.runnerOf(ID)!.match!.tick;

describe('MatchHost', () => {
  it('moves a match to another instance on SIGTERM with no lost state', async () => {
    const w = new World2();
    const a = w.instance('A');
    const b = w.instance('B');
    await a.host.create(meta(), { matchId: ID, init: humanMatchInit(77), humans: HUMANS });
    for (const pid of HUMANS) await w.join(a, pid);
    w.drive(a, 700); // two periodic snapshots on the way
    await waitFor('A snapshot', async () => (await w.store.get(keys.matchSnap(ID))) !== null);
    const tickA = tickOf(a);
    const sumA = checksumOf(a);

    // B is asked for the match while A still holds it: it waits for the lease.
    let opened = false;
    const opening = b.host.open(ID).then((m) => ((opened = true), m));
    await new Promise((r) => setTimeout(r, 300));
    expect(opened).toBe(false);

    await a.host.drain();
    expect(a.host.count).toBe(0);
    expect(await opening).not.toBeNull();
    expect(tickOf(b)).toBe(tickA); // the final snapshot: not a tick lost
    expect(checksumOf(b)).toBe(sumA);
    // The restored match saved itself at once and trimmed the log it replayed.
    await waitFor('B snapshot trim', async () => (await w.store.lrange(keys.matchLog(ID))).length <= 1);

    for (const pid of HUMANS) await w.join(b, pid);
    for (const c of w.clients) {
      expect(c.inits).toBe(2);
      expect(c.fulls).toBeGreaterThanOrEqual(2);
    }
    w.drive(b, 600);
    for (const c of w.clients) expect(c.lastTick).toBeGreaterThan(tickA + 590);
    const sumB = checksumOf(b);
    await b.host.drain(); // flushes B's last log batch and writes its final snapshot
    expect(b.events).toContain('match_restored');
    expect(b.events).toContain('match_saved');
    expect(w.entries.length).toBeGreaterThan(50);
    const ref = w.reference(tickA + 600);
    expect(sumB).toBe(ref.checksum());
    expect(await restoredChecksum(w, 'C')).toBe(ref.checksum());
  });

  it("adopts a crashed instance's match from its last snapshot and log", async () => {
    const w = new World2();
    const a = w.instance('A');
    const b = w.instance('B');
    await a.host.create(meta(), { matchId: ID, init: humanMatchInit(77), humans: HUMANS });
    for (const pid of HUMANS) await w.join(a, pid);
    w.drive(a, 333); // a snapshot at tick 200, log batches every 5 ticks up to 330, 3 ticks unflushed
    await waitFor('A snapshot', async () => (await w.store.get(keys.matchSnap(ID))) !== null);
    await new Promise((r) => setTimeout(r, 20));
    const flushedTo = Math.max(...(await w.store.lrange(keys.matchLog(ID))).map((x) => decodeLogBatch(x).to));
    expect(flushedTo).toBe(330);
    expect(tickOf(a)).toBe(333);

    // A hangs: its lease runs out. B's orphan scan finds the match and restores it.
    await b.host.adoptOrphans();
    expect(b.host.count).toBe(0); // the lease is still live
    w.storeNow += 31_000;
    await b.host.adoptOrphans();
    expect(b.host.count).toBe(1);
    expect(tickOf(b)).toBe(flushedTo); // replayed up to the last flushed tick

    // A wakes up, fails to renew and lets go without writing anything; its players are sent away.
    await a.host.renewLeases();
    await waitFor('A stopped', () => a.host.count === 0);
    expect(a.events).toContain('match_lease_lost');
    for (const c of w.clients) expect(c.dropped?.code).toBe(CLOSE.RESTART);

    for (const pid of HUMANS) await w.join(b, pid);
    w.drive(b, 400);
    await b.host.drain();
    const ref = w.reference(flushedTo + 400);
    expect(await restoredChecksum(w, 'C')).toBe(ref.checksum());
  });

  it("rotates tokens, replaces a seat's connection and retires matches", async () => {
    const w = new World2();
    const a = w.instance('A');
    await a.host.create(meta(), { matchId: ID, init: humanMatchInit(77), humans: HUMANS });
    const t1 = await w.join(a, 0);
    const first = w.clients[0].conn;
    let stored = JSON.parse((await w.store.getString(keys.matchMeta(ID)))!) as MatchMeta;
    expect(stored.seats[0].tokenHash).toBe(hashToken(t1));

    // The same seat from another device: the old connection is dropped, the token rotates, frames follow.
    const t2 = await a.host.rotateToken(ID, 0, 'other-session');
    expect(t2).not.toBe(t1);
    const second = 999;
    w.clients[0].conn = second;
    expect(a.host.attach(ID, second, 0)).toBe(first);
    stored = JSON.parse((await w.store.getString(keys.matchMeta(ID)))!) as MatchMeta;
    expect(stored.seats[0]).toMatchObject({ tokenHash: hashToken(t2), sessionKey: 'other-session' });
    expect(a.host.seatOf(first)).toBeNull();
    expect(a.host.seatOf(second)).toEqual({ matchId: ID, pid: 0 });
    expect(() => a.host.attach(ID, 5, 2)).toThrow(/seat/); // a bot seat

    // Nobody connected for 30 minutes: the match is retired and its data cleaned up.
    a.host.detach(second);
    a.host.reap();
    expect(a.host.count).toBe(1);
    w.hostNow += IDLE_MS + 1;
    a.host.reap();
    await waitFor('retired', () => a.events.includes('match_retired'));
    expect(a.host.count).toBe(0);
    expect(await w.store.get(keys.matchSnap(ID))).toBeNull();
    expect(await w.store.smembers(keys.matches)).toEqual([]);
    expect(await w.store.getString(keys.matchLease(ID))).toBeNull();
    stored = JSON.parse((await w.store.getString(keys.matchMeta(ID)))!) as MatchMeta;
    expect(stored.endedAt).not.toBeNull();
    expect(await a.host.open(ID)).toBeNull(); // over: no rejoin
  });

  it('runs matches in worker threads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fp-worker-'));
    try {
      const { build } = await import('esbuild');
      const workerPath = join(dir, 'match-worker.mjs');
      await build({
        entryPoints: [fileURLToPath(new URL('../worker.ts', import.meta.url))],
        outfile: workerPath,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        logLevel: 'silent',
        banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
      });
      const store = new MemoryStore();
      const frames = new Map<number, number[]>();
      const host = new MatchHost({
        store,
        instanceId: 'T',
        mode: 'thread',
        workerPath,
        maxMatches: 2,
        runner: { snapshotIntervalMs: 60_000, logFlushMs: 250, statsIntervalMs: 500, persist: true },
        sendFrame: (conn, bytes) => {
          const list = frames.get(conn) ?? [];
          list.push(bytes[0]);
          frames.set(conn, list);
        },
        dropConn: () => {},
        log: () => {},
      });
      await host.create(meta(), { matchId: ID, init: humanMatchInit(77), humans: HUMANS });
      host.attach(ID, 1, 0);
      host.attach(ID, 2, 1);
      await waitFor('worker frames', () => (frames.get(1)?.length ?? 0) >= 10 && (frames.get(2)?.length ?? 0) >= 10);
      for (const conn of [1, 2]) {
        const kinds = frames.get(conn)!;
        expect(kinds[0]).toBe(MSG.MATCH_INIT);
        expect(kinds[1]).toBe(MSG.FULL_SYNC);
        expect(kinds.slice(2).every((k) => k === MSG.SNAPSHOT)).toBe(true);
      }
      await waitFor('worker stats', () => (host.status()[0]?.stats?.humansConnected ?? 0) === 2);
      expect(host.status()[0].tick).toBeGreaterThan(0);
      await host.drain();
      expect(host.count).toBe(0);
      expect(await store.get(keys.matchSnap(ID))).not.toBeNull();
      expect(await store.getString(keys.matchLease(ID))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Restore the stored match on a fresh instance (no clients) and return its checksum at once. */
async function restoredChecksum(w: World2, name: string): Promise<number> {
  const c = w.instance(name, { persist: false });
  expect(await c.host.open(ID)).not.toBeNull();
  const sum = checksumOf(c);
  await c.host.close(ID);
  return sum;
}
