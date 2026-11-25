export class QueueError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'QueueError'
    this.status = status
  }
}

export const QUEUE_ATTEMPTS = 20
export const QUEUE_WAIT_MS = 500

export interface QueuedBooking<T> {
  mode: 'queued' | 'sync'
  job_id: string | null
  status: string
  booking: T | null
  detail: string | null
}

export interface BookingJob<T> {
  job_id: string
  status: string
  booking: T | null
  detail: string | null
  http_status: number | null
}

/**
 * Flash-sale bookings are queued. The worker writes the ticket, and the phone
 * waits the same way the website does. A sync answer, or a queue that is off,
 * comes back as the booking itself.
 */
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
  throw new QueueError(504, 'The booking is still in the queue. Check My orders before trying again.')
}
