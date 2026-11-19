/**
 * Pure decisions for the paid-hold contract.
 * POST confirm and POST reconcile share one body: `{ session_id }` attaches
 * that session; `{}` reconciles by booking ref. Neither call needs the webhook secret.
 */

export type Failure = { offline: true } | { status: number; message: string }

export type FailureKind = 'offline' | 'unavailable' | 'not_paid_yet' | 'refunded' | 'mismatch' | 'other'

export type SettleResult<T extends { status: string }> =
  | { type: 'paid'; booking: T }
  | { type: 'cancel' }
  | { type: 'leave'; copy: string }
  | { type: 'refunded'; copy: string }

export type PaymentNote = { tone: 'ok' | 'warning' | 'error'; title: string; text: string }

export function checkoutPath(ref: string, returnBase?: string): string {
  const path = `/bookings/${encodeURIComponent(ref)}/checkout`
  if (!returnBase) return path
  const search = new URLSearchParams()
  search.set('return_base', returnBase)
  return `${path}?${search.toString()}`
}

export function confirmPath(ref: string): string {
  return `/bookings/${encodeURIComponent(ref)}/confirm`
}

export function reconcilePath(ref: string): string {
  return `/bookings/${encodeURIComponent(ref)}/reconcile`
}

/** `{}` reconciles by ref. A session id attaches that session only. */
export function sessionBody(sessionId?: string | null): { session_id: string } | Record<string, never> {
  return sessionId ? { session_id: sessionId } : {}
}

/**
 * A later call with no id must not wipe an id we already saved.
 * `null` means checkout started but the response had no id.
 */
export function rememberedSession(current: string | null | undefined, incoming: string | null): string | null {
  if (incoming) return incoming
  if (typeof current === 'string' && current) return current
  return null
}

export function classifyFailure(failure: Failure): FailureKind {
  if ('offline' in failure) return 'offline'
  const message = failure.message.toLowerCase()
  if (failure.status === 503 || message.includes('could not be checked')) return 'unavailable'
  if (message.includes('does not match')) return 'mismatch'
  if (message.includes('refund')) return 'refunded'
  if (failure.status === 400 && message.includes('not complete')) return 'not_paid_yet'
  if (failure.status === 409 && message.includes('no succeeded payment')) return 'not_paid_yet'
  return 'other'
}

export function failureCopy(failure: Failure, options?: { checkoutStarted?: boolean }): string {
  if ('offline' in failure) {
    return options?.checkoutStarted
      ? 'The connection dropped before payment was confirmed. Open Orders and refresh to check with the server. The booking is paid only if that check returns a paid ticket.'
      : 'The connection dropped before payment was confirmed. Check your orders before trying again.'
  }
  if (failure.message) return failure.message
  const kind = classifyFailure(failure)
  if (kind === 'unavailable') return 'Stripe could not be checked, so the booking was left unchanged.'
  if (kind === 'not_paid_yet') return 'Stripe has no succeeded payment for this booking yet.'
  return 'The payment could not be confirmed.'
}

/**
 * Confirm a known session first. If that session is not the succeeded charge,
 * reconcile by ref before anyone is allowed to cancel. A 503 stops the chain:
 * cancelling then would refund a charge Stripe could not be asked about.
 */
export async function runSettle<T extends { status: string }>(args: {
  sessionId: string | null
  confirm: (sessionId: string) => Promise<T>
  reconcile: () => Promise<T>
  readError: (error: unknown) => Failure
}): Promise<SettleResult<T>> {
  const finish = async (booking: T | null, failure: Failure | null, didReconcile: boolean): Promise<SettleResult<T>> => {
    if (booking?.status === 'paid') return { type: 'paid', booking }
    if (booking && !didReconcile) return searchByRef()
    if (booking) return { type: 'cancel' }
    const kind = classifyFailure(failure as Failure)
    if (kind === 'offline' || kind === 'unavailable') return { type: 'leave', copy: failureCopy(failure as Failure) }
    if (kind === 'refunded' || kind === 'mismatch') return { type: 'refunded', copy: failureCopy(failure as Failure) }
    if (!didReconcile) return searchByRef()
    if (kind === 'not_paid_yet') return { type: 'cancel' }
    return { type: 'leave', copy: failureCopy(failure as Failure) }
  }

  async function searchByRef(): Promise<SettleResult<T>> {
    try {
      return finish(await args.reconcile(), null, true)
    } catch (error) {
      return finish(null, args.readError(error), true)
    }
  }

  if (args.sessionId) {
    try {
      return finish(await args.confirm(args.sessionId), null, false)
    } catch (error) {
      return finish(null, args.readError(error), false)
    }
  }
  return searchByRef()
}

/**
 * A note from an earlier reconcile stays only while the hold is still unpaid.
 * A paid card keeps the note when this refresh itself got a paid booking.
 */
export function visiblePaymentNote(status: string, note: PaymentNote | undefined): PaymentNote | undefined {
  if (!note) return undefined
  if (status === 'reserved') return note
  if (status === 'paid' && note.tone === 'ok') return note
  return undefined
}

/** A refresh may say the payment is confirmed only when the server returned a paid booking. */
export function noteForReconcile(booking: { status: string } | null, failure: Failure | null): PaymentNote {
  if (booking?.status === 'paid') {
    return { tone: 'ok', title: 'Payment confirmed', text: 'The server returned this booking as paid.' }
  }
  if (booking) {
    return {
      tone: 'warning',
      title: 'Payment not confirmed',
      text: 'This refresh did not confirm a payment. The booking is still unpaid.',
    }
  }
  const failureValue = failure as Failure
  const kind = classifyFailure(failureValue)
  return {
    tone: kind === 'not_paid_yet' ? 'warning' : 'error',
    title: 'Payment not confirmed',
    text: failureCopy(failureValue),
  }
}
