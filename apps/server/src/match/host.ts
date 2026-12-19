// MatchHost: the matches this instance runs (§22.1, §22.4, §22.5). Each match runs in a MatchRunner, in its own
// worker thread in production or inline on the main thread (tests, tsx dev). The host owns everything around
// the runners: match metadata and seats in the store, the lease that makes one instance the owner of a match,
// the command log and snapshots the runners produce, restoring matches whose owner went away, and draining
// on SIGTERM. The gateway talks to it with connection ids; it never sees sockets.
import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import type { Command, MatchInit } from '@fallpoint/shared';
import { NET } from '@fallpoint/shared/data/net';
import { CLOSE } from '@fallpoint/shared/net/protocol';
import { keys, type Store } from '../persist/store';
import { hashToken, newToken } from '../tokens';
import type { MatchSetup } from './core';
import { MatchRunner, realClock, type FromMatch, type MatchBoot, type MatchStats, type RunnerClock, type RunnerConfig, type ToMatch } from './runner';

export interface SeatMeta {
  pid: number;
  name: string;
  /** Session that owns the seat (a handoff moves it). */
  sessionKey: string;
  /** SHA-256 of the seat's current reconnect token (§22.4: tokens are stored hashed and rotate on every join). */
  tokenHash: string;
}

/** What the store keeps about a match besides its snapshot and log (JSON). */
export interface MatchMeta {
  matchId: string;
  createdAt: number;
  init: MatchInit;
  seats: SeatMeta[];
  lobbyId: string | null;
  endedAt: number | null;
}

export class HostError extends Error {
  constructor(
    readonly code: 'unavailable' | 'not_found',
    msg: string,
  ) {
    super(msg);
  }
}

export interface HostDeps {
  store: Store;
  instanceId: string;
  runner: RunnerConfig;
  /** 'thread': one worker thread per match, from the bundle at `workerPath'; 'inline': runners on this thread. */
  mode: 'inline' | 'thread';
  workerPath?: string;
  maxMatches: number;
  sendFrame(conn: number, bytes: Uint8Array): void;
  /** A connection must leave its match: its seat moved, the match is over or moved to another instance. */
  dropConn(conn: number, code: number, reason: string, matchId: string): void;
  log(event: string, data?: Record<string, unknown>): void;
  /** Inline runners' clock (tests). */
  clock?: RunnerClock;
  /** Wall clock for leases, linger and idle timers (tests). */
  now?: () => number;
}

export interface MatchStatus {
  matchId: string;
  tick: number;
  humans: number;
  connected: number;
  ended: boolean;
  stats: MatchStats | null;
}

interface Handle {
  post(msg: ToMatch): void;
  terminate(): void;
}

interface Running {
  meta: MatchMeta;
  handle: Handle;
  runner: MatchRunner | null;
  ready: Promise<void>;
  resolveReady(): void;
  rejectReady(e: Error): void;
  stopped: Promise<void>;
  resolveStopped(): void;
  isStopped: boolean;
  stopRequested: boolean;
  tick: number;
  stats: MatchStats | null;
  /** pid → connection id */
  seatConn: Map<number, number>;
  /** Log batches already in the store list before this runner's own (a restore leaves them there). */
  logBase: number;
  /** Log batches trimmed from the head of the store list by this host. */
  logTrimmed: number;
  lastHumanAt: number;
  lingerUntil: number;
  /** Store writes in flight (drain waits for them). */
  writes: Set<Promise<unknown>>;
}

export { hashToken, newToken };

/** A match with no human connected for this long is stopped (nobody is coming back to it). */
export const IDLE_MS = 30 * 60_000;
const ORPHAN_SCAN_MS = 5_000;
const REAP_MS = 5_000;

const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

export class MatchHost {
  private readonly running = new Map<string, Running>();
  private readonly opening = new Map<string, Promise<MatchMeta | null>>();
  private readonly conns = new Map<number, { matchId: string; pid: number }>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private draining = false;
  private readonly now: () => number;

  constructor(private readonly d: HostDeps) {
    this.now = d.now ?? Date.now;
  }

  get count(): number {
    return this.running.size;
  }

  get isDraining(): boolean {
    return this.draining;
  }

  get hasRoom(): boolean {
    return !this.draining && this.running.size < this.d.maxMatches;
  }

  /** Renew leases, adopt orphaned matches and stop finished or idle ones, on timers. */
  startBackground(): void {
    this.timers.push(setInterval(() => void this.renewLeases(), NET.leaseRenewMs));
    this.timers.push(setInterval(() => void this.adoptOrphans(), ORPHAN_SCAN_MS));
    this.timers.push(setInterval(() => this.reap(), REAP_MS));
    for (const t of this.timers) t.unref?.();
  }

  stopBackground(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  // ------------------------------------------------------------------------------------------ lifecycle
  /** Start a new match (from a lobby). Throws HostError('unavailable') when draining or full. */
  async create(meta: MatchMeta, setup: MatchSetup): Promise<void> {
    if (!this.hasRoom) throw new HostError('unavailable', 'This server is full or restarting');
    const { store, instanceId } = this.d;
    const id = meta.matchId;
    if (!(await store.acquire(keys.matchLease(id), instanceId, NET.leaseTtlMs))) throw new HostError('unavailable', 'Match id taken');
    try {
      await store.set(keys.matchMeta(id), JSON.stringify(meta));
      await store.sadd(keys.matches, id);
      const r = this.spawn(meta, { kind: 'new', setup }, 0);
      await r.ready;
    } catch (e) {
      this.running.delete(id);
      await store.del(keys.matchMeta(id), keys.matchSnap(id), keys.matchLog(id)).catch(() => 0);
      await store.srem(keys.matches, id).catch(() => 0);
      await store.release(keys.matchLease(id), instanceId).catch(() => false);
      throw e;
    }
    this.d.log('match_start', { matchId: id, humans: meta.seats.length, players: meta.init.players.length, map: meta.init.mapId });
  }

  /**
   * The match's metadata once it runs here, restoring it if it isn't running anywhere (a redeploy, a crash).
   * Waits up to NET.leaseWaitMs for another instance to let go of it. Null if the match is unknown or over.
   */
  async open(matchId: string): Promise<MatchMeta | null> {
    const r = this.running.get(matchId);
    if (r) {
      await r.ready;
      return r.stopRequested ? null : r.meta;
    }
    if (this.draining) throw new HostError('unavailable', 'This server is restarting');
    let p = this.opening.get(matchId);
    if (!p) {
      p = this.restore(matchId, NET.leaseWaitMs).finally(() => this.opening.delete(matchId));
      this.opening.set(matchId, p);
    }
    return p;
  }

  private async restore(matchId: string, waitMs: number): Promise<MatchMeta | null> {
    const { store, instanceId } = this.d;
    const meta = await this.readMeta(matchId);
    if (!meta || meta.endedAt !== null) return null;
    if (this.running.size >= this.d.maxMatches) throw new HostError('unavailable', 'This server is full');
    const leaseKey = keys.matchLease(matchId);
    const until = this.now() + waitMs;
    while (!(await store.acquire(leaseKey, instanceId, NET.leaseTtlMs))) {
      if (this.now() >= until) throw new HostError('unavailable', 'The match is still moving between servers');
      await sleep(200);
      if (this.draining) throw new HostError('unavailable', 'This server is restarting');
    }
    // Read the metadata again under the lease: the previous owner may have rotated a token since.
    const fresh = (await this.readMeta(matchId)) ?? meta;
    const snap = await store.get(keys.matchSnap(matchId));
    if (!snap || fresh.endedAt !== null) {
      await store.release(leaseKey, instanceId);
      if (!snap) this.d.log('match_lost', { matchId, reason: 'no snapshot' });
      return null;
    }
    const log = await store.lrange(keys.matchLog(matchId));
    const t0 = this.now();
    const r = this.spawn(fresh, { kind: 'restore', snap, log }, log.length);
    try {
      await r.ready;
    } catch (e) {
      this.d.log('match_restore_failed', { matchId, error: (e as Error).message.split('\n')[0] });
      this.running.delete(matchId);
      await store.release(leaseKey, instanceId);
      return null;
    }
    this.d.log('match_restored', { matchId, tick: r.tick, logBatches: log.length, ms: this.now() - t0 });
    return fresh;
  }

  private spawn(meta: MatchMeta, boot: MatchBoot, logBase: number): Running {
    let resolveReady!: () => void;
    let rejectReady!: (e: Error) => void;
    let resolveStopped!: () => void;
    const ready = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    ready.catch(() => {});
    const stopped = new Promise<void>((res) => (resolveStopped = res));
    const r: Running = {
      meta,
      handle: { post: () => {}, terminate: () => {} },
      runner: null,
      ready,
      resolveReady,
      rejectReady,
      stopped,
      resolveStopped,
      isStopped: false,
      stopRequested: false,
      tick: 0,
      stats: null,
      seatConn: new Map(),
      logBase,
      logTrimmed: 0,
      lastHumanAt: this.now(),
      lingerUntil: 0,
      writes: new Set(),
    };
    const onMessage = (m: FromMatch) => this.onMessage(r, m);
    if (this.d.mode === 'thread') {
      const path = this.d.workerPath;
      if (!path || !existsSync(path)) throw new Error(`Match worker bundle not found: ${path}`);
      const w = new Worker(path);
      w.on('message', onMessage);
      w.on('error', (e: unknown) => onMessage({ t: 'error', message: `worker: ${e instanceof Error ? e.message : String(e)}` }));
      w.on('exit', () => {
        if (!r.isStopped) onMessage({ t: 'stopped', tick: r.tick });
      });
      r.handle = { post: (msg) => w.postMessage(msg), terminate: () => void w.terminate() };
    } else {
      const runner = new MatchRunner(onMessage, this.d.clock ?? realClock);
      r.runner = runner;
      r.handle = { post: (msg) => runner.handle(msg), terminate: () => {} };
    }
    this.running.set(meta.matchId, r);
    r.handle.post({ t: 'boot', boot, opts: this.d.runner });
    return r;
  }

  private onMessage(r: Running, m: FromMatch): void {
    const { store } = this.d;
    const id = r.meta.matchId;
    switch (m.t) {
      case 'ready':
        r.tick = m.tick;
        r.resolveReady();
        return;
      case 'frame': {
        const c = this.conns.get(m.conn);
        if (c && c.matchId === id) this.d.sendFrame(m.conn, m.bytes);
        return;
      }
      case 'refused': {
        const c = this.conns.get(m.conn);
        if (!c || c.matchId !== id) return;
        this.conns.delete(m.conn);
        if (r.seatConn.get(m.pid) === m.conn) r.seatConn.delete(m.pid);
        this.d.dropConn(m.conn, CLOSE.MATCH_GONE, 'You abandoned this match', id);
        return;
      }
      case 'log':
        this.write(r, store.rpush(keys.matchLog(id), m.batch));
        return;
      case 'snap': {
        // Every batch posted before this snapshot is older than it: trim them once the snapshot is stored.
        // Redis runs one connection's commands in order, so the rpush of each of them has landed already.
        const target = r.logBase + m.logBatches;
        const p = store.set(keys.matchSnap(id), m.blob).then(async () => {
          const n = target - r.logTrimmed;
          if (n <= 0) return;
          r.logTrimmed = target;
          await store.ltrimHead(keys.matchLog(id), n);
        });
        this.write(r, p);
        r.tick = Math.max(r.tick, m.tick);
        return;
      }
      case 'stats':
        r.stats = m.stats;
        r.tick = m.stats.tick;
        if (m.stats.humansConnected > 0) r.lastHumanAt = this.now();
        return;
      case 'ended':
        r.meta.endedAt = this.now();
        r.lingerUntil = this.now() + NET.endedLingerMs;
        this.write(r, store.set(keys.matchMeta(id), JSON.stringify(r.meta)));
        this.d.log('match_ended', { matchId: id, tick: m.tick, winnerTeam: m.winnerTeam });
        return;
      case 'error':
        this.d.log('match_error', { matchId: id, error: m.message.split('\n')[0] });
        r.rejectReady(new Error(m.message));
        return;
      case 'stopped':
        if (r.isStopped) return;
        r.isStopped = true;
        r.tick = Math.max(r.tick, m.tick);
        r.handle.terminate();
        if (this.running.get(id) === r) this.running.delete(id);
        r.resolveStopped();
        if (!r.stopRequested) {
          // The runner died on its own (a sim error): this match can't go on, here or anywhere else.
          r.stopRequested = true;
          this.d.log('match_failed', { matchId: id, tick: r.tick });
          void this.retire(r, 'The match stopped because of a server error');
        }
        return;
    }
  }

  private write(r: Running, p: Promise<unknown>): void {
    r.writes.add(p);
    p.catch((e: Error) => this.d.log('store_error', { matchId: r.meta.matchId, error: e.message })).finally(() => r.writes.delete(p));
  }

  // ------------------------------------------------------------------------------------------ seats
  /**
   * Seat a connection (the match must be running here, see open()). A connection already on the seat is
   * dropped with REPLACED; its id is returned.
   */
  attach(matchId: string, conn: number, pid: number): number | null {
    const r = this.running.get(matchId);
    if (!r || r.stopRequested) throw new HostError('not_found', 'The match is not running here');
    if (!r.meta.seats.some((s) => s.pid === pid)) throw new HostError('not_found', 'No such seat');
    this.detach(conn);
    const old = r.seatConn.get(pid) ?? null;
    if (old !== null && old !== conn) {
      this.conns.delete(old);
      this.d.dropConn(old, CLOSE.REPLACED, 'Your seat was taken by another device', matchId);
    }
    r.seatConn.set(pid, conn);
    this.conns.set(conn, { matchId, pid });
    r.lastHumanAt = this.now();
    r.handle.post({ t: 'attach', conn, pid });
    return old;
  }

  /** The connection left its match (closed, LEAVE_MATCH). Its player goes offline (Autopilot, §22.4). */
  detach(conn: number): void {
    const c = this.conns.get(conn);
    if (!c) return;
    this.conns.delete(conn);
    const r = this.running.get(c.matchId);
    if (!r) return;
    if (r.seatConn.get(c.pid) === conn) r.seatConn.delete(c.pid);
    r.handle.post({ t: 'detach', conn });
  }

  seatOf(conn: number): { matchId: string; pid: number } | null {
    return this.conns.get(conn) ?? null;
  }

  /** A client's CMD frame: `seq` numbers its first command, `count` is how many it held (some may be dropped). */
  commands(conn: number, seq: number, cmds: Command[], count: number = cmds.length): void {
    const c = this.conns.get(conn);
    if (!c || count <= 0) return;
    this.running.get(c.matchId)?.handle.post({ t: 'cmds', conn, seq, cmds, count });
  }

  setWeak(conn: number, weak: boolean): void {
    const c = this.conns.get(conn);
    if (c) this.running.get(c.matchId)?.handle.post({ t: 'weak', conn, weak });
  }

  /** Match metadata (running here, or from the store). */
  async readMeta(matchId: string): Promise<MatchMeta | null> {
    const r = this.running.get(matchId);
    if (r) return r.meta;
    const raw = await this.d.store.getString(keys.matchMeta(matchId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as MatchMeta;
    } catch {
      return null;
    }
  }

  /**
   * A fresh reconnect token for a seat of a match running here, saved hashed; `sessionKey` moves the seat to
   * another session (handoff). The old token stops working.
   */
  async rotateToken(matchId: string, pid: number, sessionKey?: string): Promise<string> {
    const r = this.running.get(matchId);
    if (!r) throw new HostError('not_found', 'The match is not running here');
    const seat = r.meta.seats.find((s) => s.pid === pid);
    if (!seat) throw new HostError('not_found', 'No such seat');
    const token = newToken();
    seat.tokenHash = hashToken(token);
    if (sessionKey) seat.sessionKey = sessionKey;
    await this.d.store.set(keys.matchMeta(matchId), JSON.stringify(r.meta));
    return token;
  }

  // ------------------------------------------------------------------------------------------ background
  async renewLeases(): Promise<void> {
    const { store, instanceId } = this.d;
    for (const r of [...this.running.values()]) {
      if (r.stopRequested) continue;
      // A store error keeps the match running: the next renewal tries again.
      const ok = await store.renew(keys.matchLease(r.meta.matchId), instanceId, NET.leaseTtlMs).catch(() => true);
      if (ok || r.stopRequested) continue;
      // Another instance owns it now (this one lost the store for too long): stop without saving and send the
      // players there.
      this.d.log('match_lease_lost', { matchId: r.meta.matchId });
      r.stopRequested = true;
      r.handle.post({ t: 'stop', save: false });
      for (const [pid, conn] of r.seatConn) {
        r.seatConn.delete(pid);
        this.conns.delete(conn);
        this.d.dropConn(conn, CLOSE.RESTART, 'The match moved to another server', r.meta.matchId);
      }
    }
  }

  /** Restore matches whose owner is gone (its lease expired or was released) so they keep running. */
  async adoptOrphans(): Promise<void> {
    const { store } = this.d;
    let ids: string[];
    try {
      ids = await store.smembers(keys.matches);
    } catch {
      return;
    }
    for (const id of ids) {
      if (!this.hasRoom) return;
      if (this.running.has(id) || this.opening.has(id)) continue;
      try {
        if (await store.getString(keys.matchLease(id))) continue; // someone runs it
        const meta = await this.readMeta(id);
        if (!meta || meta.endedAt !== null) {
          // Over, or its metadata expired: an owner died before cleaning up.
          await store.del(keys.matchSnap(id), keys.matchLog(id));
          await store.srem(keys.matches, id);
          continue;
        }
        const p = this.restore(id, 0).finally(() => this.opening.delete(id));
        this.opening.set(id, p);
        await p;
      } catch (e) {
        if (!(e instanceof HostError)) this.d.log('adopt_error', { matchId: id, error: (e as Error).message });
      }
    }
  }

  /** Stop ended matches after their linger and matches nobody can come back to. */
  reap(): void {
    const now = this.now();
    for (const r of [...this.running.values()]) {
      if (r.stopRequested) continue;
      const nobody = r.seatConn.size === 0;
      if (r.meta.endedAt !== null) {
        if (nobody || now >= r.lingerUntil) void this.retire(r, 'The match is over');
      } else if (nobody && r.stats !== null && r.stats.humansInGame === 0) {
        void this.retire(r, 'No players are left in the match');
      } else if (nobody && now - r.lastHumanAt > IDLE_MS) {
        void this.retire(r, 'The match was closed after 30 minutes without players');
      }
    }
  }

  /** Stop a match for good: no snapshot, metadata kept a while (results), seats released. */
  private async retire(r: Running, reason: string): Promise<void> {
    const { store, instanceId } = this.d;
    const id = r.meta.matchId;
    if (!r.isStopped) {
      r.stopRequested = true;
      r.handle.post({ t: 'stop', save: false });
      await r.stopped;
    }
    for (const [pid, conn] of r.seatConn) {
      r.seatConn.delete(pid);
      this.conns.delete(conn);
      this.d.dropConn(conn, CLOSE.MATCH_GONE, reason, id);
    }
    await Promise.allSettled([...r.writes]);
    r.meta.endedAt ??= this.now();
    try {
      await store.set(keys.matchMeta(id), JSON.stringify(r.meta), NET.endedMatchTtlSec * 1000);
      await store.del(keys.matchSnap(id), keys.matchLog(id));
      await store.srem(keys.matches, id);
      await store.release(keys.matchLease(id), instanceId);
    } catch (e) {
      this.d.log('store_error', { matchId: id, error: (e as Error).message });
    }
    this.d.log('match_retired', { matchId: id, tick: r.tick, reason });
  }

  /** Stop a match now (admin, tests). */
  async close(matchId: string, reason = 'The match was closed'): Promise<void> {
    const r = this.running.get(matchId);
    if (r && !r.stopRequested) await this.retire(r, reason);
  }

  // ------------------------------------------------------------------------------------------ drain
  /**
   * SIGTERM (§22.5): pause every match, write its final snapshot, then release its lease so another instance
   * restores it. Sockets are the gateway's (SERVER_MOVING, then close 1012).
   */
  async drain(timeoutMs = 20_000): Promise<void> {
    this.draining = true;
    this.stopBackground();
    const { store, instanceId } = this.d;
    const all = [...this.running.values()].filter((r) => !r.stopRequested);
    for (const r of all) {
      r.stopRequested = true;
      r.handle.post({ t: 'stop', save: true });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((res) => (timer = setTimeout(res, timeoutMs)));
    await Promise.race([Promise.all(all.map((r) => r.stopped)), late]);
    clearTimeout(timer);
    for (const r of all) {
      await Promise.allSettled([...r.writes]);
      if (!r.isStopped) {
        // A runner that didn't stop in time keeps its lease: it expires and another instance adopts the match
        // from its previous snapshot.
        this.d.log('match_drain_timeout', { matchId: r.meta.matchId, tick: r.tick });
        r.handle.terminate();
        continue;
      }
      await store.release(keys.matchLease(r.meta.matchId), instanceId).catch(() => false);
      this.d.log('match_saved', { matchId: r.meta.matchId, tick: r.tick });
    }
    this.conns.clear();
  }

  /** Tests: stop every runner without saving or releasing anything, as if the process died. */
  halt(): void {
    this.draining = true;
    this.stopBackground();
    for (const r of [...this.running.values()]) {
      r.stopRequested = true;
      r.handle.post({ t: 'stop', save: false });
    }
    this.conns.clear();
  }

  status(): MatchStatus[] {
    return [...this.running.values()].map((r) => ({
      matchId: r.meta.matchId,
      tick: r.tick,
      humans: r.meta.seats.length,
      connected: r.seatConn.size,
      ended: r.meta.endedAt !== null,
      stats: r.stats,
    }));
  }

  /** The inline runner of a match (tests drive it tick by tick). */
  runnerOf(matchId: string): MatchRunner | null {
    return this.running.get(matchId)?.runner ?? null;
  }
}
