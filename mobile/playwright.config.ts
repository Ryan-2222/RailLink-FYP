import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:8081',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node e2e/mock-server.mjs',
      url: 'http://127.0.0.1:8099/time',
      reuseExistingServer: true,
      timeout: 20_000,
    },
    {
      command: 'npx expo start --web --port 8081',
      url: 'http://127.0.0.1:8081',
      reuseExistingServer: true,
      timeout: 180_000,
      env: {
        EXPO_PUBLIC_API_BASE: 'http://127.0.0.1:8099',
        CI: '1',
        EXPO_NO_TELEMETRY: '1',
      },
    },
  ],
})
