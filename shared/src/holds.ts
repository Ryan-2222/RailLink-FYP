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

export type HoldReleaseAction = 'wait' | 'drop' | 'keep' | 'release'

export interface HoldReleasePlan {
  action: HoldReleaseAction
  /** Server deadline while the booking is still an unpaid hold. */
  deadline: number | null
}

/**
 * A local timer must not cancel a booking the server has already settled.
 * `release` is only an unpaid hold whose server deadline has passed.
 * The caller sends that as an unpaid-only cancel, so a payment that lands
 * in between is not refunded.
 */
export function holdReleasePlan(
  booking: { status: string; hold_expires_at: string | null } | undefined,
  localExpiresAt: number,
  now: number,
  serverListReady: boolean,
): HoldReleasePlan {
  if (!serverListReady || !booking) return { action: 'wait', deadline: null }
  if (booking.status !== 'reserved') return { action: 'drop', deadline: null }
  const parsed = booking.hold_expires_at ? parseServerInstant(booking.hold_expires_at) : Number.NaN
  const deadline = Number.isNaN(parsed) ? localExpiresAt : parsed
  if (deadline > now) return { action: 'keep', deadline }
  return { action: 'release', deadline }
}
