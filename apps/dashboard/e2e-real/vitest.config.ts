import { defineConfig } from 'vitest/config';

// Node-side tests for the real-API e2e harness (bridge). Separate from the jsdom app tests in src/.
export default defineConfig({
  test: { environment: 'node', include: ['e2e-real/**/*.test.ts'] },
});
