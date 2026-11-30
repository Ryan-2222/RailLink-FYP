import { defineConfig, devices } from '@playwright/test'

// The site under test is the Compose frontend on port 5173.
// Start it first: docker compose up --build
// When that server is already up, Playwright reuses it. Otherwise it
// starts the Vite dev server, the API, and a Stripe stub so the booking
// chat test can pay without leaving the machine.
const api = process.env.PLAYWRIGHT_API ?? 'http://127.0.0.1:8000'

function env(extra: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) base[key] = value
  }
  return { ...base, ...extra }
}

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
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    // The production build registers a service worker. Block it so a
    // repeated run talks to nginx instead of an old cached shell.
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: '../backend/.venv/bin/python e2e/stripe_stub.py',
      port: 8099,
      reuseExistingServer: true,
    },
    {
      command: '.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000',
      cwd: '../backend',
      port: 8000,
      reuseExistingServer: true,
      timeout: 60_000,
      env: env({
        // Chat needs a real key. The booking-chat spec skips when /chat returns 503.
        LLM_PROVIDER: process.env.LLM_PROVIDER === 'openai' ? 'openai' : 'hkbu',
        STRIPE_SECRET_KEY: 'sk_test_e2e_chat',
        STRIPE_API_BASE: 'http://127.0.0.1:8099',
        // Same host as baseURL, so Stripe's return keeps the signed-in tab.
        PUBLIC_APP_URL: 'http://127.0.0.1:5173',
        DATABASE_URL: 'mysql+pymysql://railway:railway@127.0.0.1:3306/railway',
      }),
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 5173',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: true,
      timeout: 60_000,
      env: env({ VITE_API_TARGET: api }),
    },
  ],
})
