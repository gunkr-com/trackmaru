import { defineConfig, devices } from '@playwright/test';

// Real-API round trip (e2e-real/): built dist + real API + per-run PostgreSQL behind the same-origin bridge.
// Needs `pnpm db:up` (fixed dev PostgreSQL) and a dashboard build. One serial run on one engine: the flow starts
// from an empty instance (setup token is single-use), so engines are run one at a time (--project).
export default defineConfig({
  testDir: './e2e-real',
  testMatch: '**/*.spec.ts',
  reporter: [['list']],
  workers: 1,
  globalSetup: './e2e-real/global-setup.ts',
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    // Linux Firefox (macOS Firefox does not launch here, V-10): the browser runs in the pinned Playwright container
    // (`playwright run-server`), the tests, API, DB and bridge stay on this host. exposeNetwork '<loopback>' tunnels
    // the container browser's localhost to this host, so the origin is still http://localhost:<bridge> — no CORS,
    // no non-localhost origin, no relaxed cookie or CSRF setting.
    ...(process.env.TM_PW_LINUX_WS
      ? [
          {
            name: 'firefox-linux',
            use: { ...devices['Desktop Firefox'], connectOptions: { wsEndpoint: process.env.TM_PW_LINUX_WS, exposeNetwork: '<loopback>' } },
          },
        ]
      : []),
  ],
});
