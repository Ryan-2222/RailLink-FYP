import { api } from './api/endpoints'
import { ApiError, type Timed } from './api/client'
import type { Booking, BookingIn, QueuedBooking } from './api/types'

const POLL_ATTEMPTS = 20
const POLL_WAIT_MS = 500

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Hold the seats. When flash-sale booking is on, the request is queued and
 * this waits until the worker has written the ticket. If the queue is down,
 * the server books in MySQL straight away and we return that ticket.
 */
export async function holdSeats(body: BookingIn, idempotencyKey: string, queue: boolean): Promise<Timed<Booking>> {
  if (!queue) return api.createBooking(body, idempotencyKey)

  let queued: Timed<QueuedBooking>
  try {
    queued = await api.queueBooking(body, idempotencyKey)
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      return api.createBooking(body, idempotencyKey)
    }
    throw error
  }

  if (queued.data.booking) {
    return { data: queued.data.booking, sentAt: queued.sentAt, receivedAt: queued.receivedAt }
  }

  const jobId = queued.data.job_id
  if (!jobId) throw new ApiError(503, 'The booking queue did not accept the request')

  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    await wait(POLL_WAIT_MS)
    const job = await api.bookingJob(jobId)
    if (job.status === 'confirmed' && job.booking) {
      return { data: job.booking, sentAt: queued.sentAt, receivedAt: Date.now() }
    }
    if (job.status === 'rejected') {
      throw new ApiError(job.http_status ?? 409, job.detail ?? 'Those seats could not be booked')
    }
  }
  throw new ApiError(504, 'The booking is still in the queue. Check My orders before trying again.')
}
