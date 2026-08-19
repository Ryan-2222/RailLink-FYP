/**
 * Paid tickets kept in IndexedDB so they open with no network at all,
 * for example on an underground platform. Nothing here calls the API.
 */

import { createStore, del, delMany, entries, get, setMany } from 'idb-keyval'

const store = createStore('raillink-wallet', 'tickets')

export interface WalletTicket {
  ticketId: number
  userId: number
  bookingRef: string
  scheduleId: number
  trainCode: string
  serviceDate: string
  origin: string
  destination: string
  departAt: string | null
  arriveAt: string | null
  seatNo: string
  passengerName: string
  fare: string
  qrPayload: string
  savedAt: number
}

let persistRequested = false

/** Asks the browser not to evict our storage under disk pressure. */
export async function requestPersistentStorage(): Promise<boolean> {
  if (persistRequested || !navigator.storage?.persist) return false
  persistRequested = true
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist())
  } catch {
    return false
  }
}

export const wallet = {
  async list(userId: number): Promise<WalletTicket[]> {
    const all = await entries<number, WalletTicket>(store)
    return all
      .map(([, ticket]) => ticket)
      .filter((ticket) => ticket.userId === userId)
      .sort((a, b) => (a.departAt ?? a.serviceDate).localeCompare(b.departAt ?? b.serviceDate))
  },

  get: (ticketId: number) => get<WalletTicket>(ticketId, store),

  async save(tickets: WalletTicket[]) {
    if (tickets.length === 0) return
    await setMany(tickets.map((ticket) => [ticket.ticketId, ticket]), store)
    void requestPersistentStorage()
  },

  async remove(ticketIds: number[]) {
    if (ticketIds.length) await delMany(ticketIds, store)
  },

  async removeUser(userId: number) {
    const all = await entries<number, WalletTicket>(store)
    await Promise.all(all.filter(([, t]) => t.userId === userId).map(([key]) => del(key, store)))
  },
}
