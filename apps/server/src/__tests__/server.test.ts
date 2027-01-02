// The game server over real WebSockets (§25.2): lobby → match, reconnection, handoff, the redeploy drill
// with two instances sharing one store, version checks and abuse limits.
import '@fallpoint/shared';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { CLOSE, PROTOCOL_VERSION, type LobbyState } from '@fallpoint/shared/net/protocol';
import { dataHash } from '@fallpoint/shared/net/version';
import type { ServerConfig } from '../config';
import { silentLog } from '../log';
import { MemoryStore, keys, type Store } from '../persist/store';
import { GameServer } from '../server';
import { TestClient } from './client';

const servers: GameServer[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.cut();
  for (const s of servers.splice(0)) await s.crash().catch(() => {});
});

function config(name: string): ServerConfig {
  return {
    port: 0,
    redisUrl: null,
    publicUrl: null,
    production: false,
    adminToken: 'secret',
    snapshotIntervalSec: 2,
    maxMatches: 4,
    instanceId: name,
    build: 'test',
    workerPath: null,
    drainTimeoutMs: 5000,
  };
}

async function server(name: string, store: Store): Promise<{ s: GameServer; url: string; port: number }> {
  const s = new GameServer({
    config: config(name),
    store,
    log: process.env.DEBUG_SERVER ? (e, d) => console.log(name, e, JSON.stringify(d ?? {})) : silentLog,
    lobbyTiming: { countdownMs: 300, forceStartAfterMs: 800, memberGraceMs: 1500, emptyTtlMs: 1500 },
  });
  servers.push(s);
  const port = await s.start(0);
  return { s, url: `ws://127.0.0.1:${port}/ws`, port };
}

async function connect(url: string, hello: Parameters<typeof TestClient.connect>[1] = {}): Promise<TestClient> {
  const c = await TestClient.connect(url, hello);
  clients.push(c);
  return c;
}

const lobbyOf = (c: TestClient): LobbyState => c.last('LOBBY_STATE')!.lobby;

/** Ann hosts, Bo joins by code, a bot fills slot 2, both ready: the match starts (without a drop phase, unless asked). */
async function startMatch(url: string, o: { drop?: boolean; loadsAtOnce?: boolean } = {}): Promise<{ a: TestClient; b: TestClient; matchId: string }> {
  const a = await connect(url, { name: 'Ann' });
  const b = await connect(url, { name: 'Bo' });
  a.loadsAtOnce = b.loadsAtOnce = o.loadsAtOnce ?? true;
  a.send({ t: 'LOBBY_CREATE', name: 'Test lobby', settings: { mapId: 'scrapyard_bowl', maxPlayers: 3, graceSec: 300, skipDrop: !o.drop } });
  const created = (await a.next('LOBBY_STATE')).lobby;
  b.send({ t: 'LOBBY_JOIN', code: created.code.toLowerCase() });
  await b.state((l) => l.you === 1);
  a.send({ t: 'LOBBY_HOST', action: 'add_bot', slot: 2, level: 'easy' });
  await a.state((l) => l.slots[2].kind === 'bot');
  a.send({ t: 'LOBBY_READY', ready: true });
  b.send({ t: 'LOBBY_READY', ready: true });
  const [sa, sb] = await Promise.all([a.seen('MATCH_START'), b.seen('MATCH_START')]);
  expect(sa.matchId).toBe(sb.matchId);
  await Promise.all([a.synced(), b.synced()]);
  return { a, b, matchId: sa.matchId };
}

describe('game server', () => {
  it('runs a lobby into a match', async () => {
    const { url, port, s } = await server('S1', new MemoryStore());
    const a = await connect(url, { name: 'Ann' });
    expect(a.last('WELCOME')).toMatchObject({ name: 'Ann', rejoin: null });
    a.send({ t: 'LOBBY_CREATE', name: 'Friday night', settings: { mapId: 'scrapyard_bowl', maxPlayers: 4, uniqueFactions: true } });
    const l0 = (await a.next('LOBBY_STATE')).lobby;
    expect(l0.code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
    expect(l0.slots.map((x) => x.kind)).toEqual(['human', 'open', 'open', 'open']);
    expect(l0.slots[0].host).toBe(true);

    const b = await connect(url, { name: 'Bo' });
    b.send({ t: 'LOBBY_LIST' });
    expect((await b.next('LOBBY_LIST')).lobbies).toEqual([expect.objectContaining({ code: l0.code, players: 1, maxPlayers: 4, host: 'Ann' })]);
    b.send({ t: 'LOBBY_JOIN', code: 'XXXXXX' });
    expect((await b.next('ERROR')).code).toBe('not_found');
    b.send({ t: 'LOBBY_JOIN', code: l0.code });
    expect((await b.state((l) => l.you >= 0)).you).toBe(1);
    await a.state((l) => l.slots[1].name === 'Bo');

    // Slots: factions are unique in this lobby, colors always are.
    a.send({ t: 'LOBBY_SLOT', faction: 'brood' });
    await a.state((l) => l.slots[0].faction === 'brood');
    b.send({ t: 'LOBBY_SLOT', faction: 'brood' });
    expect((await b.next('ERROR')).msg).toMatch(/faction/);
    b.send({ t: 'LOBBY_SLOT', faction: 'voltwrights', color: lobbyOf(a).slots[0].color });
    expect((await b.next('ERROR')).msg).toMatch(/color/);
    b.send({ t: 'LOBBY_SLOT', faction: 'voltwrights', color: 7 });
    await b.state((l) => l.slots[1].faction === 'voltwrights' && l.slots[1].color === 7);

    // Host tools and chat.
    b.send({ t: 'LOBBY_HOST', action: 'add_bot', slot: 2, level: 'easy' });
    expect((await b.next('ERROR')).code).toBe('not_host');
    a.send({ t: 'LOBBY_HOST', action: 'add_bot', slot: 2, level: 'easy' });
    a.send({ t: 'LOBBY_HOST', action: 'lock', slot: 3 });
    await b.state((l) => l.slots[2].kind === 'bot' && l.slots[3].kind === 'closed');
    b.send({ t: 'LOBBY_CHAT', text: '  glhf\u202e ' });
    expect((await a.seen('LOBBY_CHAT', (m) => !m.line.system)).line).toMatchObject({ from: 'Bo', text: 'glhf' });

    // Ready check → countdown → start.
    a.send({ t: 'LOBBY_READY', ready: true });
    await a.state((l) => l.slots[0].ready && l.countdownMs === null);
    b.send({ t: 'LOBBY_READY', ready: true });
    expect((await a.seen('LOBBY_STATE', (m) => m.lobby.countdownMs !== null)).lobby.countdownMs).toBeLessThanOrEqual(300);
    const [sa, sb] = await Promise.all([a.seen('MATCH_START'), b.seen('MATCH_START')]);
    expect(a.last('LOBBY_LEFT')?.reason).toBe('started');
    expect([sa.playerId, sb.playerId]).toEqual([0, 1]);
    expect(sa.token).toMatch(/^[\w-]{22}$/);
    await Promise.all([a.synced(), b.synced()]);
    expect(a.frames[0].kind).toBe('init');
    expect(a.init!.info.players.map((p) => [p.name, p.faction])).toEqual([
      ['Ann', 'brood'],
      ['Bo', 'voltwrights'],
      [expect.stringMatching(/\(AI\)$/), expect.any(String)],
    ]);
    expect(a.init!.info.players[2].faction).not.toMatch(/^(brood|voltwrights)$/); // unique factions

    // Snapshots flow at 10 Hz and acknowledge commands.
    const t0 = (await a.frameCount('delta', 5)).tick;
    const seq = a.commands([{ t: 'camera', x: 1000, y: 1000 }, { t: 'cmdr', fx: 1000, fy: 0, boost: false }]);
    await a.until('ack', () => a.frames.at(-1)!.ack >= seq + 1);
    expect(a.frames.at(-1)!.tick - t0).toBeLessThan(40);
    expect(a.view!.you.pid).toBe(0);

    const status = await (await fetch(`http://127.0.0.1:${port}/admin/status`, { headers: { authorization: 'Bearer secret' } })).json();
    expect(status).toMatchObject({ activeMatches: 1, ready: true, lobbies: 0 });
    expect((await fetch(`http://127.0.0.1:${port}/admin/status`)).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
    expect(s.host.count).toBe(1);
  });

  it('waits until everybody has loaded, then drops them in secret (§3, §4)', async () => {
    const { url, s } = await server('S1', new MemoryStore());
    const { a, b, matchId } = await startMatch(url, { drop: true, loadsAtOnce: false });
    const waits = (c: TestClient, who: string) => c.seen('MATCH_LOADING', (m) => m.matchId === matchId && m.waiting.join() === who);
    await waits(b, '0,1');
    a.send({ t: 'LOADED' });
    await Promise.all([waits(a, '1'), waits(b, '1')]);
    await new Promise((r) => setTimeout(r, 300));
    expect([...a.frames, ...b.frames].filter((f) => f.kind === 'delta')).toEqual([]);
    b.send({ t: 'LOADED' });
    await Promise.all([waits(a, ''), waits(b, '')]);
    await a.frameCount('delta', 2);
    expect(a.view).toMatchObject({ phase: 'drop', you: { drop: { pick: null, locked: false, pins: [] } } });

    // Ann locks in a spot: Bo sees nothing of it. Bo's own pin is still there after a lost connection.
    const spot = { x: 18, y: 22 };
    a.commands([{ t: 'drop_pick', ...spot }, { t: 'drop_lock' }]);
    await a.until("Ann's pin", () => a.view!.you.drop?.locked === true);
    expect(a.view!.you.drop!.pick).toEqual(spot);
    const pin = { x: 76, y: 68 };
    b.commands([{ t: 'drop_pick', ...pin }]);
    await b.until("Bo's pin", () => b.view!.you.drop?.pick != null);
    expect(b.view!.you.drop).toMatchObject({ pick: pin, locked: false, pins: [] });
    b.cut();
    const b2 = await connect(url, { session: b.session! });
    b2.send({ t: 'REJOIN', matchId, playerId: 1, token: '' });
    await b2.synced();
    expect(b2.view).toMatchObject({ phase: 'drop', you: { drop: { pick: pin, locked: false, pins: [] } } });
    b2.commands([{ t: 'drop_lock' }]);
    await b2.until("Bo's lock", () => b2.view!.you.drop!.locked);

    // The 30 s run out (faster here): both land where they pointed, and the grace period begins.
    const run = s.host.runnerOf(matchId)!;
    run.runTicks(600);
    await a.until('the landing', () => a.view!.phase === 'landing');
    expect(a.view!.you.drop!.land).toMatchObject({ tx: spot.x - 2, ty: spot.y - 2, rerouted: false });
    run.runTicks(80);
    await Promise.all([a, b2].map((c) => c.until('touchdown', () => c.view!.phase === 'grace')));
    const coreOf = (c: TestClient, pid: number) => c.view!.structures.find((x) => x.owner === pid && x.def.startsWith('core'));
    expect(coreOf(a, 0)).toMatchObject({ tx: spot.x - 2, ty: spot.y - 2 });
    expect(coreOf(b2, 1)).toMatchObject({ tx: pin.x - 2, ty: pin.y - 2 });
    expect(coreOf(b2, 0)).toBeUndefined();
  });

  it('reconnects a dropped player in under 3 s, by token or session', async () => {
    const { url } = await server('S1', new MemoryStore());
    const { a, b, matchId } = await startMatch(url);
    const token = b.last('MATCH_START')!.token;
    b.cut(); // the network goes away
    await a.until('Bo offline', () => a.view!.players[1].connected === false);

    const t0 = performance.now();
    const b2 = await connect(url, { session: b.session! });
    expect(b2.last('WELCOME')!.rejoin).toEqual({ matchId, playerId: 1 });
    b2.send({ t: 'REJOIN', matchId, playerId: 1, token });
    await b2.synced();
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(3000);
    expect(b2.frames.map((f) => f.kind).slice(0, 2)).toEqual(['init', 'full']);
    const fresh = b2.last('MATCH_START')!.token;
    expect(fresh).not.toBe(token); // tokens rotate on every join
    await a.until('Bo back', () => a.view!.players[1].connected === true);

    // A different session can't take the seat with the old token, or without one.
    const m = await connect(url, { name: 'Mallory' });
    m.send({ t: 'REJOIN', matchId, playerId: 1, token });
    expect((await m.next('ERROR')).code).toBe('bad_token');
    m.send({ t: 'REJOIN', matchId, playerId: 0, token: 'x'.repeat(22) });
    expect((await m.next('ERROR')).code).toBe('bad_token');
    // The tab was closed and the token lost: the session still owns the seat.
    b2.cut();
    const b3 = await connect(url, { session: b.session! });
    b3.send({ t: 'REJOIN', matchId, playerId: 1, token: '' });
    await b3.synced();
    // A second tab of the same session replaces the first.
    const b4 = await connect(url, { session: b.session! });
    await b3.until('replaced', () => b3.closed !== null);
    expect(b3.closed!.code).toBe(CLOSE.REPLACED);
    expect(b4.last('WELCOME')!.rejoin).toEqual({ matchId, playerId: 1 });
  });

  it('hands a seat to another device with a code', async () => {
    const { url } = await server('S1', new MemoryStore());
    const { a, matchId } = await startMatch(url);
    a.send({ t: 'HANDOFF_CREATE' });
    const { code, expiresInMs } = await a.next('HANDOFF_CODE');
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
    expect(expiresInMs).toBe(120_000);

    const ipad = await connect(url, { name: 'Ann (iPad)', device: 'tablet' });
    ipad.send({ t: 'HANDOFF_CLAIM', code: 'AAAAAA' });
    expect((await ipad.next('ERROR')).code).toBe('expired');
    ipad.send({ t: 'HANDOFF_CLAIM', code: `${code.slice(0, 3)}-${code.slice(3).toLowerCase()}` });
    expect(await ipad.next('MATCH_START')).toMatchObject({ matchId, playerId: 0 });
    await ipad.synced();
    await a.until('old device kicked', () => a.closed !== null);
    expect(a.closed!.code).toBe(CLOSE.REPLACED);
    // The code is single-use, and the old session no longer holds the seat.
    const other = await connect(url);
    other.send({ t: 'HANDOFF_CLAIM', code });
    expect((await other.next('ERROR')).code).toBe('expired');
    const back = await connect(url, { session: a.session! });
    expect(back.last('WELCOME')!.rejoin).toBeNull();
    back.send({ t: 'REJOIN', matchId, playerId: 0, token: a.last('MATCH_START')!.token });
    expect((await back.next('ERROR')).code).toBe('bad_token');
  });

  it('a handoff claim whose socket dies mid-claim still leaves the seat with the claiming session', async () => {
    const { url, s } = await server('S1', new MemoryStore());
    const { a, matchId } = await startMatch(url);
    a.send({ t: 'HANDOFF_CREATE' });
    const { code } = await a.next('HANDOFF_CODE');
    // The seat moves to the iPad's session (its token rotates), and the iPad's socket dies right then.
    const host = s.host;
    const rotate = host.rotateToken.bind(host);
    host.rotateToken = async (...args) => {
      const token = await rotate(...args);
      await new Promise((r) => setTimeout(r, 200));
      return token;
    };
    const ipad = await connect(url, { name: 'Ann (iPad)', device: 'tablet' });
    ipad.send({ t: 'HANDOFF_CLAIM', code });
    await new Promise((r) => setTimeout(r, 80));
    ipad.cut();
    await new Promise((r) => setTimeout(r, 300));
    host.rotateToken = rotate;
    // The iPad comes back: its session holds the seat (nobody else can claim it any more).
    const back = await connect(url, { session: ipad.session! });
    expect(back.last('WELCOME')!.rejoin).toEqual({ matchId, playerId: 0 });
    back.send({ t: 'REJOIN', matchId, playerId: 0 });
    expect(await back.next('MATCH_START')).toMatchObject({ matchId, playerId: 0 });
    await back.synced();
    const other = await connect(url);
    other.send({ t: 'HANDOFF_CLAIM', code });
    expect((await other.next('ERROR')).code).toBe('expired');
  });

  it('survives a redeploy: everyone resumes on the new instance within 5 s', async () => {
    const store = new MemoryStore();
    const one = await server('S1', store);
    const two = await server('S2', store);
    const { a, b, matchId } = await startMatch(one.url);
    await a.frameCount('delta', 30); // a few seconds in, with a periodic snapshot behind
    // A lobby on the old instance moves too.
    const c = await connect(one.url, { name: 'Cy' });
    c.send({ t: 'LOBBY_CREATE', name: 'Next game' });
    const lobby = (await c.next('LOBBY_STATE')).lobby;

    const lastTick = Math.max(...[a, b].map((x) => x.frames.at(-1)!.tick));
    const t0 = performance.now();
    await one.s.shutdown(); // SIGTERM
    for (const x of [a, b, c]) {
      expect(x.closed?.code).toBe(CLOSE.RESTART);
      expect(x.last('SERVER_MOVING')).toBeDefined();
    }
    expect((await fetch(`http://127.0.0.1:${two.port}/healthz`)).status).toBe(200);
    expect(await store.getString(keys.matchLease(matchId))).toBeNull();

    // Clients reconnect to the same URL, which now reaches the new deployment.
    const resumed = await Promise.all(
      [a, b].map(async (x, pid) => {
        const y = await connect(two.url, { session: x.session! });
        const offer = y.last('WELCOME')!.rejoin!;
        expect(offer).toEqual({ matchId, playerId: pid });
        y.send({ t: 'REJOIN', ...offer, token: x.last('MATCH_START')!.token });
        await y.synced();
        return { y, ms: performance.now() - t0 };
      }),
    );
    for (const { y, ms } of resumed) {
      expect(ms).toBeLessThan(5000);
      const first = y.frames.find((f) => f.kind === 'full')!;
      expect(first.tick).toBeGreaterThanOrEqual(lastTick); // nothing lost: the final snapshot
      expect(first.tick).toBeLessThan(lastTick + 40);
    }
    const c2 = await connect(two.url, { session: c.session! });
    const moved = await c2.state(() => true);
    expect(moved).toMatchObject({ id: lobby.id, code: lobby.code, you: 0 });
    // The restored match keeps running and accepts commands.
    const y = resumed[0].y;
    const seq = y.commands([{ t: 'camera', x: 500, y: 500 }]);
    await y.until('ack after redeploy', () => y.frames.at(-1)!.ack >= seq);
  });

  it('a socket that closes while HELLO waits for its lobby leaves the slot offline', async () => {
    const { url, s } = await server('S1', new MemoryStore());
    const a = await connect(url, { name: 'Ann' });
    a.send({ t: 'LOBBY_CREATE', name: 'Race', settings: { mapId: 'scrapyard_bowl', maxPlayers: 3 } });
    const created = (await a.next('LOBBY_STATE')).lobby;
    const b = await connect(url, { name: 'Bo' });
    b.send({ t: 'LOBBY_JOIN', code: created.code });
    await a.state((l) => l.slots[1].kind === 'human' && l.slots[1].connected);
    const session = b.session!;
    b.cut();
    await a.state((l) => l.slots[1].kind === 'human' && !l.slots[1].connected);
    // Bo's next HELLO has to wait for the lobby, as after a redeploy while the old instance still holds its lease.
    const lobbies = s.lobbies;
    const realOf = lobbies.lobbyOf.bind(lobbies);
    const realEnsure = lobbies.ensure.bind(lobbies);
    let first = true;
    lobbies.lobbyOf = (sid) => {
      if (first && sid) {
        first = false;
        return null;
      }
      return realOf(sid);
    };
    lobbies.ensure = async (id, ms) => {
      await new Promise((r) => setTimeout(r, 300));
      return realEnsure(id, ms);
    };
    // ...and the socket goes away during that wait.
    const ws = new WebSocket(url);
    await new Promise<void>((res, rej) => {
      ws.once('open', () => res());
      ws.once('error', rej);
    });
    ws.send(JSON.stringify({ t: 'HELLO', v: PROTOCOL_VERSION, build: 'test', data: dataHash(), device: 'desktop', session }));
    await new Promise((r) => setTimeout(r, 60));
    ws.terminate();
    await new Promise((r) => setTimeout(r, 500));
    expect(first).toBe(false);
    const slot = lobbyOf(a).slots[1];
    expect(slot.kind).toBe('human');
    expect(slot.connected).toBe(false);
    // The member grace still runs out and frees the slot.
    await a.state((l) => l.slots[1].kind === 'open', 5000);
  });

  it('a socket that closes while its lobby is being opened leaves no ghost', async () => {
    const store = new MemoryStore();
    const { url, s } = await server('S1', store);
    const a = await connect(url, { name: 'Ann' });
    // The store is slow: the lobby is there only after Ann's socket has closed.
    const real = store.acquire.bind(store);
    store.acquire = async (...args) => {
      await new Promise((r) => setTimeout(r, 300));
      return real(...args);
    };
    a.send({ t: 'LOBBY_CREATE', name: 'Ghost ship' });
    await new Promise((r) => setTimeout(r, 60));
    a.cut();
    const b = await connect(url, { name: 'Bo' });
    await b.until('the lobby is there', () => s.lobbies.count === 1);
    // Ann's slot opens after the member grace, and the empty lobby closes.
    await b.until('the lobby is gone', () => s.lobbies.count === 0, 6000);
  });

  it('goes back to the same lobby for a rematch (§3.3)', async () => {
    const { url, s } = await server('S1', new MemoryStore());
    const { a: a1, b, matchId } = await startMatch(url);
    let a = a1;
    const first = lobbyOf(a);
    a.send({ t: 'REMATCH', matchId });
    expect((await a.next('ERROR')).code).toBe('in_match'); // they still play
    const c = await connect(url, { name: 'Cy' });
    // Both give up: the bot wins, and the match is over.
    for (const x of [a, b]) x.commands([{ t: 'surrender' }]);
    await Promise.all([a, b].map((x) => x.until('the match is over', () => x.view?.phase === 'ended')));
    c.send({ t: 'REMATCH', matchId });
    expect((await c.next('ERROR')).code).toBe('not_found'); // not one of them

    b.send({ t: 'REMATCH', matchId });
    const l = await b.state((x) => x.slots[0].held === true);
    expect(l).toMatchObject({ id: first.id, code: first.code, you: 1 });
    expect(l.slots.map((x) => [x.kind, x.name])).toEqual([['human', 'Ann'], ['human', 'Bo'], ['bot', first.slots[2].name]]);
    expect((await a.seen('REMATCH')).names).toEqual(['Bo']);
    expect(s.host.status()[0].connected).toBe(1); // Bo has left the results, Ann still looks at them
    // Ann's link breaks for a moment: that gives her slot away, but back at the results she hears that Bo waits.
    a.cut();
    await b.state((x) => x.slots[0].kind === 'open' && x.slots[1].host);
    a = await connect(url, { session: a.session! });
    a.send({ t: 'REJOIN', matchId, playerId: 0, token: '' });
    expect((await a.seen('REMATCH')).names).toEqual(['Bo']);
    a.send({ t: 'REMATCH', matchId });
    await b.state((x) => x.slots[0].kind === 'human' && x.slots[0].connected);
    // Everybody ready: the next match, with a new id.
    const started = [a, b].map((x) => x.next('MATCH_START'));
    a.send({ t: 'LOBBY_READY', ready: true });
    b.send({ t: 'LOBBY_READY', ready: true });
    const [sa, sb] = await Promise.all(started);
    expect(sa.matchId).toBe(sb.matchId);
    expect(sa.matchId).not.toBe(matchId);
    // Too late for somebody who comes back to the old results now.
    await a.until('the next match runs', () => a.view?.phase === 'grace');
    const late = await connect(url, { session: b.session! });
    late.send({ t: 'REMATCH', matchId });
    expect((await late.next('ERROR')).code).toBe('in_match');
  });

  it('refuses old clients and kicks abusive ones', async () => {
    const { url } = await server('S1', new MemoryStore());
    const old = await connect(url, { v: 0 });
    expect(old.last('VERSION_MISMATCH')).toMatchObject({ v: PROTOCOL_VERSION });
    await old.until('closed', () => old.closed !== null);
    expect(old.closed!.code).toBe(CLOSE.VERSION);
    const stale = await connect(url, { data: 'deadbeefdeadbeef' });
    expect(stale.last('VERSION_MISMATCH')).toBeDefined();

    const rude = await connect(url);
    for (let i = 0; i < 12; i++) rude.sendRaw('{nope');
    await rude.next('WARNING');
    for (let i = 0; i < 30; i++) rude.sendRaw(new Uint8Array([99, 1, 2]));
    await rude.until('kicked', () => rude.closed !== null);
    expect(rude.closed!.code).toBe(CLOSE.KICKED);

    // Garbage commands inside a match count as strikes too; chat is rate limited.
    const { a } = await startMatch(url);
    for (let i = 0; i < 6; i++) a.commands([{ t: 'chat', text: `spam ${i}`, team: false }]);
    expect((await a.next('ERROR')).code).toBe('rate_limited');
  });
});
