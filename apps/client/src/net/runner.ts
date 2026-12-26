// LocalMatchRunner: runs the deterministic Sim for an offline skirmish and streams fog-filtered views
// for one player, exactly like the M2 server's match worker will (§21.5, §22.2). DOM-free: it runs
// inside the module Web Worker (localWorker.ts) or, as a fallback/test harness, on the main thread.
//
// Once the player is out, the views are those of whoever they watch (net/spectate.ts, §13.10).
//
// Clock: fixed 20 Hz × speed with catch-up (at most MAX_CATCHUP ticks per wake; a longer stall drops
// the backlog instead of fast-forwarding). One SNAPSHOT per wake: normally one tick; when several
// ticks run in one wake, only the last builds a view and the earlier ticks' (filtered) events are
// prepended to it (D-CLIENT-5).
import { Sim, TICK_MS } from '@fallpoint/shared';
import { buildMatchInfo, createViewerState, seatEvents, seatOf, seatView, type ViewEvent, type ViewerState } from '@fallpoint/shared/net/index';
import { attachLocalBots } from './bots';
import type { FromWorker, LocalMatchConfig, ToWorker } from './protocol';
import { infoTransferables, viewTransferables } from './protocol';
import type { TransportStatus } from './transport';

export const MAX_CATCHUP = 5;

export type RunnerSink = (msg: FromWorker, transfer: Transferable[]) => void;

export interface RunnerClock {
  now(): number;
  /** Schedule a wake-up; returns a cancel function. */
  schedule(fn: () => void, ms: number): () => void;
}

export const realClock: RunnerClock = {
  now: () => performance.now(),
  schedule: (fn, ms) => {
    const h = setTimeout(fn, ms);
    return () => clearTimeout(h);
  },
};

export class LocalMatchRunner {
  readonly sim: Sim;
  private viewer: ViewerState;
  private detachBots: () => void = () => {};
  private paused: boolean;
  private speed: 1 | 2 | 4;
  /** Wall-clock anchor and ticks simulated since it (rebased on pause/speed/stall). */
  private anchor = 0;
  private ticksSinceAnchor = 0;
  private cancelWake: (() => void) | null = null;
  private stopped = false;
  private started = false;
  private error: string | undefined;
  private summarySent = false;

  constructor(
    readonly config: LocalMatchConfig,
    private readonly sink: RunnerSink,
    private readonly clock: RunnerClock = realClock,
  ) {
    this.sim = new Sim(config.init);
    this.viewer = createViewerState(this.sim.world, config.you);
    this.paused = !!config.startPaused;
    this.speed = config.speed ?? 1;
  }

  get tickMs(): number {
    return TICK_MS / this.speed;
  }

  /** Send MATCH_INIT + the first snapshot; with `autoRun` (default) start the real-time loop. */
  start(autoRun = true): void {
    if (this.started) return;
    this.started = true;
    if (this.config.bots) this.detachBots = attachLocalBots(this.sim);
    const info = buildMatchInfo(this.sim.world, this.config.you);
    this.sink({ t: 'MATCH_INIT', info }, infoTransferables(info));
    this.emitView([]);
    this.emitStatus();
    if (autoRun) {
      this.rebase();
      this.wake();
    }
  }

  handle(msg: ToWorker): void {
    switch (msg.t) {
      case 'CMD':
        this.sim.command(this.config.you, msg.cmd);
        break;
      case 'PAUSE':
        if (this.paused !== msg.paused) {
          this.paused = msg.paused;
          this.rebase();
          this.emitStatus();
        }
        break;
      case 'SPEED':
        if (this.speed !== msg.speed) {
          this.speed = msg.speed;
          this.rebase();
          this.emitStatus();
        }
        break;
      case 'STOP':
        this.stop();
        break;
      case 'START':
        break; // handled by the worker entry
    }
  }

  /** Run `n` ticks immediately (tests, catch-up). Emits one snapshot at the end. */
  stepTicks(n: number): void {
    if (this.stopped || n <= 0) return;
    const carried: ViewEvent[] = [];
    const w = this.sim.world;
    const { you } = this.config;
    try {
      for (let i = 0; i < n; i++) {
        this.sim.step();
        if (i < n - 1) for (const e of seatEvents(w, you, seatOf(w, you))) carried.push(e);
      }
    } catch (e) {
      this.fail(e);
      return;
    }
    this.emitView(carried);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelWake?.();
    this.cancelWake = null;
    this.detachBots();
  }

  private emitView(carried: ViewEvent[]): void {
    const w = this.sim.world;
    const { you } = this.config;
    const view = seatView(w, you, seatOf(w, you), this.viewer);
    if (carried.length) view.events = carried.concat(view.events);
    // The post-match summary is big and never changes: post it once (the client keeps it).
    if (view.you.summary) {
      if (this.summarySent) view.you.summary = null;
      this.summarySent = true;
    }
    this.sink({ t: 'SNAPSHOT', view }, viewTransferables(view));
  }

  private emitStatus(): void {
    const status: TransportStatus = { paused: this.paused, speed: this.speed, tickMs: this.tickMs, tick: this.sim.world.tick, error: this.error };
    this.sink({ t: 'STATUS', status }, []);
  }

  private fail(e: unknown): void {
    this.error = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    console.error('[local match]', e);
    this.emitStatus();
    this.stop();
  }

  private rebase(): void {
    this.anchor = this.clock.now();
    this.ticksSinceAnchor = 0;
  }

  private wake = (): void => {
    this.cancelWake = null;
    if (this.stopped) return;
    const tickMs = this.tickMs;
    if (!this.paused) {
      const now = this.clock.now();
      let due = Math.floor((now - this.anchor) / tickMs) - this.ticksSinceAnchor;
      if (due > MAX_CATCHUP) {
        // Stalled (tab hidden, GC, slow device): run MAX_CATCHUP and drop the rest of the backlog.
        this.anchor = now - (this.ticksSinceAnchor + MAX_CATCHUP) * tickMs;
        due = MAX_CATCHUP;
      }
      if (due > 0) {
        this.ticksSinceAnchor += due;
        this.stepTicks(due);
        if (this.stopped) return;
      }
    }
    const next = this.paused ? 50 : Math.max(1, this.anchor + (this.ticksSinceAnchor + 1) * tickMs - this.clock.now());
    this.cancelWake = this.clock.schedule(this.wake, next);
  };
}
