import { request, requestTimed } from './client'
import { parseServerInstant } from '../holds'
import { serverClock } from '../serverClock'
import type {
  AdminTicket,
  Booking,
  ChatReply,
  BookingIn,
  Schedule,
  ScheduleIn,
  SeatMap,
  Segment,
  Station,
  Train,
  User,
} from './types'

const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export const api = {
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
  startCheckout: (ref: string, idempotencyKey: string) =>
    request<{ url: string }>(`/bookings/${encodeURIComponent(ref)}/checkout`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
    }),
  confirmPayment: (ref: string, sessionId: string) =>
    request<Booking>(`/bookings/${encodeURIComponent(ref)}/confirm`, {
      method: 'POST',
      body: { session_id: sessionId },
    }),
  cancel: (ref: string) =>
    request<Booking>(`/bookings/${encodeURIComponent(ref)}/cancel`, { method: 'POST' }),

  chat: (message: string, conversationId?: string | null) =>
    request<ChatReply>('/chat', {
      method: 'POST',
      body: { message, conversation_id: conversationId || undefined },
    }),

  admin: {
    stations: () => request<Station[]>('/admin/stations'),
    createStation: (body: Omit<Station, 'id'>) =>
      request<Station>('/admin/stations', { method: 'POST', body }),
    updateStation: (id: number, body: Omit<Station, 'id'>) =>
      request<Station>(`/admin/stations/${id}`, { method: 'PUT', body }),
    deleteStation: (id: number) => request<void>(`/admin/stations/${id}`, { method: 'DELETE' }),

    trains: () => request<Train[]>('/admin/trains'),
    createTrain: (body: Omit<Train, 'id'>) => request<Train>('/admin/trains', { method: 'POST', body }),
    updateTrain: (id: number, body: Omit<Train, 'id'>) =>
      request<Train>(`/admin/trains/${id}`, { method: 'PUT', body }),
    deleteTrain: (id: number) => request<void>(`/admin/trains/${id}`, { method: 'DELETE' }),

    schedules: (serviceDate?: string) =>
      request<Schedule[]>(`/admin/schedules${qs({ service_date: serviceDate })}`),
    createSchedule: (body: ScheduleIn) =>
      request<Schedule>('/admin/schedules', { method: 'POST', body }),
    updateSchedule: (id: number, body: ScheduleIn) =>
      request<Schedule>(`/admin/schedules/${id}`, { method: 'PUT', body }),
    deleteSchedule: (id: number) => request<void>(`/admin/schedules/${id}`, { method: 'DELETE' }),

    tickets: () => request<AdminTicket[]>('/admin/tickets'),
    scan: (code: string) =>
      request<{ result: 'admitted' | 'already_used'; ticket: AdminTicket }>('/admin/tickets/scan', {
        method: 'POST',
        body: { code },
      }),
  },
}

/**
 * Takes a few spaced samples of the server's Date header. Spacing them by a
 * non-multiple of a second makes each sample land at a different point inside
 * the server's second, which is what narrows the offset window.
 */
/**
 * Reads the database clock. One sample fixes the offset to the round trip
 * time, so two samples taken at once bound it to roughly ±half a round trip.
 */
export async function syncServerClock(samples = 2): Promise<void> {
  await Promise.all(
    Array.from({ length: samples }, async () => {
      const sentAt = Date.now()
      try {
        const { data, receivedAt } = await requestTimed<{ server_time: string }>('/time', { auth: false })
        const server = parseServerInstant(data.server_time)
        if (Number.isNaN(server)) return
        // The stamp was made during the round trip. Report it as a one second
        // window starting just before it, which is what the clock expects.
        serverClock.sample(new Date(server - 1000).toUTCString(), sentAt, receivedAt)
      } catch {
        // Offline: the timer falls back to the device clock.
      }
    }),
  )
}
