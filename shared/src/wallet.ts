import type { Booking } from './types'

/** Paid tickets kept on the device so the gate QR opens with no signal. */
export interface WalletTicket {
  ticketId: number
  userId: number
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
  savedAt: number
}

export function toWalletTickets(booking: Booking, userId: number, savedAt = Date.now()): WalletTicket[] {
  return booking.tickets
    .filter((ticket) => ticket.status === 'paid' && ticket.ticket_code)
    .map((ticket) => ({
      ticketId: ticket.id,
      userId,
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
      savedAt,
    }))
}
