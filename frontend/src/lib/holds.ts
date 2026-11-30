/**
 * Seat holds the user has open right now, keyed by booking reference.
 * The deadline maths is shared with the phone; this file only remembers them.
 *
 * An unpaid booking includes `hold_expires_at`, the server time when the
 * hold ends. That value is the deadline. The local estimate (server time
 * when the booking request was sent, plus HOLD_MINUTES) is only a fallback
 * when the field is missing, and it is never later than the server's own.
 */

import { useSyncExternalStore } from 'react'
import type { Booking, Ticket } from './api/types'
import { durationMinutes } from './format'
import { serverClock } from './serverClock'
import { holdDeadline as computeHoldDeadline, parseServerInstant } from '../../../shared/src/holds.ts'

export { parseServerInstant }

export const HOLD_MINUTES = Number(import.meta.env.VITE_HOLD_MINUTES ?? 10)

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
  /** Set for a one-change journey, in riding order. */
  legs?: JourneyLeg[]
  interchange?: string | null
  waitMinutes?: number | null
}

export function holdDeadline(booking: Booking, sentAt: number): number {
  return bookingHoldExpiresAt(booking) ?? computeHoldDeadline(booking, sentAt, HOLD_MINUTES, (time) => serverClock.at(time))
}

/** Server instant when this unpaid booking releases its seats, or null once settled. */
export function bookingHoldExpiresAt(booking: Booking): number | null {
  if (booking.status !== 'reserved' || !booking.hold_expires_at) return null
  const parsed = parseServerInstant(booking.hold_expires_at)
  return Number.isNaN(parsed) ? null : parsed
}

export interface Hold {
  ref: string
  userId: number
  expiresAt: number
  journey: Journey
  state: 'active' | 'expired'
}

/** The whole trip, read from the tickets. Two trains become one journey. */
export function journeyFromTickets(tickets: Ticket[]): Journey {
  if (tickets.length === 0) {
    return {
      scheduleId: 0,
      trainCode: '',
      serviceDate: '',
      boardStationId: 0,
      alightStationId: 0,
      origin: '',
      destination: '',
      departAt: null,
      arriveAt: null,
    }
  }
  const ordered = [...tickets].sort((a, b) => {
    const depart = (a.depart_at ?? '').localeCompare(b.depart_at ?? '')
    return depart !== 0 ? depart : a.id - b.id
  })
  const groups: Ticket[][] = []
  for (const ticket of ordered) {
    const last = groups[groups.length - 1]
    const sameLeg =
      last &&
      last[0].schedule_id === ticket.schedule_id &&
      last[0].origin === ticket.origin &&
      last[0].destination === ticket.destination
    if (sameLeg) last.push(ticket)
    else groups.push([ticket])
  }
  const first = groups[0][0]
  const last = groups[groups.length - 1][0]
  const legs: JourneyLeg[] = groups.map((group) => ({
    scheduleId: group[0].schedule_id,
    trainCode: group[0].train_code,
    boardStationId: 0,
    alightStationId: 0,
    origin: group[0].origin,
    destination: group[0].destination,
    departAt: group[0].depart_at,
    arriveAt: group[0].arrive_at,
  }))
  const transfer = groups.length > 1
  return {
    scheduleId: first.schedule_id,
    trainCode: legs.map((leg) => leg.trainCode).join(' · '),
    serviceDate: first.service_date,
    boardStationId: 0,
    alightStationId: 0,
    origin: first.origin,
    destination: last.destination,
    departAt: first.depart_at,
    arriveAt: last.arrive_at,
    legs: transfer ? legs : undefined,
    interchange: transfer ? first.destination : null,
    waitMinutes: transfer ? durationMinutes(first.arrive_at, groups[1][0].depart_at) : null,
  }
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
    commit(Object.fromEntries(Object.entries(holds).filter(([, hold]) => hold.userId !== userId)))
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
