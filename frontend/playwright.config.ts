import { defineConfig, devices } from '@playwright/test'

// The site under test is the Compose frontend on port 5173.
// Start it first: docker compose up --build
// When that server is already up, Playwright reuses it. Otherwise it
// starts the Vite dev server, which proxies /api. The hold-booking spec
// covers the replica race from the browser.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5173',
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
