import { createApi } from '../../../shared/src/endpoints'
import { createRequest } from '../../../shared/src/apiClient'
import { syncServerClock as syncClock } from '../../../shared/src/clockSync'
import { serverClock } from '../../../shared/src/serverClock'
import type { Booking } from '../../../shared/src/types'
import { apiBaseStore } from './apiBase'
import { authStore } from './auth'
import { parseJourneyOffers, type BookingBody, type JourneyOffer } from './journeys'
import { checkoutPath, reconcilePath, sessionBody } from './paymentRecovery'

const transport = createRequest({
  baseUrl: () => apiBaseStore.current(),
  token: () => authStore.token(),
  onUnauthorized: () => authStore.expire(),
  onResponse: (dateHeader, sentAt, receivedAt) => serverClock.sample(dateHeader, sentAt, receivedAt),
})

const core = createApi(transport.request, transport.requestTimed)

function startCheckout(ref: string, idempotencyKey: string, returnBase?: string) {
  return transport.request<{ url: string; session_id?: string }>(checkoutPath(ref, returnBase), {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
  })
}

function reconcile(ref: string, sessionId?: string | null) {
  return transport.request<Booking>(reconcilePath(ref), {
    method: 'POST',
    body: sessionBody(sessionId),
  })
}

/**
 * The shared client still types checkout as `{ url }` and has no reconcile call.
 * This phone reads `session_id` and can settle a booking by ref without the webhook secret.
 */
function journeySearchPath(origin: string, destination: string, date: string) {
  const params = new URLSearchParams({ origin, destination, date })
  return `/journeys/search?${params.toString()}`
}

export const api = {
  ...core,
  startCheckout,
  reconcile,
  /** Direct trains and one-change journeys. Replaces the single-train search. */
  searchJourneys: async (origin: string, destination: string, date: string, signal?: AbortSignal) => {
    const payload = await transport.request<unknown>(journeySearchPath(origin, destination, date), { auth: false, signal })
    return parseJourneyOffers(payload)
  },
  /** A direct hold, or both legs of one interchange, as a single order. */
  holdBooking: (body: BookingBody, idempotencyKey: string) =>
    transport.requestTimed<Booking>('/bookings', {
      method: 'POST',
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    }),
}

export type { JourneyOffer }

export function syncServerClock(samples = 2) {
  return syncClock(transport.requestTimed, samples)
}

export { ApiError, NetworkError, errorMessage, isOfflineError } from '../../../shared/src/apiClient'
