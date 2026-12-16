import { request, requestTimed } from './client'
import { admission } from '../admission'
import { syncServerClock as syncClock } from '../../../../shared/src/clockSync.ts'
import { chatBody, createApi } from '../../../../shared/src/endpoints.ts'
import type {
  AdminTicket,
  Analytics,
  Booking,
  BookingEvent,
  BookingIn,
  BookingJob,
  JourneyOffer,
  QueuedBooking,
  Schedule,
  ScheduleIn,
  SeatMap,
  Station,
  ChatReply,
  ChatTurn,
  Traffic,
  Train,
  WaitingRoomStatus,
} from './types'

const core = createApi(request, requestTimed)

function bookingHeaders(idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
  const token = admission.get()
  if (token) headers['X-Admission-Token'] = token
  return headers
}

const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export const api = {
  ...core,
  // Party size filters a direct train or a one-change journey.
  search: (origin: string, destination: string, date: string, passengers?: number, signal?: AbortSignal) =>
    request<JourneyOffer[]>(`/journeys/search${qs({ origin, destination, date, passengers })}`, {
      auth: false,
      signal,
    }),

  traffic: () => request<Traffic>('/traffic', { auth: false }),

  joinWaitingRoom: () => request<WaitingRoomStatus>('/waiting-room/join', { method: 'POST' }),
  waitingRoom: () => request<WaitingRoomStatus>('/waiting-room'),

  seatMap: (id: number, board: number, alight: number, signal?: AbortSignal) =>
    request<SeatMap>(
      `/schedules/${id}/seats${qs({ board_station_id: board, alight_station_id: alight })}`,
      { signal },
    ),

  /** Same Idempotency-Key returns the first answer. The admission token is sent when the waiting room issued one. */
  createBooking: (body: BookingIn, idempotencyKey: string) =>
    requestTimed<Booking>('/bookings', {
      method: 'POST',
      body,
      headers: bookingHeaders(idempotencyKey),
    }),
  queueBooking: (body: BookingIn, idempotencyKey: string) =>
    requestTimed<QueuedBooking>('/bookings/queue', {
      method: 'POST',
      body,
      headers: bookingHeaders(idempotencyKey),
    }),
  bookingJob: (jobId: string) => request<BookingJob>(`/bookings/jobs/${encodeURIComponent(jobId)}`),

  /** Matches nginx proxy_read_timeout. The API stops the tool loop before this. */
  chat: (messages: ChatTurn[]) =>
    request<ChatReply>('/chat', { method: 'POST', headers: bookingHeaders(), body: chatBody(messages), timeoutMs: 120_000 }),
  confirmChat: (actionId: string) =>
    request<ChatReply>('/chat/confirm', { method: 'POST', headers: bookingHeaders(), body: { action_id: actionId }, timeoutMs: 120_000 }),
  declineChat: (actionId: string) =>
    request<ChatReply>('/chat/decline', { method: 'POST', body: { action_id: actionId } }),
  /** Only offered when the server explicitly enables demo payments. */
  payMock: (ref: string) =>
    request<Booking>(`/bookings/${encodeURIComponent(ref)}/pay-mock`, { method: 'POST' }),

  admin: {
    scan: core.admin.scan,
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
    bookingEvents: (bookingRef?: string, date?: string) =>
      request<BookingEvent[]>(`/admin/booking-events${qs({ booking_ref: bookingRef, date })}`),
    analytics: (fromDate: string, toDate: string) =>
      request<Analytics>(`/admin/analytics${qs({ from_date: fromDate, to_date: toDate })}`),
  },
}

export function syncServerClock(samples = 2): Promise<void> {
  return syncClock(requestTimed, samples)
}
