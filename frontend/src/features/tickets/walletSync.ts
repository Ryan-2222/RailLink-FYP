import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import type { Booking } from '@/lib/api/types'
import { useSession } from '@/lib/auth'
import { keys, useBookings } from '@/lib/queries'
import { wallet, type WalletTicket } from '@/lib/wallet'
import { toWalletTickets } from '../../../../shared/src/wallet.ts'

export { toWalletTickets }

/** Writes a just-paid booking to the device straight away. */
export async function saveToWallet(
  qc: ReturnType<typeof useQueryClient>,
  booking: Booking,
  userId: number,
): Promise<WalletTicket[]> {
  const tickets = toWalletTickets(booking, userId)
  await wallet.save(tickets)
  await qc.invalidateQueries({ queryKey: keys.wallet(userId) })
  return tickets
}

/**
 * Keeps the wallet in step with the server whenever the order list is
 * fetched: paid tickets are added, tickets that stopped being paid removed.
 */
export function useWalletSync() {
  const session = useSession()
  const qc = useQueryClient()
  const bookings = useBookings()

  useEffect(() => {
    if (!session || !bookings.data || !bookings.isFetchedAfterMount || bookings.isFetching) return
    let cancelled = false
    void (async () => {
      const paidIds = new Set<number>()
      for (const booking of bookings.data) {
        if (!booking.tickets.some((t) => t.status === 'paid')) continue
        booking.tickets.forEach((t) => t.status === 'paid' && paidIds.add(t.id))
        try {
          await saveToWallet(qc, booking, session.userId)
        } catch {
          // Offline mid-sync: the next successful fetch completes it.
        }
        if (cancelled) return
      }
      const stored = await wallet.list(session.userId)
      const gone = stored.filter((t) => !paidIds.has(t.ticketId)).map((t) => t.ticketId)
      if (gone.length) {
        await wallet.remove(gone)
        await qc.invalidateQueries({ queryKey: keys.wallet(session.userId) })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [session, bookings.data, bookings.isFetchedAfterMount, bookings.isFetching, qc])
}
