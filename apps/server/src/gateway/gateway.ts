// Gateway: the WebSocket side of the server (§22.2–22.4). Handshake and version check, heartbeat with RTT,
// rate limits and strikes, the JSON control messages (lobbies, REJOIN, handoff, leaving, REMATCH), CMD frames into
// the match host, and frames out with backpressure: a slow connection drops to 5 Hz snapshots and a stuck
// one is cut (the client reconnects and gets a FULL_SYNC). One live connection per session.
import type { RawData, WebSocket } from 'ws';
import type { Command } from '@fallpoint/shared';
import { NET } from '@fallpoint/shared/data/net';
import { CLOSE, decodeCommands, MSG, PROTOCOL_VERSION, type ClientMsg, type DeviceKind, type ErrorCode, type HostAction, type RejoinInfo, type ServerMsg } from '@fallpoint/shared/net/protocol';
import { sanitizeCommand } from '@fallpoint/shared/net/sanitize';
import { dataHash } from '@fallpoint/shared/net/version';
import type { LobbyManager, LobbyResult, StartRequest } from '../lobby/lobbies';
import type { LogFn } from '../log';
import { HostError, type MatchHost, type MatchMeta } from '../match/host';
import { keys, type Store } from '../persist/store';
import { cleanName, type OpenedSession, type SessionRec, type Sessions } from '../sessions';
import { hashToken, newCode, newId, normalizeCode } from '../tokens';
import { Strikes, TokenBucket } from './ratelimit';

interface Conn {
  id: number;
  ws: WebSocket;
  ip: string;
  openedAt: number;
  session: OpenedSession | null;
  device: DeviceKind;
  /** Control messages run one at a time, in order. */
  queue: Promise<void>;
  pingN: number;
  pingAt: number;
  /** Reported round trip: the minimum of the last RTT_SAMPLES, so one late PONG from a busy client (a page
   * building its renderer, a phone waking up) doesn't read as network latency in the HUD and the prediction.
   * 0 (unknown: the HUD shows nothing) until two samples exist, since the first one is usually that late PONG. */
  rtt: number;
  rtts: number[];
  lastPong: number;
  cmd: TokenBucket;
  cmdr: TokenBucket;
  chat: TokenBucket;
  codes: TokenBucket;
  strikes: Strikes;
  rateNoticeAt: number;
  weak: boolean;
  closed: boolean;
  bytesIn: number;
  bytesOut: number;
}

export interface GatewayDeps {
  host: MatchHost;
  lobbies: () => LobbyManager;
  sessions: Sessions;
  store: Store;
  log: LogFn;
  build: string;
  now?: () => number;
}

export interface GatewayStats {
  connections: number;
  opened: number;
  rejoins: number;
  handoffs: number;
  kicked: number;
  dropped: number;
  bytesIn: number;
  bytesOut: number;
}

interface HandoffRec {
  matchId: string;
  pid: number;
  from: string;
}

const DEVICES: DeviceKind[] = ['desktop', 'tablet', 'phone'];
/** PINGs (every 2 s) whose round trips make up the reported RTT. */
const RTT_SAMPLES = 3;

/** The commander stick and camera share the stick bucket; chat and map pings the chat bucket. */
const STICK = new Set<Command['t']>(['cmdr', 'camera']);
const SOCIAL = new Set<Command['t']>(['chat', 'ping_mark']);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

function bytesOf(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

export class Gateway {
  private readonly conns = new Map<number, Conn>();
  private readonly bySession = new Map<string, Conn>();
  private nextId = 1;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  private readonly counters = { opened: 0, rejoins: 0, handoffs: 0, kicked: 0, dropped: 0, bytesIn: 0, bytesOut: 0 };

  constructor(private readonly d: GatewayDeps) {
    this.now = d.now ?? Date.now;
  }

  private get lobbies(): LobbyManager {
    return this.d.lobbies();
  }

  get stats(): GatewayStats {
    return { connections: this.conns.size, ...this.counters };
  }

  start(): void {
    this.pingTimer = setInterval(() => this.heartbeat(), NET.pingIntervalMs);
    this.pingTimer.unref?.();
  }

  stop(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  // ------------------------------------------------------------------------------------------ sockets
  accept(ws: WebSocket, ip: string): void {
    const now = this.now();
    const c: Conn = {
      id: this.nextId++,
      ws,
      ip,
      openedAt: now,
      session: null,
      device: 'desktop',
      queue: Promise.resolve(),
      pingN: 0,
      pingAt: now,
      rtt: 0,
      rtts: [],
      lastPong: now,
      cmd: new TokenBucket(NET.cmdRatePerSec, NET.cmdBurst, now),
      cmdr: new TokenBucket(NET.cmdrRatePerSec, NET.cmdrBurst, now),
      chat: new TokenBucket(NET.chatRatePerSec, NET.chatBurst, now),
      codes: new TokenBucket(NET.codeAttemptsPerMin / 60, NET.codeAttemptsPerMin, now),
      strikes: new Strikes(now),
      rateNoticeAt: 0,
      weak: false,
      closed: false,
      bytesIn: 0,
      bytesOut: 0,
    };
    this.conns.set(c.id, c);
    this.counters.opened++;
    ws.on('message', (data, isBinary) => this.onMessage(c, data, isBinary));
    ws.on('close', () => this.onClose(c));
    ws.on('error', () => {}); // a 'close' follows
  }

  private onClose(c: Conn): void {
    if (c.closed && !this.conns.has(c.id)) return;
    c.closed = true;
    this.conns.delete(c.id);
    this.d.host.detach(c.id);
    const s = c.session;
    if (s && this.bySession.get(s.id) === c) {
      this.bySession.delete(s.id);
      this.lobbies.disconnected(s.id);
    }
  }

  private close(c: Conn, code: number, reason: string): void {
    if (c.closed) return;
    c.closed = true;
    this.d.host.detach(c.id);
    try {
      c.ws.close(code, reason.slice(0, 120));
    } catch {
      c.ws.terminate();
    }
  }

  private send(c: Conn, msg: ServerMsg): void {
    if (c.closed || c.ws.readyState !== 1) return;
    const text = JSON.stringify(msg);
    c.ws.send(text);
    c.bytesOut += text.length;
    this.counters.bytesOut += text.length;
  }

  private error(c: Conn, code: ErrorCode, msg: string): void {
    this.send(c, { t: 'ERROR', code, msg });
  }

  private strike(c: Conn, k: number, why: string): void {
    const r = c.strikes.add(this.now(), k);
    if (r === 'warn') this.send(c, { t: 'WARNING', msg: 'Too many invalid messages: the connection will be closed if this goes on' });
    else if (r === 'kick') {
      this.counters.kicked++;
      this.d.log('conn_kicked', { conn: c.id, ip: c.ip, why, session: c.session?.id.slice(0, 12) });
      this.close(c, CLOSE.KICKED, 'Too many invalid messages');
    }
  }

  // ------------------------------------------------------------------------------------------ frames out (host)
  /** A match frame for a connection, with backpressure (§22.6). */
  sendFrame(conn: number, bytes: Uint8Array): void {
    const c = this.conns.get(conn);
    if (!c || c.closed || c.ws.readyState !== 1) return;
    c.ws.send(bytes);
    c.bytesOut += bytes.length;
    this.counters.bytesOut += bytes.length;
    const buffered = c.ws.bufferedAmount;
    if (buffered > NET.maxBufferedBytes) {
      this.counters.dropped++;
      this.d.log('conn_stuck', { conn: c.id, buffered });
      this.d.host.detach(c.id);
      c.closed = true;
      c.ws.terminate();
    } else if (!c.weak && buffered > NET.weakBufferedBytes) {
      c.weak = true;
      this.d.host.setWeak(c.id, true);
    } else if (c.weak && buffered < NET.weakBufferedBytes / 2) {
      c.weak = false;
      this.d.host.setWeak(c.id, false);
    }
  }

  /** A control message about its match for a connection. */
  sendMessage(conn: number, msg: ServerMsg): void {
    const c = this.conns.get(conn);
    if (c) this.send(c, msg);
  }

  /** The host takes a connection out of its match (seat moved, match over, match moved). */
  dropConn(conn: number, code: number, reason: string, matchId: string): void {
    const c = this.conns.get(conn);
    if (!c) return;
    if (code === CLOSE.MATCH_GONE) {
      // Back to the menu on the same socket.
      if (c.session) this.setMatch(c.session.id, null);
      this.send(c, { t: 'MATCH_GONE', matchId });
      return;
    }
    this.close(c, code, reason);
  }

  /** SIGTERM: everyone reconnects to the next instance (§22.5). */
  serverMoving(): void {
    for (const c of this.conns.values()) {
      this.send(c, { t: 'SERVER_MOVING' });
      this.close(c, CLOSE.RESTART, 'Server restarting');
    }
  }

  // ------------------------------------------------------------------------------------------ frames in
  private onMessage(c: Conn, data: RawData, isBinary: boolean): void {
    if (c.closed) return;
    const buf = bytesOf(data);
    c.bytesIn += buf.length;
    this.counters.bytesIn += buf.length;
    if (isBinary) {
      this.onBinary(c, buf);
      return;
    }
    if (buf.length > NET.maxTextFrameBytes) return this.strike(c, 5, 'text frame too large');
    let msg: unknown;
    try {
      msg = JSON.parse(buf.toString('utf8'));
    } catch {
      return this.strike(c, 1, 'bad json');
    }
    if (!isObj(msg) || typeof msg.t !== 'string') return this.strike(c, 1, 'bad message');
    if (msg.t === 'PONG') return this.pong(c, msg.n);
    const m = msg as ClientMsg;
    c.queue = c.queue
      .then(() => this.handle(c, m))
      .catch((e: Error) => {
        this.d.log('conn_error', { conn: c.id, msg: m.t, error: e.message });
        this.error(c, 'unavailable', 'Something went wrong on the server');
      });
  }

  private onBinary(c: Conn, buf: Buffer): void {
    if (!c.session) return this.strike(c, 1, 'binary before hello');
    if (buf[0] !== MSG.CMD) return this.strike(c, 1, 'unknown frame');
    if (!this.d.host.seatOf(c.id)) return; // commands still in flight after leaving a match
    let batch: { seq: number; cmds: unknown[] };
    try {
      batch = decodeCommands(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), NET.maxCommandsPerFrame);
    } catch {
      return this.strike(c, 2, 'bad cmd frame');
    }
    const now = this.now();
    const clean: Command[] = [];
    let bad = 0;
    let limited = false;
    for (const raw of batch.cmds) {
      const cmd = sanitizeCommand(raw);
      if (!cmd || cmd.t === 'presence') {
        bad++;
        continue;
      }
      if (STICK.has(cmd.t)) {
        if (c.cmdr.take(now)) clean.push(cmd); // excess stick input is dropped quietly
      } else if (SOCIAL.has(cmd.t) ? c.chat.take(now) : c.cmd.take(now)) clean.push(cmd);
      else limited = true;
    }
    if (bad) this.strike(c, bad, 'invalid command');
    if (limited) {
      this.strike(c, 1, 'rate limited');
      if (now - c.rateNoticeAt > 2000) {
        c.rateNoticeAt = now;
        this.error(c, 'rate_limited', 'Too many commands: some were dropped');
      }
    }
    this.d.host.commands(c.id, batch.seq, clean, batch.cmds.length);
  }

  private pong(c: Conn, n: unknown): void {
    const now = this.now();
    c.lastPong = now;
    if (n !== c.pingN) return;
    c.rtts.push(now - c.pingAt);
    if (c.rtts.length > RTT_SAMPLES) c.rtts.shift();
    c.rtt = c.rtts.length >= 2 ? Math.min(...c.rtts) : 0;
  }

  /** PING every 2 s with the last RTT; no PONG for 6 s = gone (§22.2). Connections must HELLO within 10 s. */
  heartbeat(): void {
    const now = this.now();
    for (const c of [...this.conns.values()]) {
      if (c.closed) continue;
      if (now - c.lastPong > NET.pingTimeoutMs) {
        this.counters.dropped++;
        this.d.host.detach(c.id);
        c.closed = true;
        c.ws.terminate();
        continue;
      }
      if (!c.session && now - c.openedAt > NET.helloTimeoutMs) {
        this.close(c, CLOSE.PROTOCOL, 'No HELLO');
        continue;
      }
      c.pingN++;
      c.pingAt = now;
      this.send(c, { t: 'PING', n: c.pingN, rtt: c.rtt });
    }
  }

  // ------------------------------------------------------------------------------------------ control messages
  private async handle(c: Conn, m: ClientMsg): Promise<void> {
    if (c.closed) return;
    if (!c.session) {
      if (m.t !== 'HELLO') {
        this.error(c, 'bad_message', 'Send HELLO first');
        return this.strike(c, 1, 'before hello');
      }
      return this.hello(c, m);
    }
    const sid = c.session.id;
    const inMatch = this.d.host.seatOf(c.id) !== null;
    switch (m.t) {
      case 'HELLO':
        return this.strike(c, 1, 'second hello');
      case 'SET_NAME': {
        const name = cleanName(m.name);
        if (!name) return this.error(c, 'invalid', 'That name is empty');
        c.session.rec.name = name;
        await this.d.sessions.save(sid, c.session.rec);
        this.lobbies.rename(sid, name);
        return;
      }
      case 'LOBBY_LIST':
        return this.send(c, { t: 'LOBBY_LIST', lobbies: await this.lobbies.list() });
      case 'LOBBY_CREATE':
        if (inMatch) return this.error(c, 'in_match', 'Leave your match first');
        return this.entered(c, await this.lobbies.create(sid, c.session.rec.name, m.name, m.settings, m.password));
      case 'LOBBY_JOIN':
        if (inMatch) return this.error(c, 'in_match', 'Leave your match first');
        if (!c.codes.take(this.now())) return this.error(c, 'rate_limited', 'Too many attempts: wait a little');
        return this.entered(c, await this.lobbies.join(sid, c.session.rec.name, m.code, m.password));
      case 'QUICK_PLAY':
        if (inMatch) return this.error(c, 'in_match', 'Leave your match first');
        return this.entered(c, await this.lobbies.quickPlay(sid, c.session.rec.name, m.mode));
      case 'LOBBY_LEAVE':
        return this.reply(c, this.lobbies.leave(sid, 'left'));
      case 'LOBBY_SLOT':
        return this.reply(c, this.lobbies.slot(sid, m));
      case 'LOBBY_READY':
        return this.reply(c, this.lobbies.ready(sid, m.ready));
      case 'LOBBY_CHAT':
        if (!c.chat.take(this.now())) return this.error(c, 'rate_limited', 'Slow down');
        return this.reply(c, this.lobbies.chat(sid, m.text));
      case 'LOBBY_HOST': {
        if (typeof (m as { action?: unknown }).action !== 'string') return this.strike(c, 1, 'bad host action');
        return this.reply(c, await this.lobbies.hostAction(sid, m as HostAction));
      }
      case 'REJOIN':
        return this.rejoin(c, m);
      case 'LOADED':
        return this.d.host.loaded(c.id);
      case 'HANDOFF_CREATE':
        return this.handoffCreate(c);
      case 'HANDOFF_CLAIM':
        return this.handoffClaim(c, m.code);
      case 'LEAVE_MATCH': {
        // The seat stays in the match on Autopilot (§22.4); the session stops offering it (WELCOME.rejoin), so only
        // the token the client kept can take it back.
        this.leaveMatch(c);
        this.lobbies.release(sid);
        return;
      }
      case 'REMATCH':
        return this.rematch(c, m.matchId);
      default:
        this.error(c, 'bad_message', 'Unknown message');
        return this.strike(c, 1, 'unknown message');
    }
  }

  private reply(c: Conn, r: LobbyResult): void {
    if (!r.ok) this.error(c, r.code, r.msg);
  }

  /** The answer to a join, however long it took: a socket that closed meanwhile leaves a member who is offline. */
  private entered(c: Conn, r: LobbyResult): void {
    const sid = c.session!.id;
    if (r.ok && !this.bySession.has(sid)) this.lobbies.disconnected(sid);
    this.reply(c, r);
  }

  private leaveMatch(c: Conn): void {
    this.d.host.detach(c.id);
    if (c.session?.rec.match) this.setMatch(c.session.id, null);
  }

  /** Rematch (§3.3): a player of a finished match goes back to the lobby it came from. */
  private async rematch(c: Conn, raw: unknown): Promise<void> {
    const { host } = this.d;
    const { id: sid, rec } = c.session!;
    const matchId = str(raw, 64);
    if (!matchId) return this.strike(c, 1, 'bad rematch');
    const seat = host.seatOf(c.id);
    if (seat && seat.matchId !== matchId) return this.error(c, 'in_match', 'Leave your match first');
    const meta = await host.readMeta(matchId);
    if (!meta?.lobby || !meta.seats.some((s) => s.sessionKey === sid)) return this.error(c, 'not_found', 'That match is long over');
    if (meta.endedAt === null) return this.error(c, 'in_match', 'The match is not over yet');
    if (host.playing(meta.lobby.id)) return this.error(c, 'in_match', 'The others are already playing again');
    const here = host.present(matchId);
    const kept = meta.seats.filter((s) => here.includes(s.pid)).map((s) => ({ slot: s.slot, session: s.sessionKey, name: s.name }));
    const r = await this.lobbies.rematch(sid, rec.name, matchId, meta.lobby, kept);
    if (r.ok) this.leaveMatch(c);
    this.entered(c, r);
  }

  private async hello(c: Conn, m: Extract<ClientMsg, { t: 'HELLO' }>): Promise<void> {
    const data = dataHash();
    if (m.v !== PROTOCOL_VERSION || (typeof m.data === 'string' && m.data !== data)) {
      this.send(c, { t: 'VERSION_MISMATCH', v: PROTOCOL_VERSION, build: this.d.build, data });
      this.close(c, CLOSE.VERSION, 'Version mismatch');
      return;
    }
    c.device = DEVICES.includes(m.device) ? m.device : 'desktop';
    const s = await this.d.sessions.open(m.session, m.name);
    if (c.closed) return;
    const prev = this.bySession.get(s.id);
    c.session = s;
    this.bySession.set(s.id, c);
    // One connection per session: a stale socket (or another tab) is replaced.
    if (prev && prev !== c) this.close(prev, CLOSE.REPLACED, 'Connected again from another tab or device');

    let rejoin: RejoinInfo | null = null;
    const held = s.rec.match;
    if (held) {
      const meta = await this.d.host.readMeta(held.matchId);
      if (meta && meta.endedAt === null && meta.seats.some((seat) => seat.pid === held.pid && seat.sessionKey === s.id)) rejoin = { matchId: held.matchId, playerId: held.pid };
      else s.rec.match = null;
    }
    this.send(c, { t: 'WELCOME', session: s.key, name: s.rec.name, rejoin });
    this.d.log('conn_hello', { conn: c.id, device: c.device, session: s.id.slice(0, 12), rejoin: rejoin?.matchId ?? null, build: typeof m.build === 'string' ? m.build.slice(0, 40) : null });

    if (s.rec.lobbyId) {
      const here = this.lobbies.lobbyOf(s.id) ?? ((await this.lobbies.ensure(s.rec.lobbyId, NET.leaseWaitMs).catch(() => false)) ? this.lobbies.lobbyOf(s.id) : null);
      if (here) {
        // The awaits above can outlive the socket: only a live connection that still owns the session revives the
        // member. If this socket closed meanwhile (and none replaced it), the member grace starts now instead.
        const live = this.bySession.get(s.id);
        if (live === c && !c.closed) this.lobbies.connected(s.id);
        else if (!live) this.lobbies.disconnected(s.id);
      } else {
        s.rec.lobbyId = null;
        this.send(c, { t: 'LOBBY_LEFT', reason: 'closed' });
      }
    }
    await this.d.sessions.save(s.id, s.rec);
  }

  /** REJOIN (§22.4): the seat's current token, or the session that owns the seat. */
  private async rejoin(c: Conn, m: Extract<ClientMsg, { t: 'REJOIN' }>): Promise<void> {
    const sid = c.session!.id;
    const matchId = str(m.matchId, 64);
    const pid = typeof m.playerId === 'number' && Number.isInteger(m.playerId) && m.playerId >= 0 && m.playerId < 64 ? m.playerId : -1;
    if (!matchId || pid < 0) return this.strike(c, 1, 'bad rejoin');
    const meta = await this.openMatch(c, matchId);
    if (!meta) return;
    const seat = meta.seats.find((s) => s.pid === pid);
    const token = str(m.token, 128);
    if (!seat || !((token && hashToken(token) === seat.tokenHash) || seat.sessionKey === sid)) {
      this.strike(c, 2, 'bad token');
      return this.error(c, 'bad_token', 'That seat is not yours');
    }
    if (!(await this.seat(c, matchId, pid))) return;
    this.counters.rejoins++;
    if (meta.endedAt !== null && meta.lobby) this.lobbies.watch(sid, matchId, meta.lobby.id);
  }

  private async openMatch(c: Conn, matchId: string): Promise<MatchMeta | null> {
    let meta: MatchMeta | null;
    try {
      meta = await this.d.host.open(matchId);
    } catch (e) {
      if (e instanceof HostError) {
        this.error(c, 'unavailable', e.message);
        return null;
      }
      throw e;
    }
    if (!meta) {
      if (c.session?.rec.match?.matchId === matchId) this.setMatch(c.session.id, null);
      this.send(c, { t: 'MATCH_GONE', matchId });
    }
    return meta;
  }

  /**
   * Put a connection in its seat: a fresh token (MATCH_START), then MATCH_INIT and FULL_SYNC from the match.
   * A session that sits in a lobby leaves it (not when that lobby is the one starting this match). True once
   * the seat belongs to this session (its token rotated), even if the socket closed meanwhile.
   */
  private async seat(c: Conn, matchId: string, pid: number, leaveLobby = true): Promise<boolean> {
    const sid = c.session!.id;
    if (leaveLobby && this.lobbies.lobbyOf(sid)) this.lobbies.leave(sid, 'left');
    let token: string;
    try {
      token = await this.d.host.rotateToken(matchId, pid, sid);
    } catch (e) {
      this.seatFailed(c, matchId, e);
      return false;
    }
    // Recorded before the socket check: the seat is this session's now, and a closed socket's next
    // connection finds it in WELCOME.rejoin (the old token stopped working).
    this.setMatch(sid, { matchId, pid });
    if (c.closed) return true;
    this.send(c, { t: 'MATCH_START', matchId, playerId: pid, token });
    try {
      this.d.host.attach(matchId, c.id, pid);
    } catch (e) {
      this.seatFailed(c, matchId, e);
    }
    return true;
  }

  /**
   * A seat operation failed. 'unavailable' (the match is moving between servers): ERROR, and the session
   * keeps the seat for the retry. 'not_found' (it is over): MATCH_GONE, and the session lets go of it.
   */
  private seatFailed(c: Conn, matchId: string, e: unknown): void {
    if (!(e instanceof HostError)) throw e;
    if (e.code === 'unavailable') return this.error(c, 'unavailable', e.message);
    const sid = c.session!.id;
    if (c.session?.rec.match?.matchId === matchId) this.setMatch(sid, null);
    this.send(c, { t: 'MATCH_GONE', matchId });
  }

  private async handoffCreate(c: Conn): Promise<void> {
    const seat = this.d.host.seatOf(c.id);
    if (!seat) return this.error(c, 'invalid', 'You are not in a match');
    const rec: HandoffRec = { matchId: seat.matchId, pid: seat.pid, from: c.session!.id };
    for (let i = 0; i < 8; i++) {
      const code = newCode();
      if (await this.d.store.setIfAbsent(keys.handoff(code), JSON.stringify(rec), NET.handoffTtlMs)) {
        return this.send(c, { t: 'HANDOFF_CODE', code, expiresInMs: NET.handoffTtlMs });
      }
    }
    this.error(c, 'unavailable', 'Could not make a code, try again');
  }

  /** Continue on another device (§22.4): the code moves the seat to this session and kicks the old device. */
  private async handoffClaim(c: Conn, raw: unknown): Promise<void> {
    if (!c.codes.take(this.now())) return this.error(c, 'rate_limited', 'Too many attempts: wait a little');
    const code = normalizeCode(raw);
    const stored = code ? await this.d.store.getString(keys.handoff(code)) : null;
    if (!code || !stored) return this.error(c, 'expired', 'That code is wrong or has expired');
    const rec = JSON.parse(stored) as HandoffRec;
    // The code is spent once the seat moved: a match that is between servers keeps it for another try.
    const meta = await this.openMatch(c, rec.matchId);
    if (!meta || !(await this.seat(c, rec.matchId, rec.pid))) return;
    await this.d.store.del(keys.handoff(code));
    this.counters.handoffs++;
    const sid = c.session!.id;
    if (rec.from !== sid) {
      const prev = this.bySession.get(rec.from);
      if (prev?.session) prev.session.rec.match = null;
      await this.d.sessions.update(rec.from, (r) => {
        if (r.match?.matchId === rec.matchId) r.match = null;
      });
    }
    this.d.log('handoff', { matchId: rec.matchId, pid: rec.pid });
  }

  // ------------------------------------------------------------------------------------------ sessions
  /** A lobby message for a session (dropped if it has no connection). */
  sendToSession(session: string, msg: ServerMsg): void {
    const c = this.bySession.get(session);
    if (c) this.send(c, msg);
  }

  /** Another instance runs the session's lobby now: its connection closes so it reconnects and finds it there. */
  lobbyMoved(session: string): void {
    const c = this.bySession.get(session);
    if (c && !this.d.host.seatOf(c.id)) this.close(c, CLOSE.RESTART, 'The lobby moved to another server');
  }

  setLobby(session: string, lobbyId: string | null): void {
    this.patchSession(session, (r) => (r.lobbyId = lobbyId));
  }

  setMatch(session: string, match: SessionRec['match']): void {
    this.patchSession(session, (r) => (r.match = match));
  }

  private patchSession(session: string, fn: (r: SessionRec) => void): void {
    const c = this.bySession.get(session);
    const save = c?.session
      ? (fn(c.session.rec), this.d.sessions.save(session, c.session.rec))
      : this.d.sessions.update(session, fn);
    save.catch((e: Error) => this.d.log('store_error', { session: session.slice(0, 12), error: e.message }));
  }

  /** A lobby starts (§22.3): create the match, then seat every connected member. */
  async startMatch(req: StartRequest): Promise<void> {
    const matchId = newId('m');
    const meta: MatchMeta = {
      matchId,
      createdAt: this.now(),
      init: req.init,
      lobby: structuredClone({ ...req.lobby, chat: [] }),
      endedAt: null,
      seats: req.humans.map((h) => ({ pid: h.pid, slot: h.slot, name: h.name, sessionKey: h.session, tokenHash: '' })),
    };
    await this.d.host.create(meta, { matchId, init: req.init, humans: req.humans.map((h) => h.pid) });
    for (const h of req.humans) {
      this.setLobby(h.session, null);
      this.setMatch(h.session, { matchId, pid: h.pid });
      const c = this.bySession.get(h.session);
      if (!c || c.closed) continue;
      this.send(c, { t: 'LOBBY_LEFT', reason: 'started' });
      await this.seat(c, matchId, h.pid, false).catch((e: Error) => this.d.log('seat_error', { matchId, pid: h.pid, error: e.message }));
    }
  }
}
