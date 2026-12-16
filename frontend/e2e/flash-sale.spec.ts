import { API } from './testServer'
import { expect, test } from '@playwright/test'
import { chooseStation, resetAdmission } from './support'

test('a passenger joins the queue, is admitted, and sees the held ticket', async ({ page, request }) => {
  await resetAdmission(page)
  // The queue and the waiting room are both off in the default stack. This
  // spec is the flash-sale path, so it only runs when those switches are on
  // and the booking worker is processing the queue.
  const traffic = await request.get(`${API}/traffic`)
  const trafficText = await traffic.text()
  expect(traffic.ok(), trafficText).toBeTruthy()
  const flags = JSON.parse(trafficText) as { waiting_room?: boolean; async_booking?: boolean }
  test.skip(
    !flags.waiting_room || !flags.async_booking,
    'Needs WAITING_ROOM_ENABLED and ASYNC_BOOKING_ENABLED, plus the booking worker.',
  )
  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByRole('form', { name: 'Search trains' })).toBeVisible()
  await chooseStation(page, 'From', 'XiJiu', /Hong Kong West Kowloon(?! Station)/)
  await chooseStation(page, 'To', 'Futian', /Futian/)
  // The date control is a radio clipped off screen. A person taps the word Tomorrow.
  await page.getByText('Tomorrow', { exact: true }).click()
  await page.getByRole('button', { name: 'Search trains' }).click()

  await page.getByRole('link', { name: 'Select' }).first().click()

  await expect(page.getByRole('heading', { name: 'Waiting room' })).toBeVisible()
  await page.getByRole('button', { name: 'Join the queue' }).click()
  await expect(page.getByRole('status')).toContainText('You are in')
  await page.getByRole('button', { name: 'Choose passengers' }).click()

  await page.getByLabel('Passenger 1 full name').fill('Ryan Chan')
  await page.getByRole('button', { name: 'Continue to seats' }).click()
  await page.locator('[role="checkbox"][data-seat]:not([aria-disabled="true"])').first().click()

  const queued = page.waitForResponse(
    (response) => response.url().includes('/bookings/queue') && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: /Hold seat/ }).click()
  const response = await queued
  expect(response.status()).toBe(202)
  const body = await response.json()
  expect(body.mode).toBe('queued')

  await page.waitForURL(/\/checkout\/RL-[A-Z0-9]+/)
  await expect(page.getByRole('heading', { name: 'Review and pay' })).toBeVisible()
  const passenger = page.getByRole('listitem').filter({ hasText: 'Ryan Chan' })
  await expect(passenger.getByText('Ryan Chan', { exact: true })).toBeVisible()
  await expect(passenger.getByText(/^Seat \d+/)).toBeVisible()
  await expect(page.getByText(/Booking reference RL-/)).toBeVisible()
})
