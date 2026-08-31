import { defineConfig, devices } from '@playwright/test'

// The site under test is the Compose frontend on port 5173.
// Start it first: docker compose up --build
// When that server is already up, Playwright reuses it. Otherwise it
// starts the Vite dev server, which proxies /api.
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5173',
    headless: true,
    trace: 'retain-on-failure',
    // The production build registers a service worker. Block it so a
    // repeated run talks to nginx instead of an old cached shell.
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5173',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 60_000,
  },
})
