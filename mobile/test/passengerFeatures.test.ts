import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readStoredPass } from '../src/lib/admissionToken.ts'
import { chatCheckoutPath } from '../src/lib/chat.ts'
import { contactFields, contactLine, contactProblems } from '../src/lib/contact.ts'
import { QueueError, settleQueuedBooking } from '../src/lib/holdQueue.ts'
import { journeySearchPath, partySize } from '../src/lib/party.ts'
import { favouriteKey, parseFavourites, parsePassengers } from '../src/lib/userData.ts'

test('contact details match the web booking rules', () => {
  assert.deepEqual(contactProblems('', ''), {})
  assert.deepEqual(contactProblems('ada@example.com', '+852 9123 4567'), {})
  assert.equal(contactProblems('not-an-email', '').email, 'Enter a valid email, or leave it blank')
  assert.equal(contactProblems('', '12').phone, 'Enter a valid phone number, or leave it blank')
  assert.deepEqual(contactFields(' ada@example.com ', '  '), {
    contact_email: 'ada@example.com',
    contact_phone: null,
  })
  assert.equal(contactLine('ada@example.com', '91234567'), 'ada@example.com · 91234567')
  assert.equal(contactLine(null, ''), '')
})

test('party size is sent only for 1 to 9 passengers', () => {
  assert.equal(partySize('2'), 2)
  assert.equal(partySize(1), 1)
  assert.equal(partySize(9), 9)
  assert.equal(partySize(0), undefined)
  assert.equal(partySize(10), undefined)
  assert.equal(partySize(''), undefined)
  assert.equal(
    journeySearchPath('HKW', 'GZS', '2026-11-26', 9),
    '/journeys/search?origin=HKW&destination=GZS&date=2026-11-26&passengers=9',
  )
  assert.equal(journeySearchPath('HKW', 'GZS', '2026-11-26', 0), '/journeys/search?origin=HKW&destination=GZS&date=2026-11-26')
  assert.equal(journeySearchPath('HKW', 'GZS', '2026-11-26'), '/journeys/search?origin=HKW&destination=GZS&date=2026-11-26')
})

test('favourites and saved passengers use the web records', () => {
  assert.equal(favouriteKey('G6531', 'HKW', 'GZS'), 'G6531|HKW|GZS')
  assert.deepEqual(parseFavourites([{ id: 4, train_code: 'G6531', origin: 'HKW', destination: 'GZS' }]), [
    { id: 4, key: 'G6531|HKW|GZS', trainCode: 'G6531', origin: 'HKW', destination: 'GZS' },
  ])
  assert.deepEqual(parsePassengers([{ id: 2, name: 'Ada Lovelace' }, { id: 3, name: ' ' }]), [{ id: 2, name: 'Ada Lovelace' }])
})

test('chat checkout stays inside the app and ignores a hosted payment page', () => {
  assert.equal(chatCheckoutPath({ checkout_url: '/checkout/RL-AB12' }), '/checkout/RL-AB12')
  assert.equal(chatCheckoutPath({ checkout_url: 'https://checkout.stripe.com/pay', booking_ref: 'RL-AB12' }), '/checkout/RL-AB12')
  assert.equal(chatCheckoutPath({ checkout_url: '', booking_ref: 'RL-AB12' }), null)
  assert.equal(chatCheckoutPath({ reply: 'hello' }), null)
})

test('an expired waiting-room pass is not reused', () => {
  const now = Date.parse('2026-11-26T03:00:00Z')
  assert.equal(readStoredPass(null, now), null)
  assert.deepEqual(readStoredPass(JSON.stringify({ token: 'pass', expiresAt: '2026-11-26T04:00:00Z' }), now), {
    token: 'pass',
    expiresAt: '2026-11-26T04:00:00Z',
  })
  assert.equal(readStoredPass(JSON.stringify({ token: 'pass', expiresAt: '2026-11-26T02:00:00Z' }), now), null)
  assert.equal(readStoredPass('not-json', now), null)
})

test('a flash-sale queue confirms, rejects, or times out like the website', async () => {
  const immediate = await settleQueuedBooking(
    { mode: 'sync', job_id: null, status: 'confirmed', booking: { booking_ref: 'RL-1' }, detail: null },
    5,
    async () => {
      throw new Error('should not poll')
    },
  )
  assert.equal(immediate.data.booking_ref, 'RL-1')

  let polls = 0
  const confirmed = await settleQueuedBooking(
    { mode: 'queued', job_id: 'job-1', status: 'queued', booking: null, detail: null },
    8,
    async () => {
      polls += 1
      if (polls === 1) return { job_id: 'job-1', status: 'queued', booking: null, detail: null, http_status: null }
      return { job_id: 'job-1', status: 'confirmed', booking: { booking_ref: 'RL-2' }, detail: null, http_status: 200 }
    },
    async () => {},
    3,
  )
  assert.equal(confirmed.data.booking_ref, 'RL-2')
  assert.equal(confirmed.sentAt, 8)

  await assert.rejects(
    () =>
      settleQueuedBooking(
        { mode: 'queued', job_id: 'job-2', status: 'queued', booking: null, detail: null },
        1,
        async () => ({ job_id: 'job-2', status: 'rejected', booking: null, detail: 'Seat taken', http_status: 409 }),
        async () => {},
        2,
      ),
    (error: unknown) => error instanceof QueueError && error.status === 409 && error.message === 'Seat taken',
  )

  await assert.rejects(
    () =>
      settleQueuedBooking(
        { mode: 'queued', job_id: null, status: 'queued', booking: null, detail: null },
        1,
        async () => {
          throw new Error('no job')
        },
      ),
    (error: unknown) => error instanceof QueueError && error.status === 503,
  )
})
