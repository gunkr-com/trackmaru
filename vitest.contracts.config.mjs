// Run contract tests with the Vitest cache in the OS temporary directory.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('./contracts/', import.meta.url)),
  cacheDir: join(tmpdir(), 'trackmaru-vitest', 'contracts'),
});
