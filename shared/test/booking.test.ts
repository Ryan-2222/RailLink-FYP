import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApi } from '../src/endpoints'
import { ApiError, createRequest, isOfflineError, NetworkError } from '../src/apiClient'
import { buildLayout } from '../src/seatLayout'
import { placeSeats } from '../src/seatGeometry'
import { holdDeadline, holdReleasePlan, parseServerInstant } from '../src/holds'
import { serverClock } from '../src/serverClock'
import { checkoutMachine, conflictSeats, initialCheckout, initialSelect, passengerProblems, selectMachine } from '../src/booking'
import { newIdempotencyKey } from '../src/fsm'
import { normalizeApiBase, parseCheckoutReturn, returnBaseFrom } from '../src/returnLink'
import { syncServerClock } from '../src/clockSync'
import { decodeSession, watchExpiry } from '../src/session'
import { boardingPasses } from '../src/tickets'
import type { Booking, Seat } from '../src/types'

const businessAndStandard: Seat[] = [
  { seat_no: '01A', taken: false, seat_class: 'business' },
  { seat_no: '01C', taken: true, seat_class: 'business' },
  { seat_no: '01F', taken: false, seat_class: 'business' },
  { seat_no: '02A', taken: false, seat_class: 'standard' },
  { seat_no: '02B', taken: false, seat_class: 'standard' },
  { seat_no: '02C', taken: false, seat_class: 'standard' },
  { seat_no: '02D', taken: false, seat_class: 'standard' },
  { seat_no: '02F', taken: false, seat_class: 'standard' },
]

describe('seat map', () => {
  it('lays out business 2+1 in front of second class 2+3', () => {
    const layout = buildLayout(businessAndStandard)
    expect(layout.name).toBe('2+1 / 2+3')
    expect(layout.rows.map((row) => row.seatClass)).toEqual(['business', 'standard'])
    expect(layout.rows[0]?.columns).toEqual(['A', 'C', null, 'F'])
    expect(layout.rows[1]?.columns).toEqual(['A', 'B', 'C', null, 'D', 'F'])
    const geometry = placeSeats(layout)
    expect(geometry.sections.map((section) => section.label)).toEqual(['Business class', 'Standard class'])
    const business = geometry.placed.find((seat) => seat.seat.seat_no === '01A')
    const standard = geometry.placed.find((seat) => seat.seat.seat_no === '02A')
    expect(business && standard && business.y < standard.y).toBe(true)
  })

  it('uses 2+2 when second class is not a multiple of five', () => {
    const seats: Seat[] = ['A', 'B', 'C', 'D'].map((letter) => ({
      seat_no: `01${letter}`,
      taken: false,
      seat_class: 'standard',
    }))
    expect(buildLayout(seats).name).toBe('2+2')
    expect(placeSeats(buildLayout(seats)).sections).toEqual([])
  })
})

describe('holds and the server clock', () => {
  beforeEach(() => serverClock.reset())

  it('reads a naive timestamp as UTC and prefers the server deadline', () => {
    expect(parseServerInstant('2026-10-20T08:00:00')).toBe(Date.parse('2026-10-20T08:00:00Z'))
    const fromServer = holdDeadline({ hold_expires_at: '2026-10-20T08:10:00' }, 0, 10, () => 0)
    expect(fromServer).toBe(Date.parse('2026-10-20T08:10:00Z'))
    const estimated = holdDeadline({ hold_expires_at: null }, 5_000, 10, (time) => time + 250)
    expect(estimated).toBe(5_000 + 250 + 10 * 60_000)
  })

  it('narrows the offset and starts again if a sample does not fit', () => {
    serverClock.sample('Thu, 01 Jan 2026 00:00:10 GMT', 1_000, 1_400)
    const first = serverClock.uncertainty()
    serverClock.sample('Thu, 01 Jan 2026 00:00:11 GMT', 2_000, 2_200)
    expect(serverClock.uncertainty()).toBeLessThan(first ?? 9999)
    serverClock.sample('Thu, 01 Jan 2026 00:05:00 GMT', 3_000, 3_100)
    expect(serverClock.offset()).not.toBe(0)
  })

  it('does not release a hold that is already paid or still open on the server', () => {
    const past = 1_000
    const now = 5_000
    expect(holdReleasePlan(undefined, past, now, false)).toEqual({ action: 'wait', deadline: null })
    expect(holdReleasePlan({ status: 'paid', hold_expires_at: null }, past, now, true)).toEqual({
      action: 'drop',
      deadline: null,
    })
    expect(holdReleasePlan({ status: 'cancelled', hold_expires_at: null }, past, now, true).action).toBe('drop')
    expect(
      holdReleasePlan({ status: 'reserved', hold_expires_at: '2026-10-20T08:10:00' }, past, Date.parse('2026-10-20T08:09:00Z'), true),
    ).toMatchObject({ action: 'keep' })
    const due = holdReleasePlan(
      { status: 'reserved', hold_expires_at: '2026-10-20T08:10:00' },
      past,
      Date.parse('2026-10-20T08:10:00Z'),
      true,
    )
    expect(due.action).toBe('release')
    expect(due.deadline).toBe(Date.parse('2026-10-20T08:10:00Z'))
  })

  it('syncs from GET /time and ignores a failed sample', async () => {
    const requestTimed = vi.fn(async () => ({
      data: { server_time: new Date(Date.now() + 2_000).toISOString() },
      sentAt: Date.now(),
      receivedAt: Date.now() + 20,
    }))
    await syncServerClock(requestTimed, 2)
    expect(requestTimed).toHaveBeenCalledTimes(2)
    expect(serverClock.uncertainty()).not.toBeNull()
    requestTimed.mockRejectedValueOnce(new Error('offline'))
    await syncServerClock(requestTimed, 1)
    expect(serverClock.uncertainty()).not.toBeNull()
  })
})

describe('booking machine', () => {
  it('ignores a second tap while the hold request is in flight', () => {
    let state = initialSelect(['Ada Lovelace'])
    state = selectMachine.transition(state, { type: 'NEXT' })
    state = selectMachine.transition(state, { type: 'TOGGLE_SEAT', seatNo: '02A' })
    state = selectMachine.transition(state, { type: 'SUBMIT' })
    expect(state.value).toBe('holding')
    const again = selectMachine.transition(state, { type: 'SUBMIT' })
    expect(again).toBe(state)
  })

  it('drops a seat the server says is taken and issues a new idempotency key', () => {
    let state = initialSelect(['Ada Lovelace'])
    state = selectMachine.transition(state, { type: 'NEXT' })
    const key = state.context.idempotencyKey
    state = selectMachine.transition(state, { type: 'TOGGLE_SEAT', seatNo: '01A' })
    state = selectMachine.transition(state, { type: 'SUBMIT' })
    state = selectMachine.transition(state, {
      type: 'HOLD_FAILED',
      message: 'taken',
      conflicts: conflictSeats("Seats already taken on this part of the journey: '01A'"),
    })
    expect(state.value).toBe('seats')
    expect(state.context.seats).toEqual([])
    expect(state.context.conflicts).toEqual(['01A'])
    expect(state.context.idempotencyKey).not.toBe(key)
  })

  it('names up to nine passengers and will not drop the last one', () => {
    let state = initialSelect(['Ada'])
    for (let index = 2; index <= 9; index += 1) {
      state = selectMachine.transition(state, { type: 'ADD_PASSENGER', name: `Passenger ${index}` })
    }
    expect(state.context.passengers).toHaveLength(9)
    expect(selectMachine.transition(state, { type: 'ADD_PASSENGER', name: 'Passenger 10' })).toBe(state)
    const solo = initialSelect(['Ada'])
    expect(selectMachine.transition(solo, { type: 'REMOVE_PASSENGER', index: 0 })).toBe(solo)
  })

  it('asks for a name before the seat map', () => {
    const state = selectMachine.transition(initialSelect(['  ']), { type: 'NEXT' })
    expect(state.value).toBe('passengers')
    expect(passengerProblems(['  '])[0]).toMatch(/full name/)
  })

  it('does not start a second payment while the first is opening', () => {
    let state = initialCheckout('RL-1', false)
    state = checkoutMachine.transition(state, { type: 'PAY' })
    expect(checkoutMachine.transition(state, { type: 'PAY' })).toBe(state)
    const expired = checkoutMachine.transition(state, { type: 'EXPIRE' })
    expect(expired.context.deadlinePassed).toBe(true)
    const failed = checkoutMachine.transition(expired, {
      type: 'PAY_FAILED',
      message: 'The hold ended',
      holdGone: true,
    })
    expect(failed.value).toBe('expired')
  })

  it('keeps idempotency keys inside the server limit', () => {
    expect(newIdempotencyKey().length).toBeLessThanOrEqual(64)
  })
})

/** Mirrors backend `_join` so the Stripe URL keeps the auth-session prefix. */
function stripeSuccess(base: string, ref: string) {
  const path = `checkout/${ref}`
  const joined = base.endsWith('://') || base.endsWith(':///') ? `${base}${path}` : `${base.replace(/\/+$/, '')}/${path}`
  return `${joined}?session_id=cs_test_1`
}

describe('checkout return and the API address', () => {
  it('turns a linking URL into the Stripe return base', () => {
    expect(returnBaseFrom('raillink://checkout')).toBe('raillink://')
    expect(returnBaseFrom('raillink:///checkout')).toBe('raillink:///')
    expect(returnBaseFrom('exp://127.0.0.1:8081/--/checkout')).toBe('exp://127.0.0.1:8081/--')
    expect(returnBaseFrom('http://127.0.0.1:8081/checkout')).toBe('http://127.0.0.1:8081')
  })

  it('keeps the auth-session redirect as a prefix of the Stripe URL', () => {
    const redirects = [
      'raillink:///checkout',
      'raillink://checkout',
      'exp://127.0.0.1:8081/--/checkout',
      'http://127.0.0.1:8081/checkout',
    ]
    for (const redirect of redirects) {
      const success = stripeSuccess(returnBaseFrom(redirect), 'RL-AB12CD')
      expect(success.startsWith(redirect)).toBe(true)
      expect(parseCheckoutReturn(success)).toEqual({ ref: 'RL-AB12CD', sessionId: 'cs_test_1' })
    }
  })

  it('reads the booking ref and session id from a return URL', () => {
    expect(parseCheckoutReturn('raillink://checkout/RL-AB12CD?session_id=cs_test_1')).toEqual({
      ref: 'RL-AB12CD',
      sessionId: 'cs_test_1',
    })
    expect(parseCheckoutReturn('raillink:///checkout/RL-AB12CD?session_id=cs_test_1')).toEqual({
      ref: 'RL-AB12CD',
      sessionId: 'cs_test_1',
    })
    expect(parseCheckoutReturn('http://127.0.0.1:8081/checkout/RL-AB12CD')).toEqual({
      ref: 'RL-AB12CD',
      sessionId: null,
    })
    expect(parseCheckoutReturn('https://example.com/other')).toBeNull()
  })

  it('accepts a host and port and rejects a path', () => {
    expect(normalizeApiBase(' http://10.0.2.2:8000/ ')).toBe('http://10.0.2.2:8000')
    expect(() => normalizeApiBase('http://192.168.1.20:8000/api')).toThrow(/192\.168/)
  })
})

describe('session expiry', () => {
  it('rejects tokens with no numeric expiry', () => {
    expect(decodeSession(`test.${btoa(JSON.stringify({ sub: '1' }))}.sig`)).toBeNull()
  })

  it('closes a session at expiry and cancels timers from earlier logins', () => {
    vi.useFakeTimers()
    try {
      const session = { token: 'test', userId: 1, email: 'user@example.com', isAdmin: false, expiresAt: Date.now() + 2000 }
      const expire = vi.fn()
      const cancel = watchExpiry(session, expire)
      cancel()
      watchExpiry({ ...session, expiresAt: session.expiresAt + 1000 }, expire)
      vi.advanceTimersByTime(2999)
      expect(expire).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(expire).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('API client', () => {
  it('does not expire a new account when an older request returns 401', async () => {
    const onUnauthorized = vi.fn()
    let token = 'first'
    const client = createRequest({
      baseUrl: () => 'http://api.test',
      token: () => token,
      onUnauthorized,
      onResponse: () => {},
      fetch: async () => {
        token = 'second'
        return new Response('{}', { status: 401 })
      },
    })
    await expect(client.request('/bookings')).rejects.toBeInstanceOf(ApiError)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('sends the token, the idempotency key, and reports 401', async () => {
    const onUnauthorized = vi.fn()
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>
      if (String(_url).endsWith('/bookings')) {
        expect(headers.Authorization).toBe('Bearer token')
        expect(headers['Idempotency-Key']).toBe('key-1')
        return new Response(JSON.stringify({ booking_ref: 'RL-1' }), { status: 201 })
      }
      if (String(_url).includes('/cancel')) {
        return new Response(JSON.stringify({ booking_ref: 'RL-1', status: 'cancelled' }), { status: 200 })
      }
      return new Response(JSON.stringify({ detail: 'Not authenticated' }), { status: 401 })
    })
    const client = createRequest({
      baseUrl: () => 'http://api.test',
      token: () => 'token',
      onUnauthorized,
      onResponse: () => {},
      fetch: fetchImpl as typeof fetch,
    })
    const api = createApi(client.request, client.requestTimed)
    await api.createBooking(
      { schedule_id: 1, board_station_id: 1, alight_station_id: 2, seat_nos: ['02A'], passenger_names: ['Ada'] },
      'key-1',
    )
    await expect(api.me()).rejects.toBeInstanceOf(ApiError)
    expect(onUnauthorized).toHaveBeenCalledOnce()
    await api.cancel('RL-1')
    await api.cancel('RL-1', { unpaidOnly: true })
    const urls = fetchImpl.mock.calls.map((call) => String(call[0]))
    expect(urls).toContain('http://api.test/bookings/RL-1/cancel')
    expect(urls).toContain('http://api.test/bookings/RL-1/cancel?unpaid_only=true')
  })

  it('turns a dropped connection into a network error', async () => {
    const client = createRequest({
      baseUrl: () => 'http://api.test',
      token: () => null,
      onUnauthorized: () => {},
      onResponse: () => {},
      fetch: (async () => {
        throw new TypeError('failed')
      }) as typeof fetch,
    })
    await expect(client.request('/stations')).rejects.toBeInstanceOf(NetworkError)
    await client.request('/stations').catch((error: unknown) => expect(isOfflineError(error)).toBe(true))
  })
})

describe('boarding passes', () => {
  it('keeps only paid tickets and uses the server ticket code as the QR', () => {
    const booking = {
      booking_ref: 'RL-1',
      status: 'paid',
      total_fare: '70.00',
      hold_expires_at: null,
      tickets: [
        ticket('reserved', null),
        ticket('paid', 'RAILLINK:2:RL-1:4:G6531:2026-10-21:02A:sig'),
        ticket('paid', null),
        ticket('cancelled', 'cancelled-code'),
        ticket('used', 'used-code'),
      ],
    } satisfies Booking
    const saved = boardingPasses([booking])
    expect(saved).toHaveLength(1)
    expect(saved[0]?.qrPayload).toBe('RAILLINK:2:RL-1:4:G6531:2026-10-21:02A:sig')
    expect(saved[0]).not.toHaveProperty('savedAt')
  })
})

function ticket(status: Booking['tickets'][number]['status'], code: string | null): Booking['tickets'][number] {
  return {
    id: 4,
    schedule_id: 7,
    train_code: 'G6531',
    service_date: '2026-10-21',
    seat_no: '02A',
    seat_class: 'standard',
    passenger_name: 'Ada',
    origin: 'Futian',
    destination: 'GuangZhouNan',
    depart_at: '2026-10-21T23:28:00',
    arrive_at: '2026-10-21T23:50:00',
    fare: '70.00',
    status,
    booking_ref: 'RL-1',
    ticket_code: code,
  }
}
