/**
 * Stripe must come back to the same URL openAuthSessionAsync is waiting for.
 * In Expo Go that is the experience URL (`exp://host/--/checkout`).
 * createURL('checkout') uses the app scheme when one is set, which Expo Go does not resume.
 */

export type CheckoutLinkFacts = {
  platform: string
  /** `expo` while the project is open inside Expo Go. Null in a standalone build. */
  appOwnership: string | null
  linkingUri: string | null
  experienceUrl: string | null
  hostUri: string | null
}

/** Turn an Expo Go experience root into the checkout route the auth session matches. */
export function experienceCheckout(uri: string | null | undefined): string | null {
  if (!uri) return null
  const bare = uri.trim().split(/[?#]/)[0]?.replace(/\/+$/, '') ?? ''
  if (!/^exps?:\/\//i.test(bare)) return null
  const marker = '/--'
  const at = bare.indexOf(marker)
  if (at === -1) return `${bare}/--/checkout`
  return `${bare.slice(0, at + marker.length)}/checkout`
}

function devHost(hostUri: string | null): { host: string; secure: boolean } | null {
  if (!hostUri) return null
  const trimmed = hostUri.trim()
  const secure = trimmed.toLowerCase().startsWith('https://')
  const host = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0]?.split('?')[0] ?? ''
  if (!host) return null
  return { host, secure }
}

/**
 * Expo Go redirect, or null when this is a standalone build, a dev client, or the web.
 * An `exp://` linking URI wins even if the execution environment is mislabeled.
 */
export function expoGoCheckoutUrl(facts: CheckoutLinkFacts): string | null {
  if (facts.platform === 'web') return null
  const fromLink = experienceCheckout(facts.linkingUri) ?? experienceCheckout(facts.experienceUrl)
  if (fromLink) return fromLink
  if (facts.appOwnership !== 'expo') return null
  const host = devHost(facts.hostUri)
  if (!host) return null
  return `${host.secure ? 'exps' : 'exp'}://${host.host}/--/checkout`
}

export function checkoutRedirect(facts: CheckoutLinkFacts, createUrl: (path: string) => string): string {
  return expoGoCheckoutUrl(facts) ?? createUrl('/checkout')
}
