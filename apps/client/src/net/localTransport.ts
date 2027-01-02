// Offline skirmish transports (M1). LocalTransport runs the sim in a module Web Worker; the
// MainThreadTransport runs the same LocalMatchRunner on the main thread (fallback when workers are
// unavailable, and the test harness: `manual: true` + step(n) runs ticks synchronously).
import type { Command } from '@fallpoint/shared';
import type { MatchInfo, ViewSnapshot } from '@fallpoint/shared/net/index';
import type { FromWorker, LocalMatchConfig, ToWorker } from './protocol';
import { LocalMatchRunner } from './runner';
import { Listeners, type MatchTransport, type TransportStatus } from './transport';

abstract class BaseLocalTransport implements MatchTransport {
  readonly kind = 'local' as const;
  protected readonly inits = new Listeners<MatchInfo>(true);
  protected readonly views = new Listeners<ViewSnapshot>(false);
  protected readonly statuses = new Listeners<TransportStatus>(true);
  protected closed = false;

  abstract send(cmd: Command): void;
  abstract setPaused(paused: boolean): void;
  abstract setSpeed(speed: 1 | 2 | 4): void;
  abstract close(): void;

  onInit(cb: (info: MatchInfo) => void): () => void {
    return this.inits.add(cb);
  }
  onView(cb: (view: ViewSnapshot) => void): () => void {
    return this.views.add(cb);
  }
  onStatus(cb: (s: TransportStatus) => void): () => void {
    return this.statuses.add(cb);
  }

  protected deliver(msg: FromWorker): void {
    if (this.closed) return;
    switch (msg.t) {
      case 'MATCH_INIT':
        this.inits.emit(msg.info);
        break;
      case 'SNAPSHOT':
        this.views.emit(msg.view);
        break;
      case 'STATUS':
        this.statuses.emit(msg.status);
        break;
    }
  }

  protected shutdown(): void {
    this.closed = true;
    this.inits.clear();
    this.views.clear();
    this.statuses.clear();
  }
}

/** Sim in a module Web Worker (default for offline skirmish). */
export class LocalTransport extends BaseLocalTransport {
  private worker: Worker;

  constructor(config: LocalMatchConfig) {
    super();
    this.worker = new Worker(new URL('./localWorker.ts', import.meta.url), { type: 'module', name: 'fallpoint-local-match' });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.deliver(e.data);
    this.worker.onerror = (e) => {
      this.statuses.emit({ paused: true, speed: 1, tickMs: 50, tick: this.statuses.last?.tick ?? 0, error: e.message || 'Worker error' });
    };
    this.post({ t: 'START', config });
  }

  private post(msg: ToWorker): void {
    if (!this.closed) this.worker.postMessage(msg);
  }

  send(cmd: Command): void {
    this.post({ t: 'CMD', cmd });
  }
  setPaused(paused: boolean): void {
    this.post({ t: 'PAUSE', paused });
  }
  setSpeed(speed: 1 | 2 | 4): void {
    this.post({ t: 'SPEED', speed });
  }
  close(): void {
    if (this.closed) return;
    this.post({ t: 'STOP' });
    this.shutdown();
    // Give the worker a moment to stop its loop cleanly, then make sure it's gone.
    const w = this.worker;
    setTimeout(() => w.terminate(), 100);
  }
}

export interface MainThreadOptions {
  /** Don't start the real-time loop; drive it with step(n) (tests, deterministic harnesses). */
  manual?: boolean;
}

/** Same runner on the main thread: worker-free fallback and test harness. */
export class MainThreadTransport extends BaseLocalTransport {
  readonly runner: LocalMatchRunner;

  constructor(config: LocalMatchConfig, opts: MainThreadOptions = {}) {
    super();
    this.runner = new LocalMatchRunner(config, (msg) => this.deliver(msg));
    // Defer so callers can subscribe first (sticky listeners would replay init anyway).
    if (opts.manual) this.runner.start(false);
    else queueMicrotask(() => !this.closed && this.runner.start(true));
  }

  /** Run n ticks synchronously (manual mode). */
  step(n: number): void {
    this.runner.stepTicks(n);
  }
  send(cmd: Command): void {
    if (!this.closed) this.runner.handle({ t: 'CMD', cmd });
  }
  setPaused(paused: boolean): void {
    if (!this.closed) this.runner.handle({ t: 'PAUSE', paused });
  }
  setSpeed(speed: 1 | 2 | 4): void {
    if (!this.closed) this.runner.handle({ t: 'SPEED', speed });
  }
  close(): void {
    if (this.closed) return;
    this.runner.stop();
    this.shutdown();
  }
}

/** Worker if available, otherwise the main-thread fallback. */
export function createLocalTransport(config: LocalMatchConfig, opts: { forceMainThread?: boolean } = {}): MatchTransport {
  if (!opts.forceMainThread && typeof Worker !== 'undefined') {
    try {
      return new LocalTransport(config);
    } catch (e) {
      console.warn('[local match] Worker unavailable, running on the main thread', e);
    }
  }
  return new MainThreadTransport(config);
}
