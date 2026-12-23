// The online client (OnlineService + RemoteTransport) against a real in-process game server (§26 M2 ✅), through
// a TCP proxy per player that can cut that player's network or point at another server (a redeploy behind the
// same URL): lobby → match → commands acked; a network cut → back in control < 3 s after it returns; a reload →
// rejoin; a handoff to another device; a SIGTERM redeploy → everyone resumes < 5 s with nothing lost.
import '@fallpoint/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { ViewSnapshot } from '@fallpoint/shared/net/view';
import { OnlineService } from '../online';
import { RemoteTransport, STALL_MS } from '../remoteTransport';
import { loadStoredMatch, type StorageLike } from '../session';
import type { TransportStatus } from '../transport';

// The server is another package: imported by path at run time, so the client's typecheck stays browser-only.
const SERVER_MODULE = new URL('../../../../server/src/server.ts', import.meta.url).href;
const STORE_MODULE = new URL('../../../../server/src/persist/store.ts', import.meta.url).href;
const RELAY_MODULE = new URL('../../../../server/src/__tests__/relay.ts', import.meta.url).href;

/** server/src/__tests__/relay.ts: a TCP relay that can cut the network or switch servers. */
interface Relay {
  port: number;
  target: number;
  cut(): void;
  restore(): void;
  close(): Promise<void>;
}

interface GameServerLike {
  start(port: number): Promise<number>;
  shutdown(): Promise<void>;
  crash(): Promise<void>;
}

class MemStorage implements StorageLike {
  private readonly m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, v);
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await f();
});

async function gameServer(name: string, store: unknown): Promise<{ s: GameServerLike; port: number }> {
  const { GameServer } = (await import(/* @vite-ignore */ SERVER_MODULE)) as { GameServer: new (o: unknown) => GameServerLike };
  const s = new GameServer({
    config: {
      port: 0,
      redisUrl: null,
      publicUrl: null,
      production: false,
      adminToken: null,
      snapshotIntervalSec: 2,
      maxMatches: 4,
      instanceId: name,
      build: 'test',
      workerPath: null,
      drainTimeoutMs: 5000,
    },
    store,
    log: () => {},
    lobbyTiming: { countdownMs: 300, forceStartAfterMs: 800, memberGraceMs: 5000, emptyTtlMs: 5000 },
  });
  const port = await s.start(0);
  cleanups.push(() => s.crash().catch(() => {}));
  return { s, port };
}

async function memoryStore(): Promise<unknown> {
  const { MemoryStore } = (await import(/* @vite-ignore */ STORE_MODULE)) as { MemoryStore: new () => unknown };
  return new MemoryStore();
}

async function relay(target: number): Promise<Relay> {
  const { Relay: RelayClass } = (await import(/* @vite-ignore */ RELAY_MODULE)) as { Relay: new (target: number) => Relay & { start(): Promise<Relay> } };
  const r = await new RelayClass(target).start();
  cleanups.push(() => r.close());
  return r;
}

function player(name: string, via: Relay, storage: StorageLike = new MemStorage()): OnlineService {
  const svc = new OnlineService({
    url: `ws://127.0.0.1:${via.port}/ws`,
    name: () => name,
    device: () => 'desktop',
    WebSocketImpl: WebSocket,
    storage,
    fetchImpl: fetch,
  });
  cleanups.push(() => svc.close());
  return svc;
}

interface Watch {
  t: RemoteTransport;
  inits: number;
  resyncs: number;
  views: number;
  view: ViewSnapshot | null;
  /** Did the first view carry the fog map? Only the FULL_SYNC is sure to (deltas carry it when it changed). */
  firstHadFog: boolean | null;
  ack: number;
  status: TransportStatus | null;
}

function watch(svc: OnlineService, matchId: string): Watch {
  const t = new RemoteTransport(svc, { matchId });
  const w: Watch = { t, inits: 0, resyncs: 0, views: 0, view: null, firstHadFog: null, ack: 0, status: null };
  t.onInit((_info, extras) => {
    w.inits++;
    if (extras?.resync) w.resyncs++;
  });
  t.onView((view, ack) => {
    if (w.firstHadFog === null) w.firstHadFog = view.fog !== null;
    w.views++;
    w.view = view;
    w.ack = ack ?? 0;
  });
  t.onStatus((s) => (w.status = s));
  cleanups.push(() => t.close());
  return w;
}

async function until(what: string, cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Ann hosts, Bo joins by code, a bot fills slot 2, both ready: MATCH_START; both transports in sync, still at tick 0. */
async function seatBoth(ann: OnlineService, bo: OnlineService): Promise<{ matchId: string; a: Watch; b: Watch }> {
  ann.connect();
  bo.connect();
  await until('both online', () => ann.connected && bo.connected);
  ann.createLobby('Test lobby', { mapId: 'scrapyard_bowl', maxPlayers: 3 });
  await until('lobby', () => ann.state.lobby !== null);
  bo.joinLobby(ann.state.lobby!.code.toLowerCase());
  await until('Bo in the lobby', () => bo.state.lobby?.you === 1);
  ann.host({ action: 'add_bot', slot: 2, level: 'easy' });
  await until('bot added', () => ann.state.lobby?.slots[2].kind === 'bot');
  ann.setReady(true);
  bo.setReady(true);
  await until('MATCH_START', () => ann.state.match !== null && bo.state.match !== null);
  const matchId = ann.state.match!.matchId;
  expect(bo.state.match!.matchId).toBe(matchId);
  const a = watch(ann, matchId);
  const b = watch(bo, matchId);
  await until('in sync', () => a.t.inSync && b.t.inSync && a.views > 0 && b.views > 0);
  return { matchId, a, b };
}

/** The same with both screens built: the match runs. */
async function startMatch(ann: OnlineService, bo: OnlineService): Promise<{ matchId: string; a: Watch; b: Watch }> {
  const m = await seatBoth(ann, bo);
  ann.loaded();
  bo.loaded();
  await until('the clock runs', () => m.a.view!.tick > 0 && m.b.view!.tick > 0);
  return m;
}

const stick = (fx: number) => ({ t: 'cmdr' as const, fx, fy: 0, boost: false });

describe('online client', () => {
  it('holds the start until every screen is built, and says so again after a cut (LOADING, §3)', async () => {
    const one = await gameServer('S1', await memoryStore());
    const ra = await relay(one.port);
    const rb = await relay(one.port);
    const ann = player('Ann', ra);
    const bo = player('Bo', rb);
    const { a, b } = await seatBoth(ann, bo);
    await until('both are told', () => ann.state.loading?.join() === '0,1' && bo.state.loading?.join() === '0,1');
    ann.loaded();
    await until('Ann is in', () => ann.state.loading?.join() === '1' && bo.state.loading?.join() === '1');
    // No match frames while the clock waits: that's no unstable link.
    await new Promise((r) => setTimeout(r, STALL_MS + 400));
    expect(a.status?.net).toMatchObject({ link: 'online', stalled: false, syncing: false });
    expect([a.view!.tick, b.view!.tick]).toEqual([0, 0]);

    // Bo's screen is built while his network is down: the server hears of it once he is back.
    rb.cut();
    await until('Bo reconnecting', () => bo.state.link === 'reconnecting');
    bo.loaded();
    rb.restore();
    await until('the clock runs', () => a.view!.tick > 0 && b.view!.tick > 0);
    expect([ann.state.loading, bo.state.loading]).toEqual([null, null]);
  });

  it('plays a lobby into a match, survives a network cut and a reload, and hands a seat over', async () => {
    const store = await memoryStore();
    const one = await gameServer('S1', store);
    const ra = await relay(one.port);
    const rb = await relay(one.port);
    const ann = player('Ann', ra);
    const boStorage = new MemStorage();
    const bo = player('Bo', rb, boStorage);
    const { matchId, a, b } = await startMatch(ann, bo);
    expect(a.inits).toBe(1);
    expect(b.view!.you.pid).toBe(1);
    expect(a.firstHadFog && b.firstHadFog).toBe(true);
    // "Starting the match..." is over: it must not be there when they leave the match for the menu.
    expect([ann.state.lobbyLeft, bo.state.lobbyLeft]).toEqual([null, null]);

    // Commands go out as CMD frames and come back acked in the snapshots.
    b.t.send(stick(1024));
    await until('stick acked', () => b.ack >= 1);

    // Bo's network dies for 4 s (longer than the server's 6 s ping timeout would need to notice it: the relay
    // drops both sides at once), then comes back: Bo must be in control again within 3 s.
    rb.cut();
    await until('Bo reconnecting', () => b.status?.net?.link === 'reconnecting');
    await new Promise((r) => setTimeout(r, 4000));
    const ackBefore = b.ack;
    rb.restore();
    const t0 = performance.now();
    await until('Bo back in sync', () => b.status?.net?.link === 'online' && b.t.inSync && b.resyncs >= 1 && !b.status.net.syncing);
    b.t.send(stick(-1024));
    await until('Bo in control', () => b.ack > ackBefore);
    const back = performance.now() - t0;
    expect(back).toBeLessThan(3000);

    // Bo reloads the page: a new service with the same storage takes the stored seat back by itself.
    bo.close();
    expect(loadStoredMatch(boStorage)).toMatchObject({ matchId, playerId: 1 });
    const bo2 = player('Bo', rb, boStorage);
    expect(bo2.resumeStored()).toBe(true);
    const b2 = watch(bo2, matchId);
    await until('Bo rejoined after the reload', () => b2.t.inSync && b2.views > 0);
    expect(b2.view!.you.pid).toBe(1);
    expect(b2.firstHadFog).toBe(true);

    // Ann continues on her iPad with a handoff code; the PC is told it was replaced.
    ann.createHandoff();
    await until('handoff code', () => ann.state.handoff !== null);
    const ipad = player('Ann (iPad)', ra);
    ipad.connect();
    await until('iPad online', () => ipad.connected);
    ipad.claimHandoff(ann.state.handoff!.code);
    await until('iPad seated', () => ipad.state.match?.matchId === matchId);
    // The match screen mounts a moment later: MATCH_INIT, FULL_SYNC and some deltas wait in the service's buffer.
    await new Promise((r) => setTimeout(r, 300));
    const i = watch(ipad, matchId);
    await until('iPad in sync', () => i.t.inSync && i.views > 0);
    expect(i.view!.you.pid).toBe(0);
    // The buffered FULL_SYNC reached the new device: it knows the fog (a lost one left a black world, fixed).
    expect(i.firstHadFog).toBe(true);
    await until('PC replaced', () => ann.state.link === 'replaced');
    expect(a.status?.net?.gone).toBe('replaced');
  });

  it('goes from the results back to the lobby for a rematch, even through a cut (§3.3)', async () => {
    const one = await gameServer('S1', await memoryStore());
    const ra = await relay(one.port);
    const rb = await relay(one.port);
    const ann = player('Ann', ra);
    const boStorage = new MemStorage();
    const bo = player('Bo', rb, boStorage);
    const { matchId, a, b } = await startMatch(ann, bo);
    // Nobody goes back while the match runs.
    bo.rematch(matchId);
    await until('refused', () => bo.state.error?.code === 'in_match');
    expect(bo.state).toMatchObject({ match: { matchId }, rematching: null });
    a.t.send({ t: 'surrender' });
    b.t.send({ t: 'surrender' });
    await until('the match is over', () => a.view!.phase === 'ended' && b.view!.phase === 'ended');

    bo.rematch(matchId);
    expect(bo.state).toMatchObject({ rematching: matchId, error: null });
    await until('Bo in the lobby', () => bo.state.lobby !== null);
    expect(bo.state).toMatchObject({ match: null, rematching: null, gone: null });
    expect(loadStoredMatch(boStorage)).toBeNull(); // no Rejoin banner for a match that is over
    await until('Ann hears of it', () => ann.state.rematch !== null);
    expect(ann.state).toMatchObject({ rematch: { matchId, names: ['Bo'] }, match: { matchId }, lobby: null });
    expect(bo.state.lobby!.slots[0]).toMatchObject({ name: 'Ann', held: true });

    // Ann says yes while her network is down: she gets to the lobby, not to the results once more.
    ra.cut();
    await until('Ann reconnecting', () => ann.state.link === 'reconnecting');
    ann.rematch(matchId);
    ra.restore();
    await until('Ann in the lobby', () => ann.state.lobby !== null);
    await new Promise((r) => setTimeout(r, 300));
    expect(ann.state).toMatchObject({ match: null, rematch: null, rematching: null });
    expect(bo.state.lobby!.slots.map((s) => [s.kind, s.connected])).toEqual([['human', true], ['human', true], ['bot', true]]);
    ann.setReady(true);
    bo.setReady(true);
    await until('the next match', () => ann.state.match !== null && bo.state.match !== null);
    expect(ann.state.match!.matchId).not.toBe(matchId);
    expect(ann.state.lobby).toBeNull();
  });

  it('resumes every player within 5 s of a redeploy, with nothing lost', async () => {
    const store = await memoryStore();
    const one = await gameServer('S1', store);
    const two = await gameServer('S2', store);
    const ra = await relay(one.port);
    const rb = await relay(one.port);
    const ann = player('Ann', ra);
    const bo = player('Bo', rb);
    const { a, b } = await startMatch(ann, bo);
    a.t.send(stick(512));
    await until('acked', () => a.ack >= 1);
    await new Promise((r) => setTimeout(r, 1500));
    const lastTick = Math.max(a.view!.tick, b.view!.tick);

    // The new deployment takes the URL; the old one gets SIGTERM.
    ra.target = two.port;
    rb.target = two.port;
    const resyncsBefore = [a.resyncs, b.resyncs];
    const t0 = performance.now();
    await one.s.shutdown();
    const ticksAt: number[] = [];
    for (const [k, w] of [a, b].entries()) {
      const resyncs = resyncsBefore[k];
      await until('resumed', () => w.resyncs > resyncs && w.t.inSync && w.status?.net?.link === 'online' && !w.status.net.syncing, 5000);
      ticksAt.push(w.view!.tick);
    }
    expect(performance.now() - t0).toBeLessThan(5000);
    for (const tick of ticksAt) expect(tick).toBeGreaterThanOrEqual(lastTick); // the final snapshot: no lost ticks
    const ack = b.ack;
    b.t.send(stick(256));
    await until('commands after the redeploy', () => b.ack > ack);
  });
});
