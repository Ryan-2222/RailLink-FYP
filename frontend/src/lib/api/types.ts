import type { Money } from '../../../../shared/src/types.ts'

export type {
  AdminTicket,
  Booking,
  JourneyOffer,
  Schedule,
  ScheduleIn,
  Seat,
  Station,
  StopIn,
  Ticket,
  Train,
  WaitingRoomStatus,
} from '../../../../shared/src/types.ts'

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

interface AnalyticsDay {
  service_date: string
  revenue: Money
  seats_sold: number
}

interface AnalyticsStationPair {
  origin_code: string
  origin: string
  destination_code: string
  destination: string
  tickets: number
  revenue: Money
}

interface AnalyticsStatusCount {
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
