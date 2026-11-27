# syntax=docker/dockerfile:1
# trackmaru single-process image (ADR-002, ADR-013, M3-05; architect). Local images only: nothing here pushes or publishes.
# Layout: code /app (root-owned, read-only for the runtime user `node`), static roots /app/static/{dashboard,sdk},
# ledger and backups on separate named volumes, ledger secret under /run/secrets (compose secret). See deploy/compose.yaml.
ARG NODE_IMAGE=node@sha256:e6bedef217677b276c591795e169840edd9096dbf13f29df8ef8d1856b8820bc
ARG PG_IMAGE=postgres@sha256:b9f6b8ff03b62f3cfd9d9ba3fe56226a9991c79d3fb46fd46536263bf02be553

FROM ${PG_IMAGE} AS pg

# ---- workspace manifests + pnpm (shared by the build and prod-deps stages)
FROM ${NODE_IMAGE} AS base
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN npm install --global --no-fund --no-audit pnpm@10.30.0
WORKDIR /src
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY contracts/package.json contracts/
COPY packages/sdk/package.json packages/sdk/
COPY apps/api/package.json apps/api/
COPY apps/dashboard/package.json apps/dashboard/
COPY e2e/package.json e2e/

# ---- dashboard build (Vite). The SDK is not rebuilt: the frozen packages/sdk/dist bytes are copied as they are.
FROM base AS build
RUN --mount=type=cache,id=trackmaru-pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --filter "@trackmaru/dashboard..."
COPY contracts/ contracts/
COPY packages/sdk/ packages/sdk/
COPY apps/dashboard/ apps/dashboard/
RUN pnpm --filter @trackmaru/dashboard run build

# ---- production dependencies of the API in the workspace layout. @trackmaru/contracts must resolve to a real path
# outside node_modules, because Node type stripping refuses .ts files under node_modules.
FROM base AS prod-deps
RUN --mount=type=cache,id=trackmaru-pnpm,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --store-dir /pnpm/store --package-import-method=copy --filter "@trackmaru/api..."

# ---- runtime
FROM ${NODE_IMAGE} AS runtime
# PostgreSQL 18 client (pg_dump/pg_restore/psql for the operator CLI and DB init), pinned to the server's minor.
# The PGDG signing key comes from the digest-pinned postgres image. If PGDG withdraws this version the build fails
# loudly; update the pins together with ADR-002/ADR-013.
COPY --from=pg /usr/local/share/keyrings/postgres.gpg.asc /usr/local/share/keyrings/postgres.gpg.asc
RUN echo 'deb [ signed-by=/usr/local/share/keyrings/postgres.gpg.asc ] http://apt.postgresql.org/pub/repos/apt trixie-pgdg main 18' > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update -o Acquire::Retries=3 \
 && apt-get install -y --no-install-recommends postgresql-client-18=18.7-1.pgdg13+2 libpq5=18.7-1.pgdg13+2 postgresql-client-common=295.pgdg13+1 \
 && apt-get clean && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=prod-deps /src/ /app/
COPY contracts/ /app/contracts/
COPY apps/api/src/ /app/apps/api/src/
COPY apps/api/migrations/ /app/apps/api/migrations/
COPY infra/db/init.sql /app/infra/db/init.sql
COPY deploy/db-init.sh /app/deploy/db-init.sh
COPY --from=build /src/apps/dashboard/dist/ /app/static/dashboard/
COPY packages/sdk/dist/tm.js packages/sdk/dist/stub.min.js /app/static/sdk/
RUN find /app/apps/api/src /app/contracts -name '*.test.ts' -type f -delete \
 && find /app/contracts -path '*/tests/*' -type f -delete \
 && mkdir -p /var/lib/trackmaru/ledger /var/lib/trackmaru/backup \
 && chown node:node /var/lib/trackmaru/ledger /var/lib/trackmaru/backup \
 && chmod 0700 /var/lib/trackmaru/ledger /var/lib/trackmaru/backup \
 && chmod 0755 /app/deploy/db-init.sh
USER node
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    TM_DASHBOARD_DIR=/app/static/dashboard \
    TM_SDK_DIR=/app/static/sdk \
    TM_LEDGER_DIR=/var/lib/trackmaru/ledger \
    TM_LEDGER_SECRET_FILE=/run/secrets/tm_ledger_secret \
    TM_BACKUP_DIR=/var/lib/trackmaru/backup
WORKDIR /app/apps/api
EXPOSE 8787
# Container health = readiness (/readyz: DB, migrations, ledger verified/replayed, first retention run done), so
# `docker compose up --wait` means ready; ledger fail-closed or replay keeps it unhealthy. /healthz stays liveness only.
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8787/readyz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["node"]
CMD ["src/server.ts"]
