/** A saved Checkout URL is reopened only for the same booking. The same idempotency key cannot be sent again. */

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
