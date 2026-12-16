import type { Booking } from './types'

/** Display data derived only from the current authenticated bookings response. */
export interface BoardingPass {
  ticketId: number
  bookingRef: string
  scheduleId: number
  trainCode: string
  serviceDate: string
  origin: string
  destination: string
  departAt: string | null
  arriveAt: string | null
  seatNo: string
  passengerName: string
  fare: string
  /** The server's Ed25519 ticket_code. The app never builds this itself. */
  qrPayload: string
}

export function boardingPasses(bookings: Booking[]): BoardingPass[] {
  return bookings
    .flatMap((booking) => booking.tickets)
    .filter((ticket) => ticket.status === 'paid' && ticket.ticket_code)
    .map((ticket) => ({
      ticketId: ticket.id,
      bookingRef: ticket.booking_ref,
      scheduleId: ticket.schedule_id,
      trainCode: ticket.train_code,
      serviceDate: ticket.service_date,
      origin: ticket.origin,
      destination: ticket.destination,
      departAt: ticket.depart_at,
      arriveAt: ticket.arrive_at,
      seatNo: ticket.seat_no,
      passengerName: ticket.passenger_name,
      fare: ticket.fare,
      qrPayload: ticket.ticket_code as string,
    }))
    .sort((a, b) => (a.departAt ?? a.serviceDate).localeCompare(b.departAt ?? b.serviceDate))
}

// Keep passes separate from the orders cache. Opening a pass always checks
// the current account on the server, including after a network interruption.
export function ticketQuery(userId: number, bookings: (signal: AbortSignal) => Promise<Booking[]>) {
  return {
    queryKey: ['boarding-passes', userId] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => boardingPasses(await bookings(signal)),
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always' as const,
    refetchInterval: 30_000,
    networkMode: 'always' as const,
    retry: false,
  }
}
