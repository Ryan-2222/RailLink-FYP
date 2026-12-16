import { ApiError, createRequest } from '../../../shared/src/apiClient'
import { chatBody, createApi } from '../../../shared/src/endpoints'
import { syncServerClock as syncClock } from '../../../shared/src/clockSync'
import { serverClock } from '../../../shared/src/serverClock'
import type { Booking } from '../../../shared/src/types'
import { admission } from './admission'
import { apiBaseStore } from './apiBase'
import { authStore } from './auth'
import type { ChatReply, ChatTurn } from './chat'
import { QueueError, settleQueuedBooking, type BookingJob, type QueuedBooking } from './holdQueue'
import { parseJourneyOffers, type BookingBody, type JourneyOffer } from './journeys'
import { journeySearchPath } from './party'
import { checkoutPath, reconcilePath, sessionBody } from './paymentRecovery'
import { parseFavourites, parsePassengers, type SavedPassenger } from './userData'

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
function bookingHeaders(idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
  const token = admission.get()
  if (token) headers['X-Admission-Token'] = token
  return headers
}

export interface Traffic {
  search_cache: boolean
  async_booking: boolean
  waiting_room: boolean
  waiting_room_max_active: number
  waiting_room_fail_open: boolean
  redis_ok: boolean
}

export interface WaitingRoomStatus {
  admitted: boolean
  position: number | null
  ahead: number | null
  token: string | null
  expires_at: string | null
  bypass: boolean
}

export const api = {
  ...core,
  startCheckout,
  reconcile,
  /** Direct trains and one-change journeys. A party size drops runs that are too small but not sold out. */
  searchJourneys: async (origin: string, destination: string, date: string, passengers?: number, signal?: AbortSignal) => {
    const payload = await transport.request<unknown>(journeySearchPath(origin, destination, date, passengers), { auth: false, signal })
    return parseJourneyOffers(payload)
  },
  traffic: () => transport.request<Traffic>('/traffic', { auth: false }),
  joinWaitingRoom: () => transport.request<WaitingRoomStatus>('/waiting-room/join', { method: 'POST' }),
  waitingRoom: () => transport.request<WaitingRoomStatus>('/waiting-room'),
  /** A direct hold, or both legs of one interchange, as a single order. */
  holdBooking: (body: BookingBody, idempotencyKey: string) =>
    transport.requestTimed<Booking>('/bookings', {
      method: 'POST',
      body,
      headers: bookingHeaders(idempotencyKey),
    }),
  /**
   * Flash-sale bookings wait on the Redis queue. If the server says the queue
   * is off, fall back to the ordinary hold, the same as the website.
   */
  holdBookingQueued: async (body: BookingBody, idempotencyKey: string) => {
    let queued: { data: QueuedBooking<Booking>; sentAt: number }
    try {
      queued = await transport.requestTimed<QueuedBooking<Booking>>('/bookings/queue', {
        method: 'POST',
        body,
        headers: bookingHeaders(idempotencyKey),
      })
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) return api.holdBooking(body, idempotencyKey)
      throw error
    }
    try {
      return await settleQueuedBooking(queued.data, queued.sentAt, (jobId) =>
        transport.request<BookingJob<Booking>>(`/bookings/jobs/${encodeURIComponent(jobId)}`),
      )
    } catch (error) {
      if (error instanceof QueueError) throw new ApiError(error.status, error.message)
      throw error
    }
  },
  passengers: async () => parsePassengers(await transport.request<unknown>('/me/passengers')),
  addPassenger: (name: string) => transport.request<SavedPassenger>('/me/passengers', { method: 'POST', body: { name } }),
  removePassenger: (id: number) => transport.request<void>(`/me/passengers/${id}`, { method: 'DELETE' }),
  favourites: async () => parseFavourites(await transport.request<unknown>('/me/favourites')),
  setFavourite: async (train: { trainCode: string; origin: string; destination: string }, on: boolean) => {
    const body = { train_code: train.trainCode, origin: train.origin, destination: train.destination }
    if (on) await transport.request<unknown>('/me/favourites', { method: 'PUT', body })
    else await transport.request<void>('/me/favourites', { method: 'DELETE', body })
    return parseFavourites(await transport.request<unknown>('/me/favourites'))
  },
  /** Passenger assistant. The server holds the model key and refuses admin tools. */
  chat: (messages: ChatTurn[]) =>
    transport.request<ChatReply>('/chat', { method: 'POST', headers: bookingHeaders(), body: chatBody(messages), timeoutMs: 120_000 }),
  confirmChat: (actionId: string) =>
    transport.request<ChatReply>('/chat/confirm', { method: 'POST', headers: bookingHeaders(), body: { action_id: actionId }, timeoutMs: 120_000 }),
  declineChat: (actionId: string) =>
    transport.request<ChatReply>('/chat/decline', { method: 'POST', body: { action_id: actionId } }),
}

export type { JourneyOffer }

export function syncServerClock(samples = 2) {
  return syncClock(transport.requestTimed, samples)
}

export { ApiError, NetworkError, errorMessage, isOfflineError } from '../../../shared/src/apiClient'
