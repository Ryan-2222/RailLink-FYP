/**
 * Where Stripe should send the browser when Checkout finishes.
 *
 * Linking.createURL('checkout') is one of:
 * - `raillink:///checkout` on a standalone build (empty host, path /checkout)
 * - `raillink://checkout` when the scheme uses checkout as the host
 * - `exp://host/--/checkout` in Expo Go
 * - `http://host/checkout` on the web
 *
 * Android closes the auth session only when the Stripe URL starts with that
 * exact redirect. Stripping `raillink:///checkout` down to `raillink://` makes
 * Stripe open `raillink://checkout/<ref>`, which does not have the prefix.
 */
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
