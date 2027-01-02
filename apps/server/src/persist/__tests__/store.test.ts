import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestRedis, type TestRedis } from '../../__tests__/redis';
import { MemoryStore, RedisStore, type Store } from '../store';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The same contract for both stores. `advance(ms)` moves the store clock (memory) or waits (redis). */
function contract(name: string, make: () => Promise<{ store: Store; advance: (ms: number) => Promise<void> }>) {
  describe(name, () => {
    it('gets, sets, deletes and expires values', async () => {
      const { store, advance } = await make();
      await store.set('k:a', 'hello');
      await store.set('k:b', new Uint8Array([0, 255, 7]));
      expect(await store.getString('k:a')).toBe('hello');
      expect([...((await store.get('k:b')) ?? [])]).toEqual([0, 255, 7]);
      expect(await store.get('k:none')).toBe(null);
      await store.set('k:ttl', 'x', 60);
      expect(await store.setIfAbsent('k:ttl', 'y', 1000)).toBe(false);
      await advance(120);
      expect(await store.get('k:ttl')).toBe(null);
      expect(await store.setIfAbsent('k:ttl', 'y', 1000)).toBe(true);
      expect(await store.getString('k:ttl')).toBe('y');
      await store.set('k:keep', 'z', 60);
      await store.expire('k:keep', 10_000);
      await advance(120);
      expect(await store.getString('k:keep')).toBe('z');
      await store.del('k:a', 'k:b', 'k:missing');
      expect(await store.get('k:a')).toBe(null);
      expect(await store.get('k:b')).toBe(null);
      await store.close();
    });

    it('appends, reads and trims lists; keeps sets', async () => {
      const { store } = await make();
      for (let i = 0; i < 5; i++) await store.rpush('l', new Uint8Array([i, 100 + i]));
      expect((await store.lrange('l')).map((b) => b[0])).toEqual([0, 1, 2, 3, 4]);
      await store.ltrimHead('l', 2);
      expect((await store.lrange('l')).map((b) => b[1])).toEqual([102, 103, 104]);
      await store.ltrimHead('l', 0);
      expect((await store.lrange('l')).length).toBe(3);
      expect(await store.lrange('l:none')).toEqual([]);
      await store.sadd('s', 'a');
      await store.sadd('s', 'b');
      await store.sadd('s', 'a');
      await store.srem('s', 'b');
      expect((await store.smembers('s')).sort()).toEqual(['a']);
      expect(await store.smembers('s:none')).toEqual([]);
      await store.close();
    });

    it('gives a lease to one owner at a time', async () => {
      const { store, advance } = await make();
      expect(await store.acquire('lease', 'A', 100)).toBe(true);
      expect(await store.acquire('lease', 'B', 100)).toBe(false);
      expect(await store.renew('lease', 'B', 100)).toBe(false);
      expect(await store.release('lease', 'B')).toBe(false);
      expect(await store.renew('lease', 'A', 10_000)).toBe(true);
      await advance(150);
      expect(await store.acquire('lease', 'B', 100)).toBe(false); // renewed: still A's
      expect(await store.release('lease', 'A')).toBe(true);
      expect(await store.acquire('lease', 'B', 60)).toBe(true);
      await advance(120); // B never renews: the lease expires
      expect(await store.renew('lease', 'B', 100)).toBe(false);
      expect(await store.acquire('lease', 'A', 100)).toBe(true);
      await store.close();
    });
  });
}

contract('MemoryStore', async () => {
  let t = 1_000_000;
  const store = new MemoryStore(() => t);
  return {
    store,
    advance: async (ms) => {
      t += ms;
    },
  };
});

describe('RedisStore', () => {
  let redis: TestRedis | null = null;
  beforeAll(async () => {
    redis = await startTestRedis();
    if (!redis) console.warn('[store.test] no REDIS_URL and no redis-server binary: RedisStore contract not run here (CI runs it)');
  });
  afterAll(async () => {
    await redis?.stop();
  });

  let db = 0;
  contract('contract', async () => {
    if (!redis) return { store: new MemoryStore(), advance: async () => {} };
    // A fresh logical database per test keeps them independent.
    const store = new RedisStore(`${redis.url.replace(/\/\d*$/, '')}/${1 + (db++ % 14)}`);
    await store.ready();
    await store.client.flushdb();
    return { store, advance: async (ms: number) => void (await sleep(ms)) };
  });
});
