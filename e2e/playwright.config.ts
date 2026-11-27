import { defineConfig, devices } from '@playwright/test';

// Engines: chromium + webkit locally (V-10); chromium-bfcache runs only @bfcache tests (V-04a: bfcache works only
// with new headless Chromium without --disable-back-forward-cache); firefox runs only in the Linux container
// (TM_FIREFOX=1; macOS Playwright Firefox cannot launch). Engines that cannot reproduce a step report NOT RUN.
const firefox = process.env.TM_FIREFOX === '1';
export default defineConfig({
  testDir: '.',
  testMatch: ['tests/**/*.spec.ts'],
  outputDir: './test-results',
  reporter: [['list']],
  timeout: 60_000,
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'support', testMatch: ['support/**/*.test.ts', 'scenarios/**/*.test.ts'] },
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, grepInvert: /@bfcache/ },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, grepInvert: /@bfcache/ },
    {
      name: 'chromium-bfcache',
      grep: /@bfcache/,
      use: { ...devices['Desktop Chrome'], channel: 'chromium', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } },
    },
    ...(firefox ? [{ name: 'firefox', use: { ...devices['Desktop Firefox'] }, grepInvert: /@bfcache/ }] : []),
  ],
});
