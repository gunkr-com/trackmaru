// Image smoke runner (M3-05, architect). Not part of `pnpm test`: it needs a running local stack (see image.smoke.test.ts).
// The results cache lives in an OS temporary directory.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('./', import.meta.url)),
  cacheDir: join(tmpdir(), 'trackmaru-vitest', 'deploy-smoke'),
  test: { include: ['*.smoke.test.ts'], environment: 'node', testTimeout: 60_000, fileParallelism: false, sequence: { concurrent: false } },
});
