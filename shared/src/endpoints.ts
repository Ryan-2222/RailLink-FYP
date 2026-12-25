import { ApiError, apiErrorFromDetail, type RequestFn, type RequestTimedFn, type Timed } from './apiClient'
import { journeySearchPath } from './journey'
import { checkoutPath, confirmPath, reconcilePath, sessionBody } from './returnLink'
import { QueueError, settleQueuedBooking } from './holds'
import type {
  Booking,
  BookingIn,
  BookingJob,
  ChatReply,
  JourneyOffer,
  QueuedBooking,
  ScanResult,
  Schedule,
  SeatMap,
  Station,
  Traffic,
  User,
  WaitingRoomStatus,
} from './types'

/** ChatIn accepts at most 20 turns, including the newest user message. */
export function chatBody<T>(messages: readonly T[]) {
  return { messages: messages.slice(-20) }
}

export const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export function bookingHeaders(token: string | null, key?: string): Record<string, string> {
  const headers: Record<string, string> = {}
  if (key) headers['Idempotency-Key'] = key
  if (token) headers['X-Admission-Token'] = token
  return headers
}

/** The worker stores structured errors as JSON in the job's text field. */
function queuedBookingError(error: QueueError): ApiError {
  const detail = error.message.trim()
  if (detail.startsWith('{') || detail.startsWith('[')) {
    try {
      return apiErrorFromDetail(error.status, JSON.parse(detail), error.message)
    } catch {
      // A plain-text rejection can also start with a bracket. Preserve the original message.
    }
  }
  return new ApiError(error.status, error.message)
}

/** Passenger requests and gate scans. Timetable editing stays on the website. */
export function createApi(
  request: RequestFn,
  requestTimed: RequestTimedFn,
  admissionToken: () => string | null = () => null,
) {
  function readJob(jobId: string) {
    return request<BookingJob>(`/bookings/jobs/${encodeURIComponent(jobId)}`)
  }

  /**
   * One hold attempt uses one idempotency key, even when switching from the queue
   * to a direct request. Read the admission token again because it can expire in between.
   */
  async function createBooking(body: BookingIn, key: string, queue = false): Promise<Timed<Booking>> {
    const options = () => ({
      method: 'POST' as const,
      body,
      headers: bookingHeaders(admissionToken(), key),
    })
    if (!queue) return requestTimed<Booking>('/bookings', options())

    let queued: Timed<QueuedBooking>
    try {
      queued = await requestTimed<QueuedBooking>('/bookings/queue', options())
    } catch (error) {
      // The queue may have been switched off since the traffic check (400).
      // A waiting-room refusal (403) must go back to the booking screen.
      if (error instanceof ApiError && error.status === 400) {
        return requestTimed<Booking>('/bookings', options())
      }
      throw error
    }

    // If Redis was unavailable, MySQL may already have completed the hold.
    // Preserve the original response time and skip polling in that case.
    if (queued.data.booking) return { ...queued, data: queued.data.booking }

    try {
      return await settleQueuedBooking(queued.data, queued.sentAt, readJob)
    } catch (error) {
      if (error instanceof QueueError) throw queuedBookingError(error)
      throw error
    }
  }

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

    declineChat: (actionId: string) =>
      request<ChatReply>('/chat/decline', { method: 'POST', body: { action_id: actionId } }),

    stations: () => request<Station[]>('/stations', { auth: false }),

    search: (origin: string, destination: string, date: string, passengers?: number, signal?: AbortSignal) =>
      request<JourneyOffer[]>(journeySearchPath(origin, destination, date, passengers), {
        auth: false,
        signal,
      }),

    traffic: () => request<Traffic>('/traffic', { auth: false }),
    joinWaitingRoom: () => request<WaitingRoomStatus>('/waiting-room/join', { method: 'POST' }),
    waitingRoom: () => request<WaitingRoomStatus>('/waiting-room'),

    schedule: (id: number, signal?: AbortSignal) => request<Schedule>(`/schedules/${id}`, { signal }),

    seatMap: (id: number, board: number, alight: number, signal?: AbortSignal) =>
      request<SeatMap>(
        `/schedules/${id}/seats${qs({ board_station_id: board, alight_station_id: alight })}`,
        { signal },
      ),

    createBooking,
    bookings: (signal?: AbortSignal) => request<Booking[]>('/bookings', { signal }),

    /** The phone supplies a return URL so Stripe can reopen the app after payment. */
    startCheckout: (ref: string, idempotencyKey: string, returnBase?: string) =>
      request<{ url: string; session_id?: string }>(checkoutPath(ref, returnBase), {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    confirmPayment: (ref: string, sessionId: string) =>
      request<Booking>(confirmPath(ref), { method: 'POST', body: { session_id: sessionId } }),
    /** If the browser closed before redirecting, the server can check payment by booking reference. */
    reconcile: (ref: string, sessionId?: string | null) =>
      request<Booking>(reconcilePath(ref), { method: 'POST', body: sessionBody(sessionId) }),
    /**
     * `unpaidOnly` releases a hold and refuses to refund a ticket that is
     * already paid. The orders screen omits it so a passenger can still refund.
     */
    cancel: (ref: string, options?: { unpaidOnly?: boolean }) => {
      const query = qs({ unpaid_only: options?.unpaidOnly ? 'true' : undefined })
      return request<Booking>(`/bookings/${encodeURIComponent(ref)}/cancel${query}`, { method: 'POST' })
    },

    admin: {
      scan: (code: string) =>
        request<ScanResult>('/admin/tickets/scan', {
          method: 'POST',
          body: { code },
        }),
    },
  }
}
