import { defineConfig, devices } from '@playwright/test'
import { API, SITE } from './e2e/testServer'

function testService(key: string, protocol: string) {
  const value = process.env[key]
  if (!value) throw new Error(`Missing ${key}. Run npm run e2e for disposable services.`)
  const url = new URL(value)
  if (url.protocol !== protocol || url.hostname !== '127.0.0.1' || !url.port ||
      ['3306', '6379'].includes(url.port) || url.search || url.hash ||
      (protocol === 'mysql+pymysql:' && (url.username !== 'railway_tests' || url.pathname !== '/railway')) ||
      (protocol === 'redis:' && url.pathname !== '/0')) {
    throw new Error(`Unsafe ${key}. Run npm run e2e for disposable services.`)
  }
  return value
}

const env = {
  DATABASE_URL: testService('TEST_DATABASE_URL', 'mysql+pymysql:'),
  REDIS_URL: testService('TEST_REDIS_URL', 'redis:'),
  STRIPE_SECRET_KEY: 'sk_test_e2e_chat',
  STRIPE_WEBHOOK_SECRET: '',
  MOCK_PAYMENT_ENABLED: 'false',
  STRIPE_API_BASE: 'http://127.0.0.1:18997',
  PUBLIC_APP_URL: SITE,
  JWT_SECRET: 'only-for-disposable-test-instances',
  TICKET_SIGNING_KEY: '',
  SMTP_HOST: '',
  LLM_PROVIDER: 'hkbu',
  HKBU_BASE_URL: 'http://127.0.0.1:18997/v1',
  HKBU_API_KEY: 'local-model-stub',
  OPENAI_API_KEY: '',
  HOLD_MINUTES: '10',
  WAITING_ROOM_ENABLED: process.env.WAITING_ROOM_ENABLED ?? 'false',
  ASYNC_BOOKING_ENABLED: process.env.ASYNC_BOOKING_ENABLED ?? 'false',
}

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  workers: 1,
  use: {
    baseURL: SITE,
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: '../backend/.venv/bin/python e2e/stripe_stub.py',
      port: 18997,
      reuseExistingServer: false,
    },
    {
      command: '.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 18996',
      cwd: '../backend',
      port: 18996,
      reuseExistingServer: false,
      env,
    },
    ...(env.ASYNC_BOOKING_ENABLED === 'true' ? [{
      command: '.venv/bin/python -u -m app.booking_worker',
      cwd: '../backend',
      wait: { stderr: /booking worker .* listening/ },
      env,
    }] : []),
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 18995 --strictPort',
      url: SITE,
      reuseExistingServer: false,
      env: { VITE_API_TARGET: API, VITE_API_BASE: '/api' },
    },
  ],
})
