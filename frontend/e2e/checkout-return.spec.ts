import { expect, test, type Page, type Route } from '@playwright/test'

/** Stripe returns as a new page load, so the order list must be fetched again. */
const REF = 'RL-C3A5CF'
const SESSION = 'cs_test_return'
const STALE_REF = 'RL-OLD001'
const USER_ID = 7

test('a checkout return waits for fresh orders without persisting them', async ({ page }) => {
  const listHits: string[] = []
  const confirmBodies: string[] = []
  let holdList = false
  let openList = () => {}
  const listOpened = new Promise<void>((resolve) => {
    openList = resolve
  })

  await signIn(page)

  await page.route(
    (url) => url.pathname === '/api/bookings' || url.pathname.startsWith('/api/bookings/') || url.pathname === '/api/time',
    async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (request.method() === 'GET' && path === '/api/bookings') {
        listHits.push(request.url())
        if (holdList) await listOpened
        return json(route, holdList ? [booking(REF, 'reserved')] : [booking(STALE_REF, 'reserved')])
      }
      if (request.method() === 'POST' && path === `/api/bookings/${REF}/confirm`) {
        confirmBodies.push(request.postData() ?? '')
        return json(route, booking(REF, 'paid'))
      }
      if (request.method() === 'GET' && path === '/api/time') {
        return json(route, { server_time: '2026-10-21T03:00:00' })
      }
      return json(route, { detail: 'not used by this test' }, 404)
    },
  )

  await page.goto('/orders')
  await expect(page.getByText(STALE_REF)).toBeVisible()
  await expect.poll(() => cacheHas(page, '"buster":"v3"')).toBe(true)
  expect(await cacheHas(page, STALE_REF)).toBe(false)

  const hitsBeforeReturn = listHits.length
  holdList = true
  await page.goto(`/checkout/${REF}?session_id=${SESSION}`)
  await expect(page.getByRole('heading', { name: 'Pay' })).toBeVisible()
  // Wait for the fresh list before reporting a missing booking.
  await expect
    .poll(async () => (await page.getByText('Booking not found').count()) > 0 || listHits.length > hitsBeforeReturn)
    .toBe(true)
  await expect(page.getByText('Booking not found')).toHaveCount(0)
  expect(listHits.length).toBeGreaterThan(hitsBeforeReturn)

  openList()

  await expect(page.getByText(`Payment complete · ${REF}`)).toBeVisible()
  expect(confirmBodies.some((body) => body.includes(SESSION))).toBe(true)
  await expect(page.getByText('Booking not found')).toHaveCount(0)
})

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
}

function booking(ref: string, status: 'reserved' | 'paid') {
  return {
    booking_ref: ref,
    status,
    total_fare: '68.00',
    hold_expires_at: status === 'reserved' ? '2099-01-01T00:00:00' : null,
    contact_email: 'user@example.com',
    contact_phone: null,
    tickets: [
      {
        id: status === 'paid' ? 501 : 500,
        schedule_id: 9,
        train_code: 'G6581',
        service_date: '2026-10-22',
        seat_no: '02A',
        seat_class: 'standard',
        passenger_name: 'Ryan Chan',
        origin: 'Hong Kong West Kowloon',
        destination: 'Futian',
        depart_at: '2026-10-22T09:00:00',
        arrive_at: '2026-10-22T09:20:00',
        fare: '68.00',
        status,
        booking_ref: ref,
        ticket_code: status === 'paid' ? `RAILLINK:2:${ref}:501:G6581:2026-10-22:02A:signed` : null,
      },
    ],
  }
}

async function cacheHas(page: Page, ref: string) {
  return page.evaluate(async (needle) => {
    const raw = await new Promise<string>((resolve, reject) => {
      const open = indexedDB.open('raillink-cache')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        if (!db.objectStoreNames.contains('queries')) {
          db.close()
          resolve('')
          return
        }
        const tx = db.transaction('queries', 'readonly')
        const request = tx.objectStore('queries').get('raillink-query-cache')
        request.onsuccess = () => {
          db.close()
          resolve(typeof request.result === 'string' ? request.result : JSON.stringify(request.result ?? ''))
        }
        request.onerror = () => reject(request.error)
      }
    })
    return raw.includes(needle)
  }, ref)
}

async function signIn(page: Page) {
  await page.addInitScript((userId) => {
    const claims = {
      sub: String(userId),
      email: 'user@example.com',
      is_admin: false,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }
    const b64 = (value: string) => btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    const token = `${b64(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64(JSON.stringify(claims))}.sig`
    localStorage.setItem('raillink.token', token)
  }, USER_ID)
}

test('switching holds in the assistant pays for the displayed reference and fare', async ({ page }) => {
  await signIn(page)
  const second = { ...booking('RL-BBBBBB', 'reserved'), total_fare: '92.00' }
  await page.route('**/api/bookings', (route) => json(route, [booking(REF, 'reserved'), second]))
  await page.route('**/api/chat', (route) => json(route, {
    reply: 'Your other booking', booking_ref: second.booking_ref, checkout_url: '/checkout/RL-BBBBBB', card: null,
  }))
  const attempts: string[] = []
  await page.route('**/api/bookings/*/checkout*', (route) => {
    attempts.push(new URL(route.request().url()).pathname)
    return json(route, { detail: 'Temporary outage' }, 503)
  })
  await page.goto(`/checkout/${REF}`)
  await expect(page.getByText(`Booking reference ${REF}`)).toBeVisible()
  await page.getByRole('button', { name: 'Booking assistant' }).click()
  await page.getByRole('textbox', { name: 'Message the assistant' }).fill('Open my other booking')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByText('Booking reference RL-BBBBBB')).toBeVisible()
  await page.getByRole('button', { name: /^Pay HK\$92/ }).click()
  await expect(page.getByText('Temporary outage')).toBeVisible()
  expect(attempts).toEqual(['/api/bookings/RL-BBBBBB/checkout'])
  await expect(page.getByRole('button', { name: /with test checkout/ })).toHaveCount(0)
})

test('a failed Stripe return cannot switch to demo checkout', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/bookings', (route) => json(route, [booking(REF, 'reserved')]))
  await page.route('**/api/bookings/*/confirm', (route) => json(route, { detail: 'Payment check unavailable' }, 503))
  await page.goto(`/checkout/${REF}?session_id=${SESSION}`)
  await expect(page.getByText('Payment check unavailable')).toBeVisible()
  await expect(page.getByRole('button', { name: /with test checkout/ })).toHaveCount(0)
})

test('release backs off on outage and accepts payment that settles during retry', async ({ page }) => {
  await signIn(page)
  const expired = { ...booking(REF, 'reserved'), hold_expires_at: '2024-01-01T00:00:00Z' }
  const posts: number[] = []
  await page.route('**/api/bookings', (route) => json(route, [posts.length >= 2 ? booking(REF, 'paid') : expired]))
  await page.route('**/api/bookings/*/cancel*', (route) => {
    posts.push(Date.now())
    return posts.length === 1 ? json(route, { detail: 'Busy' }, 503) : json(route, booking(REF, 'paid'))
  })
  await page.goto('/orders')
  await expect.poll(() => posts.length, { timeout: 12_000 }).toBeGreaterThanOrEqual(2)
  expect(posts[1] - posts[0]).toBeGreaterThanOrEqual(4500)
  await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('This hold has expired')).toHaveCount(0)
  expect(posts).toHaveLength(2)
})

test('an explicit demo offer can pay the current hold', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/bookings', (route) => json(route, [booking(REF, 'reserved')]))
  await page.route('**/api/bookings/*/checkout*', (route) => json(route, {
    detail: { code: 'mock_checkout_available', message: 'Demo checkout enabled' },
  }, 503))
  await page.route(`**/api/bookings/${REF}/pay-mock`, (route) => json(route, booking(REF, 'paid')))
  await page.goto(`/checkout/${REF}`)
  await page.getByRole('button', { name: /^Pay HK/ }).click()
  await page.getByRole('button', { name: /with test checkout/ }).click()
  await expect(page.getByText(`Payment complete · ${REF}`)).toBeVisible()
})

test('chat keeps sending after ten replies', async ({ page }) => {
  await signIn(page)
  const lengths: number[] = []
  await page.route('**/api/bookings', (route) => json(route, []))
  await page.route('**/api/chat', (route) => {
    const messages = route.request().postDataJSON().messages
    lengths.push(messages.length)
    return json(route, { reply: `Received ${messages.at(-1).content}`, card: null })
  })
  await page.goto('/orders')
  await page.getByRole('button', { name: 'Booking assistant' }).click()
  for (let i = 1; i <= 11; i++) {
    await page.getByRole('textbox', { name: 'Message the assistant' }).fill(`message ${i}`)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText(`Received message ${i}`, { exact: true })).toBeVisible()
  }
  expect(lengths).toEqual([1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 20])
})

test('ticket access closes offline and rechecks the server on reconnect', async ({ page }) => {
  await signIn(page)
  let status = 200
  await page.route('**/api/bookings', (route) =>
    json(route, status === 200 ? [booking(REF, 'paid')] : { detail: 'Unavailable' }, status),
  )
  await page.goto('/tickets/501')
  const qr = page.getByRole('img', { name: /Gate QR code for Ryan Chan/ })
  await expect(qr).toBeVisible()
  await expect.poll(() => cacheHas(page, '"buster":"v3"')).toBe(true)
  expect(await cacheHas(page, 'RAILLINK:2:')).toBe(false)
  expect(await cacheHas(page, REF)).toBe(false)

  await page.context().setOffline(true)
  await expect(page.getByText('Connect to view tickets')).toBeVisible()
  await expect(qr).toHaveCount(0)
  status = 503
  await page.context().setOffline(false)
  await expect(page.getByText('Tickets could not be loaded')).toBeVisible()
  await expect(qr).toHaveCount(0)
  status = 200
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(qr).toBeVisible()
  status = 401
  await page.getByRole('link', { name: 'Tickets', exact: true }).first().click()
  await expect(page).toHaveURL(/login\?next=/)
  await expect(qr).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('raillink.token'))).toBeNull()
})

test('an open ticket disappears when the session expires', async ({ page }) => {
  await page.clock.install()
  await signIn(page)
  await page.route('**/api/bookings', (route) => json(route, [booking(REF, 'paid')]))
  await page.goto('/tickets/501')
  const qr = page.getByRole('img', { name: /Gate QR code/ })
  await expect(qr).toBeVisible()
  await page.clock.fastForward(3_601_000)
  await expect(page).toHaveURL(/login\?next=/)
  await expect(qr).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('raillink.token'))).toBeNull()
})

test('a signed-out upgrade erases legacy passes and bookings before a direct link can show them', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByLabel('Email')).toBeVisible()
  await page.evaluate(async (old) => {
    const write = (name: string, store: string, key: string | number, value: unknown) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name)
        open.onupgradeneeded = () => open.result.createObjectStore(store)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction(store, 'readwrite')
          tx.objectStore(store).put(value, key)
          tx.oncomplete = () => { db.close(); resolve() }
          tx.onabort = () => reject(tx.error)
        }
      })
    const owner = { userId: 7, email: 'user@example.com' }
    await write('raillink-wallet', 'tickets', 501, {
      ...owner, ticketId: 501, passengerName: 'Ryan Chan', qrPayload: old.tickets[0].ticket_code,
    })
    const previous = {
      timestamp: Date.now(), buster: 'v2',
      clientState: { mutations: [], queries: [{ queryKey: ['bookings', 7], state: { data: [old] } }] },
    }
    await write('raillink-cache', 'queries', 'raillink-query-cache', JSON.stringify(previous))
    localStorage.setItem('raillink.walletOwner', JSON.stringify(owner))
    localStorage.setItem('raillink.token', `old.${btoa(JSON.stringify({ sub: '7', exp: 1 }))}.sig`)
  }, booking(REF, 'paid'))
  await page.goto('/tickets/501')
  await expect(page).toHaveURL(/login\?next=/)
  await expect(page.getByRole('img', { name: /Gate QR code/ })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('raillink.walletOwner'))).toBeNull()
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name))).not.toContain('raillink-wallet')
  await expect.poll(() => cacheHas(page, 'RAILLINK:2:')).toBe(false)
  await page.goto('/tickets')
  await expect(page).toHaveURL(/login\?next=/)
})
