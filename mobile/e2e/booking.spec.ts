import { expect, test, type Page } from '@playwright/test'

const MOCK = 'http://127.0.0.1:8099'

test.beforeEach(async ({ request }) => {
  const reset = await request.post(`${MOCK}/__test/reset`)
  expect(reset.ok()).toBeTruthy()
})

test('sign in rejects a bad password and accepts the demo user', async ({ page }) => {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Enter an email address like name@example.com')).toBeVisible()

  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('wrong-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('That email and password do not match an account.')).toBeVisible()

  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Where to today?')).toBeVisible()
})

test('search, choose a second-class seat, hold it, and cancel', async ({ page, request }) => {
  await signIn(page)
  await page.getByRole('button', { name: /^From,/ }).click()
  await page.getByLabel('Search stations').fill('Futian')
  await page.getByRole('button', { name: 'Futian (FTN)' }).click()
  await page.getByRole('button', { name: 'Search trains' }).click()

  await expect(page.getByText('G6531')).toBeVisible()
  await page.getByRole('button', { name: /Book G6531/ }).click()
  await typeName(page, 'Ada Lovelace')
  await page.getByRole('button', { name: 'Continue to seats' }).click()

  await expect(page.getByText('Business class', { exact: true })).toBeVisible()
  await expect(page.getByText('Standard class', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: /Seat 01A/ })).toBeDisabled()
  await page.getByRole('checkbox', { name: /Seat 02A/ }).click()
  await page.getByRole('button', { name: /Hold seat/ }).click()

  await expect(page.getByText('Seats held for you')).toBeVisible()
  await expect(page.getByRole('timer')).toHaveText(/09:|10:/)
  const log = await request.get(`${MOCK}/__test/log`).then((response) => response.json())
  const holds = log.filter((entry: { method: string; path: string }) => entry.method === 'POST' && entry.path === '/bookings')
  expect(holds).toHaveLength(1)
  expect(holds[0].idempotencyKey).toBeTruthy()

  await page.getByRole('button', { name: 'Cancel and release seats' }).click()
  await page.getByRole('button', { name: 'Release seats', exact: true }).click()
  await expect(page.getByText('Cancelled or expired')).toBeVisible()
  await expect(page.getByText('Ada Lovelace')).toBeVisible()
})

test('pay with the Stripe return and show the signed ticket code', async ({ page, request }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Search trains' }).click()
  await page.getByRole('button', { name: /Book G6531/ }).click()
  await typeName(page, 'Grace Hopper')
  await page.getByRole('button', { name: 'Continue to seats' }).click()
  await page.getByRole('checkbox', { name: /Seat 02B/ }).click()
  await page.getByRole('button', { name: /Hold seat/ }).click()
  await expect(page.getByText('Seats held for you')).toBeVisible()

  await page.getByRole('button', { name: /^Pay / }).click()
  await page.waitForURL(/session_id=cs_test_/)
  await expect(page.getByText('Payment complete')).toBeVisible()

  const checkout = (await request.get(`${MOCK}/__test/log`).then((response) => response.json())).filter(
    (entry: { path: string }) => entry.path.includes('/checkout'),
  )
  expect(checkout[0].idempotencyKey).toBeTruthy()

  await page.getByRole('button', { name: /Show QR for Grace Hopper/ }).click()
  await expect(page.getByLabel(/Gate QR code for Grace Hopper/)).toBeVisible()
  await expect(page.getByText(/^RAILLINK:2:/)).toBeVisible()
})

test('an admin can check a signed code, and a second scan is already used', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('Email').fill('admin@example.com')
  await page.getByLabel('Password').fill('admin123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('tab', { name: 'Gate' }).click()

  const code = 'RAILLINK:2:RL-SEED:9:G6531:2026-10-21:03A:seeded'
  await page.getByLabel('Ticket code').fill(code)
  await page.getByRole('button', { name: 'Check code' }).click()
  await expect(page.getByText('Checked in')).toBeVisible()
  await expect(page.getByText('Seed Passenger')).toBeVisible()

  await page.getByRole('button', { name: 'Scan next ticket' }).click()
  await page.getByLabel('Ticket code').fill(code)
  await page.getByRole('button', { name: 'Check code' }).click()
  await expect(page.getByText('Already checked in')).toBeVisible()
  await expect(page.getByText('Do not let the passenger through again.')).toBeVisible()

  await page.getByRole('button', { name: 'Scan next ticket' }).click()
  await page.getByLabel('Ticket code').fill('RAILLINK:2:made-up')
  await page.getByRole('button', { name: 'Check code' }).click()
  await expect(page.getByText('No ticket matches this code')).toBeVisible()
})

async function typeName(page: Page, name: string) {
  const field = page.getByLabel('Passenger 1 full name')
  await field.click()
  await field.pressSequentially(name, { delay: 15 })
  await expect(field).toHaveValue(name)
}

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Where to today?')).toBeVisible()
}
