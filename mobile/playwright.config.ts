import { defineConfig, devices } from '@playwright/test'

const PORT = Number(process.env.MOBILE_E2E_PORT ?? 18081)

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node e2e/mock-server.mjs',
      url: 'http://127.0.0.1:8099/time',
      reuseExistingServer: false,
      timeout: 20_000,
    },
    {
      command: `npx expo start --web --port ${PORT}`,
      url: `http://127.0.0.1:${PORT}`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        EXPO_PUBLIC_API_BASE: 'http://127.0.0.1:8099',
        CI: '1',
        EXPO_NO_TELEMETRY: '1',
      },
    },
  ],
})
