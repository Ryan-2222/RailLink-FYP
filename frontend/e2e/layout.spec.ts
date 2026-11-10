import { expect, test, type Locator, type Page } from '@playwright/test'

const API = 'http://127.0.0.1:8000'

test('column headings are visible when the results board is wide', async ({ page, request }) => {
  const today = new Date().toISOString().slice(0, 10)
  const search = await request.get(`${API}/journeys/search`, {
    params: { origin: 'Futian', destination: 'Humen', date: today },
  })
  expect(search.ok()).toBeTruthy()
  expect((await search.json()).length).toBeGreaterThan(0)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/results?from=FTN&to=HMN&date=${today}`)
  const head = page.locator('.results-board-head').first()
  await expect(head).toBeVisible()
  await expect(head.getByText('Depart', { exact: true })).toBeVisible()
  await expect(head.getByText('Arrive', { exact: true })).toBeVisible()
  await expect(head.getByText('Train', { exact: true })).toBeVisible()
  await expect(head.getByText('Seats', { exact: true })).toBeVisible()
  await expect(head.getByText('Fare', { exact: true })).toBeVisible()

  const measured = await head.evaluate((el) => {
    const board = el.closest('[class*="@container/board"]')
    const train = [...el.children].find((child) => child.textContent === 'Train')
    return {
      display: getComputedStyle(el).display,
      boardWidth: board?.getBoundingClientRect().width ?? 0,
      trainWidth: train?.getBoundingClientRect().width ?? 0,
    }
  })
  expect(measured.display).toBe('grid')
  expect(measured.boardWidth).toBeGreaterThan(800)
  expect(measured.trainWidth).toBeGreaterThan(160)
})

test('the header closes the assistant on a phone and on wider screens', async ({ page, request }) => {
  const email = `layout-${Date.now()}@example.com`
  const password = 'layoutpass1'
  const created = await request.post(`${API}/auth/register`, {
    data: { email, password },
  })
  expect(created.ok(), await created.text()).toBeTruthy()

  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Booking assistant' })).toBeVisible()

  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    const open = page.getByRole('button', { name: 'Booking assistant' })
    await open.click()
    const panel = page.getByRole('region', { name: 'Booking assistant' })
    await expect(panel).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Message the assistant' })).toBeFocused()

    if (width === 390) {
      await panel.getByRole('button', { name: 'Hide panel' }).click()
      await expect(panel).toBeHidden()
      await expect(page.getByRole('button', { name: 'Booking assistant' })).toBeFocused()
      await page.getByRole('button', { name: 'Booking assistant' }).click()
      await expect(panel).toBeVisible()
    }

    const close = page.getByRole('button', { name: 'Close booking assistant' })
    await expect(close).toBeVisible()
    expect(await buttonAtPoint(page, close)).toBe('Close booking assistant')
    await close.click()
    await expect(panel).toBeHidden()
    await expect(page.getByRole('button', { name: 'Booking assistant' })).toBeFocused()
  }
})

async function buttonAtPoint(page: Page, locator: Locator): Promise<string> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') ?? '',
    { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 },
  )
}
