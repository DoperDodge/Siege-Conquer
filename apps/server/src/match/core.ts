// MatchCore: one running match on the server (§21.5, §22.2, §22.4). It owns the Sim, the server-side bots,
// each human's ViewerState and each connection's SnapshotEncoder:
//
//   client commands → queue (the commander stick merged per tick) → logged → sim.step() → per-connection views
//
// It is synchronous and clock-free: MatchRunner (runner.ts) drives it in real time inside a worker thread and
// tests drive it directly. Everything that changes the world goes through sim commands, so a snapshot plus the
// log of human and presence commands since it reproduces the match exactly: restored bots re-decide the same.
//
// Players who are out watch someone else (net/spectate.ts, §13.10), some of them with the lobby's delay: past.ts.
import { TICK_MS, TICK_RATE, type Command, type MatchInit, type SimEvent } from '@fallpoint/shared';
import { attachBots, type Bot } from '@fallpoint/shared/ai/runner';
import { NET } from '@fallpoint/shared/data/net';
import { buildMatchInit, encodeMatchInit, initialLayers, type MapLayers } from '@fallpoint/shared/net/matchinit';
import { SnapshotEncoder } from '@fallpoint/shared/net/snapshot';
import { seatEvents, seatOf, seatView, type Seat } from '@fallpoint/shared/net/spectate';
import { createViewerState, filterEvents, resyncViewer, type ViewEvent, type ViewerState } from '@fallpoint/shared/net/view';
import { Sim } from '@fallpoint/shared/sim/sim';
import { PastMatch, Replay } from './past';
import { makeSnapshot, serializeMatch, type LogBatch, type LogEntry, type MatchSnapshot } from './persistence';

export interface MatchSetup {
  matchId: string;
  init: MatchInit;
  /** Player ids seated by humans (every other player is a server bot). */
  humans: number[];
}

export interface CoreSink {
  /** A binary frame for one connection (MATCH_INIT, FULL_SYNC or SNAPSHOT). */
  frame(conn: number, bytes: Uint8Array): void;
}

/** Core state that isn't in the World, saved with it in every match snapshot. */
export interface CoreState {
  matchId: string;
  humans: number[];
  /** Per player id (humans only). */
  viewers: (ViewerState | null)[];
  /** Chat each human may read (newest last, capped) and their alerts with the tick they arrived. */
  chat: ViewEvent[][];
  alerts: { tick: number; e: ViewEvent }[][];
  /** Tick the match ended, or −1. */
  endedTick: number;
}

interface Conn {
  id: number;
  pid: number;
  encoder: SnapshotEncoder;
  /** Highest command seq received / applied for this connection (seqs start at 1; 0 = none). */
  received: number;
  ack: number;
  /** Events since this connection's last snapshot (filtered for its player). */
  carried: ViewEvent[];
  weak: boolean;
}

const JOIN_GRACE_TICKS = Math.round(NET.joinGraceMs / TICK_MS);
const ALERT_TICKS = Math.round((NET.rejoinAlertSec * 1000) / TICK_MS);

const isRecent = (e: SimEvent): boolean => e.t === 'chat' || e.t === 'alert' || e.t === 'ping';

export class MatchCore {
  readonly id: string;
  readonly sim: Sim;
  readonly bots: Bot[];
  /** What delayed spectators see; null in a match that has none. The runner keeps it supplied. */
  readonly past: PastMatch | null;
  private readonly state: CoreState;
  private readonly layers: MapLayers;
  private readonly conns = new Map<number, Conn>();
  private readonly byPid = new Map<number, Conn>();
  /** Commands for the next step, in arrival order; commander stick inputs merged per player. */
  private queue: [number, Command][] = [];
  private readonly sticks = new Map<number, Command & { t: 'cmdr' }>();
  /** Humans who must connect by a tick (match start, restore) or be marked offline. */
  private readonly joinBy = new Map<number, number>();
  private log: LogEntry[] = [];
  /** Somebody looks at `past`, or is about to. */
  private lookedBack = false;
  /** Bytes sent per connection kind (stats). */
  bytesOut = 0;

  private constructor(sim: Sim, bots: Bot[], state: CoreState, private readonly sink: CoreSink) {
    this.id = state.matchId;
    this.sim = sim;
    this.bots = bots;
    this.state = state;
    const w = sim.world;
    this.layers = initialLayers(w.mapDef.id, w.seed);
    // Only a match that goes on without one of its people, and with another, has anyone to hide the present from.
    const { spectators, spectatorDelaySec: delay } = w.settings;
    const teams = new Set(w.players.map((p) => p.team)).size;
    this.past = spectators && delay > 0 && state.humans.length > 1 && teams > 2 ? new PastMatch(delay * TICK_RATE) : null;
  }

  /** Start a new match. Every human gets the join grace to connect. */
  static create(setup: MatchSetup, sink: CoreSink): MatchCore {
    const sim = new Sim(setup.init);
    const humans = new Set(setup.humans);
    const botIds = sim.world.players.filter((p) => !humans.has(p.id)).map((p) => p.id);
    const { bots } = attachBots(sim, botIds);
    const n = sim.world.players.length;
    const state: CoreState = {
      matchId: setup.matchId,
      humans: [...humans].sort((a, b) => a - b),
      viewers: Array.from({ length: n }, (_, pid) => (humans.has(pid) ? createViewerState(sim.world, pid) : null)),
      chat: Array.from({ length: n }, () => []),
      alerts: Array.from({ length: n }, () => []),
      endedTick: -1,
    };
    const core = new MatchCore(sim, bots, state, sink);
    for (const pid of state.humans) core.joinBy.set(pid, sim.world.tick + JOIN_GRACE_TICKS);
    return core;
  }

  /**
   * Restore a saved match and replay its command log (batches in order). Humans who were connected when it
   * was saved get the join grace to reconnect before they are marked offline.
   */
  static restore(snap: MatchSnapshot<CoreState>, batches: LogBatch[], sink: CoreSink): MatchCore {
    const run = new Replay(snap);
    const core = new MatchCore(run.sim, run.bots, snap.extra, sink);
    let to = run.tick;
    for (const b of batches) {
      run.feed(b);
      to = Math.max(to, b.to);
    }
    // No frames are sent for ticks that have run before.
    while (run.tick < to) core.afterStep(run.step());
    const w = run.sim.world;
    for (const pid of core.state.humans) if (w.players[pid].connected) core.joinBy.set(pid, w.tick + JOIN_GRACE_TICKS);
    return core;
  }

  get world() {
    return this.sim.world;
  }

  get tick(): number {
    return this.sim.world.tick;
  }

  get ended(): boolean {
    return this.state.endedTick >= 0;
  }

  get endedTick(): number {
    return this.state.endedTick;
  }

  get humans(): readonly number[] {
    return this.state.humans;
  }

  /** Connected human seats. */
  get connectedPids(): number[] {
    return [...this.byPid.keys()];
  }

  // ---------------------------------------------------------------------------------------- connections
  /**
   * A connection takes seat `pid`: it gets MATCH_INIT and a FULL_SYNC at once, then a snapshot every 2 ticks.
   * A seat has one connection; the previous one (another device, a stale socket) is dropped from the match.
   * False (nothing sent) when the player has abandoned the match.
   */
  attach(conn: number, pid: number): boolean {
    if (!this.state.humans.includes(pid)) throw new Error(`Player ${pid} is not a human seat`);
    // Abandon is final (D-NET-5): the seat can't be taken back.
    if (this.world.players[pid].abandoned) return false;
    const old = this.byPid.get(pid);
    if (old) this.conns.delete(old.id);
    const c: Conn = { id: conn, pid, encoder: new SnapshotEncoder(), received: 0, ack: 0, carried: [], weak: false };
    this.conns.set(conn, c);
    this.byPid.set(pid, c);
    this.joinBy.delete(pid);
    if (!this.world.players[pid].connected) this.queue.push([pid, { t: 'presence', connected: true }]);
    this.sendInit(c);
    return true;
  }

  /** The connection closed (or was replaced). The player goes offline unless another connection holds the seat. */
  detach(conn: number): void {
    const c = this.conns.get(conn);
    if (!c) return;
    this.conns.delete(conn);
    if (this.byPid.get(c.pid) !== c) return;
    this.byPid.delete(c.pid);
    if (this.world.players[c.pid].connected) this.queue.push([c.pid, { t: 'presence', connected: false }]);
  }

  /** Whose seat a connection holds. */
  pidOf(conn: number): number | null {
    return this.conns.get(conn)?.pid ?? null;
  }

  /** Mark a connection weak (snapshots at 5 Hz) or healthy again. */
  setWeak(conn: number, weak: boolean): void {
    const c = this.conns.get(conn);
    if (c) c.weak = weak;
  }

  /**
   * Commands from a connection (already sanitized by the gateway). `seq` numbers the first command of the
   * client's frame and `count` is how many the frame held: commands the gateway dropped are acked too.
   */
  commands(conn: number, seq: number, cmds: readonly Command[], count: number = cmds.length): void {
    const c = this.conns.get(conn);
    if (!c) return;
    for (const cmd of cmds) {
      if (cmd.t === 'presence') continue; // server-only
      if (cmd.t === 'cmdr') {
        // The stick: only the newest input per tick matters, but a field the newer input leaves out (mine tile,
        // fire point, priority, assist) keeps the value the older one set this tick.
        const prev = this.sticks.get(c.pid);
        this.sticks.set(c.pid, prev ? mergeStick(prev, cmd) : { ...cmd });
      } else this.queue.push([c.pid, cmd]);
    }
    if (count > 0) c.received = Math.max(c.received, seq + count - 1);
  }

  // ---------------------------------------------------------------------------------------- the tick
  /** Run one tick: apply queued commands (logged), step the sim, send the snapshots that are due. */
  step(): void {
    const w = this.sim.world;
    const t = w.tick;
    for (const [pid, by] of this.joinBy) {
      if (t < by) continue;
      this.joinBy.delete(pid);
      if (!this.byPid.has(pid) && w.players[pid].connected) this.queue.push([pid, { t: 'presence', connected: false }]);
    }
    for (const [pid, cmd] of this.queue) this.push(t, pid, cmd);
    for (const [pid, cmd] of this.sticks) this.push(t, pid, cmd);
    this.queue = [];
    this.sticks.clear();
    for (const c of this.conns.values()) c.ack = c.received;

    this.afterStep(this.sim.step());
    const tick = w.tick;
    if (this.ended) this.past?.close();
    else this.past?.follow(tick, this.lookedBack);

    this.lookedBack = false;
    for (const c of this.conns.values()) {
      const seat = this.seat(c.pid);
      if (seat.wants > 0) this.lookedBack = true;
      const every = c.weak ? NET.weakSnapshotEveryTicks : NET.snapshotEveryTicks;
      if ((tick + c.pid) % every === 0) this.sendSnapshot(c, seat, false);
      else for (const e of seatEvents(w, c.pid, seat)) c.carried.push(e);
    }
  }

  /** Log entries since the last call (the runner flushes them to the store as one batch). */
  takeLog(): LogBatch {
    const batch: LogBatch = { to: this.sim.world.tick, e: this.log };
    this.log = [];
    return batch;
  }

  /** Serialize the match for a snapshot (synchronous; call between steps, after takeLog()). */
  save(now: number): Uint8Array {
    const snap = makeSnapshot(this.id, this.sim.world, this.bots, this.state, now);
    return serializeMatch(snap, (b) => b.rebind((c) => this.sim.command(b.pid, c)));
  }

  // ---------------------------------------------------------------------------------------- internals
  private push(t: number, pid: number, cmd: Command): void {
    this.sim.command(pid, cmd);
    this.log.push([t, pid, cmd]);
  }

  /** Recent chat and alerts per human (resent on rejoin) and the end of the match. */
  private afterStep(events: readonly SimEvent[]): void {
    const w = this.sim.world;
    let recent: SimEvent[] | null = null;
    for (const e of events) if (isRecent(e)) (recent ??= []).push(e);
    if (recent) {
      for (const pid of this.state.humans) {
        const team = w.players[pid].team;
        for (const e of filterEvents(w, pid, team, recent)) {
          if (e.t === 'chat') {
            const list = this.state.chat[pid];
            list.push(e);
            if (list.length > NET.chatHistory) list.splice(0, list.length - NET.chatHistory);
          } else this.state.alerts[pid].push({ tick: w.tick, e });
        }
      }
    }
    if (w.tick % 20 === 0) {
      for (const pid of this.state.humans) {
        const list = this.state.alerts[pid];
        let k = 0;
        while (k < list.length && w.tick - list[k].tick > ALERT_TICKS) k++;
        if (k) list.splice(0, k);
      }
    }
    if (this.state.endedTick < 0 && w.phase === 'ended') this.state.endedTick = w.tick;
  }

  /** Whose eyes a player looks through: their own while they are in the match. */
  private seat(pid: number): Seat {
    return seatOf(this.sim.world, pid, this.past?.reaches(this.tick) ? this.past : null);
  }

  private viewer(pid: number): ViewerState {
    let v = this.state.viewers[pid];
    if (!v) v = this.state.viewers[pid] = createViewerState(this.sim.world, pid);
    return v;
  }

  private sendInit(c: Conn): void {
    const w = this.sim.world;
    const viewer = this.viewer(c.pid);
    const alerts = this.state.alerts[c.pid].filter((a) => w.tick - a.tick <= ALERT_TICKS).map((a) => a.e);
    const init = buildMatchInit(w, c.pid, viewer, this.layers, { chat: this.state.chat[c.pid].slice(), alerts });
    this.out(c, encodeMatchInit(init));
    this.sendSnapshot(c, this.seat(c.pid), true);
  }

  private sendSnapshot(c: Conn, seat: Seat, full: boolean): void {
    const viewer = this.viewer(c.pid);
    if (full || c.encoder.needsFull) {
      resyncViewer(viewer);
      c.encoder.reset();
    }
    const view = seatView(this.sim.world, c.pid, seat, viewer);
    if (full) view.events = []; // a fresh stream: recent chat and alerts came with MATCH_INIT
    else if (c.carried.length) view.events = c.carried.concat(view.events);
    c.carried = [];
    const { bytes } = c.encoder.encode(view, c.ack);
    this.out(c, bytes);
  }

  private out(c: Conn, bytes: Uint8Array): void {
    this.bytesOut += bytes.length;
    this.sink.frame(c.id, bytes);
  }
}

/** Merge two commander stick inputs of the same tick: the newer wins, absent optional fields keep the older. */
export function mergeStick(older: Command & { t: 'cmdr' }, newer: Command & { t: 'cmdr' }): Command & { t: 'cmdr' } {
  const out: Command & { t: 'cmdr' } = { ...older };
  for (const [k, v] of Object.entries(newer)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}
