/** Journey search. A one-change hold is one POST /bookings with legs, not two bookings. */

export type JourneyLeg = {
  schedule_id: number
  train_code: string
  service_date: string
  board_station_id: number
  alight_station_id: number
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
  fare: string
  path: string
  remaining_seats: number
}

/** A direct train, or two trains that meet at one station. */
export type JourneyOffer = {
  changes: number
  service_date: string
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
  duration_minutes: number
  fare: string
  interchange: string | null
  wait_minutes: number | null
  legs: JourneyLeg[]
}

export type BookedLeg = {
  scheduleId: number
  boardStationId: number
  alightStationId: number
  seats: string[]
}

type ContactBody = {
  contact_email?: string | null
  contact_phone?: string | null
}

export type DirectBookingBody = ContactBody & {
  schedule_id: number
  board_station_id: number
  alight_station_id: number
  seat_nos: string[]
  passenger_names: string[]
}

export type TransferBookingBody = ContactBody & {
  passenger_names: string[]
  legs: {
    schedule_id: number
    board_station_id: number
    alight_station_id: number
    seat_nos: string[]
  }[]
}

export type BookingBody = DirectBookingBody | TransferBookingBody

type TicketLike = {
  id: number
  schedule_id: number
  train_code: string
  service_date: string
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
  seat_no: string
  passenger_name: string
}

export type TripLeg = {
  trainCode: string
  origin: string
  destination: string
  departAt: string | null
  arriveAt: string | null
  seats: { passenger: string; seat: string }[]
}

export type TripView = {
  transfer: boolean
  trainCode: string
  origin: string
  destination: string
  departAt: string | null
  arriveAt: string | null
  serviceDate: string
  interchange: string | null
  waitMinutes: number | null
  legs: TripLeg[]
}

function finite(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(number) ? number : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function clock(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function asLeg(value: unknown): JourneyLeg | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const scheduleId = finite(row.schedule_id)
  const board = finite(row.board_station_id)
  const alight = finite(row.alight_station_id)
  const train = text(row.train_code)
  if (scheduleId == null || board == null || alight == null || !train) return null
  return {
    schedule_id: scheduleId,
    train_code: train,
    service_date: text(row.service_date),
    board_station_id: board,
    alight_station_id: alight,
    origin: text(row.origin),
    destination: text(row.destination),
    depart_at: clock(row.depart_at),
    arrive_at: clock(row.arrive_at),
    fare: typeof row.fare === 'number' ? row.fare.toFixed(2) : text(row.fare) || '0',
    path: text(row.path),
    remaining_seats: finite(row.remaining_seats) ?? 0,
  }
}

export function waitMinutes(arrive: string | null, depart: string | null): number | null {
  if (!arrive || !depart) return null
  const from = Date.parse(`${arrive.slice(0, 19)}Z`)
  const to = Date.parse(`${depart.slice(0, 19)}Z`)
  if (Number.isNaN(from) || Number.isNaN(to)) return null
  return Math.round((to - from) / 60_000)
}

function waitBetween(arrive: string | null, depart: string | null): number | null {
  return waitMinutes(arrive, depart)
}

function asOffer(value: unknown): JourneyOffer | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (!Array.isArray(row.legs) || row.legs.length < 1 || row.legs.length > 2) return null
  const parsed = row.legs.map(asLeg)
  if (parsed.some((leg) => leg === null)) return null
  const legs = parsed.filter((leg): leg is JourneyLeg => leg !== null)
  const first = legs[0]
  const last = legs[legs.length - 1]
  if (!first || !last) return null
  const changes = finite(row.changes) ?? Math.max(0, legs.length - 1)
  return {
    changes,
    service_date: text(row.service_date) || first.service_date,
    origin: text(row.origin) || first.origin,
    destination: text(row.destination) || last.destination,
    depart_at: clock(row.depart_at) ?? first.depart_at,
    arrive_at: clock(row.arrive_at) ?? last.arrive_at,
    duration_minutes: finite(row.duration_minutes) ?? waitBetween(first.depart_at, last.arrive_at) ?? 0,
    fare: typeof row.fare === 'number' ? row.fare.toFixed(2) : text(row.fare) || first.fare,
    interchange: legs.length > 1 ? text(row.interchange) || first.destination : null,
    wait_minutes: legs.length > 1 ? finite(row.wait_minutes) ?? waitBetween(first.arrive_at, legs[1]?.depart_at ?? null) : null,
    legs,
  }
}

/** Drop rows that are not a direct train or a single change. */
export function parseJourneyOffers(payload: unknown): JourneyOffer[] {
  if (!Array.isArray(payload)) return []
  return payload.flatMap((row) => {
    const offer = asOffer(row)
    if (!offer || offer.legs.length > 2) return []
    return [offer]
  })
}

export function offerId(offer: JourneyOffer): string {
  return offer.legs.map((leg) => `${leg.schedule_id}-${leg.board_station_id}-${leg.alight_station_id}`).join('+')
}

/** All keeps both sections. The other two show one kind of journey. */
export type JourneyKindFilter = 'all' | 'direct' | 'interchange'

export const JOURNEY_FILTERS: { id: JourneyKindFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'direct', label: 'Direct Arrival' },
  { id: 'interchange', label: 'Interchange' },
]

export type JourneySection = {
  id: 'direct' | 'interchange'
  title: 'Direct Arrival' | 'Interchange'
  detail: string
  offers: JourneyOffer[]
}

/**
 * One train is a direct arrival. A second leg, or a changes count, is an interchange.
 * Legs win when the payload disagrees with `changes`, because that is the trip the passenger would book.
 */
export function isDirectArrival(offer: JourneyOffer): boolean {
  if (offer.legs.length > 1) return false
  return (offer.changes ?? 0) < 1
}

/**
 * Direct Arrival first, then Interchange. Order inside a section stays as given,
 * so sort before calling this. A section with no journeys is left out.
 */
export function groupJourneyOffers(offers: JourneyOffer[], filter: JourneyKindFilter = 'all'): JourneySection[] {
  const direct: JourneyOffer[] = []
  const interchange: JourneyOffer[] = []
  for (const offer of offers) {
    if (isDirectArrival(offer)) direct.push(offer)
    else interchange.push(offer)
  }
  const sections: JourneySection[] = []
  if (filter !== 'interchange' && direct.length > 0) {
    sections.push({ id: 'direct', title: 'Direct Arrival', detail: 'No change of train', offers: direct })
  }
  if (filter !== 'direct' && interchange.length > 0) {
    sections.push({ id: 'interchange', title: 'Interchange', detail: 'One change of train', offers: interchange })
  }
  return sections
}

export type JourneySort = 'depart' | 'duration' | 'fare'

/** Web sort labels. Departure, duration, and fare reorder inside each section only. */
export const JOURNEY_SORTS: { id: JourneySort; label: string }[] = [
  { id: 'depart', label: 'Earliest departure' },
  { id: 'duration', label: 'Shortest journey' },
  { id: 'fare', label: 'Lowest fare' },
]

/** Same checkbox as the web “Direct trains only” control. It selects Direct Arrival. */
export const DIRECT_TRAINS_ONLY = 'Direct trains only'

export const JOURNEY_CHECKBOXES: { id: 'hideDeparted' | 'hideSoldOut'; label: string }[] = [
  { id: 'hideDeparted', label: 'Hide departed trains' },
  { id: 'hideSoldOut', label: 'Hide sold-out trains' },
]

/** Empty string is “Any time”, then the same clock times as the web select. */
export const LEAVING_AFTER: { value: string; label: string }[] = [
  { value: '', label: 'Any time' },
  ...['06:00', '09:00', '12:00', '15:00', '18:00', '21:00'].map((value) => ({ value, label: value })),
]

export type JourneyListFilters = {
  sort: JourneySort
  kind: JourneyKindFilter
  hideDeparted: boolean
  hideSoldOut: boolean
  after: string
}

export const DEFAULT_JOURNEY_FILTERS: JourneyListFilters = {
  sort: 'depart',
  kind: 'all',
  hideDeparted: false,
  hideSoldOut: false,
  after: '',
}

export function journeyFiltersActive(filters: JourneyListFilters): boolean {
  return (
    filters.sort !== DEFAULT_JOURNEY_FILTERS.sort ||
    filters.kind !== DEFAULT_JOURNEY_FILTERS.kind ||
    filters.hideDeparted ||
    filters.hideSoldOut ||
    filters.after !== ''
  )
}

export function seatsRemaining(offer: JourneyOffer): number {
  return Math.min(...offer.legs.map((leg) => leg.remaining_seats))
}

/** Same clock comparison as the result card: a train at this minute has departed. */
export function journeyHasDeparted(offer: JourneyOffer, now: string): boolean {
  return Boolean(offer.depart_at && offer.depart_at.slice(0, 16) <= now)
}

function journeyMinutes(offer: JourneyOffer): number {
  return waitMinutes(offer.depart_at, offer.arrive_at) ?? Number.MAX_SAFE_INTEGER
}

/** Same as the shared clock formatter: missing times sort after any real departure. */
function departClock(value: string | null): string {
  return value ? value.slice(11, 16) : '--:--'
}

/**
 * Filter, then sort. Sections stay separate: an earlier interchange does not
 * jump ahead of a later direct arrival. Sort only reorders journeys inside a section.
 */
export function filterJourneyOffers(offers: JourneyOffer[], filters: JourneyListFilters, now: string): JourneyOffer[] {
  const filtered = offers.filter((offer) => {
    if (filters.kind === 'direct' && !isDirectArrival(offer)) return false
    if (filters.kind === 'interchange' && isDirectArrival(offer)) return false
    if (filters.hideDeparted && journeyHasDeparted(offer, now)) return false
    if (filters.hideSoldOut && seatsRemaining(offer) <= 0) return false
    if (filters.after && departClock(offer.depart_at) < filters.after) return false
    return true
  })
  return [...filtered].sort((a, b) => {
    if (filters.sort === 'duration') return journeyMinutes(a) - journeyMinutes(b)
    if (filters.sort === 'fare') return Number(a.fare) - Number(b.fare)
    return (a.depart_at ?? '').localeCompare(b.depart_at ?? '')
  })
}

export function listJourneySections(offers: JourneyOffer[], filters: JourneyListFilters, now: string): JourneySection[] {
  return groupJourneyOffers(filterJourneyOffers(offers, filters, now))
}

/** Copy for a filter that hid every journey. All is never empty on its own when the search returned rows. */
export function journeyFilterEmpty(filter: JourneyKindFilter): { title: string; body: string } | null {
  if (filter === 'direct') {
    return {
      title: 'No direct arrivals',
      body: 'There are interchange journeys on this date. Choose All or Interchange to see them.',
    }
  }
  if (filter === 'interchange') {
    return {
      title: 'No interchange journeys',
      body: 'There are direct arrivals on this date. Choose All or Direct Arrival to see them.',
    }
  }
  return null
}

/** Type-only filters keep a specific empty message. Any other filter uses the web copy. */
export function journeyListEmpty(filters: JourneyListFilters): { title: string; body: string } {
  const narrowed = filters.hideDeparted || filters.hideSoldOut || Boolean(filters.after)
  if (!narrowed) {
    const typed = journeyFilterEmpty(filters.kind)
    if (typed) return typed
  }
  return {
    title: 'No journeys match these filters',
    body: 'Clear the filters, or try another day.',
  }
}

type BookingLegIds = Pick<JourneyLeg, 'schedule_id' | 'board_station_id' | 'alight_station_id'>

/** Shared by search results and the sign-in return path for direct links. */
export function bookHref(offer: { legs: readonly BookingLegIds[] }, passengers?: number): string {
  const [first, second] = offer.legs
  const params = new URLSearchParams({
    board: String(first.board_station_id),
    alight: String(first.alight_station_id),
  })
  if (second) {
    params.set('schedule2', String(second.schedule_id))
    params.set('board2', String(second.board_station_id))
    params.set('alight2', String(second.alight_station_id))
  }
  if (typeof passengers === 'number' && Number.isInteger(passengers) && passengers > 1 && passengers <= 9) {
    params.set('passengers', String(passengers))
  }
  return `/book/${first.schedule_id}?${params.toString()}`
}

/**
 * Direct bookings keep the single-train body. A one-change journey is one
 * order: passenger names once, and a leg for each train.
 */
export function bookingRequest(
  passengers: string[],
  legs: BookedLeg[],
  contact?: { email: string; phone: string },
): BookingBody {
  const names = passengers.map((name) => name.trim())
  const details = contact
    ? { contact_email: contact.email.trim() || null, contact_phone: contact.phone.trim() || null }
    : {}
  const [first, second] = legs
  if (!first) {
    return { schedule_id: 0, board_station_id: 0, alight_station_id: 0, seat_nos: [], passenger_names: names, ...details }
  }
  if (second) {
    return {
      passenger_names: names,
      ...details,
      legs: [first, second].map((leg) => ({
        schedule_id: leg.scheduleId,
        board_station_id: leg.boardStationId,
        alight_station_id: leg.alightStationId,
        seat_nos: leg.seats,
      })),
    }
  }
  return {
    schedule_id: first.scheduleId,
    board_station_id: first.boardStationId,
    alight_station_id: first.alightStationId,
    seat_nos: first.seats,
    passenger_names: names,
    ...details,
  }
}

/** Group a booking's tickets into riding order. Two trains are one trip. */
export function tripFromTickets(tickets: TicketLike[]): TripView {
  const ordered = [...tickets].sort((a, b) => {
    const depart = (a.depart_at ?? '').localeCompare(b.depart_at ?? '')
    return depart !== 0 ? depart : a.id - b.id
  })
  const groups: TicketLike[][] = []
  for (const ticket of ordered) {
    const last = groups[groups.length - 1]
    const same =
      last &&
      last[0].schedule_id === ticket.schedule_id &&
      last[0].origin === ticket.origin &&
      last[0].destination === ticket.destination
    if (same) last.push(ticket)
    else groups.push([ticket])
  }
  const legs: TripLeg[] = groups.slice(0, 2).map((group) => ({
    trainCode: group[0].train_code,
    origin: group[0].origin,
    destination: group[0].destination,
    departAt: group[0].depart_at,
    arriveAt: group[0].arrive_at,
    seats: group.map((ticket) => ({ passenger: ticket.passenger_name, seat: ticket.seat_no })),
  }))
  const first = legs[0]
  const last = legs[legs.length - 1]
  const transfer = legs.length > 1
  return {
    transfer,
    trainCode: legs.map((leg) => leg.trainCode).join(' · '),
    origin: first?.origin ?? '',
    destination: last?.destination ?? '',
    departAt: first?.departAt ?? null,
    arriveAt: last?.arriveAt ?? null,
    serviceDate: ordered[0]?.service_date ?? '',
    interchange: transfer ? first.destination : null,
    waitMinutes: transfer ? waitBetween(first.arriveAt, legs[1].departAt) : null,
    legs,
  }
}
