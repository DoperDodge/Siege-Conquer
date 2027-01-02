// MatchRunner: runs one MatchCore in real time (20 ticks/s), once its players have loaded (LOADING, §3), and handles its
// persistence cadence (§22.4):
// the command log is flushed every 250 ms and a snapshot is written at boot, then every 15 s. Both also feed the copy of
// the match that delayed spectators watch (past.ts). It speaks a small message protocol (ToMatch / FromMatch) so the same
// code runs inside a worker thread (worker.ts, production) or inline on the main thread (tests, tsx dev), see host.ts.
import { TICK_MS, type Command } from '@fallpoint/shared';
import { NET } from '@fallpoint/shared/data/net';
import { MatchCore, type CoreState, type MatchSetup } from './core';
import { compressMatch, decodeLogBatch, encodeLogBatch, restoreMatch } from './persistence';

/** How a runner starts: a new match, or a saved one (snapshot blob + log batches in order). */
export type MatchBoot =
  | { kind: 'new'; setup: MatchSetup }
  | { kind: 'restore'; snap: Uint8Array; log: Uint8Array[] };

/** Main thread → match. */
export type ToMatch =
  | { t: 'boot'; boot: MatchBoot; opts: RunnerConfig }
  | { t: 'attach'; conn: number; pid: number }
  | { t: 'detach'; conn: number }
  | { t: 'cmds'; conn: number; seq: number; cmds: Command[]; count: number }
  | { t: 'weak'; conn: number; weak: boolean }
  /** The connection's client has built its view of the match (LOADING). */
  | { t: 'loaded'; conn: number }
  /** Pause, optionally write a final snapshot, then report 'stopped' (SIGTERM drain, shutdown). */
  | { t: 'stop'; save: boolean };

export interface MatchStats {
  tick: number;
  /** Tick durations over the last window (ms). */
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** Bytes of frames sent since the previous stats. */
  bytesOut: number;
  conns: number;
  /** Human seats connected / humans still in the game (alive and not abandoned). */
  humansConnected: number;
  humansInGame: number;
}

/** Match → main thread. */
export type FromMatch =
  | { t: 'ready'; tick: number; restored: boolean; humans: number[] }
  | { t: 'frame'; conn: number; bytes: Uint8Array }
  /** LOADING: the players whose clients aren't ready yet. None: the clock starts. */
  | { t: 'loading'; waiting: number[] }
  /** The seat can't be taken (its player abandoned the match). */
  | { t: 'refused'; conn: number; pid: number }
  /** A command log batch (v8-serialized LogBatch). */
  | { t: 'log'; batch: Uint8Array; to: number }
  /** A compressed snapshot at `tick`; `logBatches` = log batches posted before it (all older than `tick`). */
  | { t: 'snap'; tick: number; blob: Uint8Array; logBatches: number }
  | { t: 'stats'; stats: MatchStats }
  | { t: 'ended'; tick: number; winnerTeam: number }
  | { t: 'stopped'; tick: number }
  | { t: 'error'; message: string };

export interface RunnerConfig {
  snapshotIntervalMs: number;
  logFlushMs: number;
  statsIntervalMs: number;
  /** A new match waits this long for its players' clients to load. */
  loadingMaxMs: number;
  /** Skip persistence entirely (no store, e.g. a dev server without Redis still keeps it in memory). */
  persist: boolean;
}

export const DEFAULT_RUNNER_CONFIG: RunnerConfig = {
  snapshotIntervalMs: NET.matchSnapshotIntervalSec * 1000,
  logFlushMs: NET.commandLogFlushMs,
  statsIntervalMs: 10_000,
  loadingMaxMs: NET.loadingMaxMs,
  persist: true,
};

export interface RunnerClock {
  now(): number;
  schedule(fn: () => void, ms: number): () => void;
}

export const realClock: RunnerClock = {
  now: () => performance.now(),
  schedule: (fn, ms) => {
    const h = setTimeout(fn, ms);
    return () => clearTimeout(h);
  },
};

/** At most this many ticks per wake; a longer stall drops the backlog (game time slows instead of jumping). */
export const MAX_CATCHUP = 5;

export type RunnerOut = (msg: FromMatch, transfer?: ArrayBuffer[]) => void;

/**
 * The transfer list for posting `bytes` to another thread: its buffer, but only when the view owns all of it.
 * Small Node Buffers live in a shared pool that can't be transferred (postMessage throws), so those are copied.
 */
export function transferOf(bytes: Uint8Array): ArrayBuffer[] {
  const buf = bytes.buffer;
  return buf instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === buf.byteLength ? [buf] : [];
}

export class MatchRunner {
  private core: MatchCore | null = null;
  private cfg: RunnerConfig = DEFAULT_RUNNER_CONFIG;
  private anchor = 0;
  private ticks = 0;
  /** LOADING: who hasn't built their view yet, and how long the clock waits for them. Null once it runs. */
  private loading: { missing: Set<number>; until: number } | null = null;
  private cancelWake: (() => void) | null = null;
  private stopped = false;
  private lastFlush = 0;
  private lastSnap = 0;
  private lastStats = 0;
  private snapping = false;
  private logBatches = 0;
  private endedPosted = false;
  private readonly tickMs: number[] = [];
  private bytesAtStats = 0;

  constructor(
    private readonly out: RunnerOut,
    private readonly clock: RunnerClock = realClock,
  ) {}

  get match(): MatchCore | null {
    return this.core;
  }

  /** Is there a use for snapshots and the log: a store, or spectators who may look back? */
  private get saves(): boolean {
    return this.cfg.persist || !!(this.core?.past && !this.core.ended);
  }

  handle(msg: ToMatch): void {
    try {
      switch (msg.t) {
        case 'boot':
          return this.boot(msg.boot, msg.opts);
        case 'attach':
          if (!this.core) return;
          if (!this.core.attach(msg.conn, msg.pid)) this.out({ t: 'refused', conn: msg.conn, pid: msg.pid });
          else if (this.loading) this.out({ t: 'loading', waiting: [...this.loading.missing] });
          return;
        case 'detach':
          this.core?.detach(msg.conn);
          return;
        case 'cmds':
          this.core?.commands(msg.conn, msg.seq, msg.cmds, msg.count);
          return;
        case 'weak':
          this.core?.setWeak(msg.conn, msg.weak);
          return;
        case 'loaded':
          return this.loaded(msg.conn);
        case 'stop':
          void this.stop(msg.save);
          return;
      }
    } catch (e) {
      this.fail(e);
    }
  }

  private boot(boot: MatchBoot, cfg: RunnerConfig): void {
    if (this.core) return;
    this.cfg = cfg;
    const sink = {
      frame: (conn: number, bytes: Uint8Array) => this.out({ t: 'frame', conn, bytes }, transferOf(bytes)),
    };
    if (boot.kind === 'new') this.core = MatchCore.create(boot.setup, sink);
    else {
      const snap = restoreMatch<CoreState>(boot.snap);
      this.core = MatchCore.restore(snap, boot.log.map(decodeLogBatch), sink);
    }
    const now = this.clock.now();
    this.lastFlush = this.lastSnap = this.lastStats = now;
    this.out({ t: 'ready', tick: this.core.tick, restored: boot.kind === 'restore', humans: [...this.core.humans] });
    // Saved at once: a new match can then be restored from its first tick if this instance dies, and a
    // restored match never has to replay its log again.
    if (this.saves) void this.snapshot();
    if (boot.kind === 'new') this.loading = { missing: new Set(this.core.humans), until: now + cfg.loadingMaxMs };
    this.anchor = now;
    this.ticks = 0;
    this.wake();
  }

  private loaded(conn: number): void {
    const pid = this.core?.pidOf(conn) ?? null;
    if (pid === null || !this.loading?.missing.delete(pid)) return;
    // With the last one in, the clock says so itself at its next wake.
    if (this.loading.missing.size) this.out({ t: 'loading', waiting: [...this.loading.missing] });
  }

  /** Is the clock still waiting for somebody? Starts it when it isn't. */
  private waits(now: number): boolean {
    if (!this.loading) return false;
    if (this.loading.missing.size && now < this.loading.until) return true;
    this.loading = null;
    this.anchor = now;
    this.out({ t: 'loading', waiting: [] });
    return false;
  }

  /** Run `n` ticks now (tests); the real-time loop does the same per wake. */
  runTicks(n: number): void {
    const core = this.core;
    if (!core || this.stopped) return;
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      core.step();
      this.tickMs.push(performance.now() - t0);
      if (this.tickMs.length > 1200) this.tickMs.splice(0, this.tickMs.length - 1200);
      if (core.ended && !this.endedPosted) {
        this.endedPosted = true;
        this.out({ t: 'ended', tick: core.endedTick, winnerTeam: core.world.winnerTeam });
      }
    }
    this.housekeeping();
  }

  private housekeeping(): void {
    const core = this.core!;
    const now = this.clock.now();
    if (this.saves && now - this.lastFlush >= this.cfg.logFlushMs) this.flushLog();
    if (this.saves && !this.snapping && now - this.lastSnap >= this.cfg.snapshotIntervalMs) void this.snapshot();
    if (now - this.lastStats >= this.cfg.statsIntervalMs) {
      this.lastStats = now;
      const sorted = this.tickMs.slice().sort((a, b) => a - b);
      const q = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
      const w = core.world;
      const inGame = core.humans.filter((pid) => w.players[pid].alive && !w.players[pid].abandoned).length;
      this.out({
        t: 'stats',
        stats: {
          tick: core.tick,
          p50: q(0.5),
          p95: q(0.95),
          p99: q(0.99),
          max: sorted.length ? sorted[sorted.length - 1] : 0,
          bytesOut: core.bytesOut - this.bytesAtStats,
          conns: core.connectedPids.length,
          humansConnected: core.connectedPids.length,
          humansInGame: inGame,
        },
      });
      this.bytesAtStats = core.bytesOut;
    }
  }

  private flushLog(): void {
    const core = this.core!;
    this.lastFlush = this.clock.now();
    const batch = core.takeLog();
    const bytes = encodeLogBatch(batch);
    core.past?.add(bytes, batch.to);
    if (!this.cfg.persist) return;
    this.logBatches++;
    this.out({ t: 'log', batch: bytes, to: batch.to }, transferOf(bytes));
  }

  /** Flush the log, serialize now (between ticks), compress off-thread, then post. */
  private async snapshot(): Promise<void> {
    const core = this.core!;
    this.snapping = true;
    this.lastSnap = this.clock.now();
    try {
      this.flushLog();
      const tick = core.tick;
      const logBatches = this.logBatches;
      const raw = core.save(Date.now());
      const blob = await compressMatch(raw);
      if (!core.ended) core.past?.keep(tick, blob);
      if (this.cfg.persist) this.out({ t: 'snap', tick, blob, logBatches }, transferOf(blob));
    } catch (e) {
      // A failed snapshot is logged; the match goes on and the next interval tries again.
      this.out({ t: 'error', message: `snapshot failed: ${(e as Error).message}` });
    } finally {
      this.snapping = false;
    }
  }

  private async stop(save: boolean): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelWake?.();
    this.cancelWake = null;
    const core = this.core;
    // Wait out a snapshot in flight: nothing is posted after 'stopped', and 'snap' messages stay in tick order.
    while (this.snapping) await new Promise((r) => setTimeout(r, 5));
    if (core && save && this.cfg.persist) await this.snapshot();
    this.out({ t: 'stopped', tick: core?.tick ?? 0 });
  }

  private fail(e: unknown): void {
    const message = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    this.out({ t: 'error', message });
    this.stopped = true;
    this.cancelWake?.();
    this.cancelWake = null;
    this.out({ t: 'stopped', tick: this.core?.tick ?? 0 });
  }

  private wake = (): void => {
    this.cancelWake = null;
    if (this.stopped || !this.core) return;
    const now = this.clock.now();
    if (this.waits(now)) {
      this.housekeeping();
      this.cancelWake = this.clock.schedule(this.wake, TICK_MS);
      return;
    }
    let due = Math.floor((now - this.anchor) / TICK_MS) - this.ticks;
    if (due > MAX_CATCHUP) {
      this.anchor = now - (this.ticks + MAX_CATCHUP) * TICK_MS;
      due = MAX_CATCHUP;
    }
    if (due > 0) {
      this.ticks += due;
      try {
        this.runTicks(due);
      } catch (e) {
        this.fail(e);
        return;
      }
    } else this.housekeeping();
    if (this.stopped) return;
    const next = Math.max(1, this.anchor + (this.ticks + 1) * TICK_MS - this.clock.now());
    this.cancelWake = this.clock.schedule(this.wake, next);
  };
}

