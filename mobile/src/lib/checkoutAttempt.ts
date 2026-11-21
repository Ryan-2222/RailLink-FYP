/**
 * Stripe Checkout is created with the caller's Idempotency-Key, and the server
 * also sends a fresh expires_at. The same key cannot be sent again: Stripe
 * either replays the original session or rejects the call when any parameter
 * changed. A saved URL is only reopened for the same booking and return URL.
 */

export type CheckoutAttempt = {
  ref: string
  returnBase: string
  key: string
  url: string | null
  sessionId: string | null
}

export type CheckoutPlan =
  | { type: 'reopen'; url: string; sessionId: string | null }
  | { type: 'create'; key: string }

export function planCheckoutAttempt(
  byRef: Record<string, CheckoutAttempt>,
  request: { ref: string; returnBase: string },
  newKey: () => string,
): CheckoutPlan {
  const own = byRef[request.ref]
  if (own && own.ref === request.ref && own.returnBase === request.returnBase && own.url) {
    return { type: 'reopen', url: own.url, sessionId: own.sessionId }
  }
  const used = new Set(
    Object.values(byRef)
      .map((item) => item.key)
      .filter((key) => key),
  )
  let key = newKey()
  while (used.has(key)) key = newKey()
  return { type: 'create', key }
}

export function withCheckoutResult(
  byRef: Record<string, CheckoutAttempt>,
  attempt: CheckoutAttempt,
): Record<string, CheckoutAttempt> {
  const previous = byRef[attempt.ref]
  if (previous && previous.ref !== attempt.ref) return byRef
  return { ...byRef, [attempt.ref]: attempt }
}
