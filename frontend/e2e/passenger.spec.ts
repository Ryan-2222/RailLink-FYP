import { expect, test } from '@playwright/test'
import { chooseStation } from './support'

// Needs the Compose stack on http://localhost:5173, with today's seed.
test('search Futian to Humen, then sign in', async ({ page }) => {
  await page.goto('/')

  const search = page.getByRole('button', { name: 'Search trains' })
  await expect(search).toBeEnabled()

  await chooseStation(page, 'From', 'Futian', /Futian/)
  await chooseStation(page, 'To', 'Humen', /Humen/)
  await search.click()

  await expect(page.getByRole('heading', { name: 'Futian → Humen' })).toBeVisible()
  await expect(page.getByRole('heading', { name: /^Train G6531/ })).toBeVisible()
  await expect(page.getByText(/\d+ journeys? found/)).toBeVisible()

  await page.getByRole('link', { name: 'Account' }).click()
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByRole('heading', { name: 'Account' })).toBeVisible()
  await expect(page.getByText('user@example.com')).toBeVisible()
})
