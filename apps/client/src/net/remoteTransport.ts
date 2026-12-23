// RemoteTransport (§22.2): the match half of the online client. The GameClient talks to it exactly like the offline
// LocalTransport; underneath, it decodes the server's binary frames and sends CMD frames over the page's
// OnlineService connection.
//
// Frames in: MATCH_INIT → map layers regenerated from map id + seed (cached, so a reconnect is cheap) plus the
// viewer's tile patches; FULL_SYNC / SNAPSHOT → SnapshotDecoder against the connection's baseline. A frame that
// fails to decode asks the server for a fresh stream (REJOIN) instead of rendering garbage.
//
// Commands out: one CMD frame per flush with consecutive seqs. Three client-side token buckets sit just under the
// server's (NET.client*): orders and social messages wait for a token instead of being dropped by the server, and
// the commander stick (cmdr + camera, which the server drops *quietly* when over budget) is merged while it
// waits, so the newest stick state always arrives. The listeners of onStick get every stick as it leaves (the
// CommanderPredictor replays the unacknowledged ones).
import type { Command } from '@fallpoint/shared';
import { NET } from '@fallpoint/shared/data/net';
import { decodeMatchInit, expandMatchInfo, initialLayers, type MapLayers } from '@fallpoint/shared/net/matchinit';
import { encodeCommands, MSG } from '@fallpoint/shared/net/protocol';
import { SnapshotDecoder } from '@fallpoint/shared/net/snapshot';
import type { MatchInfo, ViewSnapshot } from '@fallpoint/shared/net/view';
import type { OnlineService, OnlineState } from './online';
import { Listeners, type InitExtras, type MatchTransport, type NetStatus, type StickCommand, type TransportStatus } from './transport';

/** Online but no match frame for this long: the HUD shows the link as unstable (snapshots come at 10 Hz). */
export const STALL_MS = 1500;
/** Frames above this many bytes are split (the server refuses client frames over NET.maxClientFrameBytes). */
const FRAME_SOFT_MAX = 12 * 1024;
const SOCIAL_TYPES = new Set<Command['t']>(['chat', 'ping_mark']);

/** A token bucket on the client's clock. */
export class SendBudget {
  private tokens: number;
  private at: number;
  constructor(
    private readonly rate: number,
    private readonly burst: number,
    now: number,
  ) {
    this.tokens = burst;
    this.at = now;
  }
  private refill(now: number): void {
    if (now > this.at) {
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) * this.rate) / 1000);
      this.at = now;
    }
  }
  /** Whole tokens available now. */
  available(now: number): number {
    this.refill(now);
    return Math.floor(this.tokens);
  }
  take(now: number, n = 1): boolean {
    this.refill(now);
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
  /** Ms until `n` tokens are available. */
  waitMs(now: number, n = 1): number {
    this.refill(now);
    return this.tokens >= n ? 0 : Math.ceil(((n - this.tokens) * 1000) / this.rate);
  }
}

/** Same merge the server applies to two sticks in one tick: fields the newer one leaves out keep the older value. */
export function mergeStick(older: StickCommand, newer: StickCommand): StickCommand {
  const out: StickCommand = { ...older };
  for (const [k, v] of Object.entries(newer)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

export interface RemoteTransportOptions {
  /** The match this transport shows (frames for any other seat are ignored). */
  matchId: string;
  now?: () => number;
}

interface InitMsg {
  info: MatchInfo;
  extras: InitExtras;
}

interface ViewMsg {
  view: ViewSnapshot;
  ack: number;
}

export class RemoteTransport implements MatchTransport {
  readonly kind = 'remote' as const;
  readonly matchId: string;
  private readonly inits = new Listeners<InitMsg>(true);
  private readonly views = new Listeners<ViewMsg>(false);
  private readonly statuses = new Listeners<TransportStatus>(true);
  private readonly sticks = new Set<(seq: number, cmd: StickCommand, at: number) => void>();
  private readonly now: () => number;
  private decoder: SnapshotDecoder | null = null;
  private synced = false;
  private inited = false;
  private pristine: { key: string; layers: MapLayers } | null = null;
  private tick = 0;
  private lastFrameAt = 0;
  private closed = false;
  /** Frames flow from the service only once init and view listeners exist (see attachIfListening). */
  private attached = false;
  private hasInitFn = false;
  private hasViewFn = false;
  private readonly unsubs: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  // ---- sending ----
  private seq = 1;
  private orders: Command[] = [];
  private social: Command[] = [];
  private stick: StickCommand | null = null;
  /** Every stick field we ever sent, merged: re-sent when a new stream is in sync (the server's copy may have been
   * changed by Autopilot while we were away). */
  private lastStick: StickCommand | null = null;
  private camera: Command | null = null;
  private readonly cmdBudget: SendBudget;
  private readonly stickBudget: SendBudget;
  private readonly chatBudget: SendBudget;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushQueued = false;
  // ---- stats ----
  private bytesMark = 0;
  private bytesMarkAt = 0;
  private kBps = 0;
  private lastStatus = '';

  constructor(
    private readonly net: OnlineService,
    opts: RemoteTransportOptions,
  ) {
    this.matchId = opts.matchId;
    this.now = opts.now ?? (() => performance.now());
    const t = this.now();
    this.cmdBudget = new SendBudget(NET.clientCmdRatePerSec, NET.clientCmdBurst, t);
    this.stickBudget = new SendBudget(NET.clientStickRatePerSec, NET.clientStickBurst, t);
    this.chatBudget = new SendBudget(NET.clientChatRatePerSec, NET.clientChatBurst, t);
    this.bytesMark = net.bytesIn;
    this.bytesMarkAt = t;
    this.lastFrameAt = t;
    this.unsubs.push(net.subscribe(() => this.emitStatus()));
    this.timer = setInterval(() => this.housekeeping(), 250);
    this.emitStatus();
  }

  /**
   * Start taking match frames once someone listens for both inits and views. The service replays the frames it
   * buffered (MATCH_INIT, FULL_SYNC, deltas) synchronously on attach: taken in the constructor, the FULL_SYNC (the
   * only frame sure to carry the whole fog and Build Area) would reach no listener, and a seat whose fog then
   * stays the same (a handoff during grace) would show a black world.
   */
  private attachIfListening(): void {
    if (this.attached || this.closed || !this.hasInitFn || !this.hasViewFn) return;
    this.attached = true;
    this.lastFrameAt = this.now();
    this.unsubs.push(this.net.attachFrames((bytes) => this.onFrame(bytes)));
  }

  // ------------------------------------------------------------------------------------------ MatchTransport
  onInit(cb: (info: MatchInfo, extras?: InitExtras) => void): () => void {
    const off = this.inits.add((m) => cb(m.info, m.extras));
    this.hasInitFn = true;
    this.attachIfListening();
    return off;
  }
  onView(cb: (view: ViewSnapshot, ack?: number) => void): () => void {
    const off = this.views.add((m) => cb(m.view, m.ack));
    this.hasViewFn = true;
    this.attachIfListening();
    return off;
  }
  onStatus(cb: (s: TransportStatus) => void): () => void {
    return this.statuses.add(cb);
  }
  onStick(cb: (seq: number, cmd: StickCommand, at: number) => void): () => void {
    this.sticks.add(cb);
    return () => this.sticks.delete(cb);
  }

  /** Online matches can't be paused or sped up from the client. */
  setPaused(): void {}
  setSpeed(): void {}

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const u of this.unsubs) u();
    this.unsubs.length = 0;
    if (this.timer) clearInterval(this.timer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.timer = null;
    this.flushTimer = null;
    this.inits.clear();
    this.views.clear();
    this.statuses.clear();
    this.sticks.clear();
  }

  /** True once MATCH_INIT and FULL_SYNC of the current stream arrived. */
  get inSync(): boolean {
    return this.synced;
  }

  // ------------------------------------------------------------------------------------------ frames
  private ours(st: OnlineState = this.net.state): boolean {
    return st.match?.matchId === this.matchId;
  }

  private onFrame(bytes: Uint8Array): void {
    if (this.closed || !this.ours()) return;
    this.lastFrameAt = this.now();
    const type = bytes[0];
    try {
      if (type === MSG.MATCH_INIT) {
        const payload = decodeMatchInit(bytes);
        this.decoder = new SnapshotDecoder();
        this.synced = false;
        const info = expandMatchInfo(payload, this.layersFor(payload.info.mapId, payload.info.seed));
        const extras: InitExtras = { camera: payload.camera, chat: payload.chat, alerts: payload.alerts, resync: this.inited };
        this.inited = true;
        // Whatever was waiting to be sent belongs to the old stream (the controller re-sends its stick on init).
        this.orders.length = 0;
        this.social.length = 0;
        this.stick = null;
        this.camera = null;
        this.inits.emit({ info, extras });
        this.emitStatus();
      } else if (type === MSG.FULL_SYNC || type === MSG.SNAPSHOT) {
        if (!this.decoder || (type === MSG.SNAPSHOT && !this.synced)) return;
        const { view, ack } = this.decoder.decode(bytes);
        const fresh = type === MSG.FULL_SYNC && !this.synced;
        if (type === MSG.FULL_SYNC) {
          this.synced = true;
          this.emitStatus();
        }
        this.tick = view.tick;
        if (view.tick > 0) this.net.clockRuns();
        this.views.emit({ view, ack });
        if (fresh && this.lastStick) {
          this.stick = this.stick ? mergeStick(this.lastStick, this.stick) : { ...this.lastStick };
          this.schedule(0);
        }
      }
    } catch (e) {
      // Our baseline no longer matches the server's: ask for a fresh MATCH_INIT + FULL_SYNC.
      console.warn('[remote match] undecodable frame, resyncing', e);
      this.decoder = null;
      this.synced = false;
      this.net.resync();
    }
  }

  /** The generated map for (map, seed), cached pristine so a reconnect only copies it (D-CLIENT-1). */
  private layersFor(mapId: string, seed: number): MapLayers {
    const key = `${mapId}:${seed}`;
    if (!this.pristine || this.pristine.key !== key) this.pristine = { key, layers: initialLayers(mapId, seed) };
    const p = this.pristine.layers;
    return { terrain: p.terrain.slice(), elevation: p.elevation.slice(), ore: p.ore.slice(), oreAmount: p.oreAmount.slice() };
  }

  // ------------------------------------------------------------------------------------------ commands
  send(cmd: Command): void {
    if (this.closed) return;
    if (cmd.t === 'cmdr') this.lastStick = this.lastStick ? mergeStick(this.lastStick, cmd) : { ...cmd };
    if (!this.synced || !this.net.connected || !this.ours()) return;
    if (cmd.t === 'cmdr') this.stick = this.stick ? mergeStick(this.stick, cmd) : { ...cmd };
    else if (cmd.t === 'camera') this.camera = cmd;
    else if (SOCIAL_TYPES.has(cmd.t)) this.social.push(cmd);
    else this.orders.push(cmd);
    this.schedule(0);
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    if (delayMs <= 0) {
      if (this.flushQueued) return;
      this.flushQueued = true;
      queueMicrotask(() => {
        this.flushQueued = false;
        this.flush();
      });
      return;
    }
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, delayMs);
  }

  /** Send what the budgets allow now; re-schedule for the rest. */
  private flush(): void {
    if (this.closed || !this.synced || !this.net.connected || !this.ours()) return;
    const now = this.now();
    const out: Command[] = [];
    let stickSeq = -1;
    const room = () => NET.maxCommandsPerFrame - out.length;
    while (this.orders.length && room() > 0 && this.cmdBudget.take(now)) out.push(this.orders.shift()!);
    while (this.social.length && room() > 0 && this.chatBudget.take(now)) out.push(this.social.shift()!);
    if (this.stick && room() > 0 && this.stickBudget.take(now)) {
      stickSeq = this.seq + out.length;
      out.push(this.stick);
    }
    // Camera reports are low priority: only with a spare stick token.
    if (this.camera && room() > 0 && (this.stick === null || stickSeq >= 0) && this.stickBudget.available(now) > 1 && this.stickBudget.take(now)) {
      out.push(this.camera);
      this.camera = null;
    }
    if (out.length) this.sendFrames(out);
    if (stickSeq >= 0) {
      const sent = this.stick!;
      this.stick = null;
      for (const fn of [...this.sticks]) fn(stickSeq, sent, now);
    }
    // Whatever is left waits for its budget.
    let wait = Infinity;
    if (this.orders.length) wait = Math.min(wait, this.cmdBudget.waitMs(now));
    if (this.social.length) wait = Math.min(wait, this.chatBudget.waitMs(now));
    if (this.stick) wait = Math.min(wait, this.stickBudget.waitMs(now));
    else if (this.camera) wait = Math.min(wait, this.stickBudget.waitMs(now, 2));
    if (wait < Infinity) this.schedule(Math.max(1, wait));
  }

  /** CMD frames with consecutive seqs, split if one would be too large. */
  private sendFrames(cmds: Command[]): void {
    let i = 0;
    while (i < cmds.length) {
      let n = cmds.length - i;
      let frame = encodeCommands(this.seq, cmds.slice(i, i + n));
      while (frame.length > FRAME_SOFT_MAX && n > 1) {
        n = Math.ceil(n / 2);
        frame = encodeCommands(this.seq, cmds.slice(i, i + n));
      }
      this.net.sendBinary(frame);
      this.seq += n;
      i += n;
    }
  }

  // ------------------------------------------------------------------------------------------ status
  private housekeeping(): void {
    if (this.closed) return;
    const now = this.now();
    if (now - this.bytesMarkAt >= 1000) {
      const bytes = this.net.bytesIn - this.bytesMark;
      this.kBps = Math.round((bytes / 1024 / ((now - this.bytesMarkAt) / 1000)) * 10) / 10;
      this.bytesMark = this.net.bytesIn;
      this.bytesMarkAt = now;
    }
    this.emitStatus();
  }

  private netStatus(): NetStatus {
    const st = this.net.state;
    const now = this.now();
    const ours = this.ours(st);
    const gone: NetStatus['gone'] = st.gone === this.matchId ? 'over' : st.link === 'replaced' ? 'replaced' : !ours && !st.rejoining && this.inited && st.link === 'online' ? 'over' : null;
    return {
      link: st.link,
      rtt: st.rtt,
      kBps: this.kBps,
      // While the clock waits for somebody's screen (LOADING, §3) there are no frames to miss.
      stalled: st.link === 'online' && this.synced && !st.loading && now - this.lastFrameAt > STALL_MS,
      syncing: st.rejoining || (st.link === 'online' && ours && !this.synced),
      moving: st.moving,
      attempts: st.attempts,
      retryAt: st.retryAt,
      gone,
    };
  }

  private emitStatus(): void {
    if (this.closed) return;
    const net = this.netStatus();
    const key = `${net.link}|${net.rtt}|${net.kBps}|${net.stalled}|${net.syncing}|${net.moving}|${net.attempts}|${net.retryAt}|${net.gone}`;
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    this.statuses.emit({ paused: false, speed: 1, tickMs: 50, tick: this.tick, net });
  }
}
