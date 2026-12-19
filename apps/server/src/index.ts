// FALLPOINT game server entry (§22.1, §22.5): configuration from the environment, the store (Redis when
// REDIS_URL is set), one GameServer, and the SIGTERM drain Railway's draining time allows for.
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import '@fallpoint/shared';
import { loadConfig } from './config';
import { jsonLogger } from './log';
import { openStore } from './persist/store';
import { GameServer } from './server';

const here = dirname(fileURLToPath(import.meta.url));
const config = loadConfig(process.env, here);
const log = jsonLogger({ instance: config.instanceId });
const clientDist = [resolve(here, '../../client/dist'), resolve(here, '../client'), resolve(process.cwd(), 'apps/client/dist')].find((p) => existsSync(p)) ?? null;

if (config.production && !config.redisUrl) log('warning', { msg: 'REDIS_URL is not set: matches are lost on every deploy (§22.5 "before Redis exists")' });

const store = await openStore(config.redisUrl ?? undefined);
const server = new GameServer({ config, store, log, clientDist });
const port = await server.start(config.port);
log('listening', { port, client: clientDist, store: store.kind, matchThreads: Boolean(config.workerPath), maxMatches: config.maxMatches, build: config.build });

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log('signal', { signal });
  const killer = setTimeout(() => process.exit(1), config.drainTimeoutMs + 15_000);
  killer.unref();
  try {
    await server.shutdown();
    await store.close();
  } catch (e) {
    log('shutdown_error', { error: (e as Error).message });
  }
  process.exit(0);
}
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
