// Persistence store (§22.3–22.5): lobby mirror, sessions, match metadata, match snapshots, the human command
// log and leases. Redis in production (REDIS_URL); an in-memory store with the same semantics in development
// and tests ("before Redis exists", §22.5: nothing survives a restart). Two server instances in one test
// process can share a MemoryStore to rehearse a redeploy.
import { Redis } from 'ioredis';

export type StoreValue = Uint8Array | string;

export interface Store {
  readonly kind: 'memory' | 'redis';
  get(key: string): Promise<Buffer | null>;
  getString(key: string): Promise<string | null>;
  /** Set a value, optionally with a TTL in ms. */
  set(key: string, value: StoreValue, ttlMs?: number): Promise<void>;
  /** Set only if absent (returns whether it was set). */
  setIfAbsent(key: string, value: StoreValue, ttlMs: number): Promise<boolean>;
  del(...keys: string[]): Promise<void>;
  /** Refresh a key's TTL (no-op if the key is missing). */
  expire(key: string, ttlMs: number): Promise<void>;
  /** Append to a list. */
  rpush(key: string, value: StoreValue): Promise<void>;
  /** The whole list. */
  lrange(key: string): Promise<Buffer[]>;
  /** Drop the first `count` entries of a list. */
  ltrimHead(key: string, count: number): Promise<void>;
  sadd(key: string, member: string): Promise<void>;
  srem(key: string, member: string): Promise<void>;
  smembers(key: string): Promise<string[]>;
  /** Take a lease: SET key owner NX PX ttl. */
  acquire(key: string, owner: string, ttlMs: number): Promise<boolean>;
  /** Extend a lease only while `owner` holds it. */
  renew(key: string, owner: string, ttlMs: number): Promise<boolean>;
  /** Release a lease only while `owner` holds it. */
  release(key: string, owner: string): Promise<boolean>;
  close(): Promise<void>;
}

/** Key layout (one place, so the instances and tools agree). */
export const keys = {
  matches: 'fp:matches',
  matchMeta: (id: string) => `fp:match:${id}:meta`,
  matchSnap: (id: string) => `fp:match:${id}:snap`,
  matchLog: (id: string) => `fp:match:${id}:log`,
  matchLease: (id: string) => `fp:match:${id}:lease`,
  lobbies: 'fp:lobbies',
  lobby: (id: string) => `fp:lobby:${id}`,
  lobbyLease: (id: string) => `fp:lobby:${id}:lease`,
  code: (code: string) => `fp:code:${code}`,
  session: (key: string) => `fp:session:${key}`,
  handoff: (code: string) => `fp:handoff:${code}`,
};

const toBuffer = (v: StoreValue): Buffer => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.buffer, v.byteOffset, v.byteLength));

// ------------------------------------------------------------------------------------------ memory
interface Entry {
  value: Buffer | Buffer[] | Set<string>;
  /** Expiry (ms on the store clock) or Infinity. */
  until: number;
}

export class MemoryStore implements Store {
  readonly kind = 'memory' as const;
  private readonly data = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  private entry(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (e && e.until <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  private until(ttlMs?: number): number {
    return ttlMs && ttlMs > 0 ? this.now() + ttlMs : Infinity;
  }

  async get(key: string): Promise<Buffer | null> {
    const e = this.entry(key);
    return e && Buffer.isBuffer(e.value) ? Buffer.from(e.value) : null;
  }

  async getString(key: string): Promise<string | null> {
    const b = await this.get(key);
    return b ? b.toString('utf8') : null;
  }

  async set(key: string, value: StoreValue, ttlMs?: number): Promise<void> {
    this.data.set(key, { value: Buffer.from(toBuffer(value)), until: this.until(ttlMs) });
  }

  async setIfAbsent(key: string, value: StoreValue, ttlMs: number): Promise<boolean> {
    if (this.entry(key)) return false;
    await this.set(key, value, ttlMs);
    return true;
  }

  async del(...ks: string[]): Promise<void> {
    for (const k of ks) this.data.delete(k);
  }

  async expire(key: string, ttlMs: number): Promise<void> {
    const e = this.entry(key);
    if (e) e.until = this.until(ttlMs);
  }

  async rpush(key: string, value: StoreValue): Promise<void> {
    const e = this.entry(key);
    const item = Buffer.from(toBuffer(value));
    if (e && Array.isArray(e.value)) e.value.push(item);
    else this.data.set(key, { value: [item], until: Infinity });
  }

  async lrange(key: string): Promise<Buffer[]> {
    const e = this.entry(key);
    return e && Array.isArray(e.value) ? e.value.map((b) => Buffer.from(b)) : [];
  }

  async ltrimHead(key: string, count: number): Promise<void> {
    const e = this.entry(key);
    if (e && Array.isArray(e.value) && count > 0) e.value.splice(0, count);
  }

  async sadd(key: string, member: string): Promise<void> {
    const e = this.entry(key);
    if (e && e.value instanceof Set) e.value.add(member);
    else this.data.set(key, { value: new Set([member]), until: Infinity });
  }

  async srem(key: string, member: string): Promise<void> {
    const e = this.entry(key);
    if (e && e.value instanceof Set) e.value.delete(member);
  }

  async smembers(key: string): Promise<string[]> {
    const e = this.entry(key);
    return e && e.value instanceof Set ? [...e.value] : [];
  }

  async acquire(key: string, owner: string, ttlMs: number): Promise<boolean> {
    return this.setIfAbsent(key, owner, ttlMs);
  }

  async renew(key: string, owner: string, ttlMs: number): Promise<boolean> {
    if ((await this.getString(key)) !== owner) return false;
    await this.expire(key, ttlMs);
    return true;
  }

  async release(key: string, owner: string): Promise<boolean> {
    if ((await this.getString(key)) !== owner) return false;
    this.data.delete(key);
    return true;
  }

  async close(): Promise<void> {}
}

// ------------------------------------------------------------------------------------------ redis
const RENEW_LUA = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE_LUA = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

export class RedisStore implements Store {
  readonly kind = 'redis' as const;
  readonly client: Redis;

  constructor(url: string) {
    this.client = new Redis(url, {
      // Fail fast instead of queueing forever while Redis is down; callers log and retry on their own schedule.
      maxRetriesPerRequest: 2,
      enableOfflineQueue: true,
      lazyConnect: false,
      // Railway's private network may resolve to IPv6 only: look up both families.
      family: 0,
    });
    this.client.on('error', (e: Error) => console.error('[redis]', e.message));
  }

  /** Resolves once connected (throws if Redis can't be reached). */
  async ready(): Promise<void> {
    if (this.client.status === 'ready') return;
    await this.client.ping();
  }

  async get(key: string): Promise<Buffer | null> {
    return this.client.getBuffer(key);
  }

  async getString(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: StoreValue, ttlMs?: number): Promise<void> {
    const v = typeof value === 'string' ? value : toBuffer(value);
    if (ttlMs && ttlMs > 0) await this.client.set(key, v, 'PX', Math.ceil(ttlMs));
    else await this.client.set(key, v);
  }

  async setIfAbsent(key: string, value: StoreValue, ttlMs: number): Promise<boolean> {
    const v = typeof value === 'string' ? value : toBuffer(value);
    return (await this.client.set(key, v, 'PX', Math.ceil(ttlMs), 'NX')) === 'OK';
  }

  async del(...ks: string[]): Promise<void> {
    if (ks.length) await this.client.del(...ks);
  }

  async expire(key: string, ttlMs: number): Promise<void> {
    await this.client.pexpire(key, Math.ceil(ttlMs));
  }

  async rpush(key: string, value: StoreValue): Promise<void> {
    await this.client.rpush(key, typeof value === 'string' ? value : toBuffer(value));
  }

  async lrange(key: string): Promise<Buffer[]> {
    return this.client.lrangeBuffer(key, 0, -1);
  }

  async ltrimHead(key: string, count: number): Promise<void> {
    if (count > 0) await this.client.ltrim(key, count, -1);
  }

  async sadd(key: string, member: string): Promise<void> {
    await this.client.sadd(key, member);
  }

  async srem(key: string, member: string): Promise<void> {
    await this.client.srem(key, member);
  }

  async smembers(key: string): Promise<string[]> {
    return this.client.smembers(key);
  }

  async acquire(key: string, owner: string, ttlMs: number): Promise<boolean> {
    return (await this.client.set(key, owner, 'PX', Math.ceil(ttlMs), 'NX')) === 'OK';
  }

  async renew(key: string, owner: string, ttlMs: number): Promise<boolean> {
    return Number(await this.client.eval(RENEW_LUA, 1, key, owner, String(Math.ceil(ttlMs)))) === 1;
  }

  async release(key: string, owner: string): Promise<boolean> {
    return Number(await this.client.eval(RELEASE_LUA, 1, key, owner)) === 1;
  }

  async close(): Promise<void> {
    await this.client.quit().catch(() => this.client.disconnect());
  }
}

/** Redis when REDIS_URL is set, otherwise memory. */
export async function openStore(url: string | undefined): Promise<Store> {
  if (!url) return new MemoryStore();
  const s = new RedisStore(url);
  await s.ready();
  return s;
}
