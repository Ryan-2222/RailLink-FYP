import { expect, test } from '@playwright/test'

test('a passenger joins the queue, is admitted, and sees the held ticket', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByRole('form', { name: 'Search trains' })).toBeVisible()
  await page.getByLabel('From', { exact: true }).selectOption('HKW')
  await page.getByLabel('To', { exact: true }).selectOption('FTN')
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

  await expect(page.getByText('Ryan Chan')).toBeVisible()
  await expect(page.getByText(/Seat \d+/)).toBeVisible()
  await expect(page.getByText(/Booking reference RL-/)).toBeVisible()
})
