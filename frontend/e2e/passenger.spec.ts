import { expect, test } from '@playwright/test'

// Needs the Compose stack on http://localhost:5173, with today's seed.
test('search Futian to Humen, then sign in', async ({ page }) => {
  await page.goto('/')

  const search = page.getByRole('button', { name: 'Search trains' })
  await expect(search).toBeEnabled()

  await page.getByLabel('From', { exact: true }).selectOption('FTN')
  await page.getByLabel('To', { exact: true }).selectOption('HMN')
  await search.click()

  await expect(page.getByRole('heading', { name: 'Futian → Humen' })).toBeVisible()
  await expect(page.getByRole('heading', { name: /G6531/ })).toBeVisible()
  await expect(page.getByText('1 train found')).toBeVisible()

  await page.getByRole('link', { name: 'Account' }).click()
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByRole('heading', { name: 'Account' })).toBeVisible()
  await expect(page.getByText('user@example.com')).toBeVisible()
})
