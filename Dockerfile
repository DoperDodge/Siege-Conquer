# Multi-stage build (§22.5): (1) install, (2) build shared + client (Vite) + server (esbuild), (3) slim runtime.
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/client/package.json apps/client/package.json
COPY apps/server/package.json apps/server/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY tools/tiled-import/package.json tools/tiled-import/package.json
COPY tools/sprite-lint/package.json tools/sprite-lint/package.json
COPY tools/placeholder-art/package.json tools/placeholder-art/package.json
COPY tools/balance-lab/package.json tools/balance-lab/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable
COPY --from=build /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/package.json /app/.npmrc ./
COPY --from=build /app/apps/server/package.json apps/server/package.json
COPY --from=build /app/packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile --prod --filter @fallpoint/server
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/client/dist apps/client/dist
EXPOSE 8080
CMD ["node", "apps/server/dist/index.js"]
