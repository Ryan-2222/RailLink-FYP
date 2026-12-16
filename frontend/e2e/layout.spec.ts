import { todayIso } from '../../shared/src/format'
import { API } from './testServer'
import { expect, test, type Locator, type Page } from '@playwright/test'

test('column headings are visible when the results board is wide', async ({ page, request }) => {
  const today = todayIso()
  const search = await request.get(`${API}/journeys/search`, {
    params: { origin: 'Futian', destination: 'Humen', date: today },
  })
  expect(search.ok()).toBeTruthy()
  expect((await search.json()).length).toBeGreaterThan(0)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/results?from=FTN&to=HMN&date=${today}`)
  const heads = page.locator('.results-board-head')
  await expect(heads.first()).toBeVisible()
  expect(await heads.count()).toBeGreaterThan(0)

  for (const head of await heads.all()) {
    await expect(head.getByText('Depart', { exact: true })).toBeVisible()
    await expect(head.getByText('Arrive', { exact: true })).toBeVisible()
    await expect(head.getByText('Duration', { exact: true })).toBeVisible()
    await expect(head.getByText('Train', { exact: true })).toBeVisible()
    await expect(head.getByText('Seats', { exact: true })).toBeVisible()
    await expect(head.getByText('Fare', { exact: true })).toBeVisible()

    const measured = await head.evaluate((el) => {
      const labels = ['Depart', 'Arrive', 'Duration', 'Train', 'Seats', 'Fare']
      const boxes = labels.map((name) => {
        const child = [...el.children].find((node) => node.textContent === name)
        const rect = child?.getBoundingClientRect()
        return rect ? { name, x: rect.x, y: rect.y, right: rect.right, width: rect.width } : null
      })
      const board = el.closest('[class*="@container/board"]')
      const row = el.closest('section')?.querySelector('article')
      const cells = row
        ? [1, 2, 3, 4, 5, 6].map((n) => {
            const cell = [...row.querySelectorAll('[class*="col-start-"]')].find((node) =>
              node.className.split(/\s+/).some((cls) => cls.endsWith(`col-start-${n}`)),
            )
            const rect = cell?.getBoundingClientRect()
            return rect ? { n, x: rect.x, right: rect.right } : null
          })
        : []
      return {
        display: getComputedStyle(el).display,
        tracks: getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length,
        boardWidth: board?.getBoundingClientRect().width ?? 0,
        headHeight: el.getBoundingClientRect().height,
        boxes,
        cells,
      }
    })

    expect(measured.display).toBe('grid')
    expect(measured.tracks).toBe(7)
    expect(measured.boardWidth).toBeGreaterThan(800)
    expect(measured.headHeight).toBeLessThan(56)
    expect(measured.boxes.every((box) => box !== null)).toBe(true)
    const boxes = measured.boxes.filter((box) => box !== null)
    const depart = boxes.find((box) => box.name === 'Depart')
    const arrive = boxes.find((box) => box.name === 'Arrive')
    const fare = boxes.find((box) => box.name === 'Fare')
    expect(depart).toBeTruthy()
    expect(arrive).toBeTruthy()
    expect(fare).toBeTruthy()
    // A stacked heading gives Depart and Arrive different tops and one full-width track.
    expect(Math.abs(depart!.y - arrive!.y)).toBeLessThan(2)
    expect(arrive!.x).toBeGreaterThan(depart!.x)
    expect(Math.abs(fare!.y - depart!.y)).toBeLessThan(2)
    expect(Math.max(...boxes.map((box) => box.y)) - Math.min(...boxes.map((box) => box.y))).toBeLessThan(2)
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThan(boxes[i - 1].x)
    expect(boxes.find((box) => box.name === 'Train')?.width).toBeGreaterThan(160)
    expect(measured.cells.every((cell) => cell !== null)).toBe(true)
    const cells = measured.cells.filter((cell) => cell !== null)
    for (let i = 0; i < boxes.length; i++) {
      expect(Math.abs(boxes[i].x - cells[i].x)).toBeLessThan(2)
      expect(Math.abs(boxes[i].right - cells[i].right)).toBeLessThan(2)
    }
  }

  // At 1280 the details pane leaves the board under 50rem, so the card layout hides the heading.
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(heads.first()).toBeHidden()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(heads.first()).toBeHidden()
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
