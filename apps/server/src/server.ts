// One game server instance (§22.1 MVP topology): Express serves the built client and the HTTP endpoints,
// the same HTTP server takes WebSockets at /ws, and the match host, lobbies and sessions share one store.
// index.ts runs one from the environment; tests run several in one process to rehearse redeploys.
import express, { type Request, type Response } from 'express';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { NET } from '@fallpoint/shared/data/net';
import { CLOSE, PROTOCOL_VERSION } from '@fallpoint/shared/net/protocol';
import { dataHash } from '@fallpoint/shared/net/version';
import type { ServerConfig } from './config';
import { Gateway } from './gateway/gateway';
import { LobbyManager, type LobbyTiming } from './lobby/lobbies';
import type { LogFn } from './log';
import { MatchHost } from './match/host';
import { DEFAULT_RUNNER_CONFIG, type RunnerConfig } from './match/runner';
import type { Store } from './persist/store';
import { Sessions } from './sessions';

export interface GameServerOptions {
  config: ServerConfig;
  store: Store;
  log: LogFn;
  /** Built client to serve (production); null = API and WebSockets only. */
  clientDist?: string | null;
  runner?: Partial<RunnerConfig>;
  lobbyTiming?: Partial<LobbyTiming>;
}

export class GameServer {
  readonly app = express();
  readonly http: Server;
  readonly wss: WebSocketServer;
  readonly host: MatchHost;
  readonly lobbies: LobbyManager;
  readonly gateway: Gateway;
  readonly sessions: Sessions;
  private ready = false;
  private draining = false;
  private readonly startedAt = Date.now();

  constructor(private readonly o: GameServerOptions) {
    const { config, store, log } = o;
    this.sessions = new Sessions(store);
    this.host = new MatchHost({
      store,
      instanceId: config.instanceId,
      mode: config.workerPath ? 'thread' : 'inline',
      workerPath: config.workerPath ?? undefined,
      maxMatches: config.maxMatches,
      runner: { ...DEFAULT_RUNNER_CONFIG, snapshotIntervalMs: config.snapshotIntervalSec * 1000, ...o.runner },
      sendFrame: (conn, bytes) => this.gateway.sendFrame(conn, bytes),
      sendMessage: (conn, msg) => this.gateway.sendMessage(conn, msg),
      dropConn: (conn, code, reason, matchId) => this.gateway.dropConn(conn, code, reason, matchId),
      log,
    });
    this.gateway = new Gateway({ host: this.host, lobbies: () => this.lobbies, sessions: this.sessions, store, log, build: config.build });
    this.lobbies = new LobbyManager({
      store,
      instanceId: config.instanceId,
      production: config.production,
      log,
      timing: o.lobbyTiming,
      send: (session, msg) => this.gateway.sendToSession(session, msg),
      setLobby: (session, id) => this.gateway.setLobby(session, id),
      moved: (session) => this.gateway.lobbyMoved(session),
      start: (req) => this.gateway.startMatch(req),
    });
    this.routes();
    this.http = createServer(this.app);
    this.wss = new WebSocketServer({ server: this.http, path: '/ws', maxPayload: NET.maxClientFrameBytes });
    this.wss.on('connection', (ws, req) => {
      if (this.draining) return ws.close(CLOSE.RESTART, 'Server restarting');
      this.gateway.accept(ws, clientIp(req));
    });
  }

  get isReady(): boolean {
    return this.ready && !this.draining;
  }

  private routes(): void {
    const { app } = this;
    const { config } = this.o;
    app.disable('x-powered-by');
    // 200 only once ready, including matches restored at startup (§22.5); 503 from the first SIGTERM.
    app.get('/healthz', (_req, res) => {
      res.status(this.isReady ? 200 : 503).send(this.isReady ? 'ok' : this.draining ? 'draining' : 'starting');
    });
    app.get('/api/version', (_req, res) => {
      res.json({ protocol: PROTOCOL_VERSION, data: dataHash(), build: config.build });
    });
    app.get('/admin/status', (req: Request, res: Response) => {
      const auth = req.get('authorization') ?? '';
      if (!config.adminToken || auth !== `Bearer ${config.adminToken}`) {
        res.status(config.adminToken ? 401 : 404).json({ error: config.adminToken ? 'unauthorized' : 'disabled' });
        return;
      }
      const mem = process.memoryUsage();
      res.json({
        instance: config.instanceId,
        build: config.build,
        uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
        ready: this.isReady,
        draining: this.draining,
        store: this.o.store.kind,
        matchThreads: Boolean(config.workerPath),
        activeMatches: this.host.count,
        matches: this.host.status(),
        lobbies: this.lobbies.count,
        gateway: this.gateway.stats,
        memoryMb: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
      });
    });
    const dist = this.o.clientDist;
    if (dist) {
      app.use(express.static(dist, { maxAge: '1h', index: 'index.html' }));
      // SPA routes (/join/ABC123 share links included).
      app.get(/^\/(?!api|ws|healthz|admin).*/, (_req, res) => res.sendFile(resolve(dist, 'index.html')));
    }
  }

  /** Listen, take over matches and lobbies nobody runs, then report ready. Returns the port. */
  async start(port = this.o.config.port): Promise<number> {
    await new Promise<void>((res) => this.http.listen(port, res));
    this.host.startBackground();
    this.lobbies.startBackground();
    this.gateway.start();
    await this.host.adoptOrphans();
    await this.lobbies.adopt();
    this.ready = true;
    return (this.http.address() as AddressInfo).port;
  }

  /**
   * SIGTERM (§22.5): stop taking lobbies and matches → pause every match → final snapshot → release leases →
   * hand lobbies over → SERVER_MOVING → close sockets with 1012.
   */
  async shutdown(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    const t0 = Date.now();
    this.o.log('shutdown', { matches: this.host.count, lobbies: this.lobbies.count, connections: this.gateway.stats.connections });
    // Lobbies first stop creating, joining and starting (a start would need the host being drained), then
    // the matches are saved, then the lobbies (with any start that was under way settled) are handed over.
    this.lobbies.freeze();
    await this.host.drain(this.o.config.drainTimeoutMs);
    await this.lobbies.drain();
    this.gateway.serverMoving();
    this.gateway.stop();
    await new Promise<void>((res) => this.wss.close(() => res()));
    await new Promise<void>((res) => {
      this.http.close(() => res());
      this.http.closeAllConnections();
    });
    this.o.log('shutdown_done', { ms: Date.now() - t0 });
  }

  /** Tests: die without saving or releasing anything (a crash). */
  async crash(): Promise<void> {
    this.draining = true;
    this.host.halt();
    this.lobbies.stopBackground();
    this.gateway.stop();
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((res) => this.wss.close(() => res()));
    await new Promise<void>((res) => {
      this.http.close(() => res());
      this.http.closeAllConnections();
    });
  }
}

function clientIp(req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return first || req.socket.remoteAddress || '?';
}
