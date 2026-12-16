/** Shapes returned by the FastAPI backend (see backend/app/schemas.py). */

export type Money = string

export interface Station {
  id: number
  code: string
  name: string
}

export interface User {
  id: number
  email: string
  is_admin: boolean
}

export interface JourneyLeg {
  schedule_id: number
  train_code: string
  service_date: string
  board_station_id: number
  alight_station_id: number
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
  fare: Money
  path: string
  remaining_seats: number
}

/** A direct train, or two trains that meet at one station. */
export interface JourneyOffer {
  changes: number
  service_date: string
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
  duration_minutes: number
  fare: Money
  interchange: string | null
  wait_minutes: number | null
  legs: JourneyLeg[]
}

export interface Segment {
  schedule_id: number
  train_code: string
  service_date: string
  board_station_id: number
  alight_station_id: number
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
  fare: Money
  path: string
  remaining_seats: number | null
}

export interface ScheduleStop {
  id: number
  seq: number
  station_id: number
  station_code: string
  station_name: string
  arrive_at: string | null
  depart_at: string | null
  fare_from_origin: Money
}

export interface Schedule {
  id: number
  train_id: number
  train_code: string
  service_date: string
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
  stops: ScheduleStop[]
}

export type SeatClass = 'standard' | 'business'

export interface Seat {
  seat_no: string
  taken: boolean
  seat_class: SeatClass
}

export interface SeatMap {
  schedule_id: number
  train_code: string
  capacity: number
  seats: Seat[]
}

export type TicketStatus = 'reserved' | 'paid' | 'cancelled' | 'used'

export interface Ticket {
  id: number
  schedule_id: number
  train_code: string
  service_date: string
  seat_no: string
  seat_class: SeatClass
  passenger_name: string
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
  fare: Money
  status: TicketStatus
  booking_ref: string
  /** Signed by the server. Null until the ticket is paid. */
  ticket_code: string | null
}

export interface Booking {
  booking_ref: string
  status: TicketStatus | 'mixed'
  total_fare: Money
  tickets: Ticket[]
  /** Server time when an unpaid hold ends, or null once paid or cancelled. */
  hold_expires_at: string | null
  contact_email?: string | null
  contact_phone?: string | null
  /** Recorded after a refund is issued. */
  refund_amount?: Money | null
  refund_id?: string | null
  /** What cancel would refund right now, before the passenger confirms. */
  refund_available?: Money | null
  refund_percent?: number | null
  refund_unavailable_reason?: string | null
}

export interface BookingLegIn {
  schedule_id: number
  board_station_id: number
  alight_station_id: number
  seat_nos: string[]
}

export interface BookingIn {
  schedule_id?: number
  board_station_id?: number
  alight_station_id?: number
  seat_nos?: string[]
  passenger_names: string[]
  contact_email?: string | null
  contact_phone?: string | null
  legs?: BookingLegIn[]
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

export interface QueuedBooking {
  mode: 'queued' | 'sync'
  job_id: string | null
  status: string
  booking: Booking | null
  detail: string | null
}

export interface BookingJob {
  job_id: string
  status: string
  booking: Booking | null
  detail: string | null
  http_status: number | null
}

export interface Train {
  id: number
  code: string
  capacity: number
  business_rows: number
}

export interface StopIn {
  station_id: number
  arrive_at: string | null
  depart_at: string | null
  fare_from_origin: string
}

export interface ScheduleIn {
  train_id: number
  service_date: string
  stops: StopIn[]
}

export interface AdminTicket extends Ticket {
  user_id: number
  user_email: string
  created_at: string
}

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatCard {
  action_id: string
  kind: 'hold' | 'checkout' | 'cancel'
  title: string
  lines: string[]
  confirm_label: string
  cancel_label: string
}

/** What the hold banner needs after the assistant holds seats. */
export interface ChatHold {
  booking_ref: string
  hold_expires_at: string | null
  schedule_id: number
  train_code: string
  service_date: string
  board_station_id: number
  alight_station_id: number
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
}

export interface ChatReply {
  reply: string
  card: ChatCard | null
  checkout_url: string | null
  booking_ref: string | null
  hold: ChatHold | null
}

export interface BookingEvent {
  id: number
  booking_ref: string
  event: 'held' | 'paid' | 'cancelled' | 'hold_expired' | 'checked_in' | 'duplicate_refunded'
  detail: string
  actor_user_id: number | null
  actor_email: string | null
  created_at: string
}

/** One hop between consecutive stops. A through ticket counts on every hop it rides. */
export interface AnalyticsSegment {
  origin_code: string
  origin: string
  destination_code: string
  destination: string
  seats_sold: number
  load_factor: string
}

export interface AnalyticsRun {
  schedule_id: number
  train_code: string
  service_date: string
  origin_code: string
  origin: string
  destination_code: string
  destination: string
  capacity: number
  seats_sold: number
  load_factor: string
  fullest_segment: AnalyticsSegment
  segments: AnalyticsSegment[]
}

export interface AnalyticsDay {
  service_date: string
  revenue: Money
  seats_sold: number
}

export interface AnalyticsStationPair {
  origin_code: string
  origin: string
  destination_code: string
  destination: string
  tickets: number
  revenue: Money
}

export interface AnalyticsStatusCount {
  status: string
  count: number
}

export interface Analytics {
  from_date: string
  to_date: string
  summary: {
    revenue: Money
    seats_sold: number
    run_count: number
    load_factor: string
    tickets_by_status: AnalyticsStatusCount[]
  }
  revenue_by_day: AnalyticsDay[]
  revenue_by_station_pair: AnalyticsStationPair[]
  runs: AnalyticsRun[]
}
