// Round-trip restore smoke runner (M3-05, architect). Not part of `pnpm test` and not matched by vitest.config.mjs:
// it stops the source app and creates a second compose project (see restore.roundtrip.test.ts). Run it after the
// image smoke. The results cache lives in an OS temporary directory.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('./', import.meta.url)),
  cacheDir: join(tmpdir(), 'trackmaru-vitest', 'deploy-restore'),
  test: { include: ['restore.roundtrip.test.ts'], environment: 'node', testTimeout: 180_000, hookTimeout: 60_000, fileParallelism: false, sequence: { concurrent: false } },
});
