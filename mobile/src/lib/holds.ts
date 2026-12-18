import { useSyncExternalStore } from 'react'
import { DEFAULT_HOLD_MINUTES, holdDeadline as computeHoldDeadline, type Hold } from '../../../shared/src/holds'
import { serverClock } from '../../../shared/src/serverClock'
import type { Booking } from '../../../shared/src/types'
import { plain } from './storage'

export const HOLD_MINUTES = DEFAULT_HOLD_MINUTES

const KEY = 'raillink.holds'
type Listener = () => void
const listeners = new Set<Listener>()

let holds: Record<string, Hold> = {}
let snapshot: Hold[] = []

function emit() {
  snapshot = Object.values(holds)
  for (const listener of listeners) listener()
}

function persist() {
  void plain.set(KEY, JSON.stringify(holds))
}

export function holdDeadline(booking: Booking, sentAt: number): number {
  return computeHoldDeadline(booking, sentAt, HOLD_MINUTES, (time) => serverClock.at(time))
}

export const holdStore = {
  all: () => snapshot,

  async clear() {
    await plain.remove(KEY)
    holds = {}
    emit()
  },

  async hydrate() {
    try {
      holds = JSON.parse((await plain.get(KEY)) ?? '{}') as Record<string, Hold>
    } catch {
      holds = {}
    }
    emit()
  },

  add(hold: Hold) {
    holds = { ...holds, [hold.ref]: hold }
    persist()
    emit()
  },

  markExpired(ref: string) {
    const hold = holds[ref]
    if (!hold || hold.state === 'expired') return
    holds = { ...holds, [ref]: { ...hold, state: 'expired' } }
    persist()
    emit()
  },

  remove(ref: string) {
    if (!holds[ref]) return
    const next = { ...holds }
    delete next[ref]
    holds = next
    persist()
    emit()
  },

  removeUser(userId: number) {
    holds = Object.fromEntries(Object.entries(holds).filter(([, hold]) => hold.userId !== userId))
    persist()
    emit()
  },

  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

export function useHolds() {
  return useSyncExternalStore(holdStore.subscribe, holdStore.all)
}
