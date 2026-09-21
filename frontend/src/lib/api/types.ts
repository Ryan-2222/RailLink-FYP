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
}

export interface BookingIn {
  schedule_id: number
  board_station_id: number
  alight_station_id: number
  seat_nos: string[]
  passenger_names: string[]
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
