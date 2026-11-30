/** Offset from the API clock. The hold timer uses GET /time because the Date header is only accurate to one second. */

type Listener = () => void

interface Bounds {
  lo: number
  hi: number
  samples: number
  at: number
}

// Clocks drift, so old samples stop being trustworthy. Restart the window.
const STALE_AFTER_MS = 10 * 60_000

let bounds: Bounds | null = null
const listeners = new Set<Listener>()

function notify() {
  for (const listener of listeners) listener()
}

export const serverClock = {
  sample(dateHeader: string | null, sentAt: number, receivedAt: number) {
    if (!dateHeader) return
    const server = Date.parse(dateHeader)
    if (Number.isNaN(server)) return

    const lo = server - receivedAt
    const hi = server + 1000 - sentAt
    const now = Date.now()

    if (!bounds || now - bounds.at > STALE_AFTER_MS) {
      bounds = { lo, hi, samples: 1, at: now }
    } else {
      const nextLo = Math.max(bounds.lo, lo)
      const nextHi = Math.min(bounds.hi, hi)
      // An empty intersection means one of the clocks jumped. Start again.
      bounds =
        nextLo > nextHi
          ? { lo, hi, samples: 1, at: now }
          : { lo: nextLo, hi: nextHi, samples: bounds.samples + 1, at: bounds.at }
    }
    notify()
  },

  offset(): number {
    return bounds ? (bounds.lo + bounds.hi) / 2 : 0
  },

  /** Half-width of the offset bounds in ms, or null before the first sample. */
  uncertainty(): number | null {
    return bounds ? (bounds.hi - bounds.lo) / 2 : null
  },

  /** Server time in epoch milliseconds. */
  now(): number {
    return Date.now() + this.offset()
  },

  /** Server time at a past local timestamp. */
  at(localTime: number): number {
    return localTime + this.offset()
  },

  /** Drops samples. Tests use this so one case does not leak into the next. */
  reset() {
    bounds = null
    notify()
  },

  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
