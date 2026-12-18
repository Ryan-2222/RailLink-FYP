import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const MOCK = 'http://127.0.0.1:8099'

test.beforeEach(async ({ page, request }) => {
  const reset = await request.post(`${MOCK}/__test/reset`)
  expect(reset.ok()).toBeTruthy()
  await page.addInitScript((base) => {
    localStorage.setItem('raillink.apiBase', base)
  }, MOCK)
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

test('at 23:49 Hong Kong time tomorrow’s train stays bookable across the year boundary', async ({ page, request }) => {
  await page.clock.setFixedTime(new Date('2026-12-31T15:49:00Z'))
  await page.goto('/')
  await page.getByRole('button', { name: 'Search trains' }).click()
  await expect(page.getByText('Departed', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Next day' }).click()
  await expect(page.getByRole('button', { name: /Book G6531/ })).toBeVisible()
  const schedule = await request.get(`${MOCK}/schedules/7`)
  expect((await schedule.json()).service_date).toBe('2027-01-01')
})

test('search, choose a second-class seat, hold it, and cancel', async ({ page, request }) => {
  await signIn(page)
  await page.getByRole('button', { name: /^From,/ }).click()
  await page.getByLabel('Search stations').fill('Futian')
  await page.getByRole('button', { name: 'Futian (FTN)' }).click()
  await expect(page.getByLabel('Search stations')).toHaveCount(0)
  await page.getByRole('button', { name: 'Tomorrow' }).click()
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
  await page.getByRole('button', { name: 'Tomorrow' }).click()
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
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('RAILLINK:2:')
  await page.context().setOffline(true)
  await expect(page.getByText('Connect to view tickets')).toBeVisible()
  await expect(page.getByLabel(/Gate QR code/)).toHaveCount(0)
  await page.context().setOffline(false)
  await expect(page.getByLabel(/Gate QR code for Grace Hopper/)).toBeVisible()

  // A fresh access check must fail closed even though Orders knows about the payment.
  await page.route('**/bookings', (route) => route.fulfill({ status: 401, json: { detail: 'Expired' } }))
  await page.goto('/ticket/1')
  await expect(page.getByText('Sign in to see your tickets')).toBeVisible()
  await expect(page.getByLabel(/Gate QR code/)).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('raillink.token'))).toBeNull()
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
  await page.getByRole('button', { name: 'Scan next ticket' }).click()
  await expect(page.getByLabel('Ticket code')).toHaveValue('')
  await page.getByLabel('Ticket code').fill(code)
  await page.getByRole('button', { name: 'Check code' }).click()
  await expect(page.getByText('Already checked in')).toBeVisible()
})

async function typeName(page: Page, name: string) {
  const field = page.getByLabel('Passenger 1 full name')
  await field.click()
  await expect(field).toBeFocused()
  await field.pressSequentially(name, { delay: 15 })
  await expect(field).toHaveValue(name)
  await expect(field).toBeFocused()
}

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Where to today?')).toBeVisible()
}

async function preparePaidTicket(page: Page, request: APIRequestContext) {
  await signIn(page)
  const token = await page.evaluate(() => localStorage.getItem('raillink.token'))
  const headers = { Authorization: `Bearer ${token}` }
  const hold = await request.post(`${MOCK}/bookings`, {
    headers,
    data: { board_station_id: 1, alight_station_id: 3, seat_nos: ['02A'], passenger_names: ['Ticket Owner'] },
  })
  const { booking_ref: ref } = await hold.json()
  const checkout = await request.post(`${MOCK}/bookings/${ref}/checkout`, { headers })
  const { session_id } = await checkout.json()
  const paid = await request.post(`${MOCK}/bookings/${ref}/confirm`, { headers, data: { session_id } })
  expect(paid.ok()).toBeTruthy()
  await page.goto('/tickets')
  await page.getByRole('button', { name: /G6531.*Ticket Owner/ }).click()
  await expect(page.getByLabel(/Gate QR code for Ticket Owner/)).toBeVisible()
}

test('an open ticket closes at session expiry without another tap', async ({ page, request }) => {
  await page.clock.install()
  await preparePaidTicket(page, request)
  await page.clock.fastForward(3_601_000)
  await expect(page.getByText('Sign in to see your tickets')).toBeVisible()
  await expect(page.getByLabel(/Gate QR code/)).toHaveCount(0)
  await expect(page.getByText(/^RAILLINK:2:/)).toHaveCount(0)
  await page.goto('/tickets')
  await expect(page.getByText('Sign in to see your tickets')).toBeVisible()
})

test('sign out blocks a previous ticket link and another account cannot reopen it', async ({ page, request }) => {
  await preparePaidTicket(page, request)
  const link = page.url()
  await page.goto('/account')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Sign out' }).last().click()
  await expect(page.getByText('Where to today?')).toBeVisible()
  await page.goto(link)
  await expect(page.getByText('Sign in to see your tickets')).toBeVisible()
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill('admin@example.com')
  await page.getByLabel('Password').fill('admin123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Ticket unavailable')).toBeVisible()
  await expect(page.getByLabel(/Gate QR code/)).toHaveCount(0)
})

test('an expired installation purges the old wallet before opening a deep link', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('raillink.token', `test.${btoa(JSON.stringify({ sub: '1', exp: 1 }))}.sig`)
    localStorage.setItem('raillink.walletOwner', JSON.stringify({ userId: 1, email: 'user@example.com' }))
    localStorage.setItem('raillink.wallet', JSON.stringify([{ userId: 1, ticketId: 9, qrPayload: 'old-code' }]))
  })
  await page.goto('/ticket/9')
  await expect(page.getByText('Sign in to see your tickets')).toBeVisible()
  await expect(page.getByText('old-code')).toHaveCount(0)
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('raillink.wallet')))).toEqual([])
})

test('party size carries from mobile search through login into the booking form', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Tomorrow' }).click()
  await page.getByRole('button', { name: /Passengers/i }).click()
  await page.getByRole('button', { name: 'More passengers' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('button', { name: 'Search trains' }).click()

  await expect(page.getByText('2 passengers')).toBeVisible()
  await page.getByRole('button', { name: /Book G6531/ }).click()
  await expect(page).toHaveURL(/\/login\?next=.*passengers%3D2/)

  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByLabel('Passenger 1 full name')).toBeVisible()
  await expect(page.getByLabel('Passenger 2 full name')).toBeVisible()
  await expect(page.getByLabel('Passenger 3 full name')).toHaveCount(0)
})

test('a broken timetable link cannot hang or silently drop a transfer leg', async ({ page }) => {
  await signIn(page)
  for (const path of ['/book/bad?board=1&alight=3', '/book/7?board=1&alight=3&schedule2=x&board2=3']) {
    await page.goto(path)
    await expect(page.getByText('This journey could not be opened')).toBeVisible()
    await expect(page.getByLabel('Passenger 1 full name')).toHaveCount(0)
  }
})

test('server settings stay locked during a session and reset stale payment data on a switch', async ({ page }) => {
  await signIn(page)
  await page.goto('/account')
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save server' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Use the default' })).toHaveCount(0)
  await expect(page.getByText('Sign out to change the API server.')).toBeVisible()

  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Sign out' }).last().click()
  await expect(page.getByText('Where to today?')).toBeVisible()
  await page.addInitScript(() => {
    localStorage.setItem('raillink.checkoutSessions', JSON.stringify({ 'RL-TEST': { userId: 1, sessionId: 'cs_test_local' } }))
    localStorage.setItem('raillink.holds', '{}')
  })
  await page.goto('/account')
  const field = page.getByLabel('API base URL')
  await expect(field).toBeVisible()
  await field.fill('invalid')
  await page.getByRole('button', { name: 'Save server' }).click()
  await expect(page.getByText(/Enter an address like/)).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('raillink.checkoutSessions'))).toContain('cs_test_local')
  // Stay on the loopback mock. A change of origin must discard the old provider state.
  await page.route('http://localhost:8099/**', route => route.fulfill({ status: 200, json: [] }))
  await field.fill('http://localhost:8099/')
  await page.getByRole('button', { name: 'Save server' }).click()
  await expect(page.getByText(/Saved. Requests now go to http:\/\/localhost:8099/)).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('raillink.checkoutSessions'))).toBeNull()
  expect(await page.evaluate(() => localStorage.getItem('raillink.holds'))).toBeNull()
  await page.getByRole('button', { name: 'Use the default' }).click()
  await expect(field).toHaveValue(MOCK)
  expect(await page.evaluate(() => localStorage.getItem('raillink.apiBase'))).toBeNull()
})
