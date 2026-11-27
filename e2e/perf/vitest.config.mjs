// M2-10 perf harness unit tests (architect t1v1). Run from the repo root:
//   pnpm exec vitest run --config e2e/perf/vitest.config.mjs
// Kept out of `pnpm test` (e2e has no test script) and out of the e2e Playwright config (testMatch excludes perf/).
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('./', import.meta.url)),
  test: { include: ['**/*.test.ts'], environment: 'node' },
});
