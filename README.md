# FALLPOINT

A 2D, true pixel art, tile-based **battle royale RTS**: C&C-style armies, sidebar and superweapons, plus a
Mindustry-style flying commander ship you pilot yourself. Up to 12 players drop onto a fogged map, build an
economy, hunt each other with an inaccurate Locator, and fight until one core is left standing.

The full design lives in [`PLAN.md`](./PLAN.md). Decisions made while building are in
[`docs/DECISIONS.md`](./docs/DECISIONS.md).

## Quick start

```bash
pnpm install
pnpm dev          # client on http://localhost:5173, server on :8080
pnpm test         # vitest (unit + determinism tests)
pnpm typecheck
pnpm lint
pnpm build        # client (Vite) + server (esbuild)
pnpm start        # serve the built client + WebSocket server on $PORT (default 8080)
```

## Layout (§21.2)

```
apps/client     Vite + PixiJS renderer, pixel HUD, input adapters, React menus
apps/server     Express + ws gateway, lobbies, match workers, persistence
packages/shared deterministic simulation, data, protocol, math, mapgen
tools/*         tiled-import, sprite-lint, placeholder-art, balance-lab
```

## Balance lab (§25.3)

```
pnpm balance -- --matches 8 --seed 1          # bot matches on every core: lengths, incomes, armies, units, royale stats
pnpm balance -- --help                        # map, players, factions, bot levels, time limit, JSON output…
```

## Deploy

Railway, single service, Dockerfile build. See `railway.json` and `docs/DEPLOY.md`.
