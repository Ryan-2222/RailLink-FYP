import type { Journey } from './holds'
import type { Booking, BookingIn, Schedule } from './types'

export const MAX_PASSENGERS = 9
export const ZERO_PASSENGER_MESSAGE = 'Choose at least 1 passenger.'

/** The stepper can display zero. Only send counts from 1 to 9 in a search or hold request. */
export function partySize(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  const count = Number(value)
  if (!Number.isInteger(count) || count < 1 || count > MAX_PASSENGERS) return undefined
  return count
}

export function journeySearchPath(
  origin: string,
  destination: string,
  date: string,
  passengers?: number,
): string {
  const params = new URLSearchParams({ origin, destination, date })
  const party = partySize(passengers)
  if (party != null) params.set('passengers', String(party))
  return `/journeys/search?${params.toString()}`
}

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
  return alightStop && boardStop
    ? Number(alightStop.fare_from_origin) - Number(boardStop.fare_from_origin)
    : 0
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

/** Contact details are optional on both forms. Validate only the fields the passenger filled in. */
export function contactProblems(email: string, phone: string): { email?: string; phone?: string } {
  const problems: { email?: string; phone?: string } = {}
  const trimmedEmail = email.trim()
  if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    problems.email = 'Enter a valid email, or leave it blank'
  }
  const trimmedPhone = phone.trim()
  if (trimmedPhone) {
    const digits = trimmedPhone.replace(/\D/g, '')
    if (!/^[0-9+().\-\s]+$/.test(trimmedPhone) || digits.length < 6 || trimmedPhone.length > 32) {
      problems.phone = 'Enter a valid phone number, or leave it blank'
    }
  }
  return problems
}

export function contactFields(
  email: string,
  phone: string,
): { contact_email: string | null; contact_phone: string | null } {
  return {
    contact_email: email.trim() || null,
    contact_phone: phone.trim() || null,
  }
}

type BookedLeg = {
  scheduleId: number
  boardStationId: number
  alightStationId: number
  seats: string[]
}

/**
 * A direct booking uses the single-train fields. A transfer sends the passenger
 * names once and both sets of seats in one order so the hold succeeds or fails as a unit.
 */
export function bookingRequest(
  passengers: string[],
  legs: BookedLeg[],
  contact?: { email: string; phone: string },
): BookingIn {
  const details = {
    passenger_names: passengers.map((name) => name.trim()),
    ...(contact && contactFields(contact.email, contact.phone)),
  }
  const [first, second] = legs.map((leg) => ({
    schedule_id: leg.scheduleId,
    board_station_id: leg.boardStationId,
    alight_station_id: leg.alightStationId,
    seat_nos: leg.seats,
  }))
  if (!first) {
    return { ...details, schedule_id: 0, board_station_id: 0, alight_station_id: 0, seat_nos: [] }
  }
  return second ? { ...details, legs: [first, second] } : { ...details, ...first }
}
