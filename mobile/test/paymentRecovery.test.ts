import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkoutPath,
  classifyFailure,
  confirmPath,
  failureCopy,
  noteForReconcile,
  visiblePaymentNote,
  reconcilePath,
  rememberedSession,
  runSettle,
  sessionBody,
  type Failure,
} from '../src/lib/paymentRecovery.ts'

const readError = (error: unknown): Failure => error as Failure

test('checkout keeps return_base and confirm/reconcile use the booking ref', () => {
  assert.equal(checkoutPath('RL-1'), '/bookings/RL-1/checkout')
  assert.equal(checkoutPath('RL/1', 'exp://phone/--'), '/bookings/RL%2F1/checkout?return_base=exp%3A%2F%2Fphone%2F--')
  assert.equal(confirmPath('RL 1'), '/bookings/RL%201/confirm')
  assert.equal(reconcilePath('RL-1'), '/bookings/RL-1/reconcile')
})

test('an empty body reconciles by ref and a session id is sent only when present', () => {
  assert.deepEqual(sessionBody(null), {})
  assert.deepEqual(sessionBody(undefined), {})
  assert.deepEqual(sessionBody(''), {})
  assert.deepEqual(sessionBody('cs_test_1'), { session_id: 'cs_test_1' })
})

test('a missing id does not wipe a session that was already saved', () => {
  assert.equal(rememberedSession(undefined, 'cs_test_1'), 'cs_test_1')
  assert.equal(rememberedSession('cs_test_1', null), 'cs_test_1')
  assert.equal(rememberedSession('cs_test_1', 'cs_test_2'), 'cs_test_2')
  assert.equal(rememberedSession(undefined, null), null)
})

test('confirm a saved session before searching by ref, and do not cancel when Stripe cannot be read', async () => {
  const calls: string[] = []
  const leave = await runSettle({
    sessionId: 'cs_test_1',
    confirm: async (id) => {
      calls.push(`confirm:${id}`)
      throw { status: 503, message: 'Stripe could not be checked, so the booking was left unchanged.' }
    },
    reconcile: async () => {
      calls.push('reconcile')
      return { status: 'paid' }
    },
    readError,
  })
  assert.deepEqual(calls, ['confirm:cs_test_1'])
  assert.equal(leave.type, 'leave')
  if (leave.type === 'leave') assert.match(leave.copy, /could not be checked/)
})

test('an unpaid saved session is followed by a by-ref reconcile before a cancel is allowed', async () => {
  const calls: string[] = []
  const result = await runSettle({
    sessionId: 'cs_new',
    confirm: async () => {
      calls.push('confirm')
      throw { status: 400, message: 'Payment is not complete' }
    },
    reconcile: async () => {
      calls.push('reconcile')
      throw { status: 409, message: 'Stripe has no succeeded payment for this booking yet' }
    },
    readError,
  })
  assert.deepEqual(calls, ['confirm', 'reconcile'])
  assert.equal(result.type, 'cancel')
})

test('a later unpaid session does not hide an earlier paid reconcile', async () => {
  const result = await runSettle({
    sessionId: 'cs_unpaid',
    confirm: async () => {
      throw { status: 400, message: 'Payment is not complete' }
    },
    reconcile: async () => ({ status: 'paid', booking_ref: 'RL-1' }),
    readError,
  })
  assert.equal(result.type, 'paid')
  if (result.type === 'paid') assert.equal(result.booking.status, 'paid')
})

test('a refund is shown and is not treated as a safe cancel', async () => {
  const calls: string[] = []
  const result = await runSettle({
    sessionId: null,
    confirm: async () => {
      calls.push('confirm')
      return { status: 'paid' }
    },
    reconcile: async () => {
      calls.push('reconcile')
      throw { status: 409, message: 'The hold ended before payment finished, so the test charge was refunded.' }
    },
    readError,
  })
  assert.deepEqual(calls, ['reconcile'])
  assert.equal(result.type, 'refunded')
  if (result.type === 'refunded') assert.match(result.copy, /refunded/)
})

test('a mismatch refund is not a permission to cancel', async () => {
  const result = await runSettle({
    sessionId: 'cs_test_1',
    confirm: async () => {
      throw { status: 409, message: 'The payment does not match this booking, so the test charge was refunded.' }
    },
    reconcile: async () => ({ status: 'reserved' }),
    readError,
  })
  assert.equal(result.type, 'refunded')
})

test('orders refresh claims a confirmed payment only when the server returned paid', () => {
  const paid = noteForReconcile({ status: 'paid' }, null)
  assert.equal(paid.tone, 'ok')
  assert.equal(paid.title, 'Payment confirmed')

  const unpaid = noteForReconcile({ status: 'reserved' }, null)
  assert.equal(unpaid.tone, 'warning')
  assert.match(unpaid.text, /did not confirm a payment/)
  assert.equal(unpaid.text.includes('Payment confirmed'), false)

  const notYet = noteForReconcile(null, { status: 409, message: 'Stripe has no succeeded payment for this booking yet' })
  assert.equal(notYet.title, 'Payment not confirmed')
  assert.match(notYet.text, /no succeeded payment/)

  const down = noteForReconcile(null, { status: 503, message: 'Stripe could not be checked, so the booking was left unchanged.' })
  assert.equal(down.tone, 'error')
  assert.match(down.text, /could not be checked/)
})

test('a reconcile note leaves the card once the hold is no longer reserved', () => {
  const stale = {
    tone: 'error' as const,
    title: 'Payment not confirmed',
    text: 'Stripe could not be checked, so the booking was left unchanged.',
  }
  assert.equal(visiblePaymentNote('cancelled', stale), undefined)
  assert.equal(visiblePaymentNote('paid', stale), undefined)
  assert.equal(visiblePaymentNote('reserved', stale), stale)
  const confirmed = { tone: 'ok' as const, title: 'Payment confirmed', text: 'The server returned this booking as paid.' }
  assert.equal(visiblePaymentNote('paid', confirmed), confirmed)
})

test('offline copy does not say a refresh already confirmed the payment', () => {
  const before = failureCopy({ offline: true })
  const after = failureCopy({ offline: true }, { checkoutStarted: true })
  assert.match(before, /Check your orders before trying again/)
  assert.equal(before.includes('confirmed a payment'), false)
  assert.match(after, /paid only if that check returns a paid ticket/)
  assert.equal(classifyFailure({ status: 400, message: 'This payment is for a different booking' }), 'other')
})
