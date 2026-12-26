// Server configuration from the environment (§22.5): PORT, REDIS_URL, PUBLIC_URL, NODE_ENV, ADMIN_TOKEN,
// MATCH_SNAPSHOT_INTERVAL_S, MAX_MATCHES_PER_INSTANCE. DATABASE_URL is read when accounts arrive (M6).
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { NET } from '@fallpoint/shared/data/net';

export interface ServerConfig {
  port: number;
  /** Redis for match snapshots, leases, lobbies and sessions; null = in memory (nothing survives a restart). */
  redisUrl: string | null;
  publicUrl: string | null;
  production: boolean;
  /** Bearer token for /admin/status; unset = the endpoint is off. */
  adminToken: string | null;
  snapshotIntervalSec: number;
  maxMatches: number;
  /** This process (lease owner id). */
  instanceId: string;
  /** Build id (git sha on Railway), logged and sent in VERSION_MISMATCH. */
  build: string;
  /** The match worker bundle; matches run inline when it doesn't exist (tsx dev). */
  workerPath: string | null;
  /** How long SIGTERM may spend saving matches before closing sockets anyway. */
  drainTimeoutMs: number;
}

function int(v: string | undefined, def: number, min: number, max: number): number {
  const n = v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : def;
}

export function loadConfig(env: NodeJS.ProcessEnv, distDir: string): ServerConfig {
  const worker = resolve(distDir, 'match-worker.js');
  const replica = env.RAILWAY_REPLICA_ID ?? env.RAILWAY_DEPLOYMENT_ID ?? hostname();
  return {
    port: int(env.PORT, 8080, 0, 65535),
    redisUrl: env.REDIS_URL || null,
    publicUrl: env.PUBLIC_URL || null,
    production: env.NODE_ENV === 'production',
    adminToken: env.ADMIN_TOKEN || null,
    snapshotIntervalSec: int(env.MATCH_SNAPSHOT_INTERVAL_S, NET.matchSnapshotIntervalSec, 1, 600),
    maxMatches: int(env.MAX_MATCHES_PER_INSTANCE, 6, 1, 256),
    instanceId: `${replica}:${process.pid}:${randomBytes(3).toString('hex')}`,
    build: env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ?? env.BUILD_ID ?? 'dev',
    workerPath: existsSync(worker) ? worker : null,
    drainTimeoutMs: int(env.DRAIN_TIMEOUT_MS, 20_000, 1000, 120_000),
  };
}
