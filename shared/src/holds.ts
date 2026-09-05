import type { Booking } from './types'

/** MySQL DATETIME has no zone. This database clock is UTC, so a bare timestamp is UTC. */
export function parseServerInstant(value: string): number {
  const hasZone = /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  return Date.parse(hasZone ? value : `${value}Z`)
}

export const DEFAULT_HOLD_MINUTES = 10

export interface Journey {
  scheduleId: number
  trainCode: string
  serviceDate: string
  boardStationId: number
  alightStationId: number
  origin: string
  destination: string
  departAt: string | null
  arriveAt: string | null
}

export interface Hold {
  ref: string
  userId: number
  expiresAt: number
  journey: Journey
  state: 'active' | 'expired'
}

/**
 * Prefer the server's hold_expires_at. The local estimate is only for a
 * server that does not send one, and it is never later than the server's own
 * because the ticket row is created after `sentAt`.
 */
export function holdDeadline(
  booking: Pick<Booking, 'hold_expires_at'>,
  sentAt: number,
  holdMinutes: number,
  serverAt: (localTime: number) => number,
): number {
  if (booking.hold_expires_at) {
    const parsed = parseServerInstant(booking.hold_expires_at)
    if (!Number.isNaN(parsed)) return parsed
  }
  return serverAt(sentAt) + holdMinutes * 60_000
}
