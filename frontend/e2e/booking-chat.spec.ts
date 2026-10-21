import { expect, test } from '@playwright/test'

const API = 'http://127.0.0.1:8000'

test('a passenger types a booking and opens checkout for that hold', async ({ page, request }) => {
  const login = await request.post(`${API}/auth/login`, {
    data: { email: 'user@example.com', password: 'user12345' },
  })
  expect(login.ok()).toBeTruthy()
  const { access_token: token } = await login.json()
  const saved = await request.post(`${API}/me/passengers`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: 'Chat Passenger' },
  })
  expect(saved.ok()).toBeTruthy()

  const before = await request.get(`${API}/bookings`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  const beforeRefs = new Set((await before.json()).map((booking: { booking_ref: string }) => booking.booking_ref))

  await page.goto('/login')
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Booking assistant' })).toBeVisible()
  await page.getByRole('button', { name: 'Booking assistant' }).click()

  const box = page.getByRole('textbox', { name: 'Message the assistant' })
  const panel = page.getByRole('region', { name: 'Booking assistant' })
  await box.pressSequentially(
    'Book the first train from XiJiuLong to Futian tomorrow for passenger Chat Passenger',
    { delay: 12 },
  )
  await page.getByRole('button', { name: 'Send' }).click()

  await expect(panel.getByText('Hold these seats?')).toBeVisible()
  await expect(panel.getByRole('listitem').filter({ hasText: 'Hong Kong West Kowloon Station → Futian' })).toBeVisible()
  await expect(panel.getByRole('listitem').filter({ hasText: 'Chat Passenger' })).toBeVisible()
  await expect(panel.getByRole('listitem').filter({ hasText: /not held yet/i })).toBeVisible()
  await expect(page.getByLabel(/card number/i)).toHaveCount(0)

  const heldYet = await request.get(`${API}/bookings`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  const heldRefs = (await heldYet.json())
    .map((booking: { booking_ref: string }) => booking.booking_ref)
    .filter((ref: string) => !beforeRefs.has(ref))
  expect(heldRefs).toEqual([])

  await box.pressSequentially('yes', { delay: 40 })
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(panel.getByText('Continue to checkout?')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Review and pay' })).toBeVisible()
  await expect(page.getByLabel(/card number/i)).toHaveCount(0)
  await expect(page.locator('input[name="cardnumber"], input[autocomplete="cc-number"]')).toHaveCount(0)

  const reserved = await request.get(`${API}/bookings`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  const created = (await reserved.json()).filter(
    (booking: { booking_ref: string; status: string; tickets: { passenger_name: string }[] }) =>
      !beforeRefs.has(booking.booking_ref) &&
      booking.status === 'reserved' &&
      booking.tickets.some((ticket) => ticket.passenger_name === 'Chat Passenger'),
  )
  expect(created).toHaveLength(1)

  await panel.getByRole('button', { name: 'Review and pay' }).click()
  await page.waitForURL(new RegExp(`/checkout/${created[0].booking_ref}$`))
  await expect(page.getByRole('heading', { name: 'Review and pay' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Seats held for you' })).toBeVisible()
  await expect(page.getByText(created[0].booking_ref)).toBeVisible()
  await expect(page.getByLabel(/card number/i)).toHaveCount(0)
})
