import { expect, test } from '@playwright/test'
import { chooseStation, passWaitingRoom, resetAdmission } from './support'

/** Book one change through the real pages. Tomorrow keeps a morning train from having already left. */
test('book a transfer, pay, and open the ticket', async ({ page }) => {
  await resetAdmission(page)
  await page.goto('/')

  await chooseStation(page, 'From', 'XiJiu', /Hong Kong West Kowloon(?! Station)/)
  await chooseStation(page, 'To', 'Futian', /Futian/)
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
  await passWaitingRoom(page)

  await page.getByLabel('Passenger 1 full name').fill('Ryan Chan')
  await page.getByRole('button', { name: 'Continue to seats' }).click()

  await page.getByRole('checkbox', { name: /, available/ }).first().click()
  await page.getByRole('button', { name: 'Continue to the next train' }).click()
  await page.getByRole('checkbox', { name: /, available/ }).first().click()
  await page.getByRole('button', { name: /Hold seat for/ }).click()

  await expect(page.getByRole('heading', { name: 'Review and pay' })).toBeVisible()
  await expect(page.getByText(/Change at ShenZhenbei/)).toBeVisible()

  // Pay opens Stripe when a test key is set. The stub sends the browser back.
  // With no key, the page offers the in-app test checkout instead.
  await page.getByRole('button', { name: /^Pay HK\$/ }).click()
  const testCheckout = page.getByRole('button', { name: /test checkout/i })
  const stubCard = page.getByRole('link', { name: 'Pay with test card' })
  await expect(testCheckout.or(stubCard)).toBeVisible()
  if (await stubCard.isVisible()) await stubCard.click()
  else await testCheckout.click()

  await expect(page.getByText(/Payment complete/)).toBeVisible()
  await page.getByRole('link', { name: 'Show QR' }).first().click()
  await expect(page.getByRole('img', { name: /Gate QR code/ })).toBeVisible()
  await expect(page.getByText('Seat', { exact: true })).toBeVisible()

  // Signing out in another tab also locks the old ticket and its direct link.
  const ticketUrl = page.url()
  const account = await page.context().newPage()
  await account.goto('/account')
  await account.getByRole('button', { name: 'Sign out' }).click()
  await account.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/login[?]next=/)
  await page.goto(ticketUrl)
  await expect(page).toHaveURL(/login[?]next=/)
  await expect(page.getByRole('img', { name: /Gate QR code/ })).toHaveCount(0)
})
