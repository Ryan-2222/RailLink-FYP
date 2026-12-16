import type { RequestFn, RequestTimedFn } from './apiClient'
import type { Booking, BookingIn, ScanResult, Schedule, SeatMap, Segment, Station, User } from './types'

/** ChatIn accepts at most 20 turns, including the newest user message. */
export function chatBody<T>(messages: readonly T[]) {
  return { messages: messages.slice(-20) }
}

const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

/**
 * Passenger calls, plus the gate scan. Station and train editing stays on the web.
 * `returnBase` is only sent by the phone, so Stripe can come back into the app.
 */
export function createApi(request: RequestFn, requestTimed: RequestTimedFn) {
  return {
    login: (email: string, password: string) =>
      request<{ access_token: string }>('/auth/login', {
        method: 'POST',
        body: { email, password },
        auth: false,
      }),
    register: (email: string, password: string) =>
      request<User>('/auth/register', { method: 'POST', body: { email, password }, auth: false }),
    me: () => request<User>('/auth/me'),

    stations: () => request<Station[]>('/stations', { auth: false }),

    search: (origin: string, destination: string, date: string, signal?: AbortSignal) =>
      request<Segment[]>(`/schedules/search${qs({ origin, destination, date })}`, { auth: false, signal }),

    schedule: (id: number, signal?: AbortSignal) => request<Schedule>(`/schedules/${id}`, { signal }),

    seatMap: (id: number, board: number, alight: number, signal?: AbortSignal) =>
      request<SeatMap>(
        `/schedules/${id}/seats${qs({ board_station_id: board, alight_station_id: alight })}`,
        { signal },
      ),

    /**
     * The Idempotency-Key lets the server return the first answer when a flaky
     * connection sends the same request twice.
     */
    createBooking: (body: BookingIn, idempotencyKey: string) =>
      requestTimed<Booking>('/bookings', {
        method: 'POST',
        body,
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    bookings: (signal?: AbortSignal) => request<Booking[]>('/bookings', { signal }),
    startCheckout: (ref: string, idempotencyKey: string, returnBase?: string) =>
      request<{ url: string }>(
        `/bookings/${encodeURIComponent(ref)}/checkout${qs({ return_base: returnBase })}`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
        },
      ),
    confirmPayment: (ref: string, sessionId: string) =>
      request<Booking>(`/bookings/${encodeURIComponent(ref)}/confirm`, {
        method: 'POST',
        body: { session_id: sessionId },
      }),
    /**
     * `unpaidOnly` releases a hold and refuses to refund a ticket that is
     * already paid. The orders screen omits it so a passenger can still refund.
     */
    cancel: (ref: string, options?: { unpaidOnly?: boolean }) =>
      request<Booking>(
        `/bookings/${encodeURIComponent(ref)}/cancel${qs({ unpaid_only: options?.unpaidOnly ? 'true' : undefined })}`,
        { method: 'POST' },
      ),

    admin: {
      scan: (code: string) =>
        request<ScanResult>('/admin/tickets/scan', {
          method: 'POST',
          body: { code },
        }),
    },
  }
}
