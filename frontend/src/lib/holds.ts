/**
 * Seat holds the user has open right now, keyed by booking reference.
 *
 * The backend keeps an unpaid booking for HOLD_MINUTES and does not report
 * when that ends, so the deadline is computed here in *server* time: the
 * server clock reading at the moment the POST was sent, plus the hold length.
 * The ticket row was created after that moment, so this deadline is never
 * later than the server's own. If the server ever sends `hold_expires_at`,
 * that value wins.
 */

import { useSyncExternalStore } from 'react'
import type { Booking } from './api/types'
import { serverClock } from './serverClock'

export const HOLD_MINUTES = Number(import.meta.env.VITE_HOLD_MINUTES ?? 10)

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

const KEY = 'raillink.holds'
type Listener = () => void
const listeners = new Set<Listener>()

function load(): Record<string, Hold> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Hold>
  } catch {
    return {}
  }
}

let holds = load()
let snapshot = Object.values(holds)

function commit(next: Record<string, Hold>) {
  holds = next
  snapshot = Object.values(next)
  localStorage.setItem(KEY, JSON.stringify(next))
  for (const listener of listeners) listener()
}

/** MySQL DATETIME has no zone. This database clock is UTC, so a bare timestamp is UTC. */
export function parseServerInstant(value: string): number {
  const hasZone = /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  return Date.parse(hasZone ? value : `${value}Z`)
}

export function holdDeadline(booking: Booking, sentAt: number): number {
  // The server reports the deadline. The local estimate only covers a server
  // that does not, and it is never later than the server's own.
  if (booking.hold_expires_at) {
    const parsed = parseServerInstant(booking.hold_expires_at)
    if (!Number.isNaN(parsed)) return parsed
  }
  return serverClock.at(sentAt) + HOLD_MINUTES * 60_000
}

export const holdStore = {
  all: () => snapshot,
  get: (ref: string): Hold | undefined => holds[ref],

  add(hold: Hold) {
    commit({ ...holds, [hold.ref]: hold })
  },

  markExpired(ref: string) {
    const hold = holds[ref]
    if (!hold || hold.state === 'expired') return
    commit({ ...holds, [ref]: { ...hold, state: 'expired' } })
  },

  remove(ref: string) {
    if (!holds[ref]) return
    const next = { ...holds }
    delete next[ref]
    commit(next)
  },

  removeUser(userId: number) {
    commit(Object.fromEntries(Object.entries(holds).filter(([, h]) => h.userId !== userId)))
  },

  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

export function useHolds() {
  return useSyncExternalStore(holdStore.subscribe, holdStore.all)
}

export function useHold(ref: string | undefined) {
  const all = useHolds()
  return all.find((hold) => hold.ref === ref)
}
