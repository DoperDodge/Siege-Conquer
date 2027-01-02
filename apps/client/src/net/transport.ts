// Match transport contract (§22.2). The GameClient only talks to a MatchTransport, so the offline
// skirmish (LocalTransport: sim in a Web Worker, M1) and the WebSocket client (M2) are interchangeable.
import type { Command } from '@fallpoint/shared';
import type { MatchInfo, ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';

/** Connection state of a remote match (the OnlineService's link plus match-stream health). */
export interface NetStatus {
  link: 'idle' | 'connecting' | 'online' | 'reconnecting' | 'outdated' | 'replaced' | 'kicked' | 'closed';
  /** Round trip measured by the server (ms). */
  rtt: number;
  /** Download rate over the last second (KB/s, §22.6). */
  kBps: number;
  /** Online, but no match frame for a while (the link may be dying). */
  stalled: boolean;
  /** A REJOIN is in flight (after a reconnect), or the match stream isn't in sync yet. */
  syncing: boolean;
  /** The server announced a restart (SERVER_MOVING). */
  moving: boolean;
  /** Reconnect attempts so far and when the next one is due (wall ms). */
  attempts: number;
  retryAt: number | null;
  /** The match is over or no longer ours (MATCH_GONE, seat taken over on another device). */
  gone: 'over' | 'replaced' | null;
}

/** Transport-level status (local clock controls; remote: connection state, RTT, bandwidth). */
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
  /** Remote matches only. */
  net?: NetStatus;
}

/** What a remote MATCH_INIT carries besides MatchInfo (§22.4: camera, recent chat and alerts). */
export interface InitExtras {
  /** Camera centre in sub-units the server stored for this player. */
  camera: { x: number; y: number };
  chat: ViewEvent[];
  alerts: ViewEvent[];
  /** True when this init re-synchronizes a match the transport was already showing (a reconnect). */
  resync: boolean;
}

export type StickCommand = Extract<Command, { t: 'cmdr' }>;

export interface MatchTransport {
  readonly kind: 'local' | 'remote';
  /** Queue a command for the next sim tick (CMD / CMDR_INPUT / PLAN_* ... in §22.2). */
  send(cmd: Command): void;
  /**
   * MATCH_INIT. Late subscribers are called immediately with the last info. Remote transports pass the init extras
   * (and call again after a reconnect, with `extras.resync`). Returns an unsubscribe.
   */
  onInit(cb: (info: MatchInfo, extras?: InitExtras) => void): () => void;
  /** SNAPSHOT (fog-filtered view for this client) and, remotely, the highest command seq the server applied. */
  onView(cb: (view: ViewSnapshot, ack?: number) => void): () => void;
  /** Remote only: each commander stick input as it leaves, with its seq and the wall time (prediction). */
  onStick?(cb: (seq: number, cmd: StickCommand, at: number) => void): () => void;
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
