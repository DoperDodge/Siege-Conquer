# Deploying FALLPOINT to Railway

This follows PLAN.md §22.5. One Railway **service** runs one Node process. That process serves the built
client as static files, answers `/healthz`, and hosts matches over WebSocket at `/ws`.

## 1. Create the service

1. In Railway, create a new project and choose **Deploy from GitHub repo**. Pick this repository.
2. Railway reads `railway.json`, which sets:
   - the Dockerfile builder;
   - the `/healthz` health check;
   - 1 replica;
   - draining and overlap seconds.
3. Generate a public domain under **Settings → Networking**. WebSockets work on it with no extra setup.

> **Never scale a game service past 1 replica.** A match lives in one process. To get more capacity, add more
> game services (§22.1).

## 2. Environment variables

| Variable | Required | Default | Notes |
|---|---|---|---|
| `PORT` | set by Railway | `8080` | The HTTP and WebSocket port. |
| `NODE_ENV` | yes | — | Set to `production`. |
| `PUBLIC_URL` | yes | — | For example `https://fallpoint.up.railway.app`. Used in share links (`/join/ABC123`). |
| `ADMIN_TOKEN` | yes | — | Guards `/admin/status`. Use a long random string. |
| `REDIS_URL` | from M2 | — | Railway Redis plugin. Holds the lobby mirror, match snapshots and leases. |
| `DATABASE_URL` | from M7 | — | Railway Postgres. Holds profiles and match history. |
| `MATCH_SNAPSHOT_INTERVAL_S` | no | `15` | How often each match writes a snapshot to Redis. |
| `MAX_MATCHES_PER_INSTANCE` | no | `6` | Start with 1 XL, 3 Large or 6 Small per vCPU, then measure. |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | **yes** | `60` | Time between SIGTERM and SIGKILL. |
| `RAILWAY_DEPLOYMENT_OVERLAP_SECONDS` | **yes** | `0` | How long the old deployment keeps running after the new one is live. Keep it at 0 (D-NET-24). |

**Draining and overlap timing.** Railway captures the draining and overlap values when it *creates* a
deployment. Set them before the deploy that needs them. They are also in `railway.json` (D-013). Setting
the env vars as well protects you if Railway's config-as-code keys change.

**Why the overlap is 0.** The old instance holds a lease on every match and lobby it runs until it gets
SIGTERM. During an overlap, a player whose socket drops (or who reloads) reaches the new instance, which
can't take the match yet: they wait on "Reconnecting…" until the overlap ends. With 0, SIGTERM comes as
soon as the new deployment is live, and everyone moves within the usual 2–5 s blip.

## 3. What happens on a redeploy

When the process receives SIGTERM (`apps/server/src/index.ts`), it:

1. stops accepting new lobbies and matches, and `/healthz` returns 503;
2. pauses each match, which takes under 1 s;
3. writes a final snapshot to Redis and releases the match lease (from M2);
4. sends `SERVER_MOVING`;
5. closes sockets with code **1012** (service restart).

Clients then reconnect to the same URL with their reconnect token. The new instance:

- takes the lease (`SET match:<id>:lease <instance> NX PX 30000`, renewed every 10 s);
- restores the snapshot and the command log, then continues the match.

Players see a "Reconnecting…" blip of 2–5 s.

**Before Redis exists (M0–M1):** only deploy when `/admin/status` shows 0 active matches. Any match running
during a deploy is lost.

## 4. Local equivalents

```bash
pnpm install
pnpm build                      # client (Vite) + server (esbuild)
PORT=8080 pnpm start            # http://localhost:8080, ws://localhost:8080/ws
docker build -t fallpoint . && docker run -p 8080:8080 -e NODE_ENV=production fallpoint
```

## 5. Observability

The server writes structured JSON logs tagged with the match id, and logs tick time p50/p95/p99 every
minute for each match. `/admin/status` (header `Authorization: Bearer $ADMIN_TOKEN`) lists:

- active matches;
- players;
- tick p95;
- bandwidth per client;
- reconnect counts.
