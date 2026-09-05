import { request, requestTimed } from './client'
import { admission } from '../admission'
import { syncServerClock as syncClock } from '../../../../shared/src/clockSync.ts'
import { createApi } from '../../../../shared/src/endpoints.ts'
import type {
  AdminTicket,
  Booking,
  BookingIn,
  BookingJob,
  QueuedBooking,
  Schedule,
  ScheduleIn,
  SeatMap,
  Segment,
  Station,
  Traffic,
  Train,
  WaitingRoomStatus,
} from './types'

const core = createApi(request, requestTimed)

function bookingHeaders(idempotencyKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Idempotency-Key': idempotencyKey }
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
  // Party size is a web search filter. The shared client searches without it.
  search: (origin: string, destination: string, date: string, passengers?: number, signal?: AbortSignal) =>
    request<Segment[]>(`/schedules/search${qs({ origin, destination, date, passengers })}`, {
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

  /**
   * The Idempotency-Key lets the server return the first answer when a flaky
   * connection sends the same request twice. The admission token is sent when
   * the waiting room issued one.
   */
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
  },
}

export function syncServerClock(samples = 2): Promise<void> {
  return syncClock(requestTimed, samples)
}
