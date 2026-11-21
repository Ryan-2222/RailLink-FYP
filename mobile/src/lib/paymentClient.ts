import { newIdempotencyKey } from '../../../shared/src/fsm'
import { ApiError, api, isOfflineError } from '@/lib/api'
import { planCheckoutAttempt } from '@/lib/checkoutAttempt'
import { checkoutSessions } from '@/lib/checkoutSessions'
import { holdStore } from '@/lib/holds'
import {
  noteForReconcile,
  runSettle,
  type Failure,
  type PaymentNote,
} from '@/lib/paymentRecovery'
import { keys, queryClient } from '@/lib/queryClient'
import type { Booking } from '@/lib/rail'
import { walletStore } from '@/lib/wallet'

export function readPaymentFailure(error: unknown): Failure {
  if (isOfflineError(error)) return { offline: true }
  if (error instanceof ApiError) return { status: error.status, message: error.message }
  if (error instanceof Error) return { status: 0, message: error.message }
  return { status: 0, message: 'Something went wrong' }
}

/** Saves a paid booking. Returns false when the server did not say it was paid. */
export function adoptPaidBooking(booking: Booking, userId: number): boolean {
  if (booking.status !== 'paid') return false
  queryClient.setQueryData<Booking[]>(keys.bookings(userId), (list) =>
    list?.map((item) => (item.booking_ref === booking.booking_ref ? booking : item)) ?? [booking],
  )
  walletStore.saveBooking(booking, userId)
  holdStore.remove(booking.booking_ref)
  void checkoutSessions.forget(booking.booking_ref)
  void queryClient.invalidateQueries({ queryKey: ['bookings'] })
  void queryClient.invalidateQueries({ queryKey: ['search'] })
  void queryClient.invalidateQueries({ queryKey: ['seats'] })
  return true
}

export function planThisCheckout(ref: string, returnBase: string) {
  return planCheckoutAttempt(checkoutSessions.attempts(), { ref, returnBase }, newIdempotencyKey)
}

export async function startCheckoutAndRemember(ref: string, userId: number, idempotencyKey: string, returnBase?: string) {
  const started = await api.startCheckout(ref, idempotencyKey, returnBase)
  await checkoutSessions.remember(ref, userId, started.session_id ?? null)
  return started
}

export function settleBooking(ref: string, sessionId: string | null) {
  return runSettle<Booking>({
    sessionId,
    confirm: (id) => api.confirmPayment(ref, id),
    reconcile: () => api.reconcile(ref),
    readError: readPaymentFailure,
  })
}

/** Orders refresh: empty-body reconcile for holds whose checkout this phone started. */
export async function reconcileStartedHolds(userId: number): Promise<Record<string, PaymentNote>> {
  const list = queryClient.getQueryData<Booking[]>(keys.bookings(userId)) ?? []
  const notes: Record<string, PaymentNote> = {}
  for (const booking of list) {
    if (booking.status !== 'reserved' || !checkoutSessions.started(booking.booking_ref)) continue
    try {
      const updated = await api.reconcile(booking.booking_ref)
      const note = noteForReconcile(updated, null)
      if (note.tone === 'ok') adoptPaidBooking(updated, userId)
      notes[booking.booking_ref] = note
    } catch (error) {
      const failure = readPaymentFailure(error)
      notes[booking.booking_ref] = noteForReconcile(null, failure)
      void queryClient.invalidateQueries({ queryKey: ['bookings'] })
    }
  }
  return notes
}
