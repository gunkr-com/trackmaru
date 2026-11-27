// SYN-B React fixture bundle: examples/synthetic/syn-b/src/main.jsx built in memory with esbuild (React 19
// production build, IIFE, minified, no legal comments). Test-fixture only; nothing here ships.
import { expect, test } from '@playwright/test';
import { buildSynBApp } from './react-fixture.ts';

test('builds one self-contained browser script with React inside and no local paths', async () => {
  const js = await buildSynBApp();
  expect(js.length).toBeGreaterThan(20_000); // react + react-dom are bundled, not loaded from a CDN
  expect(js).not.toMatch(/\brequire\(|import\s*\(|process\.env/);
  expect(js).not.toContain('/Users/');
  expect(js).not.toContain('Library/');
  expect(js).toContain('createRoot');
});

test('the bundle is deterministic for the same source', async () => {
  expect(await buildSynBApp()).toBe(await buildSynBApp());
});
