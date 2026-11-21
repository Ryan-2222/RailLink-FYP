import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planCheckoutAttempt, withCheckoutResult, type CheckoutAttempt } from '../src/lib/checkoutAttempt.ts'

const base = 'exp://192.168.3.164:8081/--'

function keys(): () => string {
  let n = 0
  return () => `key-${++n}`
}

function saved(attempt: CheckoutAttempt): Record<string, CheckoutAttempt> {
  return withCheckoutResult({}, attempt)
}

test('a previous booking checkout is not opened for a new booking ref', () => {
  const previous = saved({
    ref: 'RL-5A7478',
    returnBase: base,
    key: 'key-old',
    url: 'https://checkout.stripe.com/c/pay/cs_old',
    sessionId: 'cs_old',
  })
  const plan = planCheckoutAttempt(previous, { ref: 'RL-73BA55', returnBase: base }, keys())
  assert.equal(plan.type, 'create')
  if (plan.type === 'create') assert.equal(plan.key === 'key-old', false)
  assert.equal('url' in plan, false)
})

test('an idempotency key is not reused across bookings', () => {
  const first = planCheckoutAttempt({}, { ref: 'RL-5A7478', returnBase: base }, keys())
  assert.equal(first.type, 'create')
  if (first.type !== 'create') return
  const stored = saved({
    ref: 'RL-5A7478',
    returnBase: base,
    key: first.key,
    url: 'https://checkout.stripe.com/c/pay/cs_old',
    sessionId: 'cs_old',
  })
  const second = planCheckoutAttempt(stored, { ref: 'RL-73BA55', returnBase: base }, keys())
  assert.equal(second.type, 'create')
  if (second.type === 'create') assert.notEqual(second.key, first.key)
})

test('a retry with the same return URL reopens that booking session and does not send the key again', () => {
  const stored = saved({
    ref: 'RL-73BA55',
    returnBase: base,
    key: 'key-1',
    url: 'https://checkout.stripe.com/c/pay/cs_new',
    sessionId: 'cs_new',
  })
  const plan = planCheckoutAttempt(stored, { ref: 'RL-73BA55', returnBase: base }, keys())
  assert.deepEqual(plan, { type: 'reopen', url: 'https://checkout.stripe.com/c/pay/cs_new', sessionId: 'cs_new' })
})

test('a retry whose return URL changed does not reuse the previous key', () => {
  const stored = saved({
    ref: 'RL-73BA55',
    returnBase: 'raillink:///',
    key: 'key-1',
    url: 'https://checkout.stripe.com/c/pay/cs_old_base',
    sessionId: 'cs_old_base',
  })
  const plan = planCheckoutAttempt(stored, { ref: 'RL-73BA55', returnBase: base }, keys())
  assert.equal(plan.type, 'create')
  if (plan.type === 'create') assert.notEqual(plan.key, 'key-1')
})

test('a checkout that did not return a page does not reuse its key', () => {
  const burned = saved({
    ref: 'RL-73BA55',
    returnBase: base,
    key: 'key-burned',
    url: null,
    sessionId: null,
  })
  const plan = planCheckoutAttempt(burned, { ref: 'RL-73BA55', returnBase: base }, keys())
  assert.equal(plan.type, 'create')
  if (plan.type === 'create') assert.notEqual(plan.key, 'key-burned')
})
