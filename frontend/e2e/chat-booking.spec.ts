import { expect, test, type APIRequestContext } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const API = 'http://127.0.0.1:8000'
const shots = '/opt/cursor/artifacts/screenshots'

test.beforeAll(() => {
  mkdirSync(shots, { recursive: true })
})

test('a passenger books by typing in the chat', async ({ page, request }) => {
  await prepare(request)

  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL('/')

  await page.locator('a[href="/assistant"]:visible').click()
  await expect(page.getByRole('heading', { name: 'Booking assistant' })).toBeVisible()

  const box = page.getByLabel('Message')
  await box.click()
  await box.pressSequentially(
    'two tickets HK West Kowloon to Guangzhou South tomorrow morning, business class, window',
    { delay: 12 },
  )
  await page.screenshot({ path: `${shots}/01-typed-request.png` })
  await page.getByRole('button', { name: 'Send' }).click()

  const standard = page.getByRole('button', { name: 'Use standard class' })
  const hold = page.getByRole('button', { name: 'Hold these seats' })
  await expect(standard.or(hold)).toBeVisible()
  if (await standard.isVisible()) await standard.click()
  await expect(hold).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: 'Chan Tai Man' })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: 'Wong Siu Ming' })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: 'window' }).first()).toBeVisible()
  await page.screenshot({ path: `${shots}/02-proposal-before-hold.png` })

  await hold.click()
  await expect(page.getByText(/Reference RL-|參考編號 RL-/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue to payment' })).toBeVisible()
  await page.screenshot({ path: `${shots}/03-seats-held.png` })

  await page.getByRole('button', { name: 'Continue to payment' }).click()
  await page.waitForURL(/\/checkout\/RL-/)
  await expect(page.getByRole('button', { name: /Pay / })).toBeVisible()
  await page.screenshot({ path: `${shots}/04-checkout.png` })

  await page.getByRole('button', { name: /Pay / }).click()
  await expect(page.getByText(/Payment complete/)).toBeVisible()
  await expect(page.getByRole('link', { name: /Chan Tai Man/ })).toBeVisible()
  await page.screenshot({ path: `${shots}/05-paid.png` })
})

test('traditional chinese is understood and does not book on its own', async ({ page, request }) => {
  await prepare(request)
  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL('/')
  await page.goto('/assistant')

  const box = page.getByLabel('Message')
  await box.click()
  await box.pressSequentially('兩張票 香港西九龍到廣州南 明天上午 商務靠窗', { delay: 15 })
  await page.getByRole('button', { name: 'Send' }).click()

  const decline = page.getByRole('button', { name: 'Not now' })
  await expect(decline).toBeVisible()
  await expect(page.getByText(/未有訂票|沒有空的商務座/)).toBeVisible()
  await page.screenshot({ path: `${shots}/06-chinese-proposal.png` })
  await decline.click()
  await expect(page.getByText(/未有留位/)).toBeVisible()
  await expect(page).toHaveURL(/\/assistant/)
})

async function prepare(request: APIRequestContext) {
  const health = await request.get(`${API}/health`)
  expect(health.ok()).toBeTruthy()

  const admin = await token(request, 'admin@example.com', 'admin123')
  const trains = await json(request, '/admin/trains', admin)
  const train = trains.find((item: { code: string }) => item.code === 'G6531')
  if (train && train.business_rows < 2) {
    await request.put(`${API}/admin/trains/${train.id}`, {
      headers: { Authorization: `Bearer ${admin}` },
      data: { code: train.code, capacity: train.capacity, business_rows: 2 },
    })
  }

  const user = await token(request, 'user@example.com', 'user12345')
  const saved = await json(request, '/me/passengers', user)
  for (const passenger of saved) {
    await request.delete(`${API}/me/passengers/${passenger.id}`, {
      headers: { Authorization: `Bearer ${user}` },
    })
  }
  for (const name of ['Chan Tai Man', 'Wong Siu Ming']) {
    const created = await request.post(`${API}/me/passengers`, {
      headers: { Authorization: `Bearer ${user}` },
      data: { name },
    })
    expect(created.ok()).toBeTruthy()
  }
}

async function token(request: APIRequestContext, email: string, password: string) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password } })
  expect(response.ok()).toBeTruthy()
  return (await response.json()).access_token as string
}

async function json(request: APIRequestContext, path: string, access: string) {
  const response = await request.get(`${API}${path}`, {
    headers: { Authorization: `Bearer ${access}` },
  })
  expect(response.ok()).toBeTruthy()
  return response.json()
}
