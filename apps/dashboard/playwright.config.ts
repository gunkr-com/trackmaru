import { defineConfig, devices } from '@playwright/test';

// Dashboard real-engine checks (layout, a11y incl. contrast, keyboard, reduced motion) against the built app.
// API responses come from contracts/examples via page.route (no backend needed). Firefox: Linux container (V-10).
const PORT = 4317;

export default defineConfig({
  testDir: './e2e',
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: {
    command: `pnpm exec vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
});
