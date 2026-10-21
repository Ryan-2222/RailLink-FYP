import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * Stripe Checkout leaves the app and comes back to /checkout/{ref}?session_id=…
 * as a new page load. The order list saved in IndexedDB can still be inside
 * the 30s fresh window and not contain the hold, because that write is
 * throttled and the tab often closes before it lands. A fresh cache does not
 * refetch on its own, so the return must ask GET /bookings again.
 */
const REF = 'RL-C3A5CF'
const SESSION = 'cs_test_return'
const STALE_REF = 'RL-OLD001'
const USER_ID = 7

test('a checkout return refetches a booking missing from the fresh cache', async ({ page }) => {
  const listHits: string[] = []
  const confirmBodies: string[] = []
  let holdList = false
  let openList = () => {}
  const listOpened = new Promise<void>((resolve) => {
    openList = resolve
  })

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
  await expect.poll(() => cacheHas(page, STALE_REF), { timeout: 10_000 }).toBe(true)

  const hitsBeforeReturn = listHits.length
  holdList = true
  await page.goto(`/checkout/${REF}?session_id=${SESSION}`)
  await expect(page.getByRole('heading', { name: 'Pay' })).toBeVisible()
  // The restored list is fresh and names a different booking. "Booking not
  // found" before the held GET returns means the page trusted that cache.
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
        origin: 'Hong Kong West Kowloon Station',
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
