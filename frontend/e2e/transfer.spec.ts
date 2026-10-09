import { expect, test } from '@playwright/test'

/**
 * Books a one-change journey through the real pages.
 * Tomorrow is used so a morning train has not already left.
 *
 * Futian is the destination so the result is G6581 + G6532, changing at
 * ShenZhenbei. That pair is on the core timetable. XiJiuLong → GuangZhouNan
 * is only the G6531 direct unless the extra feeder trains are loaded, and
 * that direct can be sold out.
 */
test('book a transfer, pay, and open the ticket', async ({ page }) => {
  await page.goto('/')

  await page.getByRole('combobox', { name: 'From' }).fill('XiJiu')
  await page.getByRole('option', { name: /XiJiuLong/ }).click()
  await page.getByRole('combobox', { name: 'To' }).fill('Futian')
  await page.getByRole('option', { name: /Futian/ }).click()
  // The radio itself is visually hidden. Click the day label the way a person would.
  await page.locator('label').filter({ hasText: /^Tomorrow/ }).click()
  await expect(page.getByRole('radio', { name: /Tomorrow/ })).toBeChecked()
  await page.getByRole('button', { name: 'Search trains' }).click()

  const transfer = page.locator('article').filter({ hasText: '1 change' }).first()
  await expect(transfer).toBeVisible()
  await expect(transfer.getByText(/Change at ShenZhenbei/)).toBeVisible()
  await expect(transfer.getByText(/wait \d+ min/)).toBeVisible()
  await transfer.getByRole('link', { name: 'Select' }).click()

  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await page.getByLabel('Passenger 1 full name').fill('Ryan Chan')
  await page.getByRole('button', { name: 'Continue to seats' }).click()

  await page.getByRole('checkbox', { name: /, available/ }).first().click()
  await page.getByRole('button', { name: 'Continue to the next train' }).click()
  await page.getByRole('checkbox', { name: /, available/ }).first().click()
  await page.getByRole('button', { name: /Hold seat for/ }).click()

  await expect(page.getByRole('heading', { name: 'Review and pay' })).toBeVisible()
  await expect(page.getByText(/Change at ShenZhenbei/)).toBeVisible()

  await page.getByRole('button', { name: /^Pay / }).click()
  await page.getByRole('button', { name: /test checkout/i }).click()

  await expect(page.getByText(/Payment complete/)).toBeVisible()
  await page.getByRole('link', { name: 'Show QR' }).first().click()
  await expect(page.getByRole('img', { name: /Gate QR code/ })).toBeVisible()
  await expect(page.getByText('Seat', { exact: true })).toBeVisible()
})
