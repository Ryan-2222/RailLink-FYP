import { useSyncExternalStore } from 'react'
import { toWalletTickets, type WalletTicket } from '../../../shared/src/wallet'
import type { Booking } from '../../../shared/src/types'
import { authStore } from './auth'
import { plain } from './storage'

const KEY = 'raillink.wallet'
type Listener = () => void
const listeners = new Set<Listener>()

let all: WalletTicket[] = []
let snapshot: WalletTicket[] = []

function emit() {
  for (const listener of listeners) listener()
}

function publish() {
  const userId = authStore.owner()?.userId
  snapshot = userId ? all.filter((ticket) => ticket.userId === userId) : []
  emit()
}

function persist() {
  void plain.set(KEY, JSON.stringify(all))
}

export const walletStore = {
  list: () => snapshot,

  async hydrate() {
    try {
      const parsed = JSON.parse((await plain.get(KEY)) ?? '[]') as WalletTicket[]
      all = Array.isArray(parsed) ? parsed : []
    } catch {
      all = []
    }
    publish()
  },

  save(tickets: WalletTicket[]) {
    if (tickets.length === 0) return
    const byId = new Map(all.map((ticket) => [ticket.ticketId, ticket]))
    for (const ticket of tickets) byId.set(ticket.ticketId, ticket)
    all = [...byId.values()]
    persist()
    publish()
  },

  saveBooking(booking: Booking, userId: number) {
    this.save(toWalletTickets(booking, userId))
  },

  removeUser(userId: number) {
    all = all.filter((ticket) => ticket.userId !== userId)
    persist()
    publish()
  },

  /** Drop tickets the server no longer reports as paid. */
  retain(userId: number, paidIds: Set<number>) {
    const next = all.filter((ticket) => ticket.userId !== userId || paidIds.has(ticket.ticketId))
    if (next.length === all.length) return
    all = next
    persist()
    publish()
  },

  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

authStore.subscribe(publish)

export function useWallet() {
  return useSyncExternalStore(walletStore.subscribe, walletStore.list)
}
