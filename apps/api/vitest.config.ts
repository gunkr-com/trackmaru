import { defineConfig } from 'vitest/config';

// Projects (backend-test-plan §0):
// - unit: pure functions next to the code, no DB.
// - integration: real Docker PostgreSQL (docker-compose.dev.yml, `pnpm db:up`). globalSetup FAILS when the DB is
//   unreachable — it never skips (ADR-005). Each test file clones an isolated database from a template.
// - ops: serial process-level tests (server start, log/IP scan, metrics port), own templates.
// The root `pnpm test` runs every project of this package.
export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', environment: 'node', include: ['src/**/*.test.ts'] } },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/{db,ingest,auth,admin,query,http,export}/**/*.test.ts'],
          globalSetup: ['tests/support/global-setup-integration.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: 'ops',
          environment: 'node',
          include: ['tests/ops/**/*.test.ts'],
          globalSetup: ['tests/support/global-setup-ops.ts'],
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
