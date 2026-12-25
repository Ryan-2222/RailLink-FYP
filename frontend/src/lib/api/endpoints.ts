import { request, requestTimed } from './client'
import { admission } from '../admission'
import { syncServerClock as syncClock } from '../../../../shared/src/clockSync.ts'
import { bookingHeaders, chatBody, createApi, qs } from '../../../../shared/src/endpoints.ts'
import type { ChatReply, ChatTurn } from '../../../../shared/src/types.ts'
import type {
  AdminTicket,
  Analytics,
  Booking,
  BookingEvent,
  Schedule,
  ScheduleIn,
  Station,
  Train,
} from './types'

const core = createApi(request, requestTimed, admission.get)

export const api = {
  ...core,
  /** Matches nginx proxy_read_timeout. The API stops the tool loop before this. */
  chat: (messages: ChatTurn[]) =>
    request<ChatReply>('/chat', {
      method: 'POST',
      headers: bookingHeaders(admission.get()),
      body: chatBody(messages),
      timeoutMs: 120_000,
    }),
  confirmChat: (actionId: string) =>
    request<ChatReply>('/chat/confirm', {
      method: 'POST',
      headers: bookingHeaders(admission.get()),
      body: { action_id: actionId },
      timeoutMs: 120_000,
    }),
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
