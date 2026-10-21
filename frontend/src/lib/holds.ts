/**
 * Seat holds the user has open right now, keyed by booking reference.
 * The deadline maths is shared with the phone; this file only remembers them.
 */

import { useSyncExternalStore } from 'react'
import type { Booking } from './api/types'
import { serverClock } from './serverClock'
import { holdDeadline as computeHoldDeadline, parseServerInstant, type Hold, type Journey } from '../../../shared/src/holds.ts'

export type { Hold, Journey }
export { parseServerInstant }

export const HOLD_MINUTES = Number(import.meta.env.VITE_HOLD_MINUTES ?? 10)

export function holdDeadline(booking: Booking, sentAt: number): number {
  return computeHoldDeadline(booking, sentAt, HOLD_MINUTES, (time) => serverClock.at(time))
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
