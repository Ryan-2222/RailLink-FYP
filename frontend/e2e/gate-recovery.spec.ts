import { expect, test } from '@playwright/test'

test('after a failed scan the camera skips repeated frames and accepts the next code or a retry', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => new MediaStream() })
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { get: () => 4 })
    Object.defineProperty(window, 'BarcodeDetector', { value: class {
      async detect() { return [{ rawValue: document.body.dataset.code || 'RAILLINK:first' }] }
    } })
  })
  const attempts: string[] = []
  await page.route('**/api/admin/tickets/scan', (route) => {
    attempts.push(route.request().postDataJSON().code)
    return route.fulfill({ status: attempts.length === 1 ? 503 : 409, json: { detail: `Rejected scan ${attempts.length}` } })
  })
  await page.goto('/login')
  await page.getByLabel('Email').fill('admin@example.com')
  await page.getByLabel('Password').fill('admin123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL((url) => url.pathname !== '/login')
  await page.goto('/admin/gate')
  await page.getByRole('button', { name: 'Use camera' }).click()
  await expect(page.getByText('Rejected scan 1')).toBeVisible()
  await page.evaluate(() => { document.body.dataset.code = 'RAILLINK:second' })
  await expect(page.getByText('Rejected scan 2')).toBeVisible()
  await page.getByRole('button', { name: 'Scan next ticket' }).click()
  await expect(page.getByText('Rejected scan 3')).toBeVisible()
  expect(attempts).toEqual(['RAILLINK:first', 'RAILLINK:second', 'RAILLINK:second'])
})
