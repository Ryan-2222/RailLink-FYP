import type { Journey } from './holds'
import type { Booking, Schedule } from './types'

export function journeyFrom(schedule: Schedule, board: number, alight: number): Journey | null {
  const boardStop = schedule.stops.find((stop) => stop.station_id === board)
  const alightStop = schedule.stops.find((stop) => stop.station_id === alight)
  if (!boardStop || !alightStop || boardStop.seq >= alightStop.seq) return null
  return {
    scheduleId: schedule.id,
    trainCode: schedule.train_code,
    serviceDate: schedule.service_date,
    boardStationId: board,
    alightStationId: alight,
    origin: boardStop.station_name,
    destination: alightStop.station_name,
    departAt: boardStop.depart_at,
    arriveAt: alightStop.arrive_at,
  }
}

export function segmentFare(schedule: Schedule, board: number, alight: number): number {
  const boardStop = schedule.stops.find((stop) => stop.station_id === board)
  const alightStop = schedule.stops.find((stop) => stop.station_id === alight)
  return alightStop && boardStop ? Number(alightStop.fare_from_origin) - Number(boardStop.fare_from_origin) : 0
}

/** The journey, read from the ticket, for a booking this device did not make. */
export function journeyOf(booking: Booking): Journey {
  const first = booking.tickets[0]
  return {
    scheduleId: first?.schedule_id ?? 0,
    trainCode: first?.train_code ?? '',
    serviceDate: first?.service_date ?? '',
    boardStationId: 0,
    alightStationId: 0,
    origin: first?.origin ?? '',
    destination: first?.destination ?? '',
    departAt: first?.depart_at ?? null,
    arriveAt: first?.arrive_at ?? null,
  }
}
