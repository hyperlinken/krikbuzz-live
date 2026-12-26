FROM node:24-slim AS base
WORKDIR /app
RUN npm install --global pnpm@9.9.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/cricket/package.json packages/cricket/

FROM base AS web
RUN pnpm install --frozen-lockfile --filter @krikbuzz/web...
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
RUN pnpm --filter @krikbuzz/web build

# The server runs its TypeScript directly, so there is nothing to compile here.
FROM base
ENV NODE_ENV=production
RUN pnpm install --frozen-lockfile --prod --filter @krikbuzz/server...
COPY packages packages
COPY db db
COPY apps/server apps/server
COPY --from=web /app/apps/web/dist apps/web/dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 3000}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/server/src/main.ts"]
