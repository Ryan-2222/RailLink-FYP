import { API } from './testServer'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { admissionHeaders } from './support'

// One paid seat on a train that does not exist in the seed, so the page
// numbers belong to this test. The browser then does what an admin does:
// sign in, open Analytics, and type a date range.
const DAY = '2099-06-15'
const EMPTY_DAY = '2099-06-16'

test.beforeAll(async ({ request }) => {
  await sellOneSeat(request)
})

test('an admin reads the chart for the dates they type', async ({ page }) => {
  await openAnalytics(page, 'admin@example.com', 'admin123')

  // From first. Putting the far date in To while From is still this week
  // asks the server for more than a year and it says no.
  await page.getByLabel('From').fill(DAY)
  await page.getByLabel('To').fill(DAY)

  const summary = page.getByRole('region', { name: 'Summary' })
  await expect(summary).toContainText('HK$80')
  await expect(summary).toContainText('10%')
  await expect(page.getByText('E2E1')).toBeVisible()
  await expect(page.getByText('1/10')).toBeVisible()
  await expect(page.getByText('1 ticket · HK$80')).toBeVisible()
  await expect(page.getByText('· Busiest')).toBeVisible()

  await page.getByLabel('From').fill(EMPTY_DAY)
  await page.getByLabel('To').fill(EMPTY_DAY)

  await expect(page.getByText('No trains in this range')).toBeVisible()
  await expect(summary).toContainText('HK$0')
})

test('a passenger cannot open analytics', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByText('Where to today?')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0)

  await page.goto('/admin/analytics')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { name: 'Analytics' })).toHaveCount(0)
})

async function openAnalytics(page: Page, email: string, password: string) {
  await page.goto('/admin/analytics')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'Analytics' })).toBeVisible()
}

async function sellOneSeat(request: APIRequestContext) {
  const admin = await login(request, 'admin@example.com', 'admin123')
  const passenger = await login(request, 'user@example.com', 'user12345')
  const origin = await station(request, admin, 'E2A', 'East Terminus')
  const destination = await station(request, admin, 'E2B', 'East Halt')
  const trainId = await train(request, admin)
  const scheduleId = await run(request, admin, trainId, origin, destination)

  const booked = await request.post(`${API}/bookings`, {
    headers: await admissionHeaders(request, passenger),
    data: {
      schedule_id: scheduleId,
      board_station_id: origin,
      alight_station_id: destination,
      seat_nos: ['01A'],
      passenger_names: ['Ada'],
    },
  })
  // A second run of this file finds the seat already sold.
  if (booked.status() === 409) return
  expect(booked.status(), await booked.text()).toBe(201)

  const headers = { Authorization: `Bearer ${passenger}` }
  const booking = `${API}/bookings/${(await booked.json()).booking_ref}`
  const checkout = await request.post(`${booking}/checkout`, { headers })
  expect(checkout.ok(), await checkout.text()).toBeTruthy()
  const { session_id } = await checkout.json()
  const paid = await request.post(`${booking}/confirm`, { headers, data: { session_id } })
  expect(paid.ok(), await paid.text()).toBeTruthy()
}

async function login(request: APIRequestContext, email: string, password: string) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).access_token as string
}

async function station(request: APIRequestContext, token: string, code: string, name: string) {
  const created = await request.post(`${API}/admin/stations`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { code, name },
  })
  if (created.status() === 201) return (await created.json()).id as number

  const listed = await request.get(`${API}/admin/stations`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  const found = ((await listed.json()) as { id: number; code: string }[]).find((row) => row.code === code)
  if (!found) throw new Error(await created.text())
  return found.id
}

async function train(request: APIRequestContext, token: string) {
  const created = await request.post(`${API}/admin/trains`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { code: 'E2E1', capacity: 10, business_rows: 0 },
  })
  if (created.status() === 201) return (await created.json()).id as number

  const listed = await request.get(`${API}/admin/trains`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  const found = ((await listed.json()) as { id: number; code: string }[]).find((row) => row.code === 'E2E1')
  if (!found) throw new Error(await created.text())
  return found.id
}

async function run(
  request: APIRequestContext,
  token: string,
  trainId: number,
  origin: number,
  destination: number,
) {
  const listed = await request.get(`${API}/admin/schedules?service_date=${DAY}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  const existing = ((await listed.json()) as { id: number; train_code: string }[]).find(
    (row) => row.train_code === 'E2E1',
  )
  if (existing) return existing.id

  const created = await request.post(`${API}/admin/schedules`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      train_id: trainId,
      service_date: DAY,
      stops: [
        { station_id: origin, arrive_at: null, depart_at: `${DAY}T09:00:00`, fare_from_origin: '0' },
        { station_id: destination, arrive_at: `${DAY}T09:30:00`, depart_at: null, fare_from_origin: '80' },
      ],
    },
  })
  expect(created.status(), await created.text()).toBe(201)
  return (await created.json()).id as number
}
