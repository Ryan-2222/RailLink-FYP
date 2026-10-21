import type { RequestTimedFn } from './apiClient'
import { parseServerInstant } from './holds'
import { serverClock } from './serverClock'

/**
 * Reads the database clock. One sample fixes the offset to the round trip
 * time, so two samples taken at once bound it to roughly ±half a round trip.
 */
export async function syncServerClock(requestTimed: RequestTimedFn, samples = 2): Promise<void> {
  await Promise.all(
    Array.from({ length: samples }, async () => {
      const sentAt = Date.now()
      try {
        const { data, receivedAt } = await requestTimed<{ server_time: string }>('/time', { auth: false })
        const server = parseServerInstant(data.server_time)
        if (Number.isNaN(server)) return
        // The stamp was made during the round trip. Report it as a one second
        // window starting just before it, which is what the clock expects.
        serverClock.sample(new Date(server - 1000).toUTCString(), sentAt, receivedAt)
      } catch {
        // Offline: the timer falls back to the device clock.
      }
    }),
  )
}
