// OnlineService: the page's one WebSocket to the game server (§22.2–22.4, docs/PROTOCOL.md).
//
// - HELLO with the protocol version, the data hash and the stored session key → WELCOME (or VERSION_MISMATCH:
//   the UI offers a reload). PINGs are answered at once; the server's measured RTT is kept for the HUD.
// - Lobby messages update an immutable state object that React reads with useSyncExternalStore.
// - Match seats: MATCH_START stores the reconnect token (net/session.ts) and remembers the seat; after every
//   WELCOME the service sends REJOIN for it, so a dropped socket, a redeploy (close 1012) or a reload puts the
//   player back without UI involvement. Binary match frames go to the attached frame consumer (the
//   RemoteTransport); frames that arrive before it attaches are buffered from the last MATCH_INIT.
// - Reconnects use the §22.4 backoff (0.5, 1, 2, 4, then every 5 s). While waiting, a cheap /healthz probe
//   every NET.reconnectProbeMs (and the browser's `online` / `visibilitychange` events) cut the wait short, so a
//   client whose network comes back is in control again within ~1–2 s instead of up to 5.
// - A link that has been silent for NET.pingTimeoutMs (the server pings every 2 s) is dropped and reconnected.
import { NET } from '@fallpoint/shared/data/net';
import type { LobbySettings } from '@fallpoint/shared';
import {
  CLOSE,
  MSG,
  PROTOCOL_VERSION,
  type ClientMsg,
  type DeviceKind,
  type ErrorCode,
  type HostAction,
  type LobbyFaction,
  type LobbyRow,
  type LobbyState,
  type QuickMode,
  type RejoinInfo,
  type ServerMsg,
} from '@fallpoint/shared/net/protocol';
import { dataHash } from '@fallpoint/shared/net/version';
import { browserStorage, clearStoredMatch, httpOrigin, loadSessionKey, loadStoredMatch, rejoinable, saveSessionKey, saveStoredMatch, type StorageLike, type StoredMatch } from './session';

export type LinkState =
  /** Not connected yet (no online screen opened). */
  | 'idle'
  /** First connection attempt in progress. */
  | 'connecting'
  /** WELCOME received. */
  | 'online'
  /** The link dropped: retrying with backoff. */
  | 'reconnecting'
  /** VERSION_MISMATCH: this build can't talk to the server (reload). */
  | 'outdated'
  /** Another tab or device took this session or seat (close 4001): no automatic retry. */
  | 'replaced'
  /** Kicked for abuse (close 4002). */
  | 'kicked'
  /** Closed on purpose. */
  | 'closed';

export type LobbyLeftReason = Extract<ServerMsg, { t: 'LOBBY_LEFT' }>['reason'];

export interface OnlineState {
  link: LinkState;
  /** Failed attempts since the link was last online. */
  attempts: number;
  /** When the next reconnect attempt is due (wall ms), or null. */
  retryAt: number | null;
  /** Round trip measured by the server (ms), 0 until known. */
  rtt: number;
  session: string | null;
  name: string;
  /** WELCOME.rejoin: a running match this session holds a seat in. */
  rejoin: RejoinInfo | null;
  lobby: LobbyState | null;
  /** Why we last left a lobby (cleared when another lobby state arrives, or the match it started). */
  lobbyLeft: LobbyLeftReason | null;
  lobbies: LobbyRow[] | null;
  /** Our seat (the last MATCH_START), kept across reconnects; null when not in a match. */
  match: { matchId: string; playerId: number } | null;
  /** LOADING (§3): the players whose screens the clock of our match still waits for. Null once it runs. */
  loading: number[] | null;
  /** True while a REJOIN for `match` (or the stored seat) is in flight. */
  rejoining: boolean;
  /** At the results of a match: who waits in its lobby for a rematch (§3.3). */
  rematch: { matchId: string; names: string[] } | null;
  /** The match we asked to go back from to its lobby, until the server answers. */
  rematching: string | null;
  /** MATCH_GONE for the match we were in or asked for. */
  gone: string | null;
  handoff: { code: string; expiresAt: number } | null;
  error: { code: ErrorCode; msg: string; at: number } | null;
  warning: string | null;
  /** SERVER_MOVING received: the server restarts; the client reconnects on its own. */
  moving: boolean;
  /** The server's versions when ours is outdated. */
  outdated: { v: number; build: string; data: string } | null;
}

export interface OnlineOptions {
  url: string;
  /** Nickname for HELLO (settings.playerName). */
  name: () => string;
  device: () => DeviceKind;
  build?: string;
  /** Test seams. */
  WebSocketImpl?: typeof WebSocket;
  now?: () => number;
  storage?: StorageLike | null;
  /** /healthz probe while reconnecting (null = off). */
  fetchImpl?: typeof fetch | null;
  /** Listen to window `online` / `offline` / `visibilitychange` / `pagehide` (browser only). */
  browserEvents?: boolean;
}

/** A connection attempt that hasn't opened by then is abandoned (dead networks can hang a TCP connect). */
export const CONNECT_TIMEOUT_MS = 4000;
/** Frames buffered while no RemoteTransport is attached (from the last MATCH_INIT). */
const MAX_BUFFERED_FRAMES = 600;
/** Refresh the stored seat's savedAt this often while connected (it approximates the disconnect time). */
const SAVE_EVERY_MS = 10_000;
const LOBBY_CHAT_KEEP = 50;

type Fn<T> = (v: T) => void;

export class OnlineService {
  readonly url: string;
  private readonly opts: OnlineOptions;
  private readonly WS: typeof WebSocket;
  private readonly now: () => number;
  private readonly store: StorageLike | null;
  private ws: WebSocket | null = null;
  private st: OnlineState;
  private readonly listeners = new Set<() => void>();
  private readonly msgFns = new Set<Fn<ServerMsg>>();
  private frameFn: Fn<Uint8Array> | null = null;
  private frameBuf: Uint8Array[] = [];
  private frameOverflow = false;
  /** The seat to be in: REJOIN after every WELCOME while set. */
  private want: StoredMatch | null = null;
  /** Our lobby started a match and MATCH_START hasn't arrived yet: a reconnect takes the offered seat at once. */
  private expectSeat = false;
  /** The screen that shows our match is built. */
  private built = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private rejoinRetry: ReturnType<typeof setTimeout> | null = null;
  private rejoinAttempts = 0;
  private probing = false;
  private lastRecv = 0;
  private lastSave = 0;
  private closing = false;
  private readonly detachBrowser: (() => void) | null = null;
  /** Bytes received (for the bandwidth readout, §22.6). */
  bytesIn = 0;

  constructor(opts: OnlineOptions) {
    this.opts = opts;
    this.url = opts.url;
    this.WS = opts.WebSocketImpl ?? WebSocket;
    this.now = opts.now ?? (() => Date.now());
    this.store = opts.storage !== undefined ? opts.storage : browserStorage();
    this.st = {
      link: 'idle',
      attempts: 0,
      retryAt: null,
      rtt: 0,
      session: loadSessionKey(this.store),
      name: opts.name(),
      rejoin: null,
      lobby: null,
      lobbyLeft: null,
      lobbies: null,
      match: null,
      loading: null,
      rejoining: false,
      rematch: null,
      rematching: null,
      gone: null,
      handoff: null,
      error: null,
      warning: null,
      moving: false,
      outdated: null,
    };
    if (opts.browserEvents && typeof window !== 'undefined') this.detachBrowser = this.listenBrowser();
  }

  // ------------------------------------------------------------------------------------------ state (React)
  get state(): OnlineState {
    return this.st;
  }

  /** useSyncExternalStore subscribe. */
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): OnlineState => this.st;

  private set(patch: Partial<OnlineState>): void {
    this.st = { ...this.st, ...patch };
    for (const fn of [...this.listeners]) fn();
  }

  /** Every JSON message from the server (after the service has handled it). */
  onMessage(fn: Fn<ServerMsg>): () => void {
    this.msgFns.add(fn);
    return () => this.msgFns.delete(fn);
  }

  /**
   * Attach the match frame consumer (one at a time). Frames buffered since the last MATCH_INIT are replayed into
   * it synchronously; if the buffer overflowed, a REJOIN asks the server for a fresh MATCH_INIT + FULL_SYNC.
   */
  attachFrames(fn: Fn<Uint8Array>): () => void {
    this.frameFn = fn;
    const buf = this.frameBuf;
    this.frameBuf = [];
    if (this.frameOverflow) {
      this.frameOverflow = false;
      this.resync();
    } else for (const f of buf) if (this.frameFn === fn) fn(f);
    return () => {
      if (this.frameFn === fn) this.frameFn = null;
    };
  }

  /** Wall time of the last frame or message received (ms). */
  get lastReceived(): number {
    return this.lastRecv;
  }

  get connected(): boolean {
    return this.st.link === 'online';
  }

  // ------------------------------------------------------------------------------------------ connection
  /** Open the connection if it isn't (idempotent). After 'replaced' / 'kicked' / 'closed' this reconnects. */
  connect(): void {
    if (this.st.link === 'outdated') return;
    if (this.ws) return;
    this.closing = false;
    this.clearRetry();
    this.open();
  }

  /** Close for good (tests, page teardown). */
  close(): void {
    this.closing = true;
    this.clearRetry();
    this.stopWatch();
    if (this.rejoinRetry) clearTimeout(this.rejoinRetry);
    this.rejoinRetry = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) this.shut(ws);
    this.detachBrowser?.();
    this.set({ link: 'closed', retryAt: null });
  }

  /** Drop the socket as if the network failed (tests; the browser's `offline` event). Reconnects with backoff. */
  drop(reason = 'dropped'): void {
    const ws = this.ws;
    if (!ws) return;
    this.lost(ws, 1006, reason);
  }

  private open(): void {
    const ws = new this.WS(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.lastRecv = this.now();
    this.set({ link: this.st.attempts > 0 || this.st.link === 'reconnecting' ? 'reconnecting' : 'connecting', retryAt: null });
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && ws.readyState !== 1) this.lost(ws, 1006, 'connect timeout');
    }, CONNECT_TIMEOUT_MS);
    ws.onopen = () => {
      if (this.ws !== ws) return;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.connectTimer = null;
      this.lastRecv = this.now();
      const hello: ClientMsg = {
        t: 'HELLO',
        v: PROTOCOL_VERSION,
        build: this.opts.build ?? 'dev',
        data: dataHash(),
        device: this.opts.device(),
        name: this.opts.name(),
        ...(this.st.session ? { session: this.st.session } : {}),
      };
      ws.send(JSON.stringify(hello));
      this.startWatch();
    };
    ws.onmessage = (e: MessageEvent) => {
      if (this.ws !== ws) return;
      this.lastRecv = this.now();
      if (typeof e.data === 'string') {
        this.bytesIn += e.data.length;
        this.onText(e.data);
      } else if (e.data instanceof ArrayBuffer) {
        this.bytesIn += e.data.byteLength;
        this.onBinary(new Uint8Array(e.data));
      }
    };
    ws.onclose = (e: CloseEvent) => {
      if (this.ws !== ws) return;
      this.lost(ws, e.code, e.reason);
    };
    ws.onerror = () => {
      // 'close' follows.
    };
  }

  /** Detach handlers and close a socket without waiting for its close handshake. */
  private shut(ws: WebSocket): void {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      if (ws.readyState === 0 || ws.readyState === 1) ws.close(1000);
    } catch {
      // already closing
    }
  }

  private lost(ws: WebSocket, code: number, reason: string): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.shut(ws);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    this.stopWatch();
    if (this.rejoinRetry) clearTimeout(this.rejoinRetry);
    this.rejoinRetry = null;
    if (this.closing) return this.set({ link: 'closed' });
    if (code === CLOSE.VERSION || this.st.link === 'outdated') return this.set({ link: 'outdated', rejoining: false });
    if (code === CLOSE.REPLACED) {
      // Another tab or device has this session (or claimed the seat with a handoff code).
      this.want = null;
      return this.set({ link: 'replaced', rejoining: false, error: { code: 'invalid', msg: reason || 'Connected from another tab or device', at: this.now() } });
    }
    if (code === CLOSE.KICKED) return this.set({ link: 'kicked', rejoining: false, error: { code: 'invalid', msg: reason || 'Disconnected by the server', at: this.now() } });
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    const backoff = NET.reconnectBackoffMs;
    const delay = backoff[Math.min(this.st.attempts, backoff.length - 1)];
    const at = this.now() + delay;
    this.set({ link: 'reconnecting', attempts: this.st.attempts + 1, retryAt: at });
    this.clearRetry();
    this.retryTimer = setTimeout(() => this.retryNow(), delay);
    if (this.opts.fetchImpl !== null && delay > NET.reconnectProbeMs) {
      this.probeTimer = setInterval(() => this.probe(), NET.reconnectProbeMs);
    }
  }

  /** Skip the rest of the backoff (network back, tab visible again, probe answered). */
  retryNow(): void {
    if (this.ws || this.closing || this.st.link !== 'reconnecting') return;
    this.clearRetry();
    this.open();
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.retryTimer = null;
    this.probeTimer = null;
  }

  private probe(): void {
    const f = this.opts.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    if (!f || this.probing || this.ws) return;
    this.probing = true;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = setTimeout(() => ctrl?.abort(), Math.max(200, NET.reconnectProbeMs - 100));
    f(`${httpOrigin(this.url)}/healthz`, { cache: 'no-store', signal: ctrl?.signal })
      .then((r) => {
        if (r.ok) this.retryNow();
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(t);
        this.probing = false;
      });
  }

  /** Silence watchdog: the server pings every 2 s, so NET.pingTimeoutMs without any data means the link is dead. */
  private startWatch(): void {
    this.stopWatch();
    this.watchTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws) return;
      const now = this.now();
      if (now - this.lastRecv > NET.pingTimeoutMs) this.lost(ws, 1006, 'timeout');
      else if (this.st.match && this.st.link === 'online' && now - this.lastSave >= SAVE_EVERY_MS) this.touchStored();
    }, 1000);
  }

  private stopWatch(): void {
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
  }

  private listenBrowser(): () => void {
    const onOnline = () => this.retryNow();
    const onOffline = () => this.drop('offline');
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (this.st.link === 'reconnecting') this.retryNow();
      // A phone that slept may hold a socket the server already closed: the watchdog catches it within 1 s.
    };
    const onHide = () => {
      if (this.st.match && this.st.link === 'online') this.touchStored();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onHide);
    };
  }

  // ------------------------------------------------------------------------------------------ sending
  /** Send a JSON message; false if the link isn't up. */
  send(msg: ClientMsg): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 || this.st.link !== 'online') return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  /** Send a binary frame (CMD); false if the link isn't up or no seat is held. */
  sendBinary(bytes: Uint8Array): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 || this.st.link !== 'online' || !this.st.match || this.st.rejoining) return false;
    ws.send(bytes);
    return true;
  }

  // ------------------------------------------------------------------------------------------ receiving
  private onText(text: string): void {
    let m: ServerMsg;
    try {
      m = JSON.parse(text) as ServerMsg;
    } catch {
      return;
    }
    if (!m || typeof m !== 'object' || typeof (m as { t?: unknown }).t !== 'string') return;
    this.handle(m);
    for (const fn of [...this.msgFns]) fn(m);
  }

  private handle(m: ServerMsg): void {
    const now = this.now();
    switch (m.t) {
      case 'WELCOME': {
        saveSessionKey(m.session, this.store);
        // (The news about a rematch stopped with the old connection.)
        this.set({ link: 'online', attempts: 0, retryAt: null, session: m.session, name: m.name, rejoin: m.rejoin, rematch: null, moving: false, warning: null });
        if (this.st.rematching) this.send({ t: 'REMATCH', matchId: this.st.rematching });
        else if (this.want) this.sendRejoin();
        else if (this.expectSeat && m.rejoin) this.rejoinOffered();
        break;
      }
      case 'VERSION_MISMATCH':
        this.want = null;
        this.set({ link: 'outdated', outdated: { v: m.v, build: m.build, data: m.data }, rejoining: false });
        break;
      case 'PING':
        this.ws?.send(JSON.stringify({ t: 'PONG', n: m.n } satisfies ClientMsg));
        if (m.rtt > 0 && m.rtt !== this.st.rtt) this.set({ rtt: m.rtt });
        break;
      case 'ERROR':
        if (this.st.rejoining && (m.code === 'unavailable' || m.code === 'rate_limited')) this.retryRejoin();
        else if (this.st.rejoining && (m.code === 'bad_token' || m.code === 'expired')) this.giveUpSeat(this.want?.matchId ?? null);
        this.set({ error: { code: m.code, msg: m.msg, at: now }, rematching: null });
        break;
      case 'WARNING':
        this.set({ warning: m.msg });
        break;
      case 'LOBBY_LIST':
        this.set({ lobbies: m.lobbies });
        break;
      case 'LOBBY_STATE':
        if (this.st.rematching) this.dropSeat();
        // In a match already: a last word from the lobby that started it.
        if (this.st.match) break;
        this.expectSeat = false;
        this.set({ lobby: m.lobby, lobbyLeft: null });
        break;
      case 'REMATCH':
        this.set({ rematch: m.names.length ? { matchId: m.matchId, names: m.names } : null });
        break;
      case 'LOBBY_CHAT': {
        const l = this.st.lobby;
        if (l) this.set({ lobby: { ...l, chat: [...l.chat, m.line].slice(-LOBBY_CHAT_KEEP) } });
        break;
      }
      case 'LOBBY_LEFT':
        this.expectSeat = m.reason === 'started';
        this.set({ lobby: null, lobbyLeft: m.reason });
        break;
      case 'MATCH_START': {
        this.expectSeat = false;
        this.want = { matchId: m.matchId, playerId: m.playerId, token: m.token, serverUrl: this.url, savedAt: now };
        saveStoredMatch(this.want, this.store);
        this.lastSave = now;
        this.rejoinAttempts = 0;
        const same = this.st.match?.matchId === m.matchId;
        // A new stream starts: frames buffered for another match are useless.
        if (!same) this.frameBuf = [];
        this.built &&= same;
        this.set({
          match: { matchId: m.matchId, playerId: m.playerId },
          loading: same ? this.st.loading : null,
          rejoining: false,
          rematch: null,
          rematching: null,
          gone: null,
          rejoin: null,
          lobby: null,
          lobbyLeft: null,
          handoff: null,
        });
        break;
      }
      case 'MATCH_LOADING':
        if (this.st.match?.matchId !== m.matchId) break;
        this.set({ loading: m.waiting.length ? m.waiting : null });
        this.sayLoaded();
        break;
      case 'HANDOFF_CODE':
        this.set({ handoff: { code: m.code, expiresAt: now + m.expiresInMs } });
        break;
      case 'SERVER_MOVING':
        this.set({ moving: true });
        break;
      case 'MATCH_GONE':
        if (this.st.match?.matchId === m.matchId || this.want?.matchId === m.matchId || this.st.rejoin?.matchId === m.matchId) this.giveUpSeat(m.matchId);
        break;
    }
  }

  private onBinary(bytes: Uint8Array): void {
    if (!bytes.length) return;
    // Frames only belong to the seat announced by the last MATCH_START.
    if (!this.st.match) return;
    if (this.frameFn) {
      this.frameFn(bytes);
      return;
    }
    if (bytes[0] === MSG.MATCH_INIT) {
      this.frameBuf = [bytes];
      this.frameOverflow = false;
    } else if (this.frameBuf.length >= MAX_BUFFERED_FRAMES) {
      this.frameBuf = [];
      this.frameOverflow = true;
    } else if (this.frameBuf.length > 0) this.frameBuf.push(bytes);
  }

  // ------------------------------------------------------------------------------------------ match seats
  /** Take a stored seat back (Rejoin banner, reload, auto-rejoin): connects if needed, then REJOIN. */
  rejoin(seat: StoredMatch): void {
    this.want = { ...seat, left: false };
    saveStoredMatch(this.want, this.store);
    this.set({ gone: null, rejoining: true });
    if (this.st.link === 'online') this.sendRejoin();
    else this.connect();
  }

  /**
   * After a reload: take the stored seat back if it is recent (§22.4: auto-rejoin within 10 min) and the player
   * didn't leave it on purpose. True if a rejoin started.
   */
  resumeStored(): boolean {
    const stored = loadStoredMatch(this.store);
    if (!rejoinable(stored, this.now(), this.url) || stored.left) return false;
    this.rejoin(stored);
    return true;
  }

  /** The stored seat the Rejoin banner offers (recent enough, from this server), or null. */
  storedSeat(): StoredMatch | null {
    const stored = loadStoredMatch(this.store);
    return rejoinable(stored, this.now(), this.url) ? stored : null;
  }

  /** WELCOME.rejoin offers a seat this session owns (no token needed: the server checks the session). */
  rejoinOffered(): void {
    const r = this.st.rejoin;
    if (!r) return;
    const stored = loadStoredMatch(this.store);
    const token = stored && stored.matchId === r.matchId && stored.playerId === r.playerId ? stored.token : '';
    this.rejoin({ matchId: r.matchId, playerId: r.playerId, token, serverUrl: this.url, savedAt: this.now() });
  }

  /** The screen that shows our match is built (LOADING, §3): the server hears of it as long as it waits for us. */
  loaded(): void {
    this.built = true;
    this.sayLoaded();
  }

  /** The clock of our match runs (its frames say so: a match restored in the middle of LOADING doesn't wait again). */
  clockRuns(): void {
    if (this.st.loading) this.set({ loading: null });
  }

  private sayLoaded(): void {
    const { match, loading } = this.st;
    if (this.built && match && loading?.includes(match.playerId)) this.send({ t: 'LOADED' });
  }

  /** Ask the server for a fresh MATCH_INIT + FULL_SYNC of the seat we hold. */
  resync(): void {
    if (!this.want && this.st.match) {
      const s = loadStoredMatch(this.store);
      if (s && s.matchId === this.st.match.matchId) this.want = s;
    }
    if (this.want && this.st.link === 'online') this.sendRejoin();
  }

  private sendRejoin(): void {
    const w = this.want;
    if (!w) return;
    this.set({ rejoining: true });
    this.send({ t: 'REJOIN', matchId: w.matchId, playerId: w.playerId, token: w.token });
  }

  /** ERROR unavailable while rejoining: the match is moving between instances; try again with the backoff. */
  private retryRejoin(): void {
    if (this.rejoinRetry) return;
    const backoff = NET.reconnectBackoffMs;
    const delay = backoff[Math.min(this.rejoinAttempts++, backoff.length - 1)];
    this.rejoinRetry = setTimeout(() => {
      this.rejoinRetry = null;
      if (this.want && this.st.link === 'online') this.sendRejoin();
    }, delay);
  }

  private giveUpSeat(matchId: string | null): void {
    this.want = null;
    const stored = loadStoredMatch(this.store);
    if (stored && (matchId === null || stored.matchId === matchId)) clearStoredMatch(this.store);
    this.noMatch({ gone: matchId ?? this.st.match?.matchId ?? 'unknown' });
  }

  /** Leave the running match (the base keeps going on Autopilot): the banner may still offer Rejoin. */
  leaveMatch(): void {
    this.send({ t: 'LEAVE_MATCH' });
    const stored = loadStoredMatch(this.store);
    if (stored) saveStoredMatch({ ...stored, left: true, savedAt: this.now() }, this.store);
    this.want = null;
    this.noMatch({ rematch: null, rematching: null });
  }

  /** Forget a seat for good (match over, "Forget" on the banner). */
  forgetMatch(): void {
    this.send({ t: 'LEAVE_MATCH' });
    this.dropSeat();
  }

  /**
   * Rematch (§3.3): from the results of a match back to its lobby. LOBBY_STATE follows, or an ERROR. Without a
   * connection it is asked as soon as there is one.
   */
  rematch(matchId: string): void {
    this.set({ rematching: matchId, error: null, warning: null });
    this.send({ t: 'REMATCH', matchId });
  }

  private dropSeat(): void {
    clearStoredMatch(this.store);
    this.want = null;
    this.noMatch({ gone: null, rematch: null, rematching: null });
  }

  private noMatch(patch: Partial<OnlineState> = {}): void {
    this.frameBuf = [];
    this.built = false;
    this.set({ match: null, loading: null, rejoining: false, rejoin: null, handoff: null, ...patch });
  }

  /** Clear a MATCH_GONE notice once the UI has shown it. */
  clearGone(): void {
    if (this.st.gone) this.set({ gone: null });
  }

  private touchStored(): void {
    const stored = loadStoredMatch(this.store);
    if (!stored || !this.st.match || stored.matchId !== this.st.match.matchId) return;
    this.lastSave = this.now();
    saveStoredMatch({ ...stored, savedAt: this.lastSave }, this.store);
  }

  // ------------------------------------------------------------------------------------------ handoff
  createHandoff(): boolean {
    return this.send({ t: 'HANDOFF_CREATE' });
  }

  /** Claim a seat shown on another device: MATCH_START follows on success, ERROR expired otherwise. */
  claimHandoff(code: string): boolean {
    this.want = null;
    return this.send({ t: 'HANDOFF_CLAIM', code });
  }

  // ------------------------------------------------------------------------------------------ lobbies
  setName(name: string): void {
    this.set({ name });
    this.send({ t: 'SET_NAME', name });
  }

  listLobbies(): boolean {
    return this.send({ t: 'LOBBY_LIST' });
  }

  createLobby(name: string, settings?: Partial<LobbySettings>, password?: string): boolean {
    return this.send({ t: 'LOBBY_CREATE', name, ...(settings ? { settings } : {}), ...(password ? { password } : {}) });
  }

  /** Quick Play (§22.3): the server seats us in a filling lobby of that mode (LOBBY_STATE follows). */
  quickPlay(mode: QuickMode): boolean {
    return this.send({ t: 'QUICK_PLAY', mode });
  }

  joinLobby(code: string, password?: string): boolean {
    return this.send({ t: 'LOBBY_JOIN', code, ...(password ? { password } : {}) });
  }

  leaveLobby(): void {
    this.send({ t: 'LOBBY_LEAVE' });
    if (this.st.lobby) this.set({ lobby: null, lobbyLeft: 'left' });
  }

  setSlot(change: { faction?: LobbyFaction; color?: number; team?: number }): boolean {
    return this.send({ t: 'LOBBY_SLOT', ...change });
  }

  setReady(ready: boolean): boolean {
    return this.send({ t: 'LOBBY_READY', ready });
  }

  lobbyChat(text: string): boolean {
    return this.send({ t: 'LOBBY_CHAT', text });
  }

  host(action: HostAction): boolean {
    return this.send({ t: 'LOBBY_HOST', ...action } as ClientMsg);
  }

  clearError(): void {
    if (this.st.error || this.st.warning) this.set({ error: null, warning: null });
  }
}
