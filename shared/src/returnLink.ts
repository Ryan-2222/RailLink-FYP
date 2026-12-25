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

/** Stripe return base. Android matches the redirect prefix, so an empty-host raillink URL is not stripped. */
export function returnBaseFrom(checkoutUrl: string): string {
  if (checkoutUrl.endsWith(':///checkout')) return checkoutUrl.slice(0, -'checkout'.length)
  if (checkoutUrl.endsWith('://checkout')) return checkoutUrl.slice(0, -'checkout'.length)
  if (checkoutUrl.endsWith('/checkout')) return checkoutUrl.slice(0, -'/checkout'.length)
  return checkoutUrl
}

const CHECKOUT_REF = /checkout\/(RL-[A-Za-z0-9]+)(?:[?#]([^#]*))?/

/** Pulls the booking ref and Stripe session id out of a return URL. */
export function parseCheckoutReturn(url: string): { ref: string; sessionId: string | null } | null {
  const match = CHECKOUT_REF.exec(url)
  if (!match?.[1]) return null
  const params = new URLSearchParams(match[2] ?? '')
  const sessionId = params.get('session_id')
  return { ref: match[1], sessionId: sessionId || null }
}

/** Phone and emulator addresses. No path: the API is the server root, not /api. */
export function normalizeApiBase(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '')
  if (!/^https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(trimmed)) {
    throw new Error('Enter an address like http://192.168.1.20:8000')
  }
  return trimmed
}

/** Confirming payment leaves the chat for this app's checkout screen. */
export function chatCheckoutPath(reply: {
  checkout_url?: string | null
  booking_ref?: string | null
}): string | null {
  const url = reply.checkout_url?.trim() ?? ''
  const onSite = url.match(/^\/checkout\/(RL-[0-9A-F]+)\/?$/)
  if (onSite) return `/checkout/${onSite[1]}`
  const ref = reply.booking_ref?.trim() ?? ''
  if (url && /^RL-[0-9A-F]+$/.test(ref)) return `/checkout/${ref}`
  return null
}
