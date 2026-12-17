// Match transport contract (§22.2). The GameClient only talks to a MatchTransport, so the offline
// skirmish (LocalTransport: sim in a Web Worker, M1) and the WebSocket client (M2) are interchangeable.
import type { Command } from '@fallpoint/shared';
import type { MatchInfo, ViewSnapshot } from '@fallpoint/shared/net/index';

/** Transport-level status (local clock controls; M2: connection state, RTT). */
export interface TransportStatus {
  paused: boolean;
  /** Sim speed multiplier (sandbox 1×/2×/4×). */
  speed: number;
  /** Wall ms per sim tick (50 / speed). */
  tickMs: number;
  /** Last simulated tick. */
  tick: number;
  /** Fatal error text, if the match runner crashed. */
  error?: string;
}

export interface MatchTransport {
  readonly kind: 'local' | 'remote';
  /** Queue a command for the next sim tick (CMD / CMDR_INPUT / PLAN_* ... in §22.2). */
  send(cmd: Command): void;
  /** MATCH_INIT. Late subscribers are called immediately with the last info. Returns an unsubscribe. */
  onInit(cb: (info: MatchInfo) => void): () => void;
  /** SNAPSHOT (fog-filtered view for this client). Returns an unsubscribe. */
  onView(cb: (view: ViewSnapshot) => void): () => void;
  /** Status changes (pause/speed/errors). Late subscribers get the last status. */
  onStatus(cb: (s: TransportStatus) => void): () => void;
  /** Local matches only (no-ops remotely). */
  setPaused(paused: boolean): void;
  setSpeed(speed: 1 | 2 | 4): void;
  close(): void;
}

/** Small typed listener list used by transports. */
export class Listeners<T> {
  private fns: ((v: T) => void)[] = [];
  last: T | undefined;
  constructor(private readonly sticky: boolean) {}
  add(fn: (v: T) => void): () => void {
    this.fns.push(fn);
    if (this.sticky && this.last !== undefined) fn(this.last);
    return () => {
      const i = this.fns.indexOf(fn);
      if (i >= 0) this.fns.splice(i, 1);
    };
  }
  emit(v: T): void {
    if (this.sticky) this.last = v;
    for (const fn of this.fns.slice()) fn(v);
  }
  clear(): void {
    this.fns.length = 0;
  }
}
