import type { Booking, BookingJob, QueuedBooking } from './types'

/** MySQL DATETIME has no zone. This database clock is UTC, so a bare timestamp is UTC. */
export function parseServerInstant(value: string): number {
  const hasZone = /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  return Date.parse(hasZone ? value : `${value}Z`)
}

export const DEFAULT_HOLD_MINUTES = 10

export interface JourneyLeg {
  scheduleId: number
  trainCode: string
  boardStationId: number
  alightStationId: number
  origin: string
  destination: string
  departAt: string | null
  arriveAt: string | null
}

export interface Journey extends JourneyLeg {
  serviceDate: string
  /** Set for a one-change journey, in riding order. */
  legs?: JourneyLeg[]
  interchange?: string | null
  waitMinutes?: number | null
}

export interface Hold {
  ref: string
  userId: number
  expiresAt: number
  journey: Journey
  state: 'active' | 'expired'
}

/**
 * The server sets the deadline. If it is missing or unreadable, count from
 * the time the request was sent so network and queue delays consume hold time.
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

type HoldReleaseAction = 'wait' | 'drop' | 'keep' | 'release'

interface HoldReleasePlan {
  action: HoldReleaseAction
  /** Server deadline while the booking is still an unpaid hold. */
  deadline: number | null
}

/** Release only an unpaid hold whose server deadline has passed, so a payment in between is not refunded. */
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

export class QueueError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'QueueError'
    this.status = status
  }
}

const QUEUE_ATTEMPTS = 20
const QUEUE_WAIT_MS = 500

/** A synchronous reply already contains the hold. Otherwise poll the job that the server accepted. */
export async function settleQueuedBooking<T>(
  queued: QueuedBooking<T>,
  sentAt: number,
  readJob: (jobId: string) => Promise<BookingJob<T>>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = QUEUE_ATTEMPTS,
): Promise<{ data: T; sentAt: number; receivedAt: number }> {
  if (queued.booking) return { data: queued.booking, sentAt, receivedAt: sentAt }
  const jobId = queued.job_id
  if (!jobId) throw new QueueError(503, 'The booking queue did not accept the request')

  for (let attempt = 0; attempt < attempts; attempt++) {
    await wait(QUEUE_WAIT_MS)
    const job = await readJob(jobId)
    if (job.status === 'confirmed' && job.booking) {
      return { data: job.booking, sentAt, receivedAt: Date.now() }
    }
    if (job.status === 'rejected') {
      throw new QueueError(job.http_status ?? 409, job.detail ?? 'Those seats could not be booked')
    }
  }
  // A timeout only ends polling. The worker may still complete the original booking.
  throw new QueueError(504, 'The booking is still in the queue. Check My orders before trying again.')
}
