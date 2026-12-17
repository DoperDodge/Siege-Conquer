// FALLPOINT game server (§22.1 MVP topology): Express serves the built client + HTTP API, the same
// process accepts WebSockets, and each match runs in its own worker thread.
import express from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT ?? 8080);
const here = dirname(fileURLToPath(import.meta.url));
const clientDist = [resolve(here, '../../client/dist'), resolve(here, '../client'), resolve(process.cwd(), 'apps/client/dist')].find((p) => existsSync(p));

const app = express();
let ready = false;

app.get('/healthz', (_req, res) => {
  if (ready) res.status(200).send('ok');
  else res.status(503).send('starting');
});

if (clientDist) {
  app.use(express.static(clientDist, { maxAge: '1h', index: 'index.html' }));
  app.get(/^\/(?!api|ws|healthz|admin).*/, (_req, res) => res.sendFile(resolve(clientDist, 'index.html')));
}

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  ws.on('message', (data) => ws.send(data)); // M0 echo; replaced by the gateway in M2.
});

server.listen(PORT, () => {
  ready = true;
  console.log(`[fallpoint] listening on :${PORT}${clientDist ? ` (client: ${clientDist})` : ''}`);
});

process.on('SIGTERM', () => {
  ready = false;
  wss.clients.forEach((c) => c.close(1012, 'server restart'));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
});
