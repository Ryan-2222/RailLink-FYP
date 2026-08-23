import { defineConfig, devices } from '@playwright/test'

// The site under test is the Compose frontend on port 5173.
// Start it first: docker compose up --build
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  use: {
    baseURL: 'http://localhost:5173',
    // The production build registers a service worker. Block it so a
    // repeated run talks to nginx instead of an old cached shell.
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
