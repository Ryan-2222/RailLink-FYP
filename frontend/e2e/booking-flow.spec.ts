/**
 * Drives the real site: search, a booking with contact details, and the
 * refund amount on My orders before the passenger confirms.
 *
 * The API is expected on http://127.0.0.1:8000 (Vite proxies /api).
 * Stripe's hosted page is not part of this app, so a paid ticket is marked
 * in MySQL the way confirm would, and Confirm refund then hits the real
 * cancel route.
 */
import { execSync } from 'node:child_process'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { admissionHeaders, chooseStation, passWaitingRoom, resetAdmission } from './support'

const API = 'http://127.0.0.1:8000'

test('a party of two hides a train that has only one seat left', async ({ page, request }) => {
  const day = daysFromToday(3)
  const train = await tinyTrain(request, day)
  await signIn(page)

  await search(page, day, '2')
  await expect(page.getByRole('article').filter({ hasText: train.code })).toBeVisible()
  await expect(page.getByText('2 passengers')).toBeVisible()

  await bookSeats(request, train, ['01A'])
  await search(page, day, '2')
  await expect(page.getByText(/\d+ journeys? found/)).toBeVisible()
  await expect(page.getByRole('article').filter({ hasText: train.code })).toHaveCount(0)

  await search(page, day, '1')
  await expect(page.getByText(/\d+ journeys? found/)).toBeVisible()
  await expect(page.getByRole('article').filter({ hasText: train.code })).toBeVisible()
})

test('a sold-out journey stays listed and the seat map says so', async ({ page, request }) => {
  await resetAdmission(page)
  const day = daysFromToday(6)
  const train = await tinyTrain(request, day)
  await bookSeats(request, train, ['01A', '01B'])
  await signIn(page)

  await search(page, day, '1')
  const card = page.getByRole('article').filter({ hasText: train.code })
  await expect(card).toBeVisible()
  await expect(card).toContainText('Sold out')
  await expect(card.getByRole('link', { name: 'Select' })).toHaveCount(0)

  await page.goto(`/book/${train.scheduleId}?board=${train.boardId}&alight=${train.alightId}`)
  await passWaitingRoom(page)
  await page.getByLabel('Passenger 1 full name').fill('Ryan Tester')
  await page.getByRole('button', { name: 'Continue to seats' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'This part of the journey is sold out. Please choose another train.' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Hold seat/ })).toBeDisabled()
})

test('contact details are kept and the refund is shown before confirm', async ({ page, request }) => {
  await resetAdmission(page)
  const day = daysFromToday(4)
  const train = await tinyTrain(request, day)
  const email = `rider-${Date.now()}@example.com`
  await register(page, email)

  await search(page, day, '1')
  await page.getByRole('article').filter({ hasText: train.code }).getByRole('link', { name: 'Select' }).click()
  await passWaitingRoom(page)

  await page.getByLabel('Passenger 1 full name').fill('Ada Lovelace')
  await page.getByLabel('Contact email').fill('ada.trip@example.com')
  await page.getByLabel('Contact phone').fill('+852 9123 4567')
  await page.getByRole('button', { name: 'Continue to seats' }).click()
  await page.getByRole('checkbox', { name: /^Seat 01A,/ }).click()
  await page.getByRole('button', { name: /Hold seat/ }).click()

  await expect(page.getByRole('heading', { name: 'Review and pay' })).toBeVisible()
  await expect(page.getByText('ada.trip@example.com')).toBeVisible()
  await expect(page.getByText('+852 9123 4567')).toBeVisible()
  const ref = (await page.getByText(/Booking reference/).textContent())?.match(/RL-[0-9A-F]+/)?.[0]
  expect(ref).toBeTruthy()

  markPaid(ref!)
  await page.getByRole('link', { name: 'Orders' }).click()
  // The orders list was fetched while the booking was still a hold, and the
  // client keeps that answer for a short time. Refresh asks the server again.
  await page.getByRole('button', { name: 'Refresh' }).click()
  const card = page.getByRole('article').filter({ hasText: ref! })
  await expect(card.getByText('ada.trip@example.com')).toBeVisible()
  const offer = card.getByText(/Cancelling now refunds/)
  await expect(offer).toBeVisible()
  const amount = ((await offer.textContent()) ?? '').match(/refunds (.+?) \(/)?.[1]
  expect(amount).toBeTruthy()

  await card.getByRole('button', { name: 'Cancel and refund' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText(amount!)
  await dialog.getByRole('button', { name: 'Confirm refund' }).click()
  // A configured test key refunds and cancels the order. With no key, the
  // dialog says Stripe is not set up and the ticket stays paid.
  const refunded = card.getByText(/Refunded/)
  const stripeNote = dialog.getByText(/sandbox|Stripe/i)
  await expect(refunded.or(stripeNote)).toBeVisible()
  if (await stripeNote.count()) {
    await expect(card.getByText('Paid', { exact: true })).toBeVisible()
  } else {
    await expect(card.getByText('Cancelled', { exact: true })).toBeVisible()
  }
})

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Where to today?')).toBeVisible()
}

async function register(page: Page, email: string) {
  await page.goto('/register')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill('e2epass1')
  await page.getByLabel('Confirm password').fill('e2epass1')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByText('Where to today?')).toBeVisible()
}

async function search(page: Page, day: string, passengers: string) {
  await page.goto('/')
  await chooseStation(page, 'From', 'XiJiu', /Hong Kong West Kowloon(?! Station)/)
  await chooseStation(page, 'To', 'GuangZhou', /GuangZhouNan/)
  await page.locator('input[type="date"]').fill(day)
  await page.getByLabel('Passengers', { exact: true }).selectOption(passengers)
  await page.getByRole('button', { name: 'Search trains' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/Hong Kong West Kowloon(?! Station)/)
}

async function tinyTrain(request: APIRequestContext, day: string) {
  const admin = await token(request, 'admin@example.com', 'admin123')
  const stations = await request.get(`${API}/stations`)
  const list = (await stations.json()) as { id: number; code: string }[]
  const id = (code: string) => list.find((station) => station.code === code)!.id
  const code = `E${Date.now().toString().slice(-6)}`
  const created = await request.post(`${API}/admin/trains`, {
    headers: { Authorization: `Bearer ${admin}` },
    data: { code, capacity: 2, business_rows: 0 },
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const train = (await created.json()) as { id: number }
  const depart = `${day}T09:00:00`
  const arrive = `${day}T12:00:00`
  const schedule = await request.post(`${API}/admin/schedules`, {
    headers: { Authorization: `Bearer ${admin}` },
    data: {
      train_id: train.id,
      service_date: day,
      stops: [
        { station_id: id('HKW'), arrive_at: null, depart_at: depart, fare_from_origin: '0.00' },
        { station_id: id('GZS'), arrive_at: arrive, depart_at: null, fare_from_origin: '80.00' },
      ],
    },
  })
  expect(schedule.ok(), await schedule.text()).toBeTruthy()
  const run = (await schedule.json()) as { id: number; stops: { station_id: number }[] }
  return {
    code,
    scheduleId: run.id,
    boardId: run.stops[0].station_id,
    alightId: run.stops[1].station_id,
    admin,
  }
}

async function bookSeats(
  request: APIRequestContext,
  train: { scheduleId: number; boardId: number; alightId: number; admin: string },
  seats: string[],
) {
  const booked = await request.post(`${API}/bookings`, {
    headers: await admissionHeaders(request, train.admin),
    data: {
      schedule_id: train.scheduleId,
      board_station_id: train.boardId,
      alight_station_id: train.alightId,
      seat_nos: seats,
      passenger_names: seats.map((_seat, index) => `Held ${index + 1}`),
    },
  })
  expect(booked.ok(), await booked.text()).toBeTruthy()
}

async function token(request: APIRequestContext, email: string, password: string) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return ((await response.json()) as { access_token: string }).access_token
}

function markPaid(ref: string) {
  const sql = `UPDATE tickets SET status='paid' WHERE booking_ref='${ref}'; UPDATE bookings SET payment_intent_id='pi_e2e_${ref}' WHERE booking_ref='${ref}';`
  execSync(`mysql -h 127.0.0.1 -urailway -prailway railway -e ${JSON.stringify(sql)}`)
}

function daysFromToday(days: number) {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}
