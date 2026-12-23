// Redeploy drill (§25.2, M2 ✅ "a redeploy mid-match → everyone resumes within 5 s with no lost state"), with
// real processes: the built server (dist/index.js, match worker threads) twice against one Redis. Two
// headless clients play a match on the old instance; the new one starts (Railway's overlap), the old one gets
// SIGTERM; the clients reconnect to the new one and REJOIN. It happens in the middle of the drop phase, so the landing
// spot that one of them locked in must survive it. Prints the timings; exits 1 on any failure.
//
//   pnpm --filter @fallpoint/server build && pnpm --filter @fallpoint/server drill
//
// Uses REDIS_URL when set, else a throwaway redis-server.
import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import '@fallpoint/shared';
import { TestClient } from '../src/__tests__/client';
import { startTestRedis } from '../src/__tests__/redis';

const here = dirname(fileURLToPath(import.meta.url));
const entry = resolve(here, '../dist/index.js');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`drill failed: ${msg}`);
}

async function healthy(port: number, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/healthz`)).status === 200) return;
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  throw new Error(`instance on :${port} never became healthy`);
}

function launch(name: string, port: number, redisUrl: string): ChildProcess {
  const p = spawn(process.execPath, [entry], {
    env: { ...process.env, PORT: String(port), REDIS_URL: redisUrl, NODE_ENV: 'production', ADMIN_TOKEN: 'drill', BUILD_ID: name },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tag = (line: string) => {
    if (process.env.DRILL_VERBOSE) console.log(`[${name}] ${line}`);
  };
  p.stdout!.on('data', (d: Buffer) => d.toString().trim().split('\n').forEach(tag));
  p.stderr!.on('data', (d: Buffer) => d.toString().trim().split('\n').forEach((l) => console.error(`[${name}!] ${l}`)));
  return p;
}

async function main(): Promise<void> {
  const redis = await startTestRedis();
  check(redis, 'no Redis: set REDIS_URL or install redis-server');
  const procs: ChildProcess[] = [];
  const clients: TestClient[] = [];
  try {
    const p1 = 18_431;
    const p2 = 18_432;
    procs.push(launch('old', p1, redis.url));
    await healthy(p1);
    const url1 = `ws://127.0.0.1:${p1}/ws`;
    const url2 = `ws://127.0.0.1:${p2}/ws`;

    // A lobby with two humans and a bot; ready → 5 s countdown → match.
    const a = await TestClient.connect(url1, { name: 'Ann' });
    const b = await TestClient.connect(url1, { name: 'Bo', device: 'tablet' });
    clients.push(a, b);
    a.send({ t: 'LOBBY_CREATE', name: 'Drill', settings: { mapId: 'scrapyard_bowl', maxPlayers: 3 } });
    const code = (await a.state(() => true)).code;
    b.send({ t: 'LOBBY_JOIN', code });
    await b.state((l) => l.you === 1);
    a.send({ t: 'LOBBY_HOST', action: 'add_bot', slot: 2, level: 'normal' });
    await a.state((l) => l.slots[2].kind === 'bot');
    a.send({ t: 'LOBBY_READY', ready: true });
    b.send({ t: 'LOBBY_READY', ready: true });
    const [sa, sb] = await Promise.all([a.seen('MATCH_START', undefined, 15_000), b.seen('MATCH_START', undefined, 15_000)]);
    await Promise.all([a.synced(), b.synced()]);
    console.log(`match ${sa.matchId} running on the old instance (worker thread)`);

    // 18 s into the drop phase (30 s) a periodic snapshot (15 s) is behind us. Ann locks her spot in after it, so only
    // the final snapshot knows of it; Bo is still looking around.
    const until = Date.now() + 18_000;
    let k = 0;
    while (Date.now() < until) {
      b.commands([{ t: 'camera', x: 700 + (k++ % 2) * 100, y: 800 }]);
      await sleep(250);
    }
    a.commands([{ t: 'drop_pick', x: 18, y: 22 }, { t: 'drop_lock' }]);
    await a.until('the spot is locked in', () => a.view?.you.drop?.locked === true, 5000);
    const before = Math.max(a.frames.at(-1)!.tick, b.frames.at(-1)!.tick);
    const status1 = await (await fetch(`http://127.0.0.1:${p1}/admin/status`, { headers: { authorization: 'Bearer drill' } })).json();
    console.log(`old instance: ${status1.activeMatches} match, tick ${before}, matchThreads=${status1.matchThreads}, store=${status1.store}`);
    check(status1.matchThreads === true, 'matches should run in worker threads');
    check(status1.store === 'redis', 'store should be Redis');

    // The new deployment starts (overlap), becomes healthy, then the old one gets SIGTERM.
    procs.push(launch('new', p2, redis.url));
    await healthy(p2);
    const t0 = performance.now();
    const old = procs[0];
    const exited = new Promise<number | null>((r) => old.once('exit', (code) => r(code)));
    old.kill('SIGTERM');
    await Promise.all([a, b].map((c) => c.until('server moving', () => c.closed !== null, 10_000)));
    const closedMs = performance.now() - t0;
    check(a.closed!.code === 1012 && a.last('SERVER_MOVING'), 'old instance should send SERVER_MOVING and close with 1012');

    // Clients reconnect (backoff 0.5 s) and land on the new deployment.
    await sleep(500);
    const resumed = await Promise.all(
      [
        [a, sa],
        [b, sb],
      ].map(async ([c, start]) => {
        const x = c as TestClient;
        const s = start as typeof sa;
        const y = await TestClient.connect(url2, { session: x.session! });
        clients.push(y);
        const offer = y.last('WELCOME')!.rejoin;
        check(offer?.matchId === s.matchId && offer.playerId === s.playerId, 'WELCOME should offer the rejoin');
        y.send({ t: 'REJOIN', matchId: s.matchId, playerId: s.playerId, token: s.token });
        const full = await y.synced(10_000);
        return { y, ms: performance.now() - t0, tick: full.tick };
      }),
    );
    const code1 = await exited;
    for (const r of resumed) {
      console.log(`resumed on the new instance ${Math.round(r.ms)} ms after SIGTERM at tick ${r.tick} (last seen ${before})`);
      check(r.ms < 5000, 'resume took longer than 5 s');
      check(r.tick >= before, 'the match went back in time: state was lost');
    }
    console.log(`old instance closed sockets after ${Math.round(closedMs)} ms and exited with code ${code1}`);
    check(code1 === 0, 'old instance should exit cleanly');
    const drop = resumed[0].y.view?.you.drop;
    check(drop?.locked && drop.pick?.x === 18 && drop.pick.y === 22, `Ann's landing spot is gone: ${JSON.stringify(drop)}`);
    check(resumed[1].y.view?.you.drop?.pick === null, 'Bo must not see a landing spot');
    console.log('the drop phase goes on, the locked landing spot is still there');

    // The restored match keeps going and takes commands.
    const y = resumed[0].y;
    const seq = y.commands([{ t: 'camera', x: 800, y: 800 }]);
    await y.until('ack', () => y.frames.at(-1)!.ack >= seq, 5000);
    await y.frameCount('delta', 20);
    const status2 = await (await fetch(`http://127.0.0.1:${p2}/admin/status`, { headers: { authorization: 'Bearer drill' } })).json();
    check(status2.activeMatches === 1 && status2.matches[0].connected === 2, 'new instance should run the match with both players');
    console.log(`new instance: tick ${status2.matches[0].tick}, both players connected. Drill passed.`);
  } finally {
    for (const c of clients) c.cut();
    for (const p of procs) if (p.exitCode === null) p.kill('SIGKILL');
    await redis.stop();
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
