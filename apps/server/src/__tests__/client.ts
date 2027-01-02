// A headless test client (§25.2 "headless bot clients"): speaks the real protocol over a WebSocket, answers
// PINGs, decodes MATCH_INIT, FULL_SYNC and SNAPSHOT frames, and lets tests wait for messages.
import WebSocket from 'ws';
import type { Command } from '@fallpoint/shared';
import { decodeMatchInit, type MatchInitPayload } from '@fallpoint/shared/net/matchinit';
import { encodeCommands, MSG, PROTOCOL_VERSION, type ClientMsg, type LobbyState, type ServerMsg } from '@fallpoint/shared/net/protocol';
import { SnapshotDecoder } from '@fallpoint/shared/net/snapshot';
import { dataHash } from '@fallpoint/shared/net/version';
import type { ViewSnapshot } from '@fallpoint/shared/net/view';

type Msg<T extends ServerMsg['t']> = Extract<ServerMsg, { t: T }>;

export interface Frame {
  kind: 'init' | 'full' | 'delta';
  tick: number;
  ack: number;
  at: number;
}

export class TestClient {
  readonly msgs: ServerMsg[] = [];
  readonly frames: Frame[] = [];
  init: MatchInitPayload | null = null;
  view: ViewSnapshot | null = null;
  closed: { code: number; reason: string } | null = null;
  session: string | null = null;
  seq = 1;
  private decoder = new SnapshotDecoder();
  private waiters: (() => void)[] = [];
  answerPings = true;
  /** Say LOADED as soon as a match arrives, as if the view of it took no time to build. */
  loadsAtOnce = true;

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data, isBinary) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (isBinary) this.onFrame(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));
      else {
        const msg = JSON.parse(buf.toString('utf8')) as ServerMsg;
        if (msg.t === 'PING' && this.answerPings) this.send({ t: 'PONG', n: msg.n });
        this.msgs.push(msg);
      }
      this.wake();
    });
    ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      this.wake();
    });
    ws.on('error', () => {});
  }

  /** Open a socket and say HELLO; resolves with the client once WELCOME (or a refusal) arrives. */
  static async connect(url: string, hello: Partial<Extract<ClientMsg, { t: 'HELLO' }>> = {}): Promise<TestClient> {
    const ws = new WebSocket(url);
    await new Promise<void>((res, rej) => {
      ws.once('open', () => res());
      ws.once('error', rej);
    });
    const c = new TestClient(ws);
    c.send({ t: 'HELLO', v: PROTOCOL_VERSION, build: 'test', data: dataHash(), device: 'desktop', ...hello });
    await c.until('welcome', () => c.msgs.some((m) => m.t === 'WELCOME' || m.t === 'VERSION_MISMATCH') || c.closed !== null);
    const w = c.last('WELCOME');
    if (w) c.session = w.session;
    return c;
  }

  private onFrame(bytes: Uint8Array): void {
    const at = performance.now();
    if (bytes[0] === MSG.MATCH_INIT) {
      this.init = decodeMatchInit(bytes);
      this.decoder = new SnapshotDecoder();
      this.frames.push({ kind: 'init', tick: -1, ack: 0, at });
      if (this.loadsAtOnce) this.send({ t: 'LOADED' });
      return;
    }
    const { view, ack, full } = this.decoder.decode(bytes);
    this.view = view;
    this.frames.push({ kind: full ? 'full' : 'delta', tick: view.tick, ack, at });
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  send(msg: ClientMsg | Record<string, unknown>): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  sendRaw(data: string | Uint8Array): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(data);
  }

  /** A CMD frame; returns the seq of its first command. */
  commands(cmds: Command[]): number {
    const seq = this.seq;
    this.sendRaw(encodeCommands(seq, cmds));
    this.seq += cmds.length;
    return seq;
  }

  last<T extends ServerMsg['t']>(t: T): Msg<T> | undefined {
    for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === t) return this.msgs[i] as Msg<T>;
    return undefined;
  }

  count<T extends ServerMsg['t']>(t: T, pred: (m: Msg<T>) => boolean = () => true): number {
    return this.msgs.filter((m) => m.t === t && pred(m as Msg<T>)).length;
  }

  /** Wait for a condition re-checked on every message (or every 50 ms). */
  async until(what: string, cond: () => boolean, ms = 8000): Promise<void> {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) {
        const kinds = this.msgs.map((m) => m.t).filter((t) => t !== 'PING');
        throw new Error(`timed out waiting for ${what}; messages: ${kinds.join(',')}; frames: ${this.frames.map((f) => f.kind).slice(-6).join(',')} (${this.frames.length}); closed: ${JSON.stringify(this.closed)}`);
      }
      await new Promise<void>((res) => {
        const t = setTimeout(res, 50);
        this.waiters.push(() => {
          clearTimeout(t);
          res();
        });
      });
    }
  }

  /** Wait for the next message of a type (after the ones already received) matching `pred`. */
  async next<T extends ServerMsg['t']>(t: T, pred: (m: Msg<T>) => boolean = () => true, ms = 8000): Promise<Msg<T>> {
    const from = this.msgs.length;
    let found: Msg<T> | undefined;
    await this.until(t, () => {
      for (let i = from; i < this.msgs.length && !found; i++) if (this.msgs[i].t === t && pred(this.msgs[i] as Msg<T>)) found = this.msgs[i] as Msg<T>;
      return found !== undefined;
    }, ms);
    return found!;
  }

  /** Wait for any message of a type matching `pred`, including ones already received. */
  async seen<T extends ServerMsg['t']>(t: T, pred: (m: Msg<T>) => boolean = () => true, ms = 8000): Promise<Msg<T>> {
    let found: Msg<T> | undefined;
    await this.until(t, () => (found = this.msgs.find((m) => m.t === t && pred(m as Msg<T>)) as Msg<T> | undefined) !== undefined, ms);
    return found!;
  }

  /** Wait until the latest lobby state matches `pred` (other members' changes arrive at any time). */
  async state(pred: (l: LobbyState) => boolean, ms = 8000): Promise<LobbyState> {
    await this.until('lobby state', () => {
      const l = this.last('LOBBY_STATE');
      return l !== undefined && pred(l.lobby);
    }, ms);
    return this.last('LOBBY_STATE')!.lobby;
  }

  /** Wait until the match stream is in sync: a MATCH_INIT followed by a FULL_SYNC (already or soon). */
  async synced(ms = 8000): Promise<Frame> {
    let full: Frame | undefined;
    await this.until('MATCH_INIT + FULL_SYNC', () => {
      let i = this.frames.length - 1;
      while (i >= 0 && this.frames[i].kind !== 'init') i--;
      full = i >= 0 ? this.frames.slice(i).find((f) => f.kind === 'full') : undefined;
      return full !== undefined;
    }, ms);
    return full!;
  }

  /** Wait until `n` more frames of a kind arrive. */
  async frameCount(kind: Frame['kind'], n: number, ms = 8000): Promise<Frame> {
    const from = this.frames.filter((f) => f.kind === kind).length;
    await this.until(`${n} ${kind} frames`, () => this.frames.filter((f) => f.kind === kind).length >= from + n, ms);
    return this.frames.filter((f) => f.kind === kind).at(-1)!;
  }

  close(): void {
    this.ws.close();
  }

  /** Drop the connection without a close handshake (a network cut). */
  cut(): void {
    this.ws.terminate();
  }
}
